import { NextRequest } from 'next/server';
import { randomBytes } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { announce, arcadeAuth, arcadeSuspended, jsonNoStore } from '@/lib/arcade';
import {
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getLatestScheduledCheckpoint,
  isAdminAuthorized,
  recordGachaLog,
} from '@/lib/gachaServer';
import type { GachaWinRecord } from '@/types/gacha';

/**
 * 🧸 대형 피규어 — 10.00초 맞추기 (2026-12-06, 란기쿠 · 레제 수영복 — body/query 의 doll 로 구분)
 *  - 가챠권 5장 = 1판. 디지털 숫자가 5.00 → 15.00 → 5.00 으로 계속 오간다 (12-06 변경: 0~20 → 5~15, 실제 시간의 2배속: 5초에 5→15).
 *  - STOP 을 눌렀을 때 숫자가 9.95 ~ 10.05 (0.01초 단위, 12-07 확대: 원래 10.00 만) 이면 문이 열리고 0.0008 SOL (12-07: 0.008 → 1/10).
 *  - 숫자는 서버가 정한 시작 시각 기준 같은 식(웹 BigDollStage.tsx valueAt)으로 계산한다.
 *    누른 시각은 화면이 보낸 값을 쓰되 서버 기준 [지금-0.4초, 지금] 안으로 제한 (다트와 같은 방식).
 */
export const dynamic = 'force-dynamic';
const COST = 1; // 12-06: 5장 → 1장
const REWARD_SOL = 0.0008; // 12-07: 0.008 → 0.0008 (1/10)
// 12-06: 기계 2대 — 란기쿠(숫자 속도 0.8배로 느리게: 5→15 에 6.25초) · 레제 수영복(5초). 웹 BigDollStage.tsx BIG_DOLLS 와 같아야 한다.
type DollCfg = { doll: 'rangiku' | 'reze'; key: 'bigdoll' | 'bigreze'; name: string; halfMs: number };
const DOLLS: Record<string, DollCfg> = {
  rangiku: { doll: 'rangiku', key: 'bigdoll', name: '란기쿠 인형(도어락)', halfMs: 6_250 },
  reze: { doll: 'reze', key: 'bigreze', name: '레제 수영복 인형(도어락)', halfMs: 5_000 },
};
const dollOf = (v: unknown): DollCfg => DOLLS[String(v || '')] || DOLLS.rangiku;
const LO = 500, SPAN = 1000; // 표시 5.00 ~ 15.00
const MAX_MS = 60_000; // 이 안에 STOP 을 안 누르면 실패
const LATENCY_MS = 400;
const WIN_LO = 995, WIN_HI = 1005; // 12-07: 9.95 ~ 10.05 초면 성공 (웹 BigDollStage.tsx 와 같아야 한다)

/** 시작 후 t(ms) 의 표시값(0.01 단위 정수, 500~1500) */
export function centsAt(t: number, halfMs: number): number {
  const u = (Math.max(0, t) / halfMs) % 2; // 0→1 올라감, 1→2 내려감
  const v = LO / 100 + (SPAN / 100) * (u <= 1 ? u : 2 - u);
  return Math.min(LO + SPAN, Math.floor(v * 100 + 1e-7));
}

type Round = { id: string; member: string; t0: number; expiresAt: number; doll: DollCfg };
const g = globalThis as unknown as { __aialBigDoll?: Map<string, Round> };
const rounds: Map<string, Round> = g.__aialBigDoll || (g.__aialBigDoll = new Map());

async function finishTimeout(now: number) {
  for (const [k, r] of rounds) if (r.t0 + MAX_MS + 30_000 < now) rounds.delete(k);
}

type BigDollState = { _id: string; soldOut: boolean; wonBy: string | null; wonAt: number | null; lastAutoResetSlot: string | null; lastAutoResetAt: number };

