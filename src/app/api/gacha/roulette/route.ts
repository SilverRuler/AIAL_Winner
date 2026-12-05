import { NextRequest, NextResponse } from 'next/server';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import { getDatabase } from '@/lib/mongodb';
import {
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getTelegramConfig,
  grantGachaTickets,
  recordGachaLog,
} from '@/lib/gachaServer';

// 룰렛 — 12칸 원판(12시 방향부터 시계방향), 가챠권 1장 소모로 1회 스핀.
// 단순 "꽝/당첨" 구조가 아니라 득/실이 섞인 하이리스크 구성 (2026-12-02 재설계):
// 꽝 60% · -3장 10% · +3장 10% · -6장 5% · +6장 5% · -10장 4% · +10장 4% · 전액차감 1% · 전액 2배 1%
type RouletteSegmentType = 'blank' | 'add' | 'sub' | 'subAll' | 'double';
interface RouletteSegment {
  type: RouletteSegmentType;
  amount: number; // add/sub일 때만 의미 있음 (subAll/double은 보유량 기준으로 서버가 계산)
}

export const ROULETTE_WHEEL: readonly RouletteSegment[] = [
  { type: 'blank', amount: 0 },
  { type: 'sub', amount: 3 },
  { type: 'blank', amount: 0 },
  { type: 'add', amount: 3 },
  { type: 'blank', amount: 0 },
  { type: 'sub', amount: 6 },
  { type: 'add', amount: 6 },
  { type: 'blank', amount: 0 },
  { type: 'sub', amount: 10 },
  { type: 'add', amount: 10 },
  { type: 'subAll', amount: 0 },
  { type: 'double', amount: 0 },
] as const;
const ROULETTE_WHEEL_WEIGHTS = [15, 10, 15, 10, 15, 5, 5, 15, 4, 4, 1, 1];

