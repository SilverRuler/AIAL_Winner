import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { GachaWinRecord } from '@/types/gacha';
import { getAllMemberTicketBalances, getGachaMachineOps, getTelegramConfig, recordGachaLog } from '@/lib/gachaServer';

// 파친코 — 실제 기종(디지파치) 구조를 따름:
//  1) 뽑기권 1장으로 쇠구슬 N개를 구입(buy)
//  2) 구슬을 발사해 핀 사이로 떨어뜨리고, 스타트 챠카(중앙 입상구)에 들어가면 디지털 릴이 회전(spin)
//  3) 릴 3자리가 전부 일치하면 대당첨(확변/페버) → SOL 보상 + 보너스 구슬
// 구슬 물리 자체는 클라이언트 연출이지만, 뽑기권 소모와 당첨 판정은 전부 서버가 권위를 가진다.
// (세션당 허용 스핀 수를 구입한 구슬 수로 제한해 챠카 진입 위조로 무한 스핀하는 것을 차단)
const BALLS_PER_TICKET = 10;
const JACKPOT_RATE = 0.11; // 스타트 챠카 1회당 대당첨 확률
const FEVER_BONUS_BALLS = 15; // 대당첨 시 지급되는 보너스 구슬

const REEL_SYMBOLS = [
  { key: '7', label: '7', reward: 0.01 },
  { key: '3', label: '3', reward: 0.007 },
  { key: '5', label: '5', reward: 0.005 },
  { key: '1', label: '1', reward: 0.003 },
  { key: '2', label: '2', reward: 0.003 },
  { key: '6', label: '6', reward: 0.003 },
] as const;

// 당첨 심볼 가중치 — 7이 가장 희귀하고 보상이 큼
const JACKPOT_WEIGHTS: Record<string, number> = { '7': 4, '3': 10, '5': 16, '1': 23, '2': 23, '6': 24 };

function pickJackpotSymbol() {
  const total = Object.values(JACKPOT_WEIGHTS).reduce((a, b) => a + b, 0);
  let roll = Math.random() * total;
  for (const sym of REEL_SYMBOLS) {
    roll -= JACKPOT_WEIGHTS[sym.key] ?? 0;
    if (roll <= 0) return sym;
  }
  return REEL_SYMBOLS[REEL_SYMBOLS.length - 1];
}

interface PachinkoSession {
  member: string;
  spinsRemaining: number;
  expiresAt: number;
}

// 단일 pm2 fork 프로세스 메모리에만 유지되는 단기 세션(재배포 시 초기화되어도 무방)
const sessions = new Map<string, PachinkoSession>();