async function getBigDollState(db: any, D: DollCfg, now: number): Promise<BigDollState> {
  const col = db.collection('gacha_settings');
  const docId = `bigdoll_state_${D.key}`;
  const latestCp = getLatestScheduledCheckpoint(now);
  let doc = (await col.findOne({ _id: docId })) as BigDollState | null;
  if (!doc) {
    doc = { _id: docId, soldOut: false, wonBy: null, wonAt: null, lastAutoResetSlot: latestCp.key, lastAutoResetAt: now };
    await col.updateOne({ _id: docId }, { $setOnInsert: doc }, { upsert: true });
    return doc;
  }
  const ops = await getGachaMachineOps(db);
  const lastHandled = Number(doc.lastAutoResetAt) || 0;
  if (!ops.suspended && doc.lastAutoResetSlot !== latestCp.key && latestCp.timestampMs > lastHandled) {
    const wasSoldOut = Boolean(doc.soldOut);
    await col.updateOne(
      { _id: docId },
      { $set: { soldOut: false, wonBy: null, wonAt: null, lastAutoResetSlot: latestCp.key, lastAutoResetAt: now } }
    );
    if (wasSoldOut) {
      await recordGachaLog(db, {
        type: 'auto_reset',
        member: 'SYSTEM',
        message: `⏰ 정기 스케줄(${latestCp.label})로 [${D.name}]이(가) 자동 리필되었습니다!`,
        meta: { doll: D.doll, key: D.key, checkpoint: latestCp.key },
        createdAt: now,
      }).catch(() => {});
    }
    return { ...doc, soldOut: false, wonBy: null, wonAt: null, lastAutoResetSlot: latestCp.key, lastAutoResetAt: now };
  }
  return doc;
}

