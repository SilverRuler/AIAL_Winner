// 하이라이트 리플레이 + 응원 이모지 — 프로세스 메모리 허브 (pm2 단일 프로세스 기준)
//  - 리플레이: /api/gacha/live 로 들어오는 관전용 위치 프레임을 기계별로 최근 30초만 녹화해 두었다가,
//    finish 에서 당첨이 확정되면 gacha_replays 에 저장한다.
//  - 응원: 기계별 최근 응원 이모지를 짧게 보관하고, 시청 중인 클라이언트가 폴링으로 가져간다.
import type { Db } from 'mongodb';

// 🎬 리플레이 본문은 GCP(gem) 저장소에 둔다 (2026-12-03). 실패하면 예전처럼 MongoDB 에 저장해 잃어버리지 않게.
//   저장소: tools/replay-store (gacha2.silverruler.xyz/replay-store/<id>, PUT 은 REPLAY_STORE_TOKEN 필요)
const REPLAY_STORE_URL = (process.env.REPLAY_STORE_URL || 'https://gacha2.silverruler.xyz/replay-store').replace(/\/$/, '');

export async function putReplayToStore(id: string, doc: Record<string, unknown>): Promise<boolean> {
  const token = process.env.REPLAY_STORE_TOKEN || '';
  if (!token) return false;
  try {
    const r = await fetch(`${REPLAY_STORE_URL}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-replay-token': token },
      body: JSON.stringify(doc),
      signal: AbortSignal.timeout(5_000),
    });
    return r.ok;
  } catch (e) {
    console.error('putReplayToStore failed', id, (e as Error)?.message);
    return false;
  }
}

export async function getReplayFromStore(id: string): Promise<Record<string, unknown> | null> {
  try {
    const r = await fetch(`${REPLAY_STORE_URL}/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(8_000), cache: 'no-store' });
    if (!r.ok) return null;
    const d = await r.json();
    return d && Array.isArray(d.frames) ? d : null;
  } catch {
    return null;
  }
}

const REC_INTERVAL_MS = 140;
const REC_MAX_FRAMES = 220; // 약 30초
const REC_STALE_MS = 25_000;

type RecFrame = Record<string, unknown> & { t: number };
interface Recording {
  machineIndex: number;
  member: string;
  turnKey: string;
  lastAt: number;
  frames: RecFrame[];
}
export interface CheerEvent {
  id: string;
  machineIndex: number;
  member: string;
  emoji: string;
  ts: number;
}
interface Hub {
  recs: Map<number, Recording>;
  cheers: Map<number, CheerEvent[]>;
  cheerGate: Map<string, number>;
}
const g = globalThis as unknown as { __aialReplayHub?: Hub };
function hub(): Hub {
  if (!g.__aialReplayHub) g.__aialReplayHub = { recs: new Map(), cheers: new Map(), cheerGate: new Map() };
  return g.__aialReplayHub;
}

const r3 = (v: unknown) => Math.round((Number(v) || 0) * 1000) / 1000;
const arr = (a: unknown) => (Array.isArray(a) ? a.map(r3) : undefined);

