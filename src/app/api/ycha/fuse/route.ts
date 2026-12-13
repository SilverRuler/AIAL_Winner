import { randomInt } from "crypto";
import { NextRequest } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { arcadeAuth, jsonNoStore } from "@/lib/arcade";
import { acquireMemberSolLock, getTelegramConfig, recordGachaLog, releaseMemberSolLock } from "@/lib/gachaServer";
import {
  computeCardPower,
  YCHA_CARDS,
  YCHA_MYTHIC_RECIPES,
  YCHA_SETS,
  YCHA_TIER_SYNTH_RULES,
  YCHA_TIERS,
  YCHA_XR_COUNT,
  type YchaCardDef,
} from "@/lib/ychaCatalog";
import { getOrInitYchaProfile } from "@/lib/ychaServer";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;

  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: "DB 연결 실패" }, 500);

  const member = auth.member;
  const mode = String(body?.mode || "");

  const lockToken = await acquireMemberSolLock(db, member);
  if (!lockToken) return jsonNoStore({ success: false, message: "요청이 몰렸습니다. 잠시 후 다시 시도하세요." }, 429);

  try {
    const now = Date.now();
    const profile = await getOrInitYchaProfile(db, member);
    const cardsMap = { ...(profile.cards || {}) };
    let resultCard: YchaCardDef;
    let spentPts = 0;
    let consumedNames: string[] = [];

    if (mode === "tier_up") {
      const sourceIds: string[] = Array.isArray(body?.sourceIds) ? body.sourceIds.map((x: unknown) => String(x)) : [];
      if (sourceIds.length < 3 || sourceIds.length > 4) {
        return jsonNoStore({ success: false, message: "합성 재료를 올바르게 선택하세요." }, 400);
      }
      const firstDef = YCHA_CARDS.find((c) => c.id === sourceIds[0]);
      if (!firstDef) return jsonNoStore({ success: false, message: "존재하지 않는 재료 카드입니다." }, 400);
      const rule = YCHA_TIER_SYNTH_RULES.find((r) => r.fromTier === firstDef.tier);
      if (!rule) return jsonNoStore({ success: false, message: "LR/MR 등급은 승급 합성이 불가능합니다. 초월 합성을 이용하세요." }, 400);
      if (sourceIds.length !== rule.materialCount) {
        return jsonNoStore({ success: false, message: `${rule.fromTier} 등급 승급 합성에는 정확히 ${rule.materialCount}장이 필요합니다.` }, 400);
      }

      const needById = new Map<string, number>();
      for (const sid of sourceIds) {
        const cdef = YCHA_CARDS.find((c) => c.id === sid);
        if (!cdef || cdef.tier !== rule.fromTier) {
          return jsonNoStore({ success: false, message: `모든 재료가 ${rule.fromTier} 등급이어야 합니다.` }, 400);
        }
        needById.set(sid, (needById.get(sid) || 0) + 1);
      }
      for (const [sid, need] of needById.entries()) {
        if ((cardsMap[sid]?.count || 0) < need) {
          return jsonNoStore({ success: false, message: "선택한 재료 카드 수량이 부족합니다." }, 400);
        }
      }
      if ((profile.points || 0) < rule.ptsCost) {
        return jsonNoStore({ success: false, message: `Y포인트가 부족합니다. (${rule.ptsCost} pt 필요)` }, 402);
      }

      for (const [sid, need] of needById.entries()) {
        const cur = { ...(cardsMap[sid] || { count: 0, firstAt: now, lastAt: now }) };
        cur.count = Math.max(0, cur.count - need);
        if (cur.count === 0) {
          cur.level = 0;
          cur.failBonus = 0;
        }
        cardsMap[sid] = cur;
        const cd = YCHA_CARDS.find((x) => x.id === sid);
        if (cd) consumedNames.push(`${cd.name}×${need}`);
      }

      const pool = YCHA_CARDS.filter((c) => c.tier === rule.toTier && !c.fusionOnly);
      resultCard = pool[randomInt(pool.length)];
      spentPts = rule.ptsCost;
    } else if (mode === "mythic") {
      const recipeId = String(body?.recipeId || "");
      const recipe = YCHA_MYTHIC_RECIPES.find((r) => r.id === recipeId);
      if (!recipe) return jsonNoStore({ success: false, message: "존재하지 않는 초월 합성 레시피입니다." }, 400);

      for (const mid of recipe.materialCardIds) {
        if ((cardsMap[mid]?.count || 0) < 1) {
          const mdef = YCHA_CARDS.find((c) => c.id === mid);
          return jsonNoStore({ success: false, message: `재료 카드 [${mdef?.name || mid}]가 부족합니다.` }, 400);
        }
      }
      const coreLv = Number(cardsMap[recipe.coreCardId]?.level) || 0;
      if (coreLv < recipe.coreMinLevel) {
        const coreDef = YCHA_CARDS.find((c) => c.id === recipe.coreCardId);
        return jsonNoStore({
          success: false,
          message: `핵심 카드 [${coreDef?.name}]가 +${recipe.coreMinLevel}강 이상이어야 합성할 수 있습니다. (현재 +${coreLv}강)`,
        }, 400);
      }
      if ((profile.points || 0) < recipe.ptsCost) {
        return jsonNoStore({ success: false, message: `Y포인트가 부족합니다. (${recipe.ptsCost} pt 필요)` }, 402);
      }

      for (const mid of recipe.materialCardIds) {
        const cur = { ...(cardsMap[mid] || { count: 0, firstAt: now, lastAt: now }) };
        cur.count = Math.max(0, cur.count - 1);
        if (cur.count === 0) {
          cur.level = 0;
          cur.failBonus = 0;
        }
        cardsMap[mid] = cur;
        const mdef = YCHA_CARDS.find((c) => c.id === mid);
        if (mdef) consumedNames.push(mdef.name);
      }

      const resDef = YCHA_CARDS.find((c) => c.id === recipe.resultCardId);
      if (!resDef) return jsonNoStore({ success: false, message: "결과 카드 정의를 찾을 수 없습니다." }, 500);
      resultCard = resDef;
      spentPts = recipe.ptsCost;
    } else {
      return jsonNoStore({ success: false, message: "알 수 없는 합성 모드입니다." }, 400);
    }

    const prev = cardsMap[resultCard.id]?.count || 0;
    const newCount = prev + 1;
    cardsMap[resultCard.id] = {
      count: newCount,
      level: cardsMap[resultCard.id]?.level || 0,
      failBonus: cardsMap[resultCard.id]?.failBonus || 0,
      firstAt: cardsMap[resultCard.id]?.firstAt || now,
      lastAt: now,
    };

    const claimedSets = [...(profile.claimedSets || [])];
    let bonusPts = 0;
    const newlyCompletedSets: Array<{ id: string; name: string; rewardPts: number; titleReward: string }> = [];
    for (const s of YCHA_SETS) {
      if (!claimedSets.includes(s.id) && s.cardIds.every((cid) => (cardsMap[cid]?.count || 0) > 0)) {
        claimedSets.push(s.id);
        bonusPts += s.rewardPts;
        newlyCompletedSets.push({ id: s.id, name: s.name, rewardPts: s.rewardPts, titleReward: s.titleReward });
      }
    }

    const nextPoints = Math.max(0, (profile.points || 0) - spentPts + bonusPts);
    await db.collection("ycha_profiles").updateOne(
      { _id: member as any },
      { $set: { member, points: nextPoints, cards: cardsMap, claimedSets, updatedAt: now } },
      { upsert: true }
    );

    const logText =
      mode === "mythic"
        ? `🌌 ${member}님이 초월 합체로 최강의 카드 [${resultCard.tier}] ${resultCard.name} 연성 성공!`
        : `🧬 ${member}님이 카드 합성으로 [${resultCard.tier}] ${resultCard.name} 연성!`;

    await db.collection("ycha_logs").insertOne({
      _id: `ylog_${now}_${randomInt(1000, 9999)}` as any,
      member,
      text: logText,
      tier: resultCard.tier,
      createdAt: now,
    });

    if (resultCard.tier === "MR" || resultCard.tier === "LR") {
      await recordGachaLog(db, {
        type: "ycha" as any,
        member,
        message: `[Y챠] ${logText}`,
        meta: { mode, resultCard: resultCard.id, tier: resultCard.tier },
        createdAt: now,
      }).catch(() => {});

      const { token, chatId } = getTelegramConfig();
      if (token && chatId) {
        const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const pwr = computeCardPower(resultCard.basePower, cardsMap[resultCard.id]?.level || 0, newCount);
        const tgText =
          `${resultCard.tier === "MR" ? "🌌" : "🌈"} <b>[Y챠 ${resultCard.tier === "MR" ? "초월 최강 MR 합체!" : "전설 LR 합성 성공!"}]</b>\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>플레이어:</b> ${esc(member)}\n` +
          `🃏 <b>탄생 카드:</b> [${resultCard.tier}] ${esc(resultCard.name)}\n` +
          `⚔️ <b>기본 전투력:</b> ${pwr.toLocaleString()}\n` +
          `🧪 <b>투입 재료:</b> ${esc(consumedNames.join(", "))}`;
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: tgText, parse_mode: "HTML" }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => {});
      }
    }

    return jsonNoStore({
      success: true,
      drawn: [
        {
          card: resultCard,
          isNew: prev === 0,
          newCount,
          gainedPts: bonusPts,
          justXr: prev < YCHA_XR_COUNT && newCount >= YCHA_XR_COUNT,
        },
      ],
      consumedNames,
      spentPts,
      bonusPts,
      points: nextPoints,
      newlyCompletedSets,
      message: `${resultCard.tier === "MR" ? "🌌 초월 합체 성공!" : "🧬 합성 성공!"} [${resultCard.tier}] ${resultCard.name} 획득!`,
    });
  } finally {
    await releaseMemberSolLock(db, member, lockToken).catch(() => {});
  }
}
