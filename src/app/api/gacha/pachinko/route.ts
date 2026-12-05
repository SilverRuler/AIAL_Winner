import { NextRequest, NextResponse } from 'next/server';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import { getDatabase } from '@/lib/mongodb';
import {
  claimOrRefreshPachinkoLock,
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getPachinkoLock,
  getTelegramConfig,
  kstDateString,
  recordGachaLog,
  releaseDailyQuota,
  releasePachinkoLock,
  tryConsumeDailyQuota,
} from '@/lib/gachaServer';

// 파친코 — 실제 기종(디지파치) 구조를 따름:
//  1) 가챠권 1장으로 쇠구슬 N개를 구입(buy)
//  2) 구슬을 발사하면(launch) 발사 즉시 서버에 영구 반영 — 재접속/재배포에도 보유량이 유지됨
//  3) 구슬이 핀 사이로 떨어지다 스타트 챠카(중앙 입상구)에 들어가면 디지털 릴이 회전(spin)
//  4) 릴 3자리가 전부 일치하면 대당첨(확변/페버) → 보너스 쇠구슬 지급 (2026-12-01: SOL 보상 완전 폐지)
// 쇠구슬 보유량(pachinkoBalls)과 가챠권 소모·당첨 판정은 전부 MongoDB(gacha_tickets)에
// 영구 저장되는 값을 기준으로 서버가 권위를 가진다 (인메모리 세션에 의존하지 않음).
// launch가 보유량을 pachinkoBalls → pachinkoPendingLaunches로 옮겨두므로,
// spin은 "실제로 발사된 구슬 수"만큼만 처리할 수 있어 챠카 진입 위조로 무한 스핀하는 것을 차단한다.
const BALLS_PER_TICKET = 10; // 구입: 가챠권 1장 → 쇠구슬 10개
const BALLS_PER_TICKET_EXCHANGE = 50; // 역교환: 쇠구슬 50개 → 가챠권 1장 (구입보다 불리한 환율로 왕복 악용 방지)
// 2026-12-01: 멤버당 하루(KST) 구매 가능한 쇠구슬 수를 30개로 제한한다(대당첨 보너스 구슬은 한도 밖).
const PACHINKO_DAILY_BALL_LIMIT = 30;
// 2026-12-01: 구매 한도와는 별개로, 하루에 실제로 "쏠 수 있는" 쇠구슬 횟수 자체도 제한한다
// (대당첨 보너스로 얻은 구슬이든 구매한 구슬이든 보유 경로와 무관하게 적용). 20회로 축소.
export const PACHINKO_DAILY_LAUNCH_LIMIT = 20;

const REEL_SYMBOLS = [
  { key: '7', label: '7' },
  { key: '3', label: '3' },
  { key: '5', label: '5' },
  { key: '1', label: '1' },
  { key: '2', label: '2' },
  { key: '6', label: '6' },
] as const;

// 2026-12-01(2차): 심볼별 확률을 재조정. "1"의 비중을 크게 늘리고 나머지는 그대로 작게 유지.
// "가장 희귀한 심볼부터 순서대로 독립 판정 → 처음 적중한 심볼로 확정"하는 방식 유지
// (6개 심볼 합이 100%를 넘을 수 있어 단일 가중 추첨 대신 이 방식을 씀).
// 목표 비율: 777=1.1% · 666=3.3% · 555=5.5% · 333=8.8% · 222=12.2% · 111=나머지(100%에서 위를 뺀 값)
// 대당첨 시 보너스 쇠구슬은 심볼을 3번 반복한 숫자만큼 지급
// (예: 777 적중 → 보너스 구슬 777개, 333 적중 → 333개). SOL 보상은 2026-12-01부로 완전히 없앴다.
const JACKPOT_SYMBOL_RATES: Record<string, number> = {
  '7': 0.011,
  '6': 0.033,
  '5': 0.055,
  '3': 0.088,
  '2': 0.122,
  '1': 0.691,
};

// rollJackpotSymbol은 "가장 희귀한 심볼부터" 순서대로 판정해야 조건부 확률 왜곡이 최소화되므로,
// REEL_SYMBOLS 선언 순서에 의존하지 않고 매번 확률 오름차순으로 정렬해 판정한다.
const JACKPOT_CHECK_ORDER = [...REEL_SYMBOLS].sort(
  (a, b) => (JACKPOT_SYMBOL_RATES[a.key] ?? 0) - (JACKPOT_SYMBOL_RATES[b.key] ?? 0)
);