export async function GET(request: NextRequest) {
  const D = dollOf(request.nextUrl.searchParams.get('doll'));
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: '데이터베이스 연결 실패' }, 500);
  const now = Date.now();
  const [st, recent] = await Promise.all([
    getBigDollState(db, D, now),
    db
      .collection('gacha_logs')
      .find({ type: D.key as any })
      .sort({ createdAt: -1 })
      .limit(10)
      .project({ _id: 0, member: 1, createdAt: 1, 'meta.cents': 1, 'meta.won': 1 })
      .toArray()
      .catch(() => []),
  ]);
  return jsonNoStore({
    success: true,
    cost: COST,
    reward: REWARD_SOL,
    halfMs: D.halfMs,
    maxMs: MAX_MS,
    soldOut: Boolean(st.soldOut),
    wonBy: st.wonBy || null,
    wonAt: st.wonAt || null,
    recent: recent.map((r: any) => ({ member: r.member, at: r.createdAt, cents: r.meta?.cents ?? null, won: !!r.meta?.won })),
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const db = await getDatabase();
    if (!db) return jsonNoStore({ success: false, message: '데이터베이스 연결 실패' }, 500);
    const now = Date.now();
    await finishTimeout(now);
    const action = String(body?.action || '');
    const D = dollOf(body?.doll);
    const H = D.halfMs;

    if (action === 'admin_refill') {
      if (!isAdminAuthorized(request, body)) {
        return jsonNoStore({ success: false, message: '관리자만 리필할 수 있어요.' }, 401);
      }
      await db.collection('gacha_settings').updateOne(
        { _id: `bigdoll_state_${D.key}` as any },
        { $set: { soldOut: false, wonBy: null, wonAt: null, lastAutoResetAt: now } },
        { upsert: true }
      );
      await recordGachaLog(db, {
        type: 'admin_refill',
        member: 'ADMIN',
        message: `📦 운영자가 [${D.name}] 상품을 리필했습니다!`,
        meta: { doll: D.doll, key: D.key },
        createdAt: now,
      });
      return jsonNoStore({ success: true, soldOut: false, message: `${D.name} 리필 완료!` });
    }

    const auth = arcadeAuth(request, body);
    if (!auth.ok) return auth.res;
    const member = auth.member;

    if (action === 'start') {
      if (await arcadeSuspended(db, D.key as any)) return jsonNoStore({ success: false, suspended: true, message: `${D.name}은 지금 점검 중이에요.` }, 503);
      for (const r of rounds.values())
        if (r.member === member && r.doll.key === D.key && now - r.t0 < MAX_MS) return jsonNoStore({ success: true, resumed: true, roundId: r.id, t0: r.t0, now, halfMs: H, maxMs: MAX_MS });
      const st = await getBigDollState(db, D, now);
      if (st.soldOut) {
        return jsonNoStore({ success: false, soldOut: true, message: `📦 ${D.name}은(는) 품절입니다! 관리자 리필 또는 정기 리필(10:30/14:00/23:00)을 기다려주세요.` }, 409);
      }
      const t = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, tickets: { $gte: COST } },
        { $inc: { tickets: -COST, totalPlayed: 1 }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!t) return jsonNoStore({ success: false, message: `가챠권이 부족해요. (1판 ${COST}장)` }, 400);
      const id = `${D.key}_${now}_${randomBytes(3).toString('hex')}`;
      const t0 = Date.now();
      rounds.set(id, { id, member, t0, expiresAt: t0 + MAX_MS, doll: D });
      return jsonNoStore({ success: true, roundId: id, t0, now: Date.now(), halfMs: H, maxMs: MAX_MS, ticketsByMember: await getAllMemberTicketBalances(db) });
    }

    if (action === 'stop') {
      const r = rounds.get(String(body?.roundId || ''));
      if (!r || r.member !== member) return jsonNoStore({ success: false, message: '이미 끝났거나 없는 게임이에요.' }, 400);
      rounds.delete(r.id);
      const RD = r.doll || DOLLS.rangiku;
      const el = Date.now() - r.t0;
      let t = Number(body?.t);
      if (!Number.isFinite(t)) t = el - 120;
      t = Math.max(0, Math.min(el, Math.max(el - LATENCY_MS, t)));
      const late = t > MAX_MS;
      const cents = late ? -1 : centsAt(t, RD.halfMs);
      const won = cents >= WIN_LO && cents <= WIN_HI;
      let winRecord: GachaWinRecord | null = null;
      const shown = cents >= 0 ? (cents / 100).toFixed(2) : '시간 초과';
      if (won) {
        await db.collection('gacha_tickets').updateOne({ _id: member as any }, { $inc: { totalWins: 1 }, $set: { updatedAt: now } });
        winRecord = {
          id: `gwin_${now}_${randomBytes(3).toString('hex')}`,
          member,
          boxId: r.id,
          boxLabel: `🧸 ${RD.name} · ${shown}초 성공!`,
          colorTheme: 'gold',
          rewardType: 'SOL',
          rewardAmount: REWARD_SOL,
          unboxed: true,
          claimStatus: 'unclaimed',
          notified: false,
          createdAt: now,
        } as GachaWinRecord;
        await db.collection('gacha_wins').insertOne({ ...winRecord, _id: winRecord.id as any });
        await db.collection('gacha_settings').updateOne(
          { _id: `bigdoll_state_${RD.key}` as any },
          { $set: { soldOut: true, wonBy: member, wonAt: now } },
          { upsert: true }
        );
      }
      await recordGachaLog(db, {
        type: RD.key,
        member,
        message: won
          ? `🧸 [${RD.name}] ${member}님이 ${shown}초에 STOP! 문이 열렸습니다 (+${REWARD_SOL} SOL)`
          : `[${RD.name}] ${member}님 ${shown}초 — 아쉽게 실패`,
        meta: { roundId: r.id, t: Math.round(t), cents, won, rewardAmount: won ? REWARD_SOL : 0 },
        createdAt: now,
      });
      if (won) {
        const kst = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
        announce(
          `🧸 <b>[AIAL Winner] ${RD.name} 획득!</b>\n━━━━━━━━━━━━━━━━━━\n👤 <b>${member}</b>\n⏱️ <b>${shown}초</b>\n🎁 ${REWARD_SOL} SOL\n⏰ ${kst} (KST)\n━━━━━━━━━━━━━━━━━━`,
          `🧸 ${member}님이 ${RD.name}에서 ${shown}초에 멈춰 문을 열었어요! (+${REWARD_SOL} SOL)`
        ).catch(() => {});
      }
      return jsonNoStore({ success: true, won, soldOut: won, wonBy: won ? member : null, cents, t: Math.round(t), rewardAmount: won ? REWARD_SOL : 0, winRecord, ticketsByMember: await getAllMemberTicketBalances(db) });
    }
    return jsonNoStore({ success: false, message: '알 수 없는 요청입니다.' }, 400);
  } catch (e: any) {
    console.error('bigdoll', e);
    return jsonNoStore({ success: false, message: '처리 중 오류가 발생했어요.' }, 500);
  }
}