function cleanupExpired() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (s.expiresAt < now) sessions.delete(id);
  }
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

    cleanupExpired();
    const now = Date.now();

    // ── 구슬 구입: 뽑기권 1장 → 쇠구슬 10개 ──
    if (action === 'buy') {
      const machineOps = await getGachaMachineOps(db);
      if (machineOps.suspended) {
        return NextResponse.json(
          { success: false, suspended: true, message: '현재 뽑기 전체가 운영 중단(점검중) 상태입니다.' },
          { status: 503 }
        );
      }
      if ((machineOps.suspendedMinigames || []).includes('pachinko')) {
        return NextResponse.json(
          { success: false, suspended: true, message: '파친코는 현재 운영 중단(점검중) 상태입니다.' },
          { status: 503 }
        );
      }

      const ticketRes = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, tickets: { $gte: 1 } },
        { $inc: { tickets: -1, totalPlayed: 1 }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!ticketRes) {
        const currentDoc = (await db.collection('gacha_tickets').findOne({ _id: member as any })) as any;
        const curTickets = Math.max(0, Number(currentDoc?.tickets) || 0);
        return NextResponse.json(
          {
            success: false,
            message:
              curTickets === 0
                ? `${member}님의 보유 뽑기권이 없습니다. 식사 사진을 등록하면 뽑기권이 지급됩니다!`
                : `${member}님의 보유 뽑기권이 부족합니다.`,
          },
          { status: 400 }
        );
      }

      const sessionId = `pk_${now}_${Math.random().toString(36).substring(2, 8)}`;
      sessions.set(sessionId, {
        member,
        spinsRemaining: BALLS_PER_TICKET,
        expiresAt: now + 30 * 60 * 1000,
      });

      const ticketsByMember = await getAllMemberTicketBalances(db);

      await recordGachaLog(db, {
        type: 'pachinko',
        member,
        message: `[파친코] ${member}님이 뽑기권 1장으로 쇠구슬 ${BALLS_PER_TICKET}개 구입`,
        meta: { sessionId, balls: BALLS_PER_TICKET },
        createdAt: now,
      });

      return NextResponse.json({
        success: true,
        sessionId,
        balls: BALLS_PER_TICKET,
        ticketsByMember,
      });
    }

    // ── 스타트 챠카 진입: 디지털 릴 회전 및 대당첨 판정 ──
    if (action === 'spin') {
      const sessionId = String(body?.sessionId || '');
      const session = sessions.get(sessionId);
      if (!session || session.member !== member) {
        return NextResponse.json(
          { success: false, message: '세션이 만료되었습니다. 구슬을 다시 구입해주세요.' },
          { status: 400 }
        );
      }
      if (session.spinsRemaining <= 0) {
        return NextResponse.json(
          { success: false, message: '이번 구슬로 돌릴 수 있는 회전을 모두 사용했습니다.' },
          { status: 400 }
        );
      }

      session.spinsRemaining -= 1;
      sessions.set(sessionId, session);

      const won = Math.random() < JACKPOT_RATE;
      let reels: string[];
      let rewardAmount = 0;
      let winRecord: GachaWinRecord | null = null;
      let bonusBalls = 0;

      if (won) {
        const sym = pickJackpotSymbol();
        reels = [sym.key, sym.key, sym.key];
        rewardAmount = sym.reward;
        bonusBalls = FEVER_BONUS_BALLS;
        // 페버 구간 보너스 구슬만큼 추가 회전 허용
        session.spinsRemaining += bonusBalls;
        sessions.set(sessionId, session);

        await db.collection('gacha_tickets').updateOne(
          { _id: member as any },
          { $inc: { totalWins: 1 }, $set: { updatedAt: now } }
        );
        winRecord = {
          id: `gwin_${now}_${Math.random().toString(36).substring(2, 7)}`,
          member,
          boxId: `pachinko_${now}`,
          boxLabel: `파친코 대당첨 ${sym.label}${sym.label}${sym.label} (페버!)`,
          colorTheme: 'gold',
          rewardType: 'SOL',
          rewardAmount,
          unboxed: true,
          claimStatus: 'unclaimed',
          notified: false,
          createdAt: now,
        };
        await db.collection('gacha_wins').insertOne({ ...winRecord, _id: winRecord.id as any });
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
          ? `🎊 [파친코] ${member}님 대당첨! ${reels.join('')} (+${rewardAmount} SOL, 보너스 구슬 ${bonusBalls}개)`
          : `[파친코] ${member}님 스타트 챠카 - 꽝 (${reels.join('')})`,
        meta: { sessionId, reels, won, rewardAmount, bonusBalls },
        createdAt: now,
      });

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
              `🎁 <b>획득 보상:</b> ${rewardAmount} SOL\n` +
              `⚡ <b>페버 보너스:</b> 쇠구슬 +${bonusBalls}개\n` +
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
        rewardAmount,
        bonusBalls,
        winRecord,
        spinsRemaining: session.spinsRemaining,
        message: won
          ? `🎊 대당첨! ${reels.join('')} +${rewardAmount} SOL · 보너스 구슬 ${bonusBalls}개!`
          : '아쉽습니다... 다음 구슬로!',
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
