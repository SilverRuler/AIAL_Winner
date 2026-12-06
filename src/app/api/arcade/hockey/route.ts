/**
 * 🏒 로비 에어하키 1:1 (2026-12-05) — 프로세스 메모리 매치 허브 (pm2 단일 프로세스 기준)
 *  - GET ?member=X            → 나에게 온 신청(invites) + 내 진행 중 매치(mine)
 *  - GET ?ranking=1           → 최근 30일 전적 순위
 *  - POST {action:'challenge', to}   → 대전 신청 (30초 유효)
 *  - POST {action:'accept'|'decline'|'cancel'|'leave', id}
 *  - POST {action:'sync', id, p:{x,z}, puck?, goal?} → 내 말렛 위치 / (내가 퍽 담당일 때) 퍽 상태 / 실점 보고
 *     퍽은 "자기 진영에 있는 쪽"이 계산한다 (치는 순간 지연 없음). 점수는 실점한 쪽이 보고하고 서버가 센다.
 *  12-06: 💰 내기 — 신청할 때 가챠권 1~5장을 걸고, 수락하면 두 사람 모두 같은 장수를 낸다(판돈 DB 기록).
 *         이긴 사람이 판돈 전부(2×걸은 장수)를 가져간다. 서버가 재시작되어 경기가 사라지면 판돈은 자동 환불.
 *  12-06: 🤖 AI 대전 — 하루 5판 (시작할 때 1판 차감). 3선승으로 이기면 가챠권 3장.
 *         POST {action:'ai_start'} → {aiId}, POST {action:'ai_finish', aiId, score:[나, AI]}
 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, spendTickets } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, kstDateString, recordGachaLog, tryConsumeDailyQuota } from '@/lib/gachaServer';

export const dynamic = 'force-dynamic';

const TARGET = 3;
const INVITE_MS = 30_000;
const IDLE_FORFEIT_MS = 10_000;
const MAX_STAKE = 5;
const AI_DAILY = 5;
const AI_REWARD = 3;
const AI_MIN_MS = 12_000; // 3골이 이보다 빨리 날 수는 없음 (조작 방지)

type Pt = { x: number; z: number };
type Puck = { x: number; z: number; vx: number; vz: number; seq: number; from: 1 | 2; t: number };
interface Match {
  id: string;
  p1: string;
  p2: string;
  status: 'invite' | 'playing' | 'done';
  score: [number, number];
  conceded: [number, number];
  pad: [Pt | null, Pt | null];
  seen: [number, number];
  puck: Puck | null;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  winner?: string;
  reason?: string;
  saved?: boolean;
  stake: number;
  paid?: boolean;
}
const g = globalThis as unknown as { __aialHockey?: Map<string, Match>; __aialHockeyAi?: Map<string, { member: string; start: number }>; __aialHockeyPotCheck?: number };
const hub = () => (g.__aialHockey ??= new Map());
const aiHub = () => (g.__aialHockeyAi ??= new Map());

const num = (v: any, lim: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(-lim, Math.min(lim, Math.round(n * 1000) / 1000)) : 0;
};
const sideOf = (m: Match, member: string): 1 | 2 | 0 => (m.p1 === member ? 1 : m.p2 === member ? 2 : 0);
const pub = (m: Match) => ({ id: m.id, p1: m.p1, p2: m.p2, status: m.status, score: m.score, winner: m.winner || null, reason: m.reason || null, createdAt: m.createdAt, startedAt: m.startedAt || null, stake: m.stake || 0 });

async function finish(m: Match, winner: string, reason: string, now: number) {
  if (m.status === 'done') return;
  m.status = 'done';
  m.winner = winner;
  m.reason = reason;
  m.endedAt = now;
  if (m.saved) return;
  m.saved = true;
  try {
    const db = await getDatabase();
    if (!db) return;
    // 💰 판돈 지급 — held → paid 로 한 번만
    if (m.stake > 0) {
      const pot = await db.collection('hockey_pots').findOneAndUpdate({ _id: m.id as any, status: 'held' }, { $set: { status: 'paid', winner, paidAt: now } });
      if (pot) {
        await grantGachaTickets(db, winner, m.stake * 2);
        m.paid = true;
        const loser = winner === m.p1 ? m.p2 : m.p1;
        await recordGachaLog(db, {
          type: 'hockey' as any,
          member: winner,
          message: `🏒 [에어하키] ${winner}님이 ${loser}님을 ${Math.max(...m.score)}:${Math.min(...m.score)}로 이기고 판돈 가챠권 ${m.stake * 2}장 획득${reason === 'score' ? '' : reason === 'forfeit' ? ' (상대 기권)' : ' (상대 연결 끊김)'}`,
          meta: { id: m.id, p1: m.p1, p2: m.p2, stake: m.stake, score: m.score, reason },
          createdAt: now,
        });
      }
    }
    await db.collection('hockey_matches').insertOne({ id: m.id, p1: m.p1, p2: m.p2, score: m.score, winner, reason, stake: m.stake || 0, startedAt: m.startedAt || null, endedAt: now } as any);
  } catch (e) {
    console.error('hockey finish', e);
  }
}

/** 서버 재시작 등으로 메모리에서 사라진 경기의 판돈 환불 (1분에 한 번 확인) */
async function refundOrphans(now: number) {
  if (now - (g.__aialHockeyPotCheck || 0) < 60_000) return;
  g.__aialHockeyPotCheck = now;
  try {
    const db = await getDatabase();
    if (!db) return;
    const held = await db.collection('hockey_pots').find({ status: 'held', createdAt: { $lt: now - 60_000 } }).toArray();
    for (const p of held as any[]) {
      if (hub().get(String(p._id))?.status === 'playing') continue;
      const r = await db.collection('hockey_pots').findOneAndUpdate({ _id: p._id, status: 'held' }, { $set: { status: 'refunded', refundedAt: now } });
      if (!r) continue;
      await grantGachaTickets(db, p.p1, p.stake);
      await grantGachaTickets(db, p.p2, p.stake);
      await recordGachaLog(db, { type: 'hockey' as any, member: p.p1, message: `🏒 [에어하키] ${p.p1} vs ${p.p2} 경기가 중단되어 판돈 ${p.stake}장씩 환불`, meta: { id: p._id, refund: true }, createdAt: now });
    }
  } catch (e) {
    console.error('hockey refund', e);
  }
}

