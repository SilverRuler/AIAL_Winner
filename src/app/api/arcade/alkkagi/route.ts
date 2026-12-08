import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';

/**
 * ⚫ 장기 알까기 1:1 컴퓨터 (2026-12-08)
 *  - 가챠권 1장 = 한 판 (하루 5판). 물리는 브라우저에서 돌고 결과를 보고한다.
 *  - 이기면 2장 (내 말 5개↑ 남기면 3장) · 비기면 1장 돌려받기 · 지면 0
 *  - 서버 확인: 샷 수 ≤ 20, 남은 말 ≤ 8, 이겼다면 최소 2번 이상 쳤고 샷당 1.5초 이상 걸렸는지
 *  POST {action:'start'} → {id} · POST {action:'finish', id, result, myLeft, oppLeft, shots}
 */
export const dynamic = 'force-dynamic';
const DAILY = 5;
const MAX_SHOTS = 20;
type Run = { member: string; start: number };
const g = globalThis as unknown as { __aialAlk?: Map<string, Run> };
const runs = () => (g.__aialAlk ??= new Map());

export async function GET(request: NextRequest) {
  const member = request.nextUrl.searchParams.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, used: 0, limit: DAILY });
  const db = await getDatabase();
  const d = (await db?.collection('gacha_daily_limits').findOne({ _id: `${member}__alkkagi_plays__${kstDate()}` as any })) as any;
  return jsonNoStore({ success: true, used: Math.max(0, Number(d?.count) || 0), limit: DAILY });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const me = auth.member;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  for (const [k, r] of runs()) if (now - r.start > 60 * 60_000) runs().delete(k);

  if (body?.action === 'start') {
    const q = await tryConsumeDailyQuota(db, me, 'alkkagi_plays', 1, DAILY, now);
    if (!q.allowed) return jsonNoStore({ success: false, message: `오늘 알까기(하루 ${DAILY}판)를 모두 했어요. 내일 다시 도전해 주세요!` }, 429);
    const t = await db.collection('gacha_tickets').findOneAndUpdate(
      { _id: me as any, tickets: { $gte: 1 } },
      { $inc: { tickets: -1, totalPlayed: 1 }, $set: { updatedAt: now } },
      { returnDocument: 'after' }
    );
    if (!t) {
      await releaseDailyQuota(db, me, 'alkkagi_plays', 1, now);
      return jsonNoStore({ success: false, message: `${me}님의 가챠권이 부족해요.` }, 400);
    }
    for (const [k, r] of runs()) if (r.member === me) runs().delete(k);
    const id = `alk_${now}_${Math.random().toString(36).slice(2, 7)}`;
    runs().set(id, { member: me, start: now });
    return jsonNoStore({ success: true, id, used: q.usedAfter, limit: DAILY, ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (body?.action === 'finish') {
    const id = String(body.id || '');
    const r = runs().get(id);
    if (!r || r.member !== me) return jsonNoStore({ success: false, message: '끝났거나 없는 판이에요.' }, 404);
    runs().delete(id);
    const shots = Math.max(0, Math.min(MAX_SHOTS, Math.floor(Number(body.shots) || 0)));
    const myLeft = Math.max(0, Math.min(8, Math.floor(Number(body.myLeft) || 0)));
    const oppLeft = Math.max(0, Math.min(8, Math.floor(Number(body.oppLeft) || 0)));
    let result = ['win', 'lose', 'draw'].includes(body.result) ? (body.result as 'win' | 'lose' | 'draw') : 'lose';
    const okTime = now - r.start >= shots * 1500;
    if (result === 'win' && (shots < 2 || !okTime || myLeft < 1)) result = 'lose';
    if (result === 'draw' && (shots < MAX_SHOTS || !okTime)) result = 'lose';
    const reward = result === 'win' ? (myLeft >= 5 ? 3 : 2) : result === 'draw' ? 1 : 0;
    if (reward > 0) await grantGachaTickets(db, me, reward);
    const label = result === 'win' ? '승리' : result === 'draw' ? '무승부' : '패배';
    await recordGachaLog(db, {
      type: 'alkkagi' as any,
      member: me,
      message: reward > 1 ? `⚫ [알까기] ${me}님 컴퓨터에게 ${label} (내 말 ${myLeft}개 남김) → 가챠권 +${reward}장` : `[알까기] ${me}님 ${label} (${myLeft}:${oppLeft})`,
      meta: { id, result, myLeft, oppLeft, shots, reward },
      createdAt: now,
    });
    return jsonNoStore({ success: true, result, reward, ticketsByMember: await getAllMemberTicketBalances(db) });
  }
  return jsonNoStore({ success: false }, 400);
}
