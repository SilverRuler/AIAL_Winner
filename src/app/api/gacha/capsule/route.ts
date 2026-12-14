import {
  getCapsulePoolInfo,
  getCapsulePoolStats,
  getMachineDocId,
  getMachineLabel,
  getRarityLabel,
  getRarityMultiplier,
  isCapsuleSlot,
  normalizeMachineIndex,
  scaleGachaSol,
} from '@/constants/gacha';
import { NextRequest, NextResponse } from 'next/server';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import { getDatabase } from '@/lib/mongodb';
import { GachaBoxItem, GachaWinRecord } from '@/types/gacha';
import {
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getOrInitMachineState,
  getTelegramConfig,
  grantGachaTickets,
  recordGachaLog,
  sanitizeMachineForClient,
} from '@/lib/gachaServer';

// 캡슐토이(#15) 유한 풀 가중치: 가챠권이 많을수록 당첨 캡슐이 뽑힐 가중치 상승
const CAPSULE_PRIZE_WEIGHTS: Record<number, number> = { 1: 1, 2: 2.5, 3: 4 };
const CAPSULE_BASE_REWARD_AMOUNT = scaleGachaSol(0.005); // 시즌2: 0.0005 SOL (황금 ×2, 무지개 ×5)

function pickWeightedCapsule(items: GachaBoxItem[], prizeWeight: number): GachaBoxItem {
  let totalWeight = 0;
  const weights = items.map((it) => {
    const info = getCapsulePoolInfo(it);
    const w = info.isMiss ? 1 : prizeWeight;
    totalWeight += w;
    return w;
  });
  let r = Math.random() * totalWeight;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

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
    const docId = getMachineDocId(machineIndex);
    const machineLabel = getMachineLabel(machineIndex);

    const machineOps = await getGachaMachineOps(db);
    if (machineOps.suspended || (machineOps.suspendedMachines || []).includes(machineIndex)) {
      return NextResponse.json(
        { success: false, suspended: true, message: '현재 캡슐토이 가챠판이 운영 중단(점검중) 상태입니다.' },
        { status: 503 }
      );
    }

    // 유한 캡슐 풀 확보 (기존 1개 더미 문서면 자동 마이그레이션 포함)
    const initialState = await getOrInitMachineState(db, machineIndex);
    const initStats = getCapsulePoolStats(initialState.items || []);
    if (initStats.prizeCount <= 0) {
      return NextResponse.json(
        {
          success: false,
          soldOut: true,
          message: '캡슐통의 당첨 상품이 모두 소진되었습니다! 다음 리필 시간(또는 관리자 리필)을 기다려 주세요.',
          machine: sanitizeMachineForClient(initialState),
        },
        { status: 400 }
      );
    }

    // 가챠권 원자적 차감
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

    // 남은 캡슐 중 1개를 원자적으로 꺼냄 (동시 요청 시 최대 4회 재시도)
    const col = db.collection('gacha_machine');
    const prizeWeight = CAPSULE_PRIZE_WEIGHTS[ticketsUsed] ?? 1;
    let pickedItem: GachaBoxItem | null = null;
    let updatedMachineDoc: any = null;

    for (let attempt = 0; attempt < 4; attempt++) {
      const latestDoc = (await col.findOne({ _id: docId as any })) as any;
      const currentItems: GachaBoxItem[] = Array.isArray(latestDoc?.items) ? latestDoc.items : [];
      const curStats = getCapsulePoolStats(currentItems);
      if (curStats.prizeCount <= 0 || currentItems.length === 0) {
        await grantGachaTickets(db, member, ticketsUsed);
        return NextResponse.json(
          {
            success: false,
            soldOut: true,
            message: '캡슐통의 당첨 상품이 방금 모두 소진되어 가챠권을 돌려드렸습니다!',
            ticketsByMember: await getAllMemberTicketBalances(db),
          },
          { status: 400 }
        );
      }

      const candidate = pickWeightedCapsule(currentItems, prizeWeight);
      const info = getCapsulePoolInfo(candidate);
      const nextStats = getCapsulePoolStats(currentItems.filter((it) => it.id !== candidate.id));
      const rarityLabel = info.isMiss ? '' : getRarityLabel(candidate.rarity);
      const pullSummary = !info.isMiss
        ? `🎁 [${machineIndex + 1}번] ${member}님 ${rarityLabel ? rarityLabel + ' ' : ''}${info.name} 당첨! (남은 상품 ${nextStats.prizeCount} · 꽝 ${nextStats.missCount})`
        : `[${machineIndex + 1}번] ${member}님 캡슐토이 꽝 (남은 상품 ${nextStats.prizeCount} · 꽝 ${nextStats.missCount})`;

      const pulled = (await col.findOneAndUpdate(
        { _id: docId as any, 'items.id': candidate.id },
        {
          $pull: { items: { id: candidate.id } } as any,
          $set: {
            lastPlayedBy: member,
            lastPlayedAt: now,
            lastActionSummary: pullSummary,
            updatedAt: now,
          },
        },
        { returnDocument: 'after' }
      )) as any;

      if (pulled) {
        pickedItem = candidate;
        updatedMachineDoc = pulled;
        break;
      }
    }

    if (!pickedItem || !updatedMachineDoc) {
      await grantGachaTickets(db, member, ticketsUsed);
      return NextResponse.json(
        { success: false, message: '다른 플레이어와 겹쳤습니다. 가챠권을 복구했으니 다시 시도해 주세요.' },
        { status: 409 }
      );
    }

    const info = getCapsulePoolInfo(pickedItem);
    const won = !info.isMiss;
    const rarity = won ? pickedItem.rarity : undefined;
    const mult = won ? getRarityMultiplier(rarity) : 0;
    const rewardAmount = won ? Number((CAPSULE_BASE_REWARD_AMOUNT * mult).toFixed(6)) : 0;
    const rarityLabel = getRarityLabel(rarity);
    const remainingStats = getCapsulePoolStats(updatedMachineDoc.items || []);

    const winRatePct = Math.round(
      ((remainingStats.prizeCount + (won ? 1 : 0)) * prizeWeight) /
        Math.max(1, (remainingStats.prizeCount + (won ? 1 : 0)) * prizeWeight + remainingStats.missCount + (won ? 0 : 1)) *
        100
    );

    let winRecord: GachaWinRecord | null = null;
    if (won) {
      await db.collection('gacha_tickets').updateOne(
        { _id: member as any },
        { $inc: { totalWins: 1 }, $set: { updatedAt: now } }
      );
      winRecord = {
        id: `gwin_${now}_${Math.random().toString(36).substring(2, 7)}`,
        member,
        boxId: pickedItem.id,
        boxLabel: rarityLabel ? `${rarityLabel} ${info.name} 캡슐토이 당첨 (#15)` : `${info.name} 캡슐토이 당첨 (#15)`,
        colorTheme: info.colorTheme,
        rewardType: 'SOL',
        rewardAmount,
        ...(rarity ? { rarity } : {}),
        unboxed: true,
        claimStatus: 'unclaimed',
        notified: false,
        createdAt: now,
      };
      await db.collection('gacha_wins').insertOne({ ...winRecord, _id: winRecord.id as any });
    }

    const actionSummary = won
      ? `🎁 [${machineIndex + 1}번 가챠판] ${member}님이 캡슐토이에서 ${rarityLabel ? rarityLabel + ' ' : ''}${info.name} 당첨! (+${rewardAmount} SOL · 남은 상품 ${remainingStats.prizeCount} / 꽝 ${remainingStats.missCount})`
      : `[${machineIndex + 1}번 가챠판] ${member}님이 캡슐토이 도전 - 꽝 소진 (남은 상품 ${remainingStats.prizeCount} / 꽝 ${remainingStats.missCount})`;

    await recordGachaLog(db, {
      type: 'capsule',
      member,
      message: actionSummary,
      meta: {
        machineIndex,
        machineLabel,
        ticketsUsed,
        winRate: winRatePct,
        won,
        prizeKey: info.key,
        rarity: rarity || null,
        pickedId: pickedItem.id,
        remainingPrizeCount: remainingStats.prizeCount,
        remainingMissCount: remainingStats.missCount,
      },
      createdAt: now,
    });

    saveGameReplay(db, {
      id: winRecord?.id || newPlayId(now),
      game: 'capsule',
      won,
      member,
      boxLabel: won ? `${rarityLabel ? rarityLabel + ' ' : ''}${info.name} 캡슐토이 당첨` : '캡슐토이 꽝',
      data: {
        ticketsUsed,
        winRate: winRatePct,
        won,
        prizeKey: info.key,
        rarity: rarity || null,
        pickedId: pickedItem.id,
        rewardAmount,
      },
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
          `🎁 <b>획득 상품:</b> ${rarityLabel ? rarityLabel + ' ' : ''}${info.name} 캡슐 (${rewardAmount} SOL)\n` +
          `🎟️ <b>사용 가챠권:</b> ${ticketsUsed}장 (당시 확률 ${winRatePct}%)\n` +
          `📦 <b>남은 캡슐:</b> 당첨 ${remainingStats.prizeCount}개 · 꽝 ${remainingStats.missCount}개\n` +
          `⏰ <b>당첨 일시:</b> ${kstDate} (KST)\n` +
          `━━━━━━━━━━━━━━━━━━`;
        await fetch(`https://api.telegram.org/bot${teleToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: teleChatId, text: telegramText, parse_mode: 'HTML' }),
          signal: AbortSignal.timeout(5000),
        }).catch(() => {});
      } catch {}
    }

    const ticketsByMember = await getAllMemberTicketBalances(db);

    return NextResponse.json({
      success: true,
      won,
      capsule: {
        id: pickedItem.id,
        key: info.key,
        name: info.name,
        rarity: rarity || null,
      },
      rewardAmount,
      winRecord,
      ticketsByMember,
      machine: sanitizeMachineForClient(updatedMachineDoc),
      remaining: remainingStats,
    });
  } catch (error: any) {
    console.error('Failed to process capsule gacha:', error);
    return NextResponse.json(
      { success: false, message: '캡슐토이 처리 중 오류가 발생했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
