import { NextRequest, NextResponse } from 'next/server';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import { getDatabase } from '@/lib/mongodb';
import {
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getTelegramConfig,
  grantGachaTickets,
  recordGachaLog,
  releaseDailyQuota,
  tryConsumeDailyQuota,
} from '@/lib/gachaServer';

// 짱켄맨 — 화면에 빠르게 번갈아 나오는 가위/바위/보 중 플레이어가 버튼을 누른 "그 순간" 표시된
// 손모양과 대결하는 원작 아케이드 메달게임 룰. 타이밍(반응속도)이 핵심이라 서버가 사이클
// 시작 시각(startedAt)·간격(intervalMs)·위상(phaseOffsetMs)을 발급하고, 판정 시점의 실제
// 경과시간(서버 기준)으로 "그 순간의 손모양"을 재계산해 클라이언트가 임의로 결과를 조작할 수 없게 한다.
// 2026-12-01: 멤버당 하루(KST) 5회로 참여 횟수를 제한한다.
const JANKEN_DAILY_LIMIT = 5;
const HANDS = ['rock', 'scissors', 'paper'] as const;
type Hand = (typeof HANDS)[number];

function beats(a: Hand, b: Hand): boolean {
  return (a === 'rock' && b === 'scissors') || (a === 'scissors' && b === 'paper') || (a === 'paper' && b === 'rock');
}

// 매우 빠른 전환(90~150ms) — 눈으로 패턴을 읽고 반응할 수 없는 속도
function randomIntervalMs(): number {
  return 90 + Math.floor(Math.random() * 60); // 90~150ms
}

function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff);
}

