import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { getAllMemberTicketBalances, getGachaMachineOps, grantGachaTickets, recordGachaLog } from '@/lib/gachaServer';

// 짱켄맨 — 화면에 빠르게 번갈아 나오는 가위/바위/보 중 플레이어가 버튼을 누른 "그 순간" 표시된
// 손모양과 대결하는 원작 아케이드 메달게임 룰. 타이밍(반응속도)이 핵심이라 서버가 사이클
// 시작 시각(startedAt)·간격(intervalMs)·위상(phaseOffsetMs)을 발급하고, 판정 시점의 실제
// 경과시간(서버 기준)으로 "그 순간의 손모양"을 재계산해 클라이언트가 임의로 결과를 조작할 수 없게 한다.
const HANDS = ['rock', 'scissors', 'paper'] as const;
type Hand = (typeof HANDS)[number];

function beats(a: Hand, b: Hand): boolean {
  return (a === 'rock' && b === 'scissors') || (a === 'scissors' && b === 'paper') || (a === 'paper' && b === 'rock');
}

function randomIntervalMs(): number {
  return 260 + Math.floor(Math.random() * 120); // 260~380ms
}

interface PendingRound {
  member: string;
  startedAt: number;
  intervalMs: number;
  phaseOffsetMs: number;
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

// 승리 시 랜덤 뽑기권 보상 (원작의 "메달 N개" 보상을 이 앱의 뽑기권으로 매핑)
function randomTicketReward(): number {
  const roll = Math.random() * 100;
  if (roll < 50) return 1;
  if (roll < 80) return 2;
  if (roll < 95) return 3;
  if (roll < 99) return 4;
  return 5;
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
          { success: false, suspended: true, message: '현재 뽑기 전체가 운영 중단(점검중) 상태입니다.' },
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

      const roundId = `jk_${now}_${Math.random().toString(36).substring(2, 8)}`;
      const intervalMs = randomIntervalMs();
      const phaseOffsetMs = Math.floor(Math.random() * intervalMs);
      pendingRounds.set(roundId, { member, startedAt: now, intervalMs, phaseOffsetMs, expiresAt: now + 10000 });

      const ticketsByMember = await getAllMemberTicketBalances(db);

      return NextResponse.json({
        success: true,
        roundId,
        intervalMs,
        phaseOffsetMs,
        hands: HANDS,
        ticketsByMember,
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
      const cycleIdx = Math.floor((elapsed + round.phaseOffsetMs) / round.intervalMs) % HANDS.length;
      const serverHand = HANDS[cycleIdx];

      if (clickedHand === serverHand) {
        // 비김 — 같은 라운드로 즉시 재대결 (새 타이밍으로 리셋, 뽑기권 재소모 없음)
        round.startedAt = now;
        round.intervalMs = randomIntervalMs();
        round.phaseOffsetMs = Math.floor(Math.random() * round.intervalMs);
        round.expiresAt = now + 10000;
        pendingRounds.set(roundId, round);

        await recordGachaLog(db, {
          type: 'janken',
          member,
          message: `[짱켄맨] ${member}님 비김 (${serverHand}) - 재대결`,
          meta: { roundId, serverHand, outcome: 'tie' },
          createdAt: now,
        });

        return NextResponse.json({
          success: true,
          outcome: 'tie',
          serverHand,
          roundId,
          intervalMs: round.intervalMs,
          phaseOffsetMs: round.phaseOffsetMs,
          message: '비겼습니다! 다시 가위바위보!',
        });
      }

      pendingRounds.delete(roundId);
      const won = beats(clickedHand, serverHand);

      if (won) {
        const ticketsAwarded = randomTicketReward();
        await grantGachaTickets(db, member, ticketsAwarded);
        const ticketsByMember = await getAllMemberTicketBalances(db);

        await recordGachaLog(db, {
          type: 'janken',
          member,
          message: `🎮 [짱켄맨] ${member}님 승리! (${clickedHand} vs ${serverHand}) 뽑기권 +${ticketsAwarded}장`,
          meta: { roundId, clickedHand, serverHand, outcome: 'win', ticketsAwarded },
          createdAt: now,
        });

        return NextResponse.json({
          success: true,
          outcome: 'win',
          serverHand,
          ticketsAwarded,
          ticketsByMember,
          message: `🎉 승리! 뽑기권 +${ticketsAwarded}장 획득!`,
        });
      }

      await recordGachaLog(db, {
        type: 'janken',
        member,
        message: `[짱켄맨] ${member}님 패배 (${clickedHand} vs ${serverHand})`,
        meta: { roundId, clickedHand, serverHand, outcome: 'lose' },
        createdAt: now,
      });

      return NextResponse.json({
        success: true,
        outcome: 'lose',
        serverHand,
        message: '😢 패배... 다음 기회에!',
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
