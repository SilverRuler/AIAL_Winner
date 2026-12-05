import { scaleGachaSol } from '@/constants/gacha';
import { NextRequest, NextResponse } from 'next/server';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import { getDatabase } from '@/lib/mongodb';
import { GachaWinRecord } from '@/types/gacha';
import { getAllMemberTicketBalances, getGachaMachineOps, getTelegramConfig, recordGachaLog } from '@/lib/gachaServer';

// 777 슬롯머신 전용 심볼/확률/보상 테이블 (레버 1회당 가챠권 1장 소모)
const SLOT_WIN_RATE = 0.12; // 3개 일치(잭팟) 전체 확률 12%
const SLOT_SYMBOLS = [
  { key: 'cherry', label: '🍒', weight: 30, reward: 0.003 },
  { key: 'lemon', label: '🍋', weight: 25, reward: 0.003 },
  { key: 'bell', label: '🔔', weight: 20, reward: 0.005 },
  { key: 'star', label: '⭐', weight: 15, reward: 0.005 },
  { key: 'diamond', label: '💎', weight: 7, reward: 0.007 },
  { key: 'seven', label: '7⃣', weight: 3, reward: 0.01 },
] as const;

function weightedPickSymbol() {
  const totalWeight = SLOT_SYMBOLS.reduce((sum, s) => sum + s.weight, 0);
  let roll = Math.random() * totalWeight;
  for (const s of SLOT_SYMBOLS) {
    roll -= s.weight;
    if (roll <= 0) return s;
  }
  return SLOT_SYMBOLS[0];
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
    if ((machineOps.suspendedMinigames || []).includes('slot')) {
      return NextResponse.json(
        { success: false, suspended: true, message: '777 슬롯머신은 현재 운영 중단(점검중) 상태입니다.' },
        { status: 503 }
      );
    }

    // 가챠권 원자적 차감 (레버 1회당 1장, 보유 수량 초과 요청 원천 차단)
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
              ? `${member}님의 보유 가챠권이 없습니다. 식사 사진을 등록하면 가챠권이 지급됩니다!`
              : `${member}님의 보유 가챠권이 부족합니다.`,
        },
        { status: 400 }
      );
    }

    // 당첨 판정 — 당첨이면 가중치 테이블에서 뽑은 심볼 3개가 전부 일치, 꽝이면 3개 중 최소 1개는 다르게 보정
    const won = Math.random() < SLOT_WIN_RATE;
    let reels: string[];
    let winSymbol: (typeof SLOT_SYMBOLS)[number] | null = null;

    if (won) {
      winSymbol = weightedPickSymbol();
      reels = [winSymbol.key, winSymbol.key, winSymbol.key];
    } else {
      const s1 = weightedPickSymbol().key;
      let s2 = weightedPickSymbol().key;
      let s3 = weightedPickSymbol().key;
      if (s1 === s2 && s2 === s3) {
        s3 = (SLOT_SYMBOLS.find((s) => s.key !== s1) || SLOT_SYMBOLS[0]).key;
      }
      reels = [s1, s2, s3];
    }

    const rewardAmount = won && winSymbol ? scaleGachaSol(winSymbol.reward) : 0; // 시즌2: 1/10

    let winRecord: GachaWinRecord | null = null;
    if (won && winSymbol) {
      await db.collection('gacha_tickets').updateOne(
        { _id: member as any },
        { $inc: { totalWins: 1 }, $set: { updatedAt: now } }
      );
      winRecord = {
        id: `gwin_${now}_${Math.random().toString(36).substring(2, 7)}`,
        member,
        boxId: `slot_${now}`,
        boxLabel: `777 슬롯머신 ${winSymbol.label}${winSymbol.label}${winSymbol.label} 잭팟!`,
        colorTheme: 'gold',
        rewardType: 'SOL',
        rewardAmount,
        unboxed: true,
        claimStatus: 'unclaimed',
        notified: false,
        createdAt: now,
      };
      await db.collection('gacha_wins').insertOne({ ...winRecord, _id: winRecord.id as any });
    }

    const actionSummary = won && winSymbol
      ? `🎰 [777 슬롯머신] ${member}님이 ${winSymbol.label}${winSymbol.label}${winSymbol.label} 잭팟 당첨! (+${rewardAmount} SOL)`
      : `[777 슬롯머신] ${member}님이 도전 - 꽝 (${reels.join('')})`;

    await recordGachaLog(db, {
      type: 'slot',
      member,
      message: actionSummary,
      meta: { reels, won, rewardAmount },
      createdAt: now,
    });
    // 🎬 리플레이 (12-05): 릴 결과로 같은 연출 재생
    saveGameReplay(db, {
      id: winRecord?.id || newPlayId(now),
      game: 'slot',
      won,
      member,
      boxLabel: winRecord?.boxLabel || `777 슬롯머신 꽝 (${reels.join(' ')})`,
      data: { reels, rewardAmount },
      now,
      winIds: winRecord ? [winRecord.id] : [],
    }).catch((e) => console.warn('slot replay', e?.message));

    if (won && winSymbol) {
      try {
        const { token: teleToken, chatId: teleChatId } = getTelegramConfig();
        const kstDate = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
        const telegramText =
          `🎰 <b>[AIAL Winner] 777 슬롯머신 잭팟!</b>\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>당첨 멤버:</b> <b>${member}</b>\n` +
          `🎉 <b>결과:</b> ${winSymbol.label}${winSymbol.label}${winSymbol.label}\n` +
          `🎁 <b>획득 보상:</b> ${rewardAmount} SOL\n` +
          `⏰ <b>당첨 일시:</b> ${kstDate} (KST)\n` +
          `━━━━━━━━━━━━━━━━━━`;
        const teleResp = await fetch(`https://api.telegram.org/bot${teleToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: teleChatId, text: telegramText, parse_mode: 'HTML' }),
          signal: AbortSignal.timeout(5000),
        });
        if (!teleResp.ok) {
          console.warn('Telegram slot win alert failed:', await teleResp.text());
        }
      } catch (teleErr) {
        console.error('Telegram slot win alert error:', teleErr);
      }
    }

    const ticketsByMember = await getAllMemberTicketBalances(db);

    return NextResponse.json({
      success: true,
      won,
      reels,
      rewardAmount,
      winRecord,
      ticketsByMember,
    });
  } catch (error: any) {
    console.error('Failed to process slot gacha:', error);
    return NextResponse.json(
      { success: false, message: '슬롯머신 처리 중 오류가 발생했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