export function recordLiveFrame(frame: any) {
  if (!frame || !frame.member || frame.phase === 'idle') return;
  const h = hub();
  const now = Number(frame.ts) || Date.now();
  let rec = h.recs.get(frame.machineIndex);
  if (!rec || rec.turnKey !== frame.turnKey || rec.member !== frame.member || now - rec.lastAt > REC_STALE_MS) {
    rec = { machineIndex: frame.machineIndex, member: frame.member, turnKey: frame.turnKey, lastAt: 0, frames: [] };
    h.recs.set(frame.machineIndex, rec);
  }
  const prev = rec.frames[rec.frames.length - 1];
  // 효과(당첨 등) 프레임은 간격과 무관하게 반드시 남긴다
  if (prev && now - prev.t < REC_INTERVAL_MS && !(frame.effect && frame.effectSeq !== prev.effectSeq)) return;
  rec.frames.push({
    t: now,
    phase: frame.phase,
    gantryX: r3(frame.gantryX),
    gantryZ: r3(frame.gantryZ),
    headPos: arr(frame.headPos),
    headQuat: arr(frame.headQuat),
    leftArmPos: arr(frame.leftArmPos),
    leftArmQuat: arr(frame.leftArmQuat),
    rightArmPos: arr(frame.rightArmPos),
    rightArmQuat: arr(frame.rightArmQuat),
    ...(frame.backArmPos ? { backArmPos: arr(frame.backArmPos), backArmQuat: arr(frame.backArmQuat) } : {}),
    ...(frame.frontArmPos ? { frontArmPos: arr(frame.frontArmPos), frontArmQuat: arr(frame.frontArmQuat) } : {}),
    items: (frame.items || []).map((it: any) => ({ id: it.id, position: arr(it.position), quaternion: arr(it.quaternion) })),
    ...(frame.effect ? { effect: frame.effect, effectSeq: frame.effectSeq } : {}),
  });
  rec.lastAt = now;
  if (rec.frames.length > REC_MAX_FRAMES) rec.frames.splice(0, rec.frames.length - REC_MAX_FRAMES);
}

/** finish 에서 당첨 시 호출: 해당 기계·멤버의 최근 녹화를 꺼내 저장 */
export async function saveReplayForWin(
  db: Db,
  args: { winId: string; machineIndex: number; member: string; boxLabel: string; rarity?: string; items: unknown[]; now: number }
): Promise<boolean> {
  const rec = hub().recs.get(args.machineIndex);
  if (!rec || rec.member !== args.member || args.now - rec.lastAt > REC_STALE_MS || rec.frames.length < 10) return false;
  const t0 = rec.frames[0].t;
  const frames = rec.frames.map((f) => ({ ...f, t: f.t - t0 }));
  const doc = {
    machineIndex: args.machineIndex,
    member: args.member,
    boxLabel: args.boxLabel,
    ...(args.rarity ? { rarity: args.rarity } : {}),
    items: args.items,
    frames,
    createdAt: args.now,
  };
  if (await putReplayToStore(args.winId, doc)) return true;
  try {
    await db.collection('gacha_replays').insertOne({ _id: args.winId as any, ...doc });
    // 오래된 리플레이 정리 (21일)
    db.collection('gacha_replays').deleteMany({ createdAt: { $lt: args.now - 21 * 86400_000 } }).catch(() => {});
    return true;
  } catch (e) {
    console.error('saveReplayForWin failed', e);
    return false;
  }
}

export const CHEER_EMOJIS = ['👏', '🔥', '😱', '🍀', '💪', '😂', '❤️', '🎉'] as const;
const CHEER_TTL_MS = 12_000;
const CHEER_GAP_MS = 600;

export function addCheer(machineIndex: number, member: string, emoji: string): CheerEvent | null {
  const h = hub();
  const now = Date.now();
  const gateKey = `${member}`;
  if (now - (h.cheerGate.get(gateKey) || 0) < CHEER_GAP_MS) return null;
  h.cheerGate.set(gateKey, now);
  const ev: CheerEvent = { id: `ch_${now}_${Math.random().toString(36).slice(2, 7)}`, machineIndex, member, emoji, ts: now };
  const list = (h.cheers.get(machineIndex) || []).filter((c) => now - c.ts < CHEER_TTL_MS);
  list.push(ev);
  if (list.length > 60) list.splice(0, list.length - 60);
  h.cheers.set(machineIndex, list);
  return ev;
}

export function getCheers(machineIndex: number, since: number): CheerEvent[] {
  const now = Date.now();
  return (hub().cheers.get(machineIndex) || []).filter((c) => c.ts > since && now - c.ts < CHEER_TTL_MS);
}
