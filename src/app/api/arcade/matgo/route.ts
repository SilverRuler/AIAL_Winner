import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate, spendTickets } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';
import { aiTurn, canShake, goStop, newGame, passTurn, play, view, type Game } from '@/lib/matgoEngine';

/**
 * 🎴 맞고 1:1 (컴퓨터) (2026-12-08)
 *  - 가챠권 1장 = 한 판 (하루 5판). 패는 서버가 쥐고, 컴퓨터 차례도 서버에서 둔다.
 *  - 이기면 점수에 따라 가챠권: 7~9점 2장 · 10~14점 3장 · 15~29점 4장 · 30점↑ 5장 · 나가리 1장 돌려받기 · 지면 0
 *  - 패를 받은 뒤 판돈 정하기(bet): 다이(1장 잃음) · 그대로(1장) · 따블(1장 더 → 보상 2배, 나가리 2장 돌려받기)
 *    손패에 같은 달 3장이면 흔들기(이기면 점수 ×2). 컴퓨터도 3장이면 자동으로 흔든다.
 *  POST {action:'start'} → 진행 중인 판이 있으면 그 판을 이어서 · {action:'bet', choice:'die'|'base'|'double', shake?}
 *  POST {action:'play', card, pick?} · {action:'go'} · {action:'stop'}
 */
export const dynamic = 'force-dynamic';
const DAILY = 5;
const TIERS: [number, number][] = [
  [30, 5],
  [15, 4],
  [10, 3],
  [7, 2],
];
const rewardOf = (pts: number) => TIERS.find(([th]) => pts >= th)?.[1] || 0;
type Run = { id: string; member: string; start: number; g: Game; bet: number; betDone: boolean; died?: boolean; settled?: { reward: number } };
const G = globalThis as unknown as { __aialMatgo?: Map<string, Run> };
const runs = () => (G.__aialMatgo ??= new Map()); // member → run

const out = (r: Run) => ({ id: r.id, ...view(r.g), reward: r.settled?.reward ?? null, bet: r.bet, betDone: r.betDone, died: !!r.died, canShake: !r.betDone && canShake(r.g.hands[0]) });

async function settle(db: any, r: Run) {
  if (r.g.phase !== 'over' || r.settled) return;
  const res = r.g.result!;
  const reward = r.died ? 0 : res.winner === 0 ? rewardOf(res.points) * r.bet : res.winner === null ? r.bet : 0;
  r.settled = { reward };
  if (reward > 0) await grantGachaTickets(db, r.member, reward);
  const tag = res.mult.length ? ` (${res.mult.join('·')})` : '';
  await recordGachaLog(db, {
    type: 'matgo' as any,
    member: r.member,
    message: r.died
      ? `[맞고] ${r.member}님 패를 보고 다이`
      : res.winner === 0
        ? `🎴 [맞고] ${r.member}님 컴퓨터에게 ${res.points}점 승리${tag} → 가챠권 +${reward}장`
        : res.winner === null
        ? `[맞고] ${r.member}님 나가리 → 가챠권 1장 돌려받기`
        : `[맞고] ${r.member}님 컴퓨터에게 ${res.points}점 패배${tag}${r.bet > 1 ? ` (따블 ${r.bet}장)` : ''}`,
    meta: { id: r.id, winner: r.died ? 1 : res.winner, died: !!r.died, bet: r.bet, points: res.points, mult: res.mult, reward },
    createdAt: Date.now(),
  });
}

