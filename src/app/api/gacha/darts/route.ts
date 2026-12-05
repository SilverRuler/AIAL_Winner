import { NextRequest } from 'next/server';
import { randomBytes, randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore } from '@/lib/arcade';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import {
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getTelegramConfig,
  grantGachaTickets,
  kstDateString,
  recordGachaLog,
  releaseDailyQuota,
  tryConsumeDailyQuota,
} from '@/lib/gachaServer';

/**
 * 🎯 다트 카운트업 (2026-12-06)
 *  - 가챠권 1장 = 다트 3발. 하루 5판.
 *  - 화면은 흔들리는 조준점의 "던진 순간 위치"(보드 반지름 = 1)만 보낸다.
 *    서버가 손떨림(가우스 분산 σ=0.11)을 더해 실제 꽂힌 자리·점수를 정한다 → 조준값을 조작해도 기댓값이 1장을 넘지 못한다.
 *    (완벽 조준 T20 기준 기댓값 ≈ 0.7장, 사람 손 기준 0.3~0.5장)
 *  - 3발 합계로 보상: 150↑ 15장 · 120↑ 5장 · 100↑ 3장 · 85↑ 2장 · 70↑ 1장
 */
const DARTS_DAILY_LIMIT = 5;
const SCATTER = 0.11;
const SEG = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const R_MM = 170;
export const dynamic = 'force-dynamic';
const TIERS: [number, number][] = [
  [150, 15],
  [120, 5],
  [100, 3],
  [85, 2],
  [70, 1],
];

type Hit = { x: number; y: number; ax: number; ay: number; score: number; label: string };
type Round = { id: string; member: string; throws: Hit[]; createdAt: number; expiresAt: number };
const g = globalThis as unknown as { __aialDarts?: Map<string, Round> };
const rounds: Map<string, Round> = g.__aialDarts || (g.__aialDarts = new Map());
function sweep(now: number) {
  for (const [k, r] of rounds) if (r.expiresAt < now) rounds.delete(k);
}

