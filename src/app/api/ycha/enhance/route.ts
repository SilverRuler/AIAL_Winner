import { randomInt } from "crypto";
import { NextRequest } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { arcadeAuth, jsonNoStore } from "@/lib/arcade";
import { acquireMemberSolLock, getTelegramConfig, recordGachaLog, releaseMemberSolLock } from "@/lib/gachaServer";
import {
  computeCardPower,
  YCHA_CARDS,
  YCHA_ENHANCE_SHATTER_LIMITS,
  YCHA_ENHANCE_STEPS,
  YCHA_MAX_ENHANCE,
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
  const cardId = String(body?.cardId || "");
  const useDupReq = Boolean(body?.useDup);
  const card = YCHA_CARDS.find((c) => c.id === cardId);
  if (!card) return jsonNoStore({ success: false, message: "존재하지 않는 카드입니다." }, 400);

  const lockToken = await acquireMemberSolLock(db, member);
  if (!lockToken) return jsonNoStore({ success: false, message: "요청이 몰렸습니다. 잠시 후 다시 시도하세요." }, 429);

  try {
    const now = Date.now();
    const profile = await getOrInitYchaProfile(db, member);
    const cardsMap = { ...(profile.cards || {}) };
    const entry = { ...(cardsMap[cardId] || { count: 0, firstAt: now, lastAt: now }) };

    if ((entry.count || 0) < 1) {
      return jsonNoStore({ success: false, message: "보유한 카드만 강화할 수 있습니다." }, 400);
    }

    const prevLevel = Math.max(0, Math.min(YCHA_MAX_ENHANCE, Number(entry.level) || 0));
    if (prevLevel >= YCHA_MAX_ENHANCE) {
      return jsonNoStore({ success: false, message: "이미 최대 +10강에 도달했습니다!" }, 400);
    }

    const step = YCHA_ENHANCE_STEPS[prevLevel];
    if (!step) return jsonNoStore({ success: false, message: "강화 단계를 찾을 수 없습니다." }, 400);

    const useDup = useDupReq && entry.count >= 2;
    const ptsCost = useDup ? Math.ceil(step.ptsCost * 0.5) : step.ptsCost;
    if ((profile.points || 0) < ptsCost) {
      return jsonNoStore({ success: false, message: `Y포인트가 부족합니다. (${ptsCost} pt 필요)` }, 402);
    }

    const prevBonus = Math.max(0, Math.min(75, Number(entry.failBonus) || 0));
    const prevFails = Math.max(0, Number(entry.failCount) || 0);
    const shatterLimit = YCHA_ENHANCE_SHATTER_LIMITS[card.tier] ?? null;
    const finalRate = Math.min(100, step.successRate + (useDup ? 25 : 0) + prevBonus);
    const roll = randomInt(10000) / 100;
    const success = roll < finalRate;

    if (useDup) entry.count = Math.max(1, entry.count - 1);

    let destroyed = false;
    let newLevel = prevLevel;
    let newFailBonus = prevBonus;
    let nextFails = prevFails;

    if (success) {
      newLevel = prevLevel + 1;
      newFailBonus = 0;
      entry.level = newLevel;
      entry.failBonus = 0;
      entry.failCount = prevFails;
      entry.lastAt = now;
      cardsMap[cardId] = entry;
    } else {
      nextFails = prevFails + 1;
      destroyed = shatterLimit !== null && nextFails >= shatterLimit;
      if (destroyed) {
        entry.count = Math.max(0, entry.count - 1);
        newLevel = 0;
        newFailBonus = 0;
        nextFails = 0;
        if (entry.count <= 0) {
          delete cardsMap[cardId];
        } else {
          entry.level = 0;
          entry.failBonus = 0;
          entry.failCount = 0;
          entry.lastAt = now;
          cardsMap[cardId] = entry;
        }
      } else {
        newFailBonus = Math.min(75, prevBonus + 10);
        entry.level = prevLevel;
        entry.failBonus = newFailBonus;
        entry.failCount = nextFails;
        entry.lastAt = now;
        cardsMap[cardId] = entry;
      }
    }

    const nextPoints = Math.max(0, (profile.points || 0) - ptsCost);
    await db.collection("ycha_profiles").updateOne(
      { _id: member as any },
      { $set: { member, points: nextPoints, cards: cardsMap, updatedAt: now } },
      { upsert: true }
    );

    if (destroyed) {
      const logMsg = `💥 ${member}님 [${card.tier}] ${card.name} (+${prevLevel}강) 강화 실패 누적으로 카드 파괴!`;
      await db.collection("ycha_logs").insertOne({
        _id: `ylog_${now}_${randomInt(1000, 9999)}` as any,
        member,
        text: logMsg,
        tier: card.tier,
        createdAt: now,
      });
      if (card.tier === "MR" || card.tier === "LR") {
        await recordGachaLog(db, {
          type: "ycha" as any,
          member,
          message: `[Y챠] ${logMsg}`,
          meta: { kind: "enhance_shatter", cardId, tier: card.tier, prevLevel },
          createdAt: now,
        }).catch(() => {});
        const { token, chatId } = getTelegramConfig();
        if (token && chatId) {
          const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          const tgText =
            `💥 <b>[Y챠 고레어도 카드 파괴!]</b>\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `👤 <b>플레이어:</b> ${esc(member)}\n` +
            `🃏 <b>파괴 카드:</b> [${card.tier}] ${esc(card.name)} (+${prevLevel}강)\n` +
            `💣 <b>사유:</b> 강화 실패 ${shatterLimit}회 누적`;
          await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, text: tgText, parse_mode: "HTML" }),
            signal: AbortSignal.timeout(4000),
          }).catch(() => {});
        }
      }
    } else if (success && newLevel >= 7) {
      const logMsg = `🔨 ${member}님 [${card.tier}] ${card.name} +${newLevel}강 강화 성공!`;
      await db.collection("ycha_logs").insertOne({
        _id: `ylog_${now}_${randomInt(1000, 9999)}` as any,
        member,
        text: logMsg,
        tier: card.tier,
        createdAt: now,
      });
      if (newLevel === YCHA_MAX_ENHANCE) {
        await recordGachaLog(db, {
          type: "ycha" as any,
          member,
          message: `[Y챠] ${logMsg}`,
          meta: { kind: "enhance_10", cardId, tier: card.tier },
          createdAt: now,
        }).catch(() => {});
        const { token, chatId } = getTelegramConfig();
        if (token && chatId) {
          const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          const newPower = computeCardPower(card.basePower, newLevel, entry.count);
          const tgText =
            `⚡ <b>[Y챠 +10강 MAX 달성!]</b>\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `👤 <b>플레이어:</b> ${esc(member)}\n` +
            `🃏 <b>강화 카드:</b> [${card.tier}] ${esc(card.name)} <b>(+10강 MAX)</b>\n` +
            `⚔️ <b>전투력:</b> ${newPower.toLocaleString()}`;
          await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, text: tgText, parse_mode: "HTML" }),
            signal: AbortSignal.timeout(4000),
          }).catch(() => {});
        }
      }
    }

    const newPower = entry.count > 0 ? computeCardPower(card.basePower, newLevel, entry.count) : 0;
    const warnSuffix =
      shatterLimit !== null
        ? ` (파괴 누적 ${nextFails}/${shatterLimit}회${nextFails + 1 >= shatterLimit ? " · ⚠️ 다음 실패 시 파괴!" : ""})`
        : "";
    return jsonNoStore({
      success: true,
      enhanced: success,
      destroyed,
      prevLevel,
      newLevel,
      failBonus: newFailBonus,
      failCount: nextFails,
      shatterLimit,
      chancePct: finalRate,
      spentPts: ptsCost,
      usedDup: useDup,
      points: nextPoints,
      newPower,
      count: entry.count,
      card,
      message: destroyed
        ? `💥 강화 실패 누적으로 [${card.tier}] ${card.name} 카드가 산산조각 파괴되어 사라졌습니다!`
        : success
          ? `⚡ [${card.name}] +${newLevel}강 강화 성공! (전투력 ${newPower.toLocaleString()})`
          : `💥 강화 실패...${warnSuffix} 다음 성공률 +${newFailBonus}% 보너스`,
    });
  } finally {
    await releaseMemberSolLock(db, member, lockToken).catch(() => {});
  }
}
