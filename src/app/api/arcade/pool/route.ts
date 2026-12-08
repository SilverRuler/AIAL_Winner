import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';

/**
 * 🎱 로비 당구(포켓볼) 챌린지 (2026-12-08)
 *  - 가챠권 1장 = 한 판 (하루 5판). 공 15개, 큐 10번 안에 넣은 공 수로 보상.
 *  - 보상: 9↑ 4장 · 7↑ 3장 · 5↑ 2장 · 3↑ 1장
 *  - 물리는 브라우저(Unity)에서 돌고 결과를 보고한다 → 서버는 샷 수(≤10)·공 수(≤15)·최소 시간(샷당 1.2초)만 확인.
 *  POST {action:'start'} → {id} · POST {action:'finish', id, pocketed, shots, scratches}
 *  GET ?member= → 오늘 판 수
 */
export const dynamic = 'force-dynamic';
const DAILY = 5;
const SHOTS = 10;
const TIERS: [number, number][] = [
  [9, 4],
  [7, 3],
  [5, 2],
  [3, 1],
];
const rewardOf = (n: number) => TIERS.find(([th]) => n >= th)?.[1] || 0;
type Run = { member: string; start: number };
const g = globalThis as unknown as { __aialPool?: Map<string, Run> };
const runs = () => (g.__aialPool ??= new Map());

export async function GET(request: NextRequest) {
  const member = request.nextUrl.searchParams.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, used: 0, limit: DAILY, tiers: TIERS, shots: SHOTS });
  const db = await getDatabase();
  const d = (await db?.collection('gacha_daily_limits').findOne({ _id: `${member}__pool_plays__${kstDate()}` as any })) as any;
  return jsonNoStore({ success: true, used: Math.max(0, Number(d?.count) || 0), limit: DAILY, tiers: TIERS, shots: SHOTS });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const me = auth.member;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  for (const [k, r] of runs()) if (now - r.start > 30 * 60_000) runs().delete(k);

  if (body?.action === 'start') {
    const q = await tryConsumeDailyQuota(db, me, 'pool_plays', 1, DAILY, now);
    if (!q.allowed) return jsonNoStore({ success: false, message: `오늘 당구(하루 ${DAILY}판)를 모두 했어요. 내일 다시 도전해 주세요!` }, 429);
    const t = await db.collection('gacha_tickets').findOneAndUpdate(
      { _id: me as any, tickets: { $gte: 1 } },
      { $inc: { tickets: -1, totalPlayed: 1 }, $set: { updatedAt: now } },
      { returnDocument: 'after' }
    );
    if (!t) {
      await releaseDailyQuota(db, me, 'pool_plays', 1, now);
      return jsonNoStore({ success: false, message: `${me}님의 가챠권이 부족해요.` }, 400);
    }
    for (const [k, r] of runs()) if (r.member === me) runs().delete(k);
    const id = `pool_${now}_${Math.random().toString(36).slice(2, 7)}`;
    runs().set(id, { member: me, start: now });
    return jsonNoStore({ success: true, id, used: q.usedAfter, limit: DAILY, shots: SHOTS, ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (body?.action === 'finish') {
    const id = String(body.id || '');
    const r = runs().get(id);
    if (!r || r.member !== me) return jsonNoStore({ success: false, message: '끝났거나 없는 게임이에요.' }, 404);
    runs().delete(id);
    const shots = Math.max(0, Math.min(SHOTS, Math.floor(Number(body.shots) || 0)));
    const scratches = Math.max(0, Math.min(shots, Math.floor(Number(body.scratches) || 0)));
    let pocketed = Math.max(0, Math.min(15, Math.floor(Number(body.pocketed) || 0)));
    const okTime = now - r.start >= shots * 1200; // 공이 멈출 때까지 기다려야 다음 샷 → 샷당 최소 1.2초
    if (!okTime || shots === 0) pocketed = 0;
    const reward = rewardOf(pocketed);
    if (reward > 0) await grantGachaTickets(db, me, reward);
    await recordGachaLog(db, {
      type: 'pool' as any,
      member: me,
      message: reward > 0 ? `🎱 [당구] ${me}님 ${pocketed}개 포켓 (큐 ${shots}번) → 가챠권 +${reward}장` : `[당구] ${me}님 ${pocketed}개 포켓 (큐 ${shots}번)`,
      meta: { id, pocketed, shots, scratches, reward },
      createdAt: now,
    });
    return jsonNoStore({ success: true, pocketed, reward, ticketsByMember: await getAllMemberTicketBalances(db) });
  }
  return jsonNoStore({ success: false }, 400);
}
