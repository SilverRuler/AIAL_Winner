// 하이라이트 리플레이 + 응원 이모지 — 프로세스 메모리 허브 (pm2 단일 프로세스 기준)
//  - 리플레이: /api/gacha/live 로 들어오는 관전용 위치 프레임을 기계별로 최근 30초만 녹화해 두었다가,
//    finish 에서 매 판 저장한다 (12-05: 당첨뿐 아니라 꽝도. 꽝은 30일 보관).
//  - 응원: 기계별 최근 응원 이모지를 짧게 보관하고, 시청 중인 클라이언트가 폴링으로 가져간다.
import type { Db } from 'mongodb';

// 🎬 리플레이 본문은 GCP(gem) 저장소에 둔다 (2026-12-03). 실패하면 예전처럼 MongoDB 에 저장해 잃어버리지 않게.
//   저장소: tools/replay-store (gacha2.silverruler.cloud/replay-store/<id>, PUT 은 REPLAY_STORE_TOKEN 필요)
//   12-05: 도메인 이전(xyz 만료) — 기본 주소를 .cloud 로
const REPLAY_STORE_URL = (process.env.REPLAY_STORE_URL || 'https://gacha2.silverruler.cloud/replay-store').replace(/\/$/, '');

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
    return d && (Array.isArray(d.frames) || typeof d.game === 'string') ? d : null;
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

// 🎬 모든 플레이 리플레이 (12-05): 당첨은 계속 보관, 꽝은 30일 보관. 목록용 메타는 gacha_plays.
export const LOSS_REPLAY_KEEP_MS = 30 * 86400_000;
const gi = globalThis as unknown as { __aialPlaysIdx?: boolean };
async function ensurePlaysIndex(db: Db) {
  if (gi.__aialPlaysIdx) return;
  gi.__aialPlaysIdx = true;
  await Promise.all([
    db.collection('gacha_plays').createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection('gacha_plays').createIndex({ machineIndex: 1, createdAt: -1 }),
  ]).catch((e) => {
    gi.__aialPlaysIdx = false;
    console.warn('gacha_plays index', e?.message);
  });
}

/**
 * finish 에서 매 판 호출: 해당 기계·멤버의 이번 판 녹화를 꺼내 저장하고 녹화는 비운다(연속 회차가 섞이지 않게).
 *  - 당첨(won): 저장소 실패 시 MongoDB 에 예비 저장 (잃어버리지 않게)
 *  - 꽝: 저장소에만 저장 (MongoDB 용량 보호), 30일 뒤 정리
 */
export async function savePlayReplay(
  db: Db,
  args: { id: string; won: boolean; machineIndex: number; member: string; boxLabel: string; rarity?: string; items: unknown[]; now: number }
): Promise<boolean> {
  const rec = hub().recs.get(args.machineIndex);
  if (!rec || rec.member !== args.member || args.now - rec.lastAt > REC_STALE_MS || rec.frames.length < 10) return false;
  const t0 = rec.frames[0].t;
  const frames = rec.frames.map((f) => ({ ...f, t: f.t - t0 }));
  rec.frames = [];
  const doc = {
    machineIndex: args.machineIndex,
    member: args.member,
    boxLabel: args.boxLabel,
    won: args.won,
    ...(args.rarity ? { rarity: args.rarity } : {}),
    items: args.items,
    frames,
    createdAt: args.now,
  };
  let saved = await putReplayToStore(args.id, doc);
  if (!saved && args.won) {
    try {
      await db.collection('gacha_replays').insertOne({ _id: args.id as any, ...doc });
      // 오래된 리플레이 정리 (21일)
      db.collection('gacha_replays').deleteMany({ createdAt: { $lt: args.now - 21 * 86400_000 } }).catch(() => {});
      saved = true;
    } catch (e) {
      console.error('savePlayReplay mongo fallback failed', e);
    }
  }
  if (saved) {
    ensurePlaysIndex(db).catch(() => {});
    await db
      .collection('gacha_plays')
      .insertOne({
        _id: args.id as any,
        machineIndex: args.machineIndex,
        member: args.member,
        won: args.won,
        boxLabel: args.boxLabel,
        ...(args.rarity ? { rarity: args.rarity } : {}),
        createdAt: args.now,
        ...(args.won ? {} : { expireAt: new Date(args.now + LOSS_REPLAY_KEEP_MS) }),
      })
      .catch((e) => console.warn('gacha_plays insert', e?.message));
  }
  return saved;
}

/**
 * 🎬 크레인이 아닌 게임판 리플레이 (12-05) — 777·짱켄맨·룰렛·캡슐토이·홀덤(결과 기록) / 파친코·메달 푸셔(화면 녹화 프레임)
 *  - 결과를 서버가 정하는 게임은 그 결과(data)만 저장하고, 화면에서 같은 연출로 다시 재생한다.
 *  - 저장 방식은 크레인과 같다: 본문은 리플레이 저장소(꽝 30일), 목록은 gacha_plays(game 필드), 당첨이면 gacha_wins 에 hasReplay.
 *  - 응답을 늦추지 않게 라우트에서는 기다리지 않고 부른다.
 */
export const GAME_REPLAY_INDEX: Record<string, number> = { capsule: 14, medal: 17, slot: 18, janken: 19, pachinko: 20, roulette: 21, holdem: 22, holdem_table: 23, darts: 24 };
export async function saveGameReplay(
  db: Db,
  a: { id: string; game: string; won: boolean; member: string; boxLabel: string; rarity?: string; data: Record<string, unknown>; frames?: unknown[]; now: number; winIds?: string[]; machineIndex?: number }
): Promise<boolean> {
  const machineIndex = typeof a.machineIndex === 'number' ? a.machineIndex : GAME_REPLAY_INDEX[a.game] ?? -1;
  const doc = {
    game: a.game,
    machineIndex,
    member: a.member,
    boxLabel: a.boxLabel,
    won: a.won,
    ...(a.rarity ? { rarity: a.rarity } : {}),
    data: a.data,
    frames: a.frames || [],
    createdAt: a.now,
  };
  let saved = await putReplayToStore(a.id, doc);
  if (!saved && a.won && !(a.frames && a.frames.length > 400)) {
    try {
      await db.collection('gacha_replays').insertOne({ _id: a.id as any, ...doc });
      saved = true;
    } catch (e) {
      console.error('saveGameReplay mongo fallback failed', e);
    }
  }
  if (!saved) return false;
  ensurePlaysIndex(db).catch(() => {});
  await db
    .collection('gacha_plays')
    .insertOne({
      _id: a.id as any,
      game: a.game,
      machineIndex,
      member: a.member,
      won: a.won,
      boxLabel: a.boxLabel,
      ...(a.rarity ? { rarity: a.rarity } : {}),
      createdAt: a.now,
      ...(a.won ? {} : { expireAt: new Date(a.now + LOSS_REPLAY_KEEP_MS) }),
    })
    .catch((e) => console.warn('gacha_plays insert', e?.message));
  if (a.winIds?.length) {
    await db
      .collection('gacha_wins')
      .updateMany({ _id: { $in: a.winIds as any[] } }, { $set: { hasReplay: true, replayId: a.id } })
      .catch((e) => console.warn('gacha_wins replay flag', e?.message));
  }
  return true;
}
export const newPlayId = (now: number) => `gplay_${now}_${Math.random().toString(36).substring(2, 7)}`;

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
