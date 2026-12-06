import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';

/**
 * 🏀 로비 농구 슈팅 머신 (2026-12-06)
 *  - 가챠권 1장 = 30초 한 판 (하루 5판). 골 1개 2점, 마지막 10초는 3점.
 *  - 점수 보상: 30↑ 4장 · 20↑ 3장 · 10↑ 2장 · 6↑ 1장 (12-06 낮춤)
 *  - 물리는 브라우저(Unity)에서 돌고 결과를 보고한다 → 서버는 시간(30초 이상)·점수 상한(던진 수×3)만 확인.
 *  POST {action:'start'} → {id} · POST {action:'finish', id, score, made, shots}
 *  GET ?member= → 오늘 판 수
 */
export const dynamic = 'force-dynamic';
const DAILY = 5;
const GAME_MS = 30_000;
const TIERS: [number, number][] = [
  [30, 4],
  [20, 3],
  [10, 2],
  [6, 1],
];
const rewardOf = (s: number) => TIERS.find(([th]) => s >= th)?.[1] || 0;
type Run = { member: string; start: number };
const g = globalThis as unknown as { __aialHoops?: Map<string, Run> };
const runs = () => (g.__aialHoops ??= new Map());

export async function GET(request: NextRequest) {
  const member = request.nextUrl.searchParams.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, used: 0, limit: DAILY, tiers: TIERS });
  const db = await getDatabase();
  const d = (await db?.collection('gacha_daily_limits').findOne({ _id: `${member}__hoops_plays__${kstDate()}` as any })) as any;
  return jsonNoStore({ success: true, used: Math.max(0, Number(d?.count) || 0), limit: DAILY, tiers: TIERS });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const me = auth.member;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  for (const [k, r] of runs()) if (now - r.start > 10 * 60_000) runs().delete(k);

  if (body?.action === 'start') {
    const q = await tryConsumeDailyQuota(db, me, 'hoops_plays', 1, DAILY, now);
    if (!q.allowed) return jsonNoStore({ success: false, message: `오늘 농구(하루 ${DAILY}판)를 모두 했어요. 내일 다시 도전해 주세요!` }, 429);
    const t = await db.collection('gacha_tickets').findOneAndUpdate(
      { _id: me as any, tickets: { $gte: 1 } },
      { $inc: { tickets: -1, totalPlayed: 1 }, $set: { updatedAt: now } },
      { returnDocument: 'after' }
    );
    if (!t) {
      await releaseDailyQuota(db, me, 'hoops_plays', 1, now);
      return jsonNoStore({ success: false, message: `${me}님의 가챠권이 부족해요.` }, 400);
    }
    for (const [k, r] of runs()) if (r.member === me) runs().delete(k);
    const id = `hoops_${now}_${Math.random().toString(36).slice(2, 7)}`;
    runs().set(id, { member: me, start: now });
    return jsonNoStore({ success: true, id, used: q.usedAfter, limit: DAILY, ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (body?.action === 'finish') {
    const id = String(body.id || '');
    const r = runs().get(id);
    if (!r || r.member !== me) return jsonNoStore({ success: false, message: '끝났거나 없는 게임이에요.' }, 404);
    runs().delete(id);
    const shots = Math.max(0, Math.min(200, Math.floor(Number(body.shots) || 0)));
    const made = Math.max(0, Math.min(shots, Math.floor(Number(body.made) || 0)));
    let score = Math.max(0, Math.floor(Number(body.score) || 0));
    const okTime = now - r.start >= GAME_MS; // 카운트다운 포함 30초는 지나야 함
    if (score > made * 3 || !okTime) score = Math.min(score, made * 2, okTime ? score : 0);
    const reward = rewardOf(score);
    if (reward > 0) await grantGachaTickets(db, me, reward);
    await recordGachaLog(db, {
      type: 'hoops' as any,
      member: me,
      message: reward > 0 ? `🏀 [농구] ${me}님 ${score}점 (${made}/${shots}골) → 가챠권 +${reward}장` : `[농구] ${me}님 ${score}점 (${made}/${shots}골)`,
      meta: { id, score, made, shots, reward },
      createdAt: now,
    });
    return jsonNoStore({ success: true, score, reward, ticketsByMember: await getAllMemberTicketBalances(db) });
  }
  return jsonNoStore({ success: false }, 400);
}
