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

// 캡슐토이(#15): 통 내부 실물 캡슐 1회·2회·3회 연속 뽑기 (동일 확률 균등 추첨)
const CAPSULE_BASE_REWARD_AMOUNT = scaleGachaSol(0.005); // 시즌2: 0.0005 SOL (황금 ×2, 무지개 ×5)

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const member: string = typeof body?.member === 'string' ? body.member.trim() : '';
    const machineIndex = normalizeMachineIndex(body?.machineIndex, 14);
    const ticketsUsedRaw = Number(body?.ticketsUsed);
    const requestedCount = [1, 2, 3].includes(ticketsUsedRaw) ? ticketsUsedRaw : 1;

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

    const initialState = await getOrInitMachineState(db, machineIndex);
    const initStats = getCapsulePoolStats(initialState.items || []);
    if (initStats.prizeCount <= 0 || initStats.total <= 0) {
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

    const desiredPulls = Math.min(requestedCount, initStats.total);

    // 요청 회차만큼 가챠권 선차감 (남은 당첨 상품 소진으로 덜 뽑으면 차액 자동 환불)
    const ticketRes = await db.collection('gacha_tickets').findOneAndUpdate(
      { _id: member as any, tickets: { $gte: desiredPulls } },
      { $inc: { tickets: -desiredPulls }, $set: { updatedAt: now } },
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
              : `${member}님의 보유 가챠권(${curTickets}장)보다 많은 ${desiredPulls}회 연속 뽑기는 할 수 없습니다.`,
        },
        { status: 400 }
      );
    }

    const col = db.collection('gacha_machine');
    const draws: Array<{
      pickedId: string;
      key: string;
      name: string;
      rarity: string | null;
      won: boolean;
      rewardAmount: number;
      winRecord: GachaWinRecord | null;
    }> = [];
    const winRecords: GachaWinRecord[] = [];
    let updatedMachineDoc: any = null;

    for (let step = 0; step < desiredPulls; step++) {
      let stepPicked: GachaBoxItem | null = null;
      let stepDoc: any = null;

      for (let retry = 0; retry < 4; retry++) {
        const latestDoc = (await col.findOne({ _id: docId as any })) as any;
        const currentItems: GachaBoxItem[] = Array.isArray(latestDoc?.items) ? latestDoc.items : [];
        const curStats = getCapsulePoolStats(currentItems);
        if (curStats.prizeCount <= 0 || currentItems.length === 0) {
          break;
        }
        const candidate = currentItems[Math.floor(Math.random() * currentItems.length)];
        const cInfo = getCapsulePoolInfo(candidate);
        const nextStats = getCapsulePoolStats(currentItems.filter((it) => it.id !== candidate.id));
        const rLbl = cInfo.isMiss ? '' : getRarityLabel(candidate.rarity);
        const summary = !cInfo.isMiss
          ? `🎁 [${machineIndex + 1}번] ${member}님 ${rLbl ? rLbl + ' ' : ''}${cInfo.name} 당첨! (남은 당첨 ${nextStats.prizeCount} · 꽝 ${nextStats.missCount})`
          : `[${machineIndex + 1}번] ${member}님 캡슐토이 꽝 (남은 당첨 ${nextStats.prizeCount} · 꽝 ${nextStats.missCount})`;

        const pulled = (await col.findOneAndUpdate(
          { _id: docId as any, 'items.id': candidate.id },
          {
            $pull: { items: { id: candidate.id } } as any,
            $set: {
              lastPlayedBy: member,
              lastPlayedAt: now + step,
              lastActionSummary: summary,
              updatedAt: now + step,
            },
          },
          { returnDocument: 'after' }
        )) as any;

        if (pulled) {
          stepPicked = candidate;
          stepDoc = pulled;
          break;
        }
      }

      if (!stepPicked || !stepDoc) break;
      updatedMachineDoc = stepDoc;

      const info = getCapsulePoolInfo(stepPicked);
      const won = !info.isMiss;
      const rarity = won ? (stepPicked.rarity || null) : null;
      const mult = won ? getRarityMultiplier(stepPicked.rarity) : 0;
      const rewardAmount = won ? Number((CAPSULE_BASE_REWARD_AMOUNT * mult).toFixed(6)) : 0;
      const rarityLabel = getRarityLabel(stepPicked.rarity);

      let winRecord: GachaWinRecord | null = null;
      if (won) {
        winRecord = {
          id: `gwin_${now}_${step}_${Math.random().toString(36).substring(2, 7)}`,
          member,
          boxId: stepPicked.id,
          boxLabel: rarityLabel ? `${rarityLabel} ${info.name} 캡슐토이 당첨 (#15)` : `${info.name} 캡슐토이 당첨 (#15)`,
          colorTheme: info.colorTheme,
          rewardType: 'SOL',
          rewardAmount,
          ...(stepPicked.rarity ? { rarity: stepPicked.rarity } : {}),
          unboxed: true,
          claimStatus: 'unclaimed',
          notified: false,
          createdAt: now + step,
        };
        await db.collection('gacha_wins').insertOne({ ...winRecord, _id: winRecord.id as any });
        winRecords.push(winRecord);
      }

      draws.push({
        pickedId: stepPicked.id,
        key: info.key,
        name: info.name,
        rarity,
        won,
        rewardAmount,
        winRecord,
      });

      // 방금 당첨으로 통 안 당첨 상품이 0개가 되었으면 즉시 연속 뽑기 종료 (남은 횟수 환불)
      const afterStats = getCapsulePoolStats(updatedMachineDoc.items || []);
      if (afterStats.prizeCount <= 0) break;
    }

    const actualPulls = draws.length;
    const refundedTickets = Math.max(0, desiredPulls - actualPulls);
    if (refundedTickets > 0) {
      await grantGachaTickets(db, member, refundedTickets);
    }

    if (actualPulls === 0 || !updatedMachineDoc) {
      return NextResponse.json(
        {
          success: false,
          soldOut: true,
          message: '캡슐통의 당첨 상품이 모두 소진되어 가챠권을 돌려드렸습니다!',
          ticketsByMember: await getAllMemberTicketBalances(db),
        },
        { status: 400 }
      );
    }

    await db.collection('gacha_tickets').updateOne(
      { _id: member as any },
      { $inc: { totalPlayed: actualPulls, totalWins: winRecords.length }, $set: { updatedAt: now } }
    );

    const remainingStats = getCapsulePoolStats(updatedMachineDoc.items || []);
    const totalReward = Number(draws.reduce((s, d) => s + d.rewardAmount, 0).toFixed(6));
    const anyWon = winRecords.length > 0;
    const winSummaryText = winRecords
      .map((w) => w.boxLabel.replace(' 캡슐토이 당첨 (#15)', ''))
      .join(', ');

    const actionSummary = anyWon
      ? `🎁 [${machineIndex + 1}번 가챠판] ${member}님 캡슐토이 ${actualPulls}회 뽑기 → ${winSummaryText} 당첨! (+${totalReward} SOL · 남은 당첨 ${remainingStats.prizeCount} / 꽝 ${remainingStats.missCount})`
      : `[${machineIndex + 1}번 가챠판] ${member}님 캡슐토이 ${actualPulls}회 뽑기 - 꽝 ${actualPulls}개 소진 (남은 당첨 ${remainingStats.prizeCount} / 꽝 ${remainingStats.missCount})`;

    await recordGachaLog(db, {
      type: 'capsule',
      member,
      message: actionSummary,
      meta: {
        machineIndex,
        machineLabel,
        ticketsUsed: actualPulls,
        refundedTickets,
        won: anyWon,
        draws: draws.map((d) => ({ pickedId: d.pickedId, key: d.key, rarity: d.rarity, won: d.won, rewardAmount: d.rewardAmount })),
        remainingPrizeCount: remainingStats.prizeCount,
        remainingMissCount: remainingStats.missCount,
      },
      createdAt: now,
    });

    const primaryDraw = draws.find((d) => d.won) || draws[draws.length - 1];
    saveGameReplay(db, {
      id: winRecords[0]?.id || newPlayId(now),
      game: 'capsule',
      won: anyWon,
      member,
      boxLabel: anyWon ? `${winSummaryText} (${actualPulls}회)` : `캡슐토이 꽝 (${actualPulls}회)`,
      data: {
        ticketsUsed: actualPulls,
        won: anyWon,
        prizeKey: primaryDraw.key,
        rarity: primaryDraw.rarity,
        pickedId: primaryDraw.pickedId,
        rewardAmount: totalReward,
        draws: draws.map((d) => ({ pickedId: d.pickedId, key: d.key, name: d.name, rarity: d.rarity, won: d.won, rewardAmount: d.rewardAmount })),
      },
      now,
      machineIndex,
      winIds: winRecords.map((w) => w.id),
    }).catch((e) => console.warn('capsule replay', e?.message));

    if (anyWon) {
      try {
        const { token: teleToken, chatId: teleChatId } = getTelegramConfig();
        const kstDate = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
        const telegramText =
          `🎉 <b>[AIAL Winner] 캡슐토이 당첨 알림!</b>\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>당첨 멤버:</b> <b>${member}</b>\n` +
          `🎁 <b>획득 상품:</b> ${winSummaryText} (총 +${totalReward} SOL)\n` +
          `🎟️ <b>연속 뽑기:</b> ${actualPulls}회${refundedTickets > 0 ? ` (소진 환불 ${refundedTickets}장)` : ''}\n` +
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
      won: anyWon,
      draws,
      capsule: {
        id: primaryDraw.pickedId,
        key: primaryDraw.key,
        name: primaryDraw.name,
        rarity: primaryDraw.rarity,
      },
      rewardAmount: totalReward,
      refundedTickets,
      winRecord: winRecords[0] || null,
      winRecords,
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
