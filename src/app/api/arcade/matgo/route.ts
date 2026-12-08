import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';
import { aiTurn, goStop, newGame, play, view, type Game } from '@/lib/matgoEngine';

/**
 * 🎴 맞고 1:1 (컴퓨터) (2026-12-08)
 *  - 가챠권 1장 = 한 판 (하루 5판). 패는 서버가 쥐고, 컴퓨터 차례도 서버에서 둔다.
 *  - 이기면 점수에 따라 가챠권: 7~9점 2장 · 10~14점 3장 · 15~29점 4장 · 30점↑ 5장 · 나가리 1장 돌려받기 · 지면 0
 *  POST {action:'start'} → 진행 중인 판이 있으면 그 판을 이어서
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
type Run = { id: string; member: string; start: number; g: Game; settled?: { reward: number } };
const G = globalThis as unknown as { __aialMatgo?: Map<string, Run> };
const runs = () => (G.__aialMatgo ??= new Map()); // member → run

const out = (r: Run) => ({ id: r.id, ...view(r.g), reward: r.settled?.reward ?? null });

async function settle(db: any, r: Run) {
  if (r.g.phase !== 'over' || r.settled) return;
  const res = r.g.result!;
  const reward = res.winner === 0 ? rewardOf(res.points) : res.winner === null ? 1 : 0;
  r.settled = { reward };
  if (reward > 0) await grantGachaTickets(db, r.member, reward);
  const tag = res.mult.length ? ` (${res.mult.join('·')})` : '';
  await recordGachaLog(db, {
    type: 'matgo' as any,
    member: r.member,
    message:
      res.winner === 0
        ? `🎴 [맞고] ${r.member}님 컴퓨터에게 ${res.points}점 승리${tag} → 가챠권 +${reward}장`
        : res.winner === null
        ? `[맞고] ${r.member}님 나가리 → 가챠권 1장 돌려받기`
        : `[맞고] ${r.member}님 컴퓨터에게 ${res.points}점 패배${tag}`,
    meta: { id: r.id, winner: res.winner, points: res.points, mult: res.mult, reward },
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
    const r: Run = { id: `matgo_${now}_${Math.random().toString(36).slice(2, 7)}`, member: me, start: now, g: newGame() };
    runs().set(me, r);
    return jsonNoStore({ success: true, used: q.usedAfter, limit: DAILY, game: out(r), ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (!cur || cur.id !== String(body?.id || '')) return jsonNoStore({ success: false, message: '끝났거나 없는 판이에요.' }, 404);
  const g = cur.g;
  g.events = [];
  let err: string | null = null;
  if (body?.action === 'play') err = play(g, 0, Math.floor(Number(body.card)), body.pick === undefined || body.pick === null ? undefined : Math.floor(Number(body.pick)));
  else if (body?.action === 'go' || body?.action === 'stop') err = goStop(g, 0, body.action === 'go');
  else return jsonNoStore({ success: false }, 400);
  if (err) return jsonNoStore({ success: false, message: err, game: out(cur) }, 400);
  // 컴퓨터 차례는 바로 이어서 (고/스톱 포함)
  for (let i = 0; i < 4 && g.phase !== 'over' && g.turn === 1; i++) aiTurn(g);
  await settle(db, cur);
  return jsonNoStore({ success: true, game: out(cur), ...(cur.settled ? { ticketsByMember: await getAllMemberTicketBalances(db) } : {}) });
}