export async function GET(request: NextRequest) {
  const member = request.nextUrl.searchParams.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, used: 0, limit: DAILY, tiers: TIERS, active: false });
  const db = await getDatabase();
  const d = (await db?.collection('gacha_daily_limits').findOne({ _id: `${member}__matgo_plays__${kstDate()}` as any })) as any;
  const r = runs().get(member);
  return jsonNoStore({ success: true, used: Math.max(0, Number(d?.count) || 0), limit: DAILY, tiers: TIERS, active: !!(r && r.g.phase !== 'over') });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const me = auth.member;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  for (const [k, r] of runs()) if (now - r.start > 3 * 3600_000) runs().delete(k);
  const cur = runs().get(me);

  if (body?.action === 'start') {
    if (cur && cur.g.phase !== 'over') return jsonNoStore({ success: true, resumed: true, game: out(cur) });
    const q = await tryConsumeDailyQuota(db, me, 'matgo_plays', 1, DAILY, now);
    if (!q.allowed) return jsonNoStore({ success: false, message: `오늘 맞고(하루 ${DAILY}판)를 모두 했어요. 내일 다시 도전해 주세요!` }, 429);
    const t = await db.collection('gacha_tickets').findOneAndUpdate(
      { _id: me as any, tickets: { $gte: 1 } },
      { $inc: { tickets: -1, totalPlayed: 1 }, $set: { updatedAt: now } },
      { returnDocument: 'after' }
    );
    if (!t) {
      await releaseDailyQuota(db, me, 'matgo_plays', 1, now);
      return jsonNoStore({ success: false, message: `${me}님의 가챠권이 부족해요.` }, 400);
    }
    const r: Run = { id: `matgo_${now}_${Math.random().toString(36).slice(2, 7)}`, member: me, start: now, g: newGame(), bet: 1, betDone: false };
    runs().set(me, r);
    return jsonNoStore({ success: true, used: q.usedAfter, limit: DAILY, game: out(r), ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (!cur || cur.id !== String(body?.id || '')) return jsonNoStore({ success: false, message: '끝났거나 없는 판이에요.' }, 404);
  const g = cur.g;
  g.events = [];
  let err: string | null = null;
  if (body?.action === 'bet') {
    if (cur.betDone) return jsonNoStore({ success: false, message: '이미 판돈을 정했어요.', game: out(cur) }, 400);
    const choice = String(body.choice || '');
    if (choice === 'die') {
      cur.died = true;
      cur.betDone = true;
      g.phase = 'over';
      g.result = { winner: 1, points: 0, base: 0, mult: ['다이'], goBy: 0 };
      await releaseDailyQuota(db, me, 'matgo_plays', 1, now);
      await settle(db, cur);
      const qDoc = (await db.collection('gacha_daily_limits').findOne({ _id: `${me}__matgo_plays__${kstDate(now)}` as any })) as any;
      return jsonNoStore({ success: true, used: Math.max(0, Number(qDoc?.count) || 0), limit: DAILY, game: out(cur), ticketsByMember: await getAllMemberTicketBalances(db) });
    }
    if (choice === 'double') {
      if ((await spendTickets(db, me, 1)) === null) return jsonNoStore({ success: false, message: '따블할 가챠권이 부족해요.', game: out(cur) }, 400);
      cur.bet = 2;
    }
    if (body.shake && canShake(g.hands[0])) {
      g.shake[0] = true;
      g.events.push({ who: 0, kind: 'shake' });
    }
    if (canShake(g.hands[1])) {
      g.shake[1] = true;
      g.events.push({ who: 1, kind: 'shake' });
    }
    cur.betDone = true;
    return jsonNoStore({ success: true, game: out(cur), ...(choice === 'double' ? { ticketsByMember: await getAllMemberTicketBalances(db) } : {}) });
  }
  if (!cur.betDone) return jsonNoStore({ success: false, message: '먼저 판돈을 정해 주세요.', game: out(cur) }, 400);
  if (body?.action === 'play') err = play(g, 0, Math.floor(Number(body.card)), body.pick === undefined || body.pick === null ? undefined : Math.floor(Number(body.pick)), Boolean(body.bomb));
  else if (body?.action === 'pass') err = passTurn(g, 0);
  else if (body?.action === 'go' || body?.action === 'stop') err = goStop(g, 0, body.action === 'go');
  else return jsonNoStore({ success: false }, 400);
  if (err) return jsonNoStore({ success: false, message: err, game: out(cur) }, 400);
  // 컴퓨터 차례는 바로 이어서 (고/스톱 포함)
  for (let i = 0; i < 4 && g.phase !== 'over' && g.turn === 1; i++) aiTurn(g);
  await settle(db, cur);
  return jsonNoStore({ success: true, game: out(cur), ...(cur.settled ? { ticketsByMember: await getAllMemberTicketBalances(db) } : {}) });
}