function rollJackpotSymbol() {
  for (const sym of JACKPOT_CHECK_ORDER) {
    if (Math.random() < (JACKPOT_SYMBOL_RATES[sym.key] ?? 0)) return sym;
  }
  return null;
}

// 2026-12-04: 발사 후 미처리(pending) 구슬은 발사한 당일(KST)에만 릴 판정에 쓸 수 있다.
// 날짜가 바뀌면 0으로 비워, 며칠치 발사분을 쌓아뒀다가 한 번에 스핀하는 우회를 막는다.
async function expireStalePendingLaunches(db: any, member: string, now: number) {
  const today = kstDateString(now);
  await db.collection('gacha_tickets').updateOne(
    { _id: member as any, pachinkoPendingDate: { $ne: today } },
    { $set: { pachinkoPendingLaunches: 0, pachinkoPendingDate: today } }
  );
}
// 2026-12-04: 릴 판정(spin) 자체도 하루 횟수 제한 (발사 한도와 동일)
const PACHINKO_DAILY_SPIN_LIMIT = PACHINKO_DAILY_LAUNCH_LIMIT;

function makeTurnId(now: number) {
  return `pklock_${now}_${Math.random().toString(36).substring(2, 8)}`;
}

// 리플레이 프레임 검사 — 숫자만, 최대 240프레임·프레임당 구슬 40개, 시간 0~10초
function sanitizePachinkoFrames(raw: unknown): { t: number; b: number[]; c?: 1 }[] {
  if (!Array.isArray(raw)) return [];
  const out: { t: number; b: number[]; c?: 1 }[] = [];
  for (const f of raw.slice(-240)) {
    const t = Number((f as any)?.t);
    const b = (f as any)?.b;
    if (!Number.isFinite(t) || t < 0 || t > 10_000 || !Array.isArray(b) || b.length > 80) continue;
    const nums = b.map((x: unknown) => Math.round(Number(x) * 10) / 10);
    if (nums.some((x: number) => !Number.isFinite(x) || x < -50 || x > 1000)) continue;
    out.push((f as any)?.c ? { t: Math.round(t), b: nums, c: 1 } : { t: Math.round(t), b: nums });
  }
  return out;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = body?.action;
    const member: string = typeof body?.member === 'string' ? body.member.trim() : '';

    if (!member) {
      return NextResponse.json({ success: false, message: '멤버 정보가 필요합니다.' }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    }

    const now = Date.now();

    // ── 구슬 구입: 가챠권 1장 → 쇠구슬 10개 (MongoDB에 영구 적립) ──
    if (action === 'buy') {
      const machineOps = await getGachaMachineOps(db);
      if (machineOps.suspended) {
        return NextResponse.json(
          { success: false, suspended: true, message: '현재 가챠 전체가 운영 중단(점검중) 상태입니다.' },
          { status: 503 }
        );
      }
      if ((machineOps.suspendedMinigames || []).includes('pachinko')) {
        return NextResponse.json(
          { success: false, suspended: true, message: '파친코는 현재 운영 중단(점검중) 상태입니다.' },
          { status: 503 }
        );
      }

      const quota = await tryConsumeDailyQuota(db, member, 'pachinko_balls', BALLS_PER_TICKET, PACHINKO_DAILY_BALL_LIMIT, now);
      if (!quota.allowed) {
        return NextResponse.json(
          {
            success: false,
            message: `오늘 파친코 구슬 구매 한도(하루 ${PACHINKO_DAILY_BALL_LIMIT}개)를 모두 사용했습니다. (오늘 구매 ${quota.usedBefore}개) 내일 다시 도전해주세요!`,
          },
          { status: 429 }
        );
      }

      // 파친코는 기기가 1개뿐이므로 피규어/인형 크레인처럼 1인 독점(대당첨까지 다른 멤버는 대기) 방식으로 운영
      const beforeLock = await getPachinkoLock(db);
      const alreadyOwner = beforeLock.active && beforeLock.member === member;
      const claimedLock = await claimOrRefreshPachinkoLock(db, member, makeTurnId(now));
      if (!claimedLock) {
        const current = await getPachinkoLock(db);
        return NextResponse.json(
          {
            success: false,
            lockedBy: current.member,
            message: `현재 ${current.member}님이 파친코를 이용 중입니다. 대당첨하거나 종료할 때까지 잠시만 기다려주세요!`,
          },
          { status: 409 }
        );
      }

      const ticketRes = (await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, tickets: { $gte: 1 } },
        {
          $inc: { tickets: -1, totalPlayed: 1, pachinkoBalls: BALLS_PER_TICKET },
          $set: { updatedAt: now },
        },
        { returnDocument: 'after' }
      )) as any;
      if (!ticketRes) {
        // 신규 점유였는데 가챠권이 부족해 플레이가 성립되지 않으면 즉시 기기 점유를 해제
        if (!alreadyOwner) {
          await releasePachinkoLock(db);
        }
        // 실제 구매가 성립하지 않았으므로 방금 소모한 하루 쿼터도 되돌린다
        await releaseDailyQuota(db, member, 'pachinko_balls', BALLS_PER_TICKET, now);
        const currentDoc = (await db.collection('gacha_tickets').findOne({ _id: member as any })) as any;
        const curTickets = Math.max(0, Number(currentDoc?.tickets) || 0);
        return NextResponse.json(
          {
            success: false,
            message:
              curTickets === 0
                ? `${member}님의 보유 가챠권이 없습니다. 식사 사진을 등록하면 가챠권이 지급됩니다!`
                : `${member}님의 보유 가챠권이 부족합니다.`,
          },
          { status: 400 }
        );
      }

      const ticketsByMember = await getAllMemberTicketBalances(db);

      await recordGachaLog(db, {
        type: 'pachinko',
        member,
        message: `[파친코] ${member}님이 가챠권 1장으로 쇠구슬 ${BALLS_PER_TICKET}개 구입 (보유 ${ticketRes.pachinkoBalls}개)`,
        meta: { balls: BALLS_PER_TICKET, pachinkoBalls: ticketRes.pachinkoBalls },
        createdAt: now,
      });

      return NextResponse.json({
        success: true,
        balls: BALLS_PER_TICKET,
        pachinkoBalls: Math.max(0, Number(ticketRes.pachinkoBalls) || 0),
        pachinkoBallsUpdatedAt: now,
        ticketsByMember,
        pachinkoLock: claimedLock,
        dailyQuota: { used: quota.usedAfter, limit: PACHINKO_DAILY_BALL_LIMIT },
      });
    }

    // ── 구슬 발사: 발사 즉시 보유량에서 차감하고 "처리 대기" 칸으로 옮겨 영구 반영 ──
    // (아직 챠카에 도달했는지는 모르지만, 발사된 구슬은 어차피 소모되는 것이 정상 동작)
    // 2026-12-01: 구매 개수(하루 30개)와 별개로, 보유 경로(구매/대당첨 보너스)에 상관없이
    // "쇠구슬을 실제로 쏘는 횟수" 자체도 멤버당 하루 30회로 제한한다.
    if (action === 'launch') {
      const launchQuota = await tryConsumeDailyQuota(db, member, 'pachinko_launches', 1, PACHINKO_DAILY_LAUNCH_LIMIT, now);
      if (!launchQuota.allowed) {
        return NextResponse.json(
          {
            success: false,
            message: `오늘 쇠구슬 이용 횟수(하루 ${PACHINKO_DAILY_LAUNCH_LIMIT}회)를 모두 사용했습니다. 내일 다시 도전해주세요!`,
          },
          { status: 429 }
        );
      }

      await expireStalePendingLaunches(db, member, now);
      const res = (await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, pachinkoBalls: { $gte: 1 } },
        { $inc: { pachinkoBalls: -1, pachinkoPendingLaunches: 1 }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      )) as any;
      if (!res) {
        // 실제로 발사되지 않았으므로 방금 소모한 하루 이용 횟수를 되돌린다
        await releaseDailyQuota(db, member, 'pachinko_launches', 1, now);
        return NextResponse.json({ success: false, message: '보유 쇠구슬이 없습니다.' }, { status: 400 });
      }
      return NextResponse.json({
        success: true,
        pachinkoBalls: Math.max(0, Number(res.pachinkoBalls) || 0),
        pachinkoBallsUpdatedAt: now,
        dailyLaunchQuota: { used: launchQuota.usedAfter, limit: PACHINKO_DAILY_LAUNCH_LIMIT },
      });
    }

    // ── 하트비트: 플레이 중인 동안 공유 턴 락 TTL 연장 (8초 간격 클라이언트 호출) ──
    if (action === 'heartbeat') {
      const refreshed = await claimOrRefreshPachinkoLock(db, member, makeTurnId(now));
      if (!refreshed) {
        return NextResponse.json(
          { success: false, lockLost: true, message: '파친코 점유가 해제되었습니다.' },
          { status: 409 }
        );
      }
      return NextResponse.json({ success: true, pachinkoLock: refreshed });
    }

    // ── 역교환: 보유 쇠구슬을 가챠권으로 — 50개 단위, 원하는 장수를 직접 선택 (미지정 시 최대치) ──
    if (action === 'exchange') {
      const beforeDoc = (await db.collection('gacha_tickets').findOne({ _id: member as any })) as any;
      const have = Math.max(0, Number(beforeDoc?.pachinkoBalls) || 0);
      const maxTickets = Math.floor(have / BALLS_PER_TICKET_EXCHANGE);
      if (maxTickets < 1) {
        return NextResponse.json(
          {
            success: false,
            message: `쇠구슬이 ${BALLS_PER_TICKET_EXCHANGE}개 이상 있어야 가챠권으로 교환할 수 있습니다. (보유 ${have}개)`,
          },
          { status: 400 }
        );
      }
      const requestedCount = Number(body?.count);
      const ticketsGranted =
        Number.isInteger(requestedCount) && requestedCount > 0 ? Math.min(requestedCount, maxTickets) : maxTickets;
      const ballsUsed = ticketsGranted * BALLS_PER_TICKET_EXCHANGE;

      const res = (await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, pachinkoBalls: { $gte: ballsUsed } },
        { $inc: { pachinkoBalls: -ballsUsed, tickets: ticketsGranted }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      )) as any;
      if (!res) {
        return NextResponse.json(
          { success: false, message: '보유 쇠구슬 수량이 변경되었습니다. 다시 시도해주세요.' },
          { status: 409 }
        );
      }

      const ticketsByMember = await getAllMemberTicketBalances(db);

      await recordGachaLog(db, {
        type: 'pachinko',
        member,
        message: `[파친코] ${member}님이 쇠구슬 ${ballsUsed}개를 가챠권 ${ticketsGranted}장으로 교환`,
        meta: { exchangedBalls: ballsUsed, ticketsGranted },
        createdAt: now,
      });

      return NextResponse.json({
        success: true,
        exchangedBalls: ballsUsed,
        ticketsGranted,
        pachinkoBalls: Math.max(0, Number(res.pachinkoBalls) || 0),
        pachinkoBallsUpdatedAt: now,
        ticketsByMember,
        message: `🔄 쇠구슬 ${ballsUsed}개를 가챠권 ${ticketsGranted}장으로 교환했습니다!`,
      });
    }

    // ── 스타트 챠카 진입: 디지털 릴 회전 및 대당첨 판정 ──
    if (action === 'spin') {
      // 파친코는 1인 독점 — 다른 멤버가 점유 중이면 판정을 내줄 수 없음 (경제적 판정 시점에만 재확인)
      const claimedLock = await claimOrRefreshPachinkoLock(db, member, makeTurnId(now));
      if (!claimedLock) {
        const current = await getPachinkoLock(db);
        return NextResponse.json(
          {
            success: false,
            lockedBy: current.member,
            message: `현재 ${current.member}님이 파친코를 이용 중입니다.`,
          },
          { status: 409 }
        );
      }

      const spinQuota = await tryConsumeDailyQuota(db, member, 'pachinko_spins', 1, PACHINKO_DAILY_SPIN_LIMIT, now);
      if (!spinQuota.allowed) {
        return NextResponse.json(
          { success: false, message: `오늘 릴 판정 횟수(하루 ${PACHINKO_DAILY_SPIN_LIMIT}회)를 모두 사용했습니다. 내일 다시 도전해주세요!` },
          { status: 429 }
        );
      }
      await expireStalePendingLaunches(db, member, now);
      // "발사된 구슬" 중 아직 처리되지 않은 것 하나를 소모 — launch 없이 spin만 반복 호출하는 위조 차단
      const consumeRes = (await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, pachinkoPendingLaunches: { $gte: 1 } },
        { $inc: { pachinkoPendingLaunches: -1 }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      )) as any;
      if (!consumeRes) {
        await releaseDailyQuota(db, member, 'pachinko_spins', 1, now);
        return NextResponse.json(
          { success: false, message: '처리할 발사 기록이 없습니다. 먼저 구슬을 발사해주세요.' },
          { status: 400 }
        );
      }

      const sym = rollJackpotSymbol();
      const won = Boolean(sym);
      let reels: string[];
      let bonusBalls = 0;
      let pachinkoBallsAfter = Math.max(0, Number(consumeRes.pachinkoBalls) || 0);

      if (sym) {
        reels = [sym.key, sym.key, sym.key];
        // 대당첨 보상은 쇠구슬뿐 (SOL 지급 없음) — 심볼을 3번 반복한 숫자만큼 지급 (예: 7 → 777개, 3 → 333개)
        bonusBalls = Number(`${sym.key}${sym.key}${sym.key}`);

        const bonusRes = (await db.collection('gacha_tickets').findOneAndUpdate(
          { _id: member as any },
          { $inc: { pachinkoBalls: bonusBalls }, $set: { updatedAt: now } },
          { returnDocument: 'after' }
        )) as any;
        pachinkoBallsAfter = Math.max(0, Number(bonusRes?.pachinkoBalls) || pachinkoBallsAfter);

        // 대당첨 = 성공 → 다른 멤버가 바로 이용할 수 있도록 기기 점유를 즉시 초기화
        await releasePachinkoLock(db);
      } else {
        // 꽝 — 3개가 전부 같아지지 않도록 보정하되, 2개까지는 맞춰서 아쉬운 연출(리치)을 살림
        const pool = REEL_SYMBOLS.map((s) => s.key);
        const a = pool[Math.floor(Math.random() * pool.length)];
        const isNearMiss = Math.random() < 0.35;
        const b = isNearMiss ? a : pool[Math.floor(Math.random() * pool.length)];
        let c = pool[Math.floor(Math.random() * pool.length)];
        if (a === b && b === c) {
          c = pool.find((p) => p !== a) || pool[0];
        }
        reels = [a, b, c];
      }

      await recordGachaLog(db, {
        type: 'pachinko',
        member,
        message: won
          ? `🎊 [파친코] ${member}님 대당첨! ${reels.join('')} (보너스 구슬 ${bonusBalls}개)`
          : `[파친코] ${member}님 스타트 챠카 - 꽝 (${reels.join('')})`,
        meta: { reels, won, bonusBalls, pachinkoBalls: pachinkoBallsAfter },
        createdAt: now,
      });
      // 🎬 리플레이 (12-05): 화면이 보낸 최근 8초 구슬 위치(연출용) + 서버가 정한 릴 결과
      saveGameReplay(db, {
        id: newPlayId(now),
        game: 'pachinko',
        won,
        member,
        boxLabel: won ? `파친코 대당첨 ${reels.join('')} · 구슬 +${bonusBalls}` : `파친코 ${reels.join('')} 꽝`,
        data: { reels, bonusBalls },
        frames: sanitizePachinkoFrames(body?.frames),
        now,
      }).catch((e) => console.warn('pachinko replay', e?.message));

      if (won) {
        try {
          const { token: teleToken, chatId: teleChatId } = getTelegramConfig();
          if (teleToken && teleChatId) {
            const kstDate = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
            const telegramText =
              `🎊 <b>[AIAL Winner] 파친코 대당첨!</b>\n` +
              `━━━━━━━━━━━━━━━━━━\n` +
              `👤 <b>당첨 멤버:</b> <b>${member}</b>\n` +
              `🎰 <b>릴 결과:</b> ${reels.join(' ')}\n` +
              `🎁 <b>획득 보상:</b> 쇠구슬 +${bonusBalls}개\n` +
              `⏰ <b>당첨 일시:</b> ${kstDate} (KST)\n` +
              `━━━━━━━━━━━━━━━━━━`;
            const teleResp = await fetch(`https://api.telegram.org/bot${teleToken}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: teleChatId, text: telegramText, parse_mode: 'HTML' }),
              signal: AbortSignal.timeout(5000),
            });
            if (!teleResp.ok) {
              console.warn('Telegram pachinko win alert failed:', await teleResp.text());
            }
          }
        } catch (teleErr) {
          console.error('Telegram pachinko win alert error:', teleErr);
        }
      }

      return NextResponse.json({
        success: true,
        won,
        reels,
        bonusBalls,
        pachinkoBalls: pachinkoBallsAfter,
        pachinkoBallsUpdatedAt: now,
        message: won ? `🎊 대당첨! ${reels.join('')} · 보너스 구슬 ${bonusBalls}개!` : '아쉽습니다... 다음 구슬로!',
      });
    }

    return NextResponse.json({ success: false, message: '알 수 없는 요청입니다.' }, { status: 400 });
  } catch (error: any) {
    console.error('Failed to process pachinko:', error);
    return NextResponse.json(
      { success: false, message: '파친코 처리 중 오류가 발생했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
