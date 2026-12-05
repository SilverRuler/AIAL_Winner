import { scaleGachaSol } from '@/constants/gacha';
import { NextRequest, NextResponse } from 'next/server';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import { getDatabase } from '@/lib/mongodb';
import { GachaWinRecord } from '@/types/gacha';
import { getMachineDocId, getMachineLabel, isCapsuleSlot, normalizeMachineIndex } from '@/constants/gacha';
import { getAllMemberTicketBalances, getGachaMachineOps, getTelegramConfig, recordGachaLog } from '@/lib/gachaServer';

// 캡슐토이(#15) 전용 가챠권 소모량별 당첨 확률
const CAPSULE_WIN_RATES: Record<number, number> = { 1: 10, 2: 25, 3: 40 };
const CAPSULE_REWARD_AMOUNT = scaleGachaSol(0.005); // 시즌2: 1/10

const CAPSULE_PRIZES = [
  { key: 'zerotwo', name: '제로투', colorTheme: 'rose' as const },
  { key: 'nami', name: '나미', colorTheme: 'gold' as const },
  { key: 'yor', name: '요르 포져', colorTheme: 'purple' as const },
];

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const member: string = typeof body?.member === 'string' ? body.member.trim() : '';
    const machineIndex = normalizeMachineIndex(body?.machineIndex, 14);
    const ticketsUsedRaw = Number(body?.ticketsUsed);
    const ticketsUsed = [1, 2, 3].includes(ticketsUsedRaw) ? ticketsUsedRaw : 1;

    if (!member) {
      return NextResponse.json({ success: false, message: '멤버 정보가 필요합니다.' }, { status: 400 });
    }
    if (!isCapsuleSlot(machineIndex)) {
      return NextResponse.json({ success: false, message: '캡슐토이 전용 가챠판이 아닙니다.' }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    }

    const now = Date.now();
    const machineLabel = getMachineLabel(machineIndex);

    const machineOps = await getGachaMachineOps(db);
    if (machineOps.suspended || (machineOps.suspendedMachines || []).includes(machineIndex)) {
      return NextResponse.json(
        { success: false, suspended: true, message: '현재 캡슐토이 가챠판이 운영 중단(점검중) 상태입니다.' },
        { status: 503 }
      );
    }

    // 가챠권 원자적 차감 (보유 수량 초과 요청 원천 차단)
    const ticketRes = await db.collection('gacha_tickets').findOneAndUpdate(
      { _id: member as any, tickets: { $gte: ticketsUsed } },
      { $inc: { tickets: -ticketsUsed, totalPlayed: 1 }, $set: { updatedAt: now } },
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
              ? `${member}님의 보유 가챠권이 없습니다. 식사 사진을 등록하면 가챠권이 지급됩니다!`
              : `${member}님의 보유 가챠권(${curTickets}장)보다 많은 ${ticketsUsed}장은 사용할 수 없습니다.`,
        },
        { status: 400 }
      );
    }

    // 확률 판정 — 당첨이면 3개 캐릭터 캡슐 중 랜덤, 꽝이면 전용 꽝 캡슐
    const winRate = CAPSULE_WIN_RATES[ticketsUsed] ?? CAPSULE_WIN_RATES[1];
    const won = Math.random() * 100 < winRate;
    const missPrize = { key: 'miss', name: '꽝', colorTheme: 'gold' as const };
    const prize = won ? CAPSULE_PRIZES[Math.floor(Math.random() * CAPSULE_PRIZES.length)] : missPrize;

    let winRecord: GachaWinRecord | null = null;
    if (won) {
      await db.collection('gacha_tickets').updateOne(
        { _id: member as any },
        { $inc: { totalWins: 1 }, $set: { updatedAt: now } }
      );
      winRecord = {
        id: `gwin_${now}_${Math.random().toString(36).substring(2, 7)}`,
        member,
        boxId: `capsule_${now}`,
        boxLabel: `${prize.name} 캡슐토이 당첨 (#15)`,
        colorTheme: prize.colorTheme,
        rewardType: 'SOL',
        rewardAmount: CAPSULE_REWARD_AMOUNT,
        unboxed: true,
        claimStatus: 'unclaimed',
        notified: false,
        createdAt: now,
      };
      await db.collection('gacha_wins').insertOne({ ...winRecord, _id: winRecord.id as any });
    }

    const actionSummary = won
      ? `🎁 [${machineIndex + 1}번 가챠판] ${member}님이 캡슐토이에서 ${prize.name} 당첨! (가챠권 ${ticketsUsed}장 사용, ${winRate}% 확률)`
      : `[${machineIndex + 1}번 가챠판] ${member}님이 캡슐토이 도전 - 꽝 (가챠권 ${ticketsUsed}장 사용, ${winRate}% 확률)`;

    await recordGachaLog(db, {
      type: 'capsule',
      member,
      message: actionSummary,
      meta: { machineIndex, machineLabel, ticketsUsed, winRate, won, prizeKey: prize.key },
      createdAt: now,
    });
    // 🎬 리플레이 (12-05): 같은 캡슐이 나오는 연출 재생
    saveGameReplay(db, {
      id: winRecord?.id || newPlayId(now),
      game: 'capsule',
      won,
      member,
      boxLabel: won ? `${prize.name} 캡슐토이 당첨` : '캡슐토이 꽝',
      data: { ticketsUsed, winRate, won, prizeKey: prize.key, rewardAmount: won ? CAPSULE_REWARD_AMOUNT : 0 },
      now,
      machineIndex,
      winIds: winRecord ? [winRecord.id] : [],
    }).catch((e) => console.warn('capsule replay', e?.message));

    if (won) {
      try {
        const { token: teleToken, chatId: teleChatId } = getTelegramConfig();
        const kstDate = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
        const telegramText =
          `🎉 <b>[AIAL Winner] 캡슐토이 당첨 알림!</b>\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>당첨 멤버:</b> <b>${member}</b>\n` +
          `🎁 <b>획득 상품:</b> ${prize.name} 캡슐 (${CAPSULE_REWARD_AMOUNT} SOL)\n` +
          `🎟️ <b>사용 가챠권:</b> ${ticketsUsed}장 (확률 ${winRate}%)\n` +
          `⏰ <b>당첨 일시:</b> ${kstDate} (KST)\n` +
          `━━━━━━━━━━━━━━━━━━`;
        const teleResp = await fetch(`https://api.telegram.org/bot${teleToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: teleChatId, text: telegramText, parse_mode: 'HTML' }),
          signal: AbortSignal.timeout(5000),
        });
        if (!teleResp.ok) {
          console.warn('Telegram capsule win alert failed:', await teleResp.text());
        }
      } catch (teleErr) {
        console.error('Telegram capsule win alert error:', teleErr);
      }
    }

    const ticketsByMember = await getAllMemberTicketBalances(db);

    return NextResponse.json({
      success: true,
      won,
      capsule: { key: prize.key, name: prize.name },
      rewardAmount: won ? CAPSULE_REWARD_AMOUNT : 0,
      winRecord,
      ticketsByMember,
    });
  } catch (error: any) {
    console.error('Failed to process capsule gacha:', error);
    return NextResponse.json(
      { success: false, message: '캡슐토이 처리 중 오류가 발생했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