/** 오래된 매치 정리 + 접속 끊김 기권 */
async function sweep(now: number) {
  refundOrphans(now).catch(() => {});
  for (const [k, a] of aiHub()) if (now - a.start > 30 * 60_000) aiHub().delete(k);
  for (const [id, m] of hub()) {
    if (m.status === 'invite' && now - m.createdAt > INVITE_MS) hub().delete(id);
    else if (m.status === 'playing') {
      for (const s of [1, 2] as const) {
        if (now - m.seen[s - 1] > IDLE_FORFEIT_MS) {
          await finish(m, s === 1 ? m.p2 : m.p1, 'leave', now);
          break;
        }
      }
    } else if (m.status === 'done' && now - (m.endedAt || 0) > 60_000) hub().delete(id);
  }
}
const activeOf = (member: string) => [...hub().values()].find((m) => (m.p1 === member || m.p2 === member) && m.status === 'playing');

export async function GET(request: NextRequest) {
  const sp = new URL(request.url).searchParams;
  const now = Date.now();
  await sweep(now);
  if (sp.get('ranking')) {
    const db = await getDatabase();
    if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
    const rows = await db.collection('hockey_matches').find({ endedAt: { $gte: now - 30 * 86_400_000 } }, { projection: { _id: 0 } }).sort({ endedAt: -1 }).limit(500).toArray();
    const by = new Map<string, { member: string; w: number; l: number }>();
    for (const r of rows as any[])
      for (const p of [r.p1, r.p2]) {
        const e = by.get(p) || { member: p, w: 0, l: 0 };
        if (r.winner === p) e.w++;
        else e.l++;
        by.set(p, e);
      }
    const ranking = [...by.values()].sort((a, b) => b.w - a.w || a.l - b.l).slice(0, 10);
    return jsonNoStore({ success: true, ranking, recent: (rows as any[]).slice(0, 8) });
  }
  const member = sp.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, invites: [], mine: null, ai: { used: 0, limit: AI_DAILY, reward: AI_REWARD } });
  let aiUsed = 0;
  if (sp.get('ai')) {
    const db = await getDatabase();
    const d = (await db?.collection('gacha_daily_limits').findOne({ _id: `${member}__hockey_ai__${kstDateString(now)}` as any })) as any;
    aiUsed = Math.max(0, Number(d?.count) || 0);
  }
  const all = [...hub().values()];
  const invites = all.filter((m) => m.p2 === member && m.status === 'invite').map(pub);
  const mine = all.filter((m) => (m.p1 === member || m.p2 === member) && (m.status !== 'invite' || m.p1 === member)).sort((a, b) => b.createdAt - a.createdAt)[0];
  return jsonNoStore({ success: true, invites, mine: mine ? pub(mine) : null, ai: { used: aiUsed, limit: AI_DAILY, reward: AI_REWARD }, now });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const me = auth.member;
  const now = Date.now();
  const action = String(body?.action || '');
  if (action !== 'sync') await sweep(now);

  if (action === 'ai_start') {
    const db = await getDatabase();
    if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
    if (activeOf(me)) return jsonNoStore({ success: false, message: '이미 경기 중이에요.' }, 409);
    const q = await tryConsumeDailyQuota(db, me, 'hockey_ai', 1, AI_DAILY, now);
    if (!q.allowed) return jsonNoStore({ success: false, message: `오늘 AI 대전(하루 ${AI_DAILY}판)을 모두 했어요. 내일 다시 도전해 주세요!` }, 429);
    // 12-07: AI 대전은 DB 에도 기록한다 — 서버가 재시작돼도 경기 중 이긴 보상이 사라지지 않게 (메모리만 쓰던 시절 재쫄님 3:2 승리 보상 누락)
    const aiId = `hkai_${now}_${Math.random().toString(36).slice(2, 7)}`;
    await db.collection('hockey_ai_games').updateMany({ member: me, status: 'open' }, { $set: { status: 'abandoned', endedAt: now } });
    await db.collection('hockey_ai_games').insertOne({ _id: aiId as any, member: me, start: now, status: 'open' } as any);
    return jsonNoStore({ success: true, aiId, ai: { used: q.usedAfter, limit: AI_DAILY, reward: AI_REWARD } });
  }
  if (action === 'ai_finish') {
    const id = String(body.aiId || '');
    const db = await getDatabase();
    if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
    const sc = Array.isArray(body.score) ? body.score.map((v: any) => Math.floor(Number(v)) || 0) : [0, 0];
    // open → done 으로 한 번만 (중복 지급 방지)
    const a = (await db.collection('hockey_ai_games').findOneAndUpdate({ _id: id as any, member: me, status: 'open' }, { $set: { status: 'done', endedAt: now, score: sc } })) as any;
    if (!a) return jsonNoStore({ success: false, message: '끝났거나 없는 AI 대전이에요.' }, 404);
    const won = sc[0] >= TARGET && sc[1] < TARGET && now - a.start >= AI_MIN_MS;
    if (won) await grantGachaTickets(db, me, AI_REWARD);
    await recordGachaLog(db, {
      type: 'hockey' as any,
      member: me,
      message: won ? `🏒 [에어하키] ${me}님이 AI를 ${sc[0]}:${sc[1]}로 이기고 가챠권 +${AI_REWARD}장` : `[에어하키] ${me}님 AI에게 ${sc[0]}:${sc[1]} 패배`,
      meta: { aiId: id, score: sc, won },
      createdAt: now,
    });
    return jsonNoStore({ success: true, won, reward: won ? AI_REWARD : 0, ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (action === 'challenge') {
    const to = String(body.to || '');
    const stake = Math.floor(Number(body.stake));
    if (!(stake >= 1 && stake <= MAX_STAKE)) return jsonNoStore({ success: false, message: `가챠권은 1~${MAX_STAKE}장까지 걸 수 있어요.` }, 400);
    if (!isMemberName(to) || to === me) return jsonNoStore({ success: false, message: '대전할 상대를 골라주세요.' }, 400);
    if (activeOf(me)) return jsonNoStore({ success: false, message: '이미 경기 중이에요.' }, 409);
    if (activeOf(to)) return jsonNoStore({ success: false, message: `${to}님은 지금 다른 경기 중이에요.` }, 409);
    {
      const db = await getDatabase();
      const bal = Number(((await db?.collection('gacha_tickets').findOne({ _id: me as any })) as any)?.tickets) || 0;
      if (bal < stake) return jsonNoStore({ success: false, message: `가챠권이 부족해요. (보유 ${bal}장)` }, 400);
    }
    for (const [id, m] of hub()) if (m.p1 === me && m.status === 'invite') hub().delete(id);
    const m: Match = { stake, id: `hk_${now}_${Math.random().toString(36).slice(2, 6)}`, p1: me, p2: to, status: 'invite', score: [0, 0], conceded: [0, 0], pad: [null, null], seen: [now, now], puck: null, createdAt: now };
    hub().set(m.id, m);
    return jsonNoStore({ success: true, match: pub(m) });
  }

  const m = hub().get(String(body.id || ''));
  if (!m) return jsonNoStore({ success: false, message: '끝났거나 없는 경기예요.' }, 404);
  const side = sideOf(m, me);
  if (!side) return jsonNoStore({ success: false, message: '내 경기가 아니에요.' }, 403);

  if (action === 'accept') {
    if (side !== 2 || m.status !== 'invite') return jsonNoStore({ success: false, message: '수락할 수 없는 신청이에요.' }, 409);
    if (now - m.createdAt > INVITE_MS) return jsonNoStore({ success: false, message: '신청이 만료됐어요.' }, 410);
    if (activeOf(me) || activeOf(m.p1)) return jsonNoStore({ success: false, message: '누군가 이미 경기 중이에요.' }, 409);
    // 💰 두 사람 모두 같은 장수를 낸다 (한쪽이 모자라면 되돌림)
    if (m.stake > 0) {
      const db = await getDatabase();
      if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
      m.status = 'playing'; // 동시 수락 방지용으로 먼저 잠금
      const a = await spendTickets(db, me, m.stake);
      if (a === null) {
        m.status = 'invite';
        return jsonNoStore({ success: false, message: `가챠권이 부족해요. (판돈 ${m.stake}장 필요)` }, 400);
      }
      const b = await spendTickets(db, m.p1, m.stake);
      if (b === null) {
        await grantGachaTickets(db, me, m.stake);
        hub().delete(m.id);
        return jsonNoStore({ success: false, message: `${m.p1}님의 가챠권이 부족해서 대결이 취소됐어요.` }, 409);
      }
      await db.collection('hockey_pots').insertOne({ _id: m.id as any, p1: m.p1, p2: m.p2, stake: m.stake, status: 'held', createdAt: now } as any);
      await recordGachaLog(db, { type: 'hockey' as any, member: me, message: `🏒 [에어하키] ${m.p1} vs ${me} 대결 시작 — 각자 가챠권 ${m.stake}장 걸기`, meta: { id: m.id, stake: m.stake }, createdAt: now });
    }
    m.status = 'playing';
    m.startedAt = now;
    m.seen = [now, now];
    return jsonNoStore({ success: true, match: pub(m) });
  }
  if (action === 'decline' || action === 'cancel') {
    if (m.status === 'invite') hub().delete(m.id);
    return jsonNoStore({ success: true });
  }
  if (action === 'leave') {
    if (m.status === 'playing') await finish(m, side === 1 ? m.p2 : m.p1, 'forfeit', now);
    else if (m.status === 'invite') hub().delete(m.id);
    return jsonNoStore({ success: true, match: pub(m) });
  }
  if (action === 'sync') {
    if (m.status === 'playing') {
      const i = side - 1;
      m.seen[i] = now;
      if (body.p) m.pad[i] = { x: num(body.p.x, 1), z: num(body.p.z, 1.2) };
      const pk = body.puck;
      if (pk && Number.isFinite(Number(pk.seq)) && (!m.puck || Number(pk.seq) > m.puck.seq))
        m.puck = { x: num(pk.x, 1), z: num(pk.z, 1.2), vx: num(pk.vx, 8), vz: num(pk.vz, 8), seq: Math.floor(Number(pk.seq)), from: side, t: now };
      // 실점 보고 (n = 내가 지금까지 먹은 골 수) — 한 골에 한 번만
      const gn = Math.floor(Number(body.goal));
      if (Number.isFinite(gn) && gn === m.conceded[i] + 1) {
        m.conceded[i] = gn;
        m.score[side === 1 ? 1 : 0]++;
        m.puck = null;
        const sc = m.score[side === 1 ? 1 : 0];
        if (sc >= TARGET) await finish(m, side === 1 ? m.p2 : m.p1, 'score', now);
      }
      const o = side === 1 ? 1 : 0;
      if (now - m.seen[o] > IDLE_FORFEIT_MS) await finish(m, me, 'leave', now);
    }
    const other = side === 1 ? 1 : 0;
    return jsonNoStore({
      success: true,
      status: m.status,
      score: m.score,
      winner: m.winner || null,
      reason: m.reason || null,
      opp: m.pad[other],
      puck: m.puck && m.puck.from !== side ? { ...m.puck, age: now - m.puck.t } : null,
      now,
    });
  }
  return jsonNoStore({ success: false }, 400);
}