function gauss(): number {
  // crypto 기반 Box-Muller
  const u = (randomInt(1, 1 << 30) / (1 << 30));
  const v = (randomInt(0, 1 << 30) / (1 << 30));
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function scoreAt(x: number, y: number): { score: number; label: string } {
  const r = Math.hypot(x, y) * R_MM;
  if (r <= 6.35) return { score: 50, label: 'BULL' };
  if (r <= 15.9) return { score: 25, label: '25' };
  if (r > 170) return { score: 0, label: 'MISS' };
  const deg = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360; // 0 = 위, 시계방향
  const s = SEG[Math.floor(((deg + 9) % 360) / 18)];
  if (r >= 99 && r <= 107) return { score: 3 * s, label: `T${s}` };
  if (r >= 162) return { score: 2 * s, label: `D${s}` };
  return { score: s, label: String(s) };
}
const rewardOf = (total: number) => TIERS.find(([th]) => total >= th)?.[1] || 0;
const r4 = (v: number) => Math.round(v * 10000) / 10000;

export async function GET(request: NextRequest) {
  const member = request.nextUrl.searchParams.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, used: 0, limit: DARTS_DAILY_LIMIT, tiers: TIERS });
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: '데이터베이스 연결 실패' }, 500);
  const doc = (await db.collection('gacha_daily_limits').findOne({ _id: `${member}__darts_plays__${kstDateString(Date.now())}` as any })) as any;
  return jsonNoStore({ success: true, used: Math.max(0, Number(doc?.count) || 0), limit: DARTS_DAILY_LIMIT, tiers: TIERS });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const auth = arcadeAuth(request, body);
    if (!auth.ok) return auth.res;
    const member = auth.member;
    const db = await getDatabase();
    if (!db) return jsonNoStore({ success: false, message: '데이터베이스 연결 실패' }, 500);
    const now = Date.now();
    sweep(now);
    const action = String(body?.action || '');

    if (action === 'start') {
      const ops = await getGachaMachineOps(db);
      if (ops.suspended) return jsonNoStore({ success: false, suspended: true, message: '현재 가챠 전체가 운영 중단(점검중) 상태입니다.' }, 503);
      if ((ops.suspendedMinigames || []).includes('darts' as any)) return jsonNoStore({ success: false, suspended: true, message: '다트는 현재 운영 중단(점검중) 상태입니다.' }, 503);
      for (const r of rounds.values()) if (r.member === member && r.throws.length < 3) return jsonNoStore({ success: true, resumed: true, roundId: r.id, throws: r.throws.map(pub) });
      const quota = await tryConsumeDailyQuota(db, member, 'darts_plays', 1, DARTS_DAILY_LIMIT, now);
      if (!quota.allowed) return jsonNoStore({ success: false, message: `오늘 다트(하루 ${DARTS_DAILY_LIMIT}판)를 모두 했어요. 내일 다시 도전해 주세요!` }, 429);
      const t = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, tickets: { $gte: 1 } },
        { $inc: { tickets: -1, totalPlayed: 1 }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!t) {
        await releaseDailyQuota(db, member, 'darts_plays', 1, now);
        return jsonNoStore({ success: false, message: `${member}님의 가챠권이 부족해요.` }, 400);
      }
      const id = `dart_${now}_${randomBytes(3).toString('hex')}`;
      rounds.set(id, { id, member, throws: [], createdAt: now, expiresAt: now + 30 * 60 * 1000 });
      return jsonNoStore({ success: true, roundId: id, throws: [], dailyQuota: { used: quota.usedAfter, limit: DARTS_DAILY_LIMIT }, ticketsByMember: await getAllMemberTicketBalances(db) });
    }

    if (action === 'throw') {
      const r = rounds.get(String(body?.roundId || ''));
      if (!r || r.member !== member) return jsonNoStore({ success: false, message: '게임이 만료됐어요. 다시 시작해 주세요.' }, 400);
      if (r.throws.length >= 3) return jsonNoStore({ success: false, message: '이미 3발을 모두 던졌어요.' }, 400);
      let ax = Number(body?.x), ay = Number(body?.y);
      if (!Number.isFinite(ax) || !Number.isFinite(ay)) return jsonNoStore({ success: false, message: '잘못된 조준값' }, 400);
      const d = Math.hypot(ax, ay);
      if (d > 1.15) { ax = (ax / d) * 1.15; ay = (ay / d) * 1.15; }
      const x = ax + gauss() * SCATTER, y = ay + gauss() * SCATTER;
      const s = scoreAt(x, y);
      const hit: Hit = { x: r4(x), y: r4(y), ax: r4(ax), ay: r4(ay), ...s };
      r.throws.push(hit);
      r.expiresAt = now + 30 * 60 * 1000;
      const total = r.throws.reduce((a, b) => a + b.score, 0);
      if (r.throws.length < 3) return jsonNoStore({ success: true, hit: pub(hit), n: r.throws.length, total, done: false });

      rounds.delete(r.id);
      const reward = rewardOf(total);
      if (reward > 0) await grantGachaTickets(db, member, reward);
      const labels = r.throws.map((h) => h.label).join(' · ');
      await recordGachaLog(db, {
        type: 'darts' as any,
        member,
        message: reward > 0 ? `🎯 [다트] ${member}님 ${total}점 (${labels}) → 가챠권 +${reward}장` : `[다트] ${member}님 ${total}점 (${labels})`,
        meta: { roundId: r.id, throws: r.throws, total, reward },
        createdAt: now,
      });
      saveGameReplay(db, {
        id: newPlayId(now),
        game: 'darts',
        won: reward > 0,
        member,
        boxLabel: reward > 0 ? `다트 ${total}점 · 가챠권 +${reward}장` : `다트 ${total}점`,
        data: { throws: r.throws.map(pub), total, reward },
        now,
      }).catch((e) => console.warn('darts replay', e?.message));
      if (reward >= 3) {
        try {
          const { token, chatId } = getTelegramConfig();
          if (token && chatId) {
            const kst = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
            await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                parse_mode: 'HTML',
                text: `🎯 <b>[AIAL Winner] 다트 고득점!</b>\n━━━━━━━━━━━━━━━━━━\n👤 <b>${member}</b>\n🎯 ${labels} = <b>${total}점</b>\n🎁 가챠권 +${reward}장\n⏰ ${kst} (KST)\n━━━━━━━━━━━━━━━━━━`,
              }),
              signal: AbortSignal.timeout(5000),
            });
          }
        } catch (e) {
          console.error('darts telegram', e);
        }
      }
      return jsonNoStore({ success: true, hit: pub(hit), n: 3, total, done: true, reward, ticketsByMember: await getAllMemberTicketBalances(db) });
    }
    return jsonNoStore({ success: false, message: '알 수 없는 요청입니다.' }, 400);
  } catch (e: any) {
    console.error('darts', e);
    return jsonNoStore({ success: false, message: '다트 처리 중 오류가 발생했어요.' }, 500);
  }
}
function pub(h: Hit) {
  return { x: h.x, y: h.y, ax: h.ax, ay: h.ay, score: h.score, label: h.label };
}