function rollRouletteWheel(): { wheelIndex: number; segment: RouletteSegment } {
  const total = ROULETTE_WHEEL_WEIGHTS.reduce((a, b) => a + b, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < ROULETTE_WHEEL_WEIGHTS.length; i++) {
    roll -= ROULETTE_WHEEL_WEIGHTS[i];
    if (roll <= 0) return { wheelIndex: i, segment: ROULETTE_WHEEL[i] };
  }
  const lastIndex = ROULETTE_WHEEL.length - 1;
  return { wheelIndex: lastIndex, segment: ROULETTE_WHEEL[lastIndex] };
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const member: string = typeof body?.member === 'string' ? body.member.trim() : '';

    if (!member) {
      return NextResponse.json({ success: false, message: '멤버 정보가 필요합니다.' }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    }

    const now = Date.now();

    const machineOps = await getGachaMachineOps(db);
    if (machineOps.suspended) {
      return NextResponse.json(
        { success: false, suspended: true, message: '현재 가챠 전체가 운영 중단(점검중) 상태입니다.' },
        { status: 503 }
      );
    }
    if ((machineOps.suspendedMinigames || []).includes('roulette')) {
      return NextResponse.json(
        { success: false, suspended: true, message: '룰렛은 현재 운영 중단(점검중) 상태입니다.' },
        { status: 503 }
      );
    }

    // 가챠권 원자적 차감 (스핀 1회당 입장료 1장)
    const ticketRes = (await db.collection('gacha_tickets').findOneAndUpdate(
      { _id: member as any, tickets: { $gte: 1 } },
      { $inc: { tickets: -1, totalPlayed: 1 }, $set: { updatedAt: now } },
      { returnDocument: 'after' }
    )) as any;
    if (!ticketRes) {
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

    // 입장료(1장)를 낸 직후 보유량 — subAll/double은 이 값을 기준으로 계산
    const ticketsAfterEntry = Math.max(0, Number(ticketRes.tickets) || 0);
    const { wheelIndex, segment } = rollRouletteWheel();

    let delta = 0; // 입장료 차감 이후, 결과로 인해 "추가로" 변하는 양(음수 가능)
    if (segment.type === 'add') delta = segment.amount;
    else if (segment.type === 'sub') delta = -segment.amount;
    else if (segment.type === 'subAll') delta = -ticketsAfterEntry;
    else if (segment.type === 'double') delta = ticketsAfterEntry;

    // grantGachaTickets는 음수 입력 시 0 미만으로 내려가지 않게 자체적으로 클램프하므로,
    // "-10장" 당첨인데 보유량이 5장뿐이면 그냥 5장만 차감되고 0으로 멈춘다(음수 보유 방지).
    let finalTickets = ticketsAfterEntry;
    if (delta !== 0) {
      finalTickets = await grantGachaTickets(db, member, delta);
    }
    const actualDelta = finalTickets - ticketsAfterEntry;

    const ticketsByMember = await getAllMemberTicketBalances(db);

    const resultLabel =
      segment.type === 'blank'
        ? '꽝'
        : segment.type === 'subAll'
        ? '전액 차감'
        : segment.type === 'double'
        ? '전액 2배'
        : segment.type === 'add'
        ? `+${segment.amount}장`
        : `-${segment.amount}장`;

    await recordGachaLog(db, {
      type: 'roulette',
      member,
      message: `[룰렛] ${member}님 결과: ${resultLabel} (가챠권 ${actualDelta >= 0 ? '+' : ''}${actualDelta}, 보유 ${finalTickets}장)`,
      meta: { wheelIndex, resultType: segment.type, actualDelta, finalTickets },
      createdAt: now,
    });
    // 🎬 리플레이 (12-05): 같은 칸에 멈추는 회전 재생 (가챠권이 늘어난 결과만 '당첨'으로 계속 보관)
    saveGameReplay(db, {
      id: newPlayId(now),
      game: 'roulette',
      won: actualDelta > 0,
      member,
      boxLabel: `룰렛 ${resultLabel}`,
      data: { wheelIndex, resultType: segment.type, amount: segment.amount, actualDelta, finalTickets, ticketsAfterEntry },
      now,
    }).catch((e) => console.warn('roulette replay', e?.message));

    // 꽝을 제외한 모든 결과(득·실 모두)를 알림 — 하이리스크 구성이라 손실도 알릴 가치가 있음
    if (segment.type !== 'blank' && actualDelta !== 0) {
      try {
        const { token: teleToken, chatId: teleChatId } = getTelegramConfig();
        if (teleToken && teleChatId) {
          const kstDate = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
          const telegramText =
            `🎡 <b>[AIAL Winner] 룰렛 결과!</b>\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `👤 <b>멤버:</b> <b>${member}</b>\n` +
            `🎯 <b>결과:</b> ${resultLabel}\n` +
            `🎁 <b>변동:</b> 가챠권 ${actualDelta >= 0 ? '+' : ''}${actualDelta}장 (현재 ${finalTickets}장)\n` +
            `⏰ <b>일시:</b> ${kstDate} (KST)\n` +
            `━━━━━━━━━━━━━━━━━━`;
          const teleResp = await fetch(`https://api.telegram.org/bot${teleToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: teleChatId, text: telegramText, parse_mode: 'HTML' }),
            signal: AbortSignal.timeout(5000),
          });
          if (!teleResp.ok) {
            console.warn('Telegram roulette alert failed:', await teleResp.text());
          }
        }
      } catch (teleErr) {
        console.error('Telegram roulette alert error:', teleErr);
      }
    }

    const message =
      segment.type === 'blank'
        ? '꽝... 다음 기회에!'
        : actualDelta > 0
        ? `🎉 ${resultLabel}! 가챠권 +${actualDelta}장!`
        : actualDelta < 0
        ? `😱 ${resultLabel}... 가챠권 ${actualDelta}장!`
        : '보유 가챠권이 없어 변동이 없었습니다.';

    return NextResponse.json({
      success: true,
      wheelIndex,
      resultType: segment.type,
      delta: actualDelta,
      finalTickets,
      ticketsByMember,
      message,
    });
  } catch (error: any) {
    console.error('Failed to process roulette:', error);
    return NextResponse.json(
      { success: false, message: '룰렛 처리 중 오류가 발생했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
