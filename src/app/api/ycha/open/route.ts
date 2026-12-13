import { randomInt } from 'crypto';
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, jsonNoStore, kstDate } from '@/lib/arcade';
import { acquireMemberSolLock, getGachaMachineOps, getTelegramConfig, recordGachaLog, releaseMemberSolLock } from '@/lib/gachaServer';
import {
  YCHA_CARDS,
  YCHA_GUARANTEE_NEW_COST,
  YCHA_PACKS,
  YCHA_SETS,
  YCHA_SOL_BUNDLES,
  YCHA_TIERS,
  YCHA_XR_COUNT,
  type YchaCardDef,
  type YchaPackKey,
} from '@/lib/ychaCatalog';
import {
  getDailyCardForDate,
  getMemberAvailableSol,
  getOrInitYchaProfile,
  rollCardFromPack,
  roundSol,
} from '@/lib/ychaServer';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const peek = await request.clone().json().catch(() => ({}));
  const body = peek;
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;

  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);

  const ops = await getGachaMachineOps(db);
  if (ops.suspended) {
    return jsonNoStore({ success: false, suspended: true, message: '현재 점검 중이라 Y챠를 이용할 수 없습니다.' }, 503);
  }

  const member = auth.member;
  const mode = String(body?.mode || 'sol_pack'); // 'sol_pack' | 'daily' | 'guarantee_new' | 'pick_card'
  const lockToken = await acquireMemberSolLock(db, member);
  if (!lockToken) {
    return jsonNoStore({ success: false, message: '이미 처리 중인 요청이 있습니다. 잠시 후 다시 시도해 주세요.' }, 429);
  }

  try {
    const now = Date.now();
    const today = kstDate(now);
    const profile = await getOrInitYchaProfile(db, member);
    const cardsMap = { ...(profile.cards || {}) };
    let drawn: Array<{ card: YchaCardDef; isNew: boolean; newCount: number; gainedPts: number; justXr: boolean }> = [];
    let totalGainedPts = 0;
    let solSpent = 0;
    let pointsSpent = 0;
    let packsDelta = 0;
    let markDaily = false;

    if (mode === 'daily') {
      if (profile.dailyDates.includes(today)) {
        return jsonNoStore({ success: false, message: '오늘의 데일리 카드는 이미 수령했습니다.' }, 400);
      }
      const card = getDailyCardForDate(today);
      const prev = cardsMap[card.id]?.count || 0;
      const tierDef = YCHA_TIERS[card.tier];
      const gainedPts = prev === 0 ? tierDef.newPts : tierDef.dupPts;
      const newCount = prev + 1;
      cardsMap[card.id] = { count: newCount, firstAt: cardsMap[card.id]?.firstAt || now, lastAt: now };
      drawn.push({ card, isNew: prev === 0, newCount, gainedPts, justXr: prev < YCHA_XR_COUNT && newCount >= YCHA_XR_COUNT });
      totalGainedPts += gainedPts;
      markDaily = true;
    } else if (mode === 'guarantee_new') {
      if ((profile.points || 0) < YCHA_GUARANTEE_NEW_COST) {
        return jsonNoStore({ success: false, message: `Y포인트가 부족합니다. (${YCHA_GUARANTEE_NEW_COST} pt 필요)` }, 402);
      }
      const unowned = YCHA_CARDS.filter((c) => !c.fusionOnly && (cardsMap[c.id]?.count || 0) === 0);
      if (unowned.length === 0) {
        return jsonNoStore({ success: false, message: '이미 모든 카드를 수집했습니다! 축하합니다!' }, 400);
      }
      const weights = unowned.map((c) => Math.max(1, Math.round(YCHA_TIERS[c.tier].rate * 100)));
      const sum = weights.reduce((a, b) => a + b, 0);
      let r = randomInt(sum);
      let picked = unowned[unowned.length - 1];
      for (let i = 0; i < unowned.length; i++) {
        if (r < weights[i]) {
          picked = unowned[i];
          break;
        }
        r -= weights[i];
      }
      const tierDef = YCHA_TIERS[picked.tier];
      const gainedPts = tierDef.newPts;
      cardsMap[picked.id] = { count: 1, firstAt: now, lastAt: now };
      drawn.push({ card: picked, isNew: true, newCount: 1, gainedPts, justXr: false });
      totalGainedPts += gainedPts;
      pointsSpent = YCHA_GUARANTEE_NEW_COST;
    } else if (mode === 'pick_card') {
      const cardId = String(body?.cardId || '');
      const card = YCHA_CARDS.find((c) => c.id === cardId);
      if (!card) return jsonNoStore({ success: false, message: '없는 카드입니다.' }, 400);
      if (card.fusionOnly) return jsonNoStore({ success: false, message: '합성 전용 카드는 지명 교환할 수 없습니다.' }, 400);
      const cost = YCHA_TIERS[card.tier].pickCost;
      if ((profile.points || 0) < cost) {
        return jsonNoStore({ success: false, message: `Y포인트가 부족합니다. (${cost} pt 필요)` }, 402);
      }
      const prev = cardsMap[card.id]?.count || 0;
      const newCount = prev + 1;
      cardsMap[card.id] = { count: newCount, firstAt: cardsMap[card.id]?.firstAt || now, lastAt: now };
      drawn.push({ card, isNew: prev === 0, newCount, gainedPts: 0, justXr: prev < YCHA_XR_COUNT && newCount >= YCHA_XR_COUNT });
      pointsSpent = cost;
    } else if (mode === 'sol_pack') {
      const packId = (String(body?.packId || 'all') as YchaPackKey);
      const packDef = YCHA_PACKS.find((p) => p.key === packId);
      if (!packDef) return jsonNoStore({ success: false, message: '존재하지 않는 팩입니다.' }, 400);
      if (packDef.unlockCost > 0 && !(profile.unlockedPacks || []).includes(packId)) {
        return jsonNoStore({ success: false, message: `[${packDef.title}]은(는) 먼저 ${packDef.unlockCost} pt로 해금해야 합니다.` }, 403);
      }
      const count = Number(body?.count || 1);
      const bundle = YCHA_SOL_BUNDLES.find((b) => b.count === count);
      if (!bundle) return jsonNoStore({ success: false, message: '지원하지 않는 팩 수량입니다. (1 / 5 / 10팩)' }, 400);

      const av = await getMemberAvailableSol(db, member);
      if (av.sol + 1e-9 < bundle.solCost) {
        return jsonNoStore(
          { success: false, message: `가챠 SOL이 부족합니다. (필요 ${bundle.solCost} SOL · 현재 보유 ${av.sol} SOL)` },
          402
        );
      }

      const exCount = await db.collection('gacha_sol_exchanges').countDocuments({ member });
      try {
        await db.collection('gacha_sol_exchanges').insertOne({
          _id: `${member}_solex_${exCount + 1}` as any,
          id: `ychasol_${now}_${randomInt(10000, 99999)}`,
          member,
          solUsed: bundle.solCost,
          ticketsGranted: 0,
          kind: 'ycha',
          item: `${packId}:${bundle.count}`,
          totalEarnedSolAtExchange: av.earned,
          availableSolAfter: roundSol(av.sol - bundle.solCost),
          createdAt: now,
          date: new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19),
        } as any);
      } catch (e: any) {
        if (e?.code === 11000) return jsonNoStore({ success: false, message: '결제 충돌이 발생했습니다. 잠시 후 다시 시도해주세요.' }, 409);
        throw e;
      }

      solSpent = bundle.solCost;
      packsDelta = bundle.count;

      for (let i = 0; i < bundle.totalCards; i++) {
        let minTier: any = undefined;
        if (bundle.count === 5 && i === bundle.totalCards - 1) minTier = 'SR';
        if (bundle.count === 10 && i === bundle.totalCards - 1) minTier = 'SSR';
        const card = rollCardFromPack(packId, minTier);
        const prev = cardsMap[card.id]?.count || 0;
        const newCount = prev + 1;
        const tierDef = YCHA_TIERS[card.tier];
        const gainedPts = prev === 0 ? tierDef.newPts : tierDef.dupPts;
        cardsMap[card.id] = { count: newCount, firstAt: cardsMap[card.id]?.firstAt || now, lastAt: now };
        drawn.push({
          card,
          isNew: prev === 0,
          newCount,
          gainedPts,
          justXr: prev < YCHA_XR_COUNT && newCount >= YCHA_XR_COUNT,
        });
        totalGainedPts += gainedPts;
      }
    } else {
      return jsonNoStore({ success: false, message: '알 수 없는 모드입니다.' }, 400);
    }

    // Check newly completed sets & auto-grant set bonus points once
    const claimedSets = [...(profile.claimedSets || [])];
    const newlyCompletedSets: Array<{ id: string; name: string; rewardPts: number; titleReward: string }> = [];
    for (const s of YCHA_SETS) {
      if (!claimedSets.includes(s.id) && s.cardIds.every((cid) => (cardsMap[cid]?.count || 0) > 0)) {
        claimedSets.push(s.id);
        totalGainedPts += s.rewardPts;
        newlyCompletedSets.push({ id: s.id, name: s.name, rewardPts: s.rewardPts, titleReward: s.titleReward });
      }
    }

    const nextPoints = Math.max(0, (profile.points || 0) - pointsSpent + totalGainedPts);
    const nextDailyDates = markDaily ? [...profile.dailyDates, today].slice(-60) : profile.dailyDates;

    await db.collection('ycha_profiles').updateOne(
      { _id: member as any },
      {
        $set: {
          member,
          points: nextPoints,
          cards: cardsMap,
          claimedSets,
          dailyDates: nextDailyDates,
          updatedAt: now,
        },
        $inc: {
          totalPacksOpened: packsDelta,
          totalCardsDrawn: drawn.length,
          totalSolSpent: solSpent,
        },
      },
      { upsert: true }
    );

    const bestCard = drawn.reduce((best, cur) => {
      const order = ['MR', 'LR', 'UR', 'SSR', 'SR', 'R', 'N'];
      return order.indexOf(cur.card.tier) < order.indexOf(best.card.tier) ? cur : best;
    }, drawn[0]);

    const logText =
      mode === 'daily'
        ? `📅 ${member}님이 오늘의 데일리 카드 [${bestCard.card.tier}] ${bestCard.card.name} 수령!`
        : mode === 'guarantee_new'
        ? `🎯 ${member}님이 미보유 확정 뽑기로 [${bestCard.card.tier}] ${bestCard.card.name} 획득!`
        : mode === 'pick_card'
        ? `💎 ${member}님이 최애 지명 교환으로 [${bestCard.card.tier}] ${bestCard.card.name} 영입!`
        : `🃏 ${member}님이 ${packsDelta}팩(${solSpent} SOL) 오픈 → 최고 [${bestCard.card.tier}] ${bestCard.card.name}!`;

    await db.collection('ycha_logs').insertOne({
      _id: `ylog_${now}_${randomInt(1000, 9999)}` as any,
      member,
      text: logText,
      tier: bestCard.card.tier,
      createdAt: now,
    });

    if (solSpent > 0 || bestCard.card.tier === 'LR' || bestCard.card.tier === 'UR') {
      await recordGachaLog(db, {
        type: 'ycha' as any,
        member,
        message: `[Y챠] ${logText}`,
        meta: { mode, packsDelta, solSpent, topTier: bestCard.card.tier, topCard: bestCard.card.name },
        createdAt: now,
      }).catch(() => {});
    }

    if (mode === "sol_pack" && drawn.length > 0) {
      const { token: teleToken, chatId: teleChatId } = getTelegramConfig();
      if (teleToken && teleChatId) {
        const packDef = YCHA_PACKS.find((p) => p.key === String(body?.packId || "all"));
        const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const order = ["LR", "UR", "SSR", "SR", "R", "N"];
        const tierCounts = order
          .map((t) => {
            const n = drawn.filter((d) => d.card.tier === t).length;
            return n > 0 ? `${t}×${n}` : null;
          })
          .filter(Boolean)
          .join(" · ");
        const xrHits = drawn.filter((d) => d.justXr).map((d) => d.card.name);
        const extraLines = [
          xrHits.length > 0 ? `🖤 <b>XR 각성:</b> ${esc(xrHits.join(", "))}` : null,
          newlyCompletedSets.length > 0 ? `🏅 <b>세트 완성:</b> ${esc(newlyCompletedSets.map((s) => s.name).join(", "))}` : null,
        ].filter(Boolean).join("\n");
        const kstNow = new Date(now + 9 * 3600_000).toISOString().replace("T", " ").slice(0, 19);
        const tgText =
          `🃏 <b>[Y챠 카드 개봉 알림]</b>\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>플레이어:</b> ${esc(member)}\n` +
          `📦 <b>개봉 팩:</b> ${esc(packDef?.title || "카드 팩")} ${packsDelta}팩 (${drawn.length}장 · ${solSpent} SOL)\n` +
          `✨ <b>최고 카드:</b> [${bestCard.card.tier}] ${esc(bestCard.card.name)} (${esc(bestCard.card.subs)})\n` +
          `📊 <b>등급 분포:</b> ${esc(tierCounts)}\n` +
          (extraLines ? `${extraLines}\n` : "") +
          `⏰ ${kstNow} (KST)`;
        await fetch(`https://api.telegram.org/bot${teleToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: teleChatId, text: tgText, parse_mode: "HTML" }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => {});
      }
    }

    const updatedSol = await getMemberAvailableSol(db, member);
    return jsonNoStore({
      success: true,
      drawn,
      gainedPts: totalGainedPts,
      pointsSpent,
      solSpent,
      points: nextPoints,
      availableSol: updatedSol.sol,
      newlyCompletedSets,
    });
  } finally {
    await releaseMemberSolLock(db, member, lockToken).catch(() => {});
  }
}