// seed+slot으로 "그 순간의 손모양"을 결정하는 결정적 해시(고정 순환이 아닌 완전 랜덤 순서).
// 클라이언트도 동일한 알고리즘을 쓰므로 둘 다 같은 seed에서 항상 같은 결과를 얻지만,
// 실제 판정은 서버가 보관한 seed/시각으로 재계산하므로 클라이언트가 결과를 조작할 수 없다.
function handAtSlot(seed: number, slot: number): Hand {
  let x = (seed + slot * 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = x ^ (x >>> 16);
  return HANDS[Math.abs(x) % HANDS.length];
}

interface PendingRound {
  member: string;
  startedAt: number;
  intervalMs: number;
  phaseOffsetMs: number;
  seed: number;
  expiresAt: number;
}

// 단일 pm2 fork 프로세스 내 메모리에만 유지되는 단기 라운드 상태(재배포 시 초기화되어도 무방)
const pendingRounds = new Map<string, PendingRound>();

function cleanupExpired() {
  const now = Date.now();
  for (const [id, r] of pendingRounds) {
    if (r.expiresAt < now) pendingRounds.delete(id);
  }
}

// 승리 시 "피버 휠" — 12시 방향부터 시계방향 12칸에 적힌 숫자 중 하나에 멈춰서 그만큼 가챠권 지급
// (클라이언트의 원판 애니메이션이 정확히 이 인덱스에 멈추도록 wheelIndex를 함께 내려준다)
export const FEVER_WHEEL = [4, 1, 2, 7, 4, 2, 20, 1, 2, 4, 7, 2] as const;

// 2026-12-01(2차): 원판 숫자 배치(시각)는 그대로 두고, 칸별 당첨 가중치만 재조정.
// 값별 목표 비율: 20=1%(칸 6) · 7=4%(칸 3,10 균등분배) · 4=14%(칸 0,4,9 균등분배) ·
// 2=25%(칸 2,5,8,11 균등분배) · 1=나머지 56%(칸 1,7 균등분배)
const FEVER_WHEEL_WEIGHTS = [
  14 / 3, // idx0 = 4
  56 / 2, // idx1 = 1
  25 / 4, // idx2 = 2
  4 / 2, // idx3 = 7
  14 / 3, // idx4 = 4
  25 / 4, // idx5 = 2
  1, // idx6 = 20
  56 / 2, // idx7 = 1
  25 / 4, // idx8 = 2
  14 / 3, // idx9 = 4
  4 / 2, // idx10 = 7
  25 / 4, // idx11 = 2
];

function rollFeverWheel(): { wheelIndex: number; ticketsAwarded: number } {
  const total = FEVER_WHEEL_WEIGHTS.reduce((a, b) => a + b, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < FEVER_WHEEL_WEIGHTS.length; i++) {
    roll -= FEVER_WHEEL_WEIGHTS[i];
    if (roll <= 0) return { wheelIndex: i, ticketsAwarded: FEVER_WHEEL[i] };
  }
  const lastIndex = FEVER_WHEEL.length - 1;
  return { wheelIndex: lastIndex, ticketsAwarded: FEVER_WHEEL[lastIndex] };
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

    if (action === 'start') {
      const machineOps = await getGachaMachineOps(db);
      if (machineOps.suspended) {
        return NextResponse.json(
          { success: false, suspended: true, message: '현재 가챠 전체가 운영 중단(점검중) 상태입니다.' },
          { status: 503 }
        );
      }
      if ((machineOps.suspendedMinigames || []).includes('janken')) {
        return NextResponse.json(
          { success: false, suspended: true, message: '짱켄맨은 현재 운영 중단(점검중) 상태입니다.' },
          { status: 503 }
        );
      }

      const now = Date.now();

      const quota = await tryConsumeDailyQuota(db, member, 'janken_plays', 1, JANKEN_DAILY_LIMIT, now);
      if (!quota.allowed) {
        return NextResponse.json(
          {
            success: false,
            message: `오늘 짱켄맨 참여 횟수(하루 ${JANKEN_DAILY_LIMIT}회)를 모두 사용했습니다. 내일 다시 도전해주세요!`,
          },
          { status: 429 }
        );
      }

      const ticketRes = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, tickets: { $gte: 1 } },
        { $inc: { tickets: -1, totalPlayed: 1 }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!ticketRes) {
        // 가챠권 부족으로 실제 플레이가 성립하지 않았으므로, 방금 소모한 하루 쿼터를 되돌린다
        await releaseDailyQuota(db, member, 'janken_plays', 1, now);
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

      const roundId = `jk_${now}_${Math.random().toString(36).substring(2, 8)}`;
      const intervalMs = randomIntervalMs();
      const phaseOffsetMs = Math.floor(Math.random() * intervalMs);
      const seed = randomSeed();
      pendingRounds.set(roundId, { member, startedAt: now, intervalMs, phaseOffsetMs, seed, expiresAt: now + 10000 });

      const ticketsByMember = await getAllMemberTicketBalances(db);

      return NextResponse.json({
        success: true,
        roundId,
        intervalMs,
        phaseOffsetMs,
        seed,
        hands: HANDS,
        ticketsByMember,
        dailyQuota: { used: quota.usedAfter, limit: JANKEN_DAILY_LIMIT },
      });
    }

    if (action === 'resolve') {
      const roundId = String(body?.roundId || '');
      const clickedHand = body?.clickedHand as Hand;
      if (!HANDS.includes(clickedHand)) {
        return NextResponse.json({ success: false, message: '잘못된 선택입니다.' }, { status: 400 });
      }
      const round = pendingRounds.get(roundId);
      if (!round || round.member !== member) {
        return NextResponse.json(
          { success: false, message: '라운드가 만료되었거나 존재하지 않습니다. 다시 시작해주세요.' },
          { status: 400 }
        );
      }

      const now = Date.now();
      const elapsed = now - round.startedAt;
      const slot = Math.floor((elapsed + round.phaseOffsetMs) / round.intervalMs);
      const serverHand = handAtSlot(round.seed, slot);

      const isTie = clickedHand === serverHand;

      pendingRounds.delete(roundId);
      // 2026-12-01: 비김은 더 이상 재대결이 아니라 패배로 처리한다.
      const won = !isTie && beats(clickedHand, serverHand);

      if (won) {
        const { wheelIndex, ticketsAwarded } = rollFeverWheel();
        await grantGachaTickets(db, member, ticketsAwarded);
        const ticketsByMember = await getAllMemberTicketBalances(db);

        await recordGachaLog(db, {
          type: 'janken',
          member,
          message: `🎮 [짱켄맨] ${member}님 승리! (${clickedHand} vs ${serverHand}) 피버 휠 ${ticketsAwarded} → 가챠권 +${ticketsAwarded}장`,
          meta: { roundId, clickedHand, serverHand, outcome: 'win', wheelIndex, ticketsAwarded },
          createdAt: now,
        });
        // 🎬 리플레이 (12-05): 손모양이 돌다 누른 순간 멈춤 → 피버 휠
        saveGameReplay(db, {
          id: newPlayId(now),
          game: 'janken',
          won: true,
          member,
          boxLabel: `짱켄맨 승리 · 가챠권 +${ticketsAwarded}장`,
          data: { clickedHand, serverHand, outcome: 'win', wheelIndex, ticketsAwarded, elapsedMs: elapsed, intervalMs: round.intervalMs, phaseOffsetMs: round.phaseOffsetMs, seed: round.seed },
          now,
        }).catch((e) => console.warn('janken replay', e?.message));

        try {
          const { token: teleToken, chatId: teleChatId } = getTelegramConfig();
          if (teleToken && teleChatId) {
            const kstDate = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
            const telegramText =
              `🎮 <b>[AIAL Winner] 짱켄맨 승리!</b>\n` +
              `━━━━━━━━━━━━━━━━━━\n` +
              `👤 <b>승리 멤버:</b> <b>${member}</b>\n` +
              `✊ <b>대결:</b> ${clickedHand} vs ${serverHand}\n` +
              `🎁 <b>획득 보상:</b> 가챠권 +${ticketsAwarded}장\n` +
              `⏰ <b>일시:</b> ${kstDate} (KST)\n` +
              `━━━━━━━━━━━━━━━━━━`;
            const teleResp = await fetch(`https://api.telegram.org/bot${teleToken}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: teleChatId, text: telegramText, parse_mode: 'HTML' }),
              signal: AbortSignal.timeout(5000),
            });
            if (!teleResp.ok) {
              console.warn('Telegram janken win alert failed:', await teleResp.text());
            }
          }
        } catch (teleErr) {
          console.error('Telegram janken win alert error:', teleErr);
        }

        return NextResponse.json({
          success: true,
          outcome: 'win',
          serverHand,
          wheelIndex,
          ticketsAwarded,
          ticketsByMember,
          message: `🎉 승리! 가챠권 +${ticketsAwarded}장 획득!`,
        });
      }

      await recordGachaLog(db, {
        type: 'janken',
        member,
        message: isTie
          ? `[짱켄맨] ${member}님 비김 (${serverHand}) - 패배 처리`
          : `[짱켄맨] ${member}님 패배 (${clickedHand} vs ${serverHand})`,
        meta: { roundId, clickedHand, serverHand, outcome: 'lose', wasTie: isTie },
        createdAt: now,
      });
      saveGameReplay(db, {
        id: newPlayId(now),
        game: 'janken',
        won: false,
        member,
        boxLabel: isTie ? '짱켄맨 비김(패배)' : '짱켄맨 패배',
        data: { clickedHand, serverHand, outcome: 'lose', wasTie: isTie, elapsedMs: elapsed, intervalMs: round.intervalMs, phaseOffsetMs: round.phaseOffsetMs, seed: round.seed },
        now,
      }).catch((e) => console.warn('janken replay', e?.message));

      return NextResponse.json({
        success: true,
        outcome: 'lose',
        serverHand,
        message: isTie ? '😢 비겼습니다! 비김은 패배로 처리됩니다... 다음 기회에!' : '😢 패배... 다음 기회에!',
      });
    }

    return NextResponse.json({ success: false, message: '알 수 없는 요청입니다.' }, { status: 400 });
  } catch (error: any) {
    console.error('Failed to process janken:', error);
    return NextResponse.json(
      { success: false, message: '짱켄맨 처리 중 오류가 발생했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
