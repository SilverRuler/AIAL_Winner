import { randomInt } from "crypto";
import type { Db } from "mongodb";
import { getGachaSeasonStartAt } from "@/lib/gachaServer";
import { GACHA_DEFAULT_REWARD_AMOUNT } from "@/constants/gacha";
import {
  computeCardPower,
  YCHA_ACHIEVEMENTS,
  YCHA_CARDS,
  YCHA_ENHANCE_SHATTER_LIMITS,
  YCHA_ENHANCE_STEPS,
  YCHA_MAX_ENHANCE,
  YCHA_MYTHIC_RECIPES,
  YCHA_PACKS,
  YCHA_PACK_TIER_ORDER,
  YCHA_SETS,
  YCHA_TIER_ORDER,
  YCHA_TIER_SYNTH_RULES,
  YCHA_TIERS,
  YCHA_XR_COUNT,
  type YchaCardDef,
  type YchaPackKey,
  type YchaTierKey,
} from "@/lib/ychaCatalog";

export const roundSol = (v: number) => Math.round(v * 1e6) / 1e6;

export interface YchaCardProgress {
  count: number;
  level?: number;
  failBonus?: number;
  failCount?: number;
  firstAt: number;
  lastAt: number;
}

export interface YchaProfileDoc {
  _id: string;
  member: string;
  points: number;
  unlockedPacks: YchaPackKey[];
  cards: Record<string, YchaCardProgress>;
  claimedSets: string[];
  favoriteShelf: string[];
  equippedTitleId: string | null;
  totalPacksOpened: number;
  totalCardsDrawn: number;
  totalSolSpent: number;
  dailyDates: string[];
  challengeBestScore: number;
  challengeTotalRuns: number;
  updatedAt: number;
}

export async function getMemberAvailableSol(db: Db, member: string): Promise<{ sol: number; earned: number }> {
  const seasonStartAt = await getGachaSeasonStartAt(db);
  const [wins, apps, exs] = await Promise.all([
    db.collection("gacha_wins").find({ member, createdAt: { $gte: seasonStartAt } }, { projection: { rewardAmount: 1 } }).toArray(),
    db.collection("gacha_reward_applications").find({ member, status: { $ne: "rejected" }, createdAt: { $gte: seasonStartAt } }, { projection: { rewardAmount: 1, requestedWins: 1 } }).toArray(),
    db.collection("gacha_sol_exchanges").find({ member, createdAt: { $gte: seasonStartAt } }, { projection: { solUsed: 1 } }).toArray(),
  ]);
  const earned = roundSol(
    wins.reduce((s: number, w: any) => s + (typeof w.rewardAmount === "number" ? w.rewardAmount : GACHA_DEFAULT_REWARD_AMOUNT), 0)
  );
  const applied = roundSol(
    apps.reduce((s: number, a: any) => s + (typeof a.rewardAmount === "number" ? a.rewardAmount : roundSol((Number(a.requestedWins) || 0) * GACHA_DEFAULT_REWARD_AMOUNT)), 0)
  );
  const exchanged = roundSol(exs.reduce((s: number, e: any) => s + (Number(e.solUsed) || 0), 0));
  return { sol: Math.max(0, roundSol(earned - applied - exchanged)), earned };
}

export function emptyProfile(member: string): YchaProfileDoc {
  return {
    _id: member,
    member,
    points: 0,
    unlockedPacks: ["all"],
    cards: {},
    claimedSets: [],
    favoriteShelf: [],
    equippedTitleId: null,
    totalPacksOpened: 0,
    totalCardsDrawn: 0,
    totalSolSpent: 0,
    dailyDates: [],
    challengeBestScore: 0,
    challengeTotalRuns: 0,
    updatedAt: Date.now(),
  };
}

export async function getOrInitYchaProfile(db: Db, member: string): Promise<YchaProfileDoc> {
  const existing = (await db.collection("ycha_profiles").findOne({ _id: member as any })) as YchaProfileDoc | null;
  if (existing) {
    if (!Array.isArray(existing.unlockedPacks)) existing.unlockedPacks = ["all"];
    if (!existing.unlockedPacks.includes("all")) existing.unlockedPacks.unshift("all");
    if (!existing.cards) existing.cards = {};
    if (!Array.isArray(existing.claimedSets)) existing.claimedSets = [];
    if (!Array.isArray(existing.favoriteShelf)) existing.favoriteShelf = [];
    if (!Array.isArray(existing.dailyDates)) existing.dailyDates = [];
    return existing;
  }
  const fresh = emptyProfile(member);
  await db.collection("ycha_profiles").updateOne({ _id: member as any }, { $setOnInsert: fresh as any }, { upsert: true });
  return fresh;
}

export function getDailyCardForDate(dateKey: string): YchaCardDef {
  const pool = YCHA_CARDS.filter((c) => !c.fusionOnly);
  let hash = 2166136261;
  for (let i = 0; i < dateKey.length; i++) {
    hash ^= dateKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return pool[hash % pool.length];
}

export function rollTier(minTier?: YchaTierKey): YchaTierKey {
  const startIdx = minTier ? Math.max(1, YCHA_TIER_ORDER.indexOf(minTier)) : YCHA_TIER_ORDER.length - 1;
  const allowed = YCHA_PACK_TIER_ORDER.filter((t) => YCHA_TIER_ORDER.indexOf(t) <= startIdx);
  const totalWeight = allowed.reduce((sum, t) => sum + YCHA_TIERS[t].rate * 100, 0);
  let roll = randomInt(Math.max(1, Math.round(totalWeight)));
  for (const t of allowed) {
    const w = Math.round(YCHA_TIERS[t].rate * 100);
    if (roll < w) return t;
    roll -= w;
  }
  return allowed[allowed.length - 1];
}

export function rollCardFromPack(pack: YchaPackKey, minTier?: YchaTierKey): YchaCardDef {
  const packPool = YCHA_CARDS.filter((c) => !c.fusionOnly && (pack === "all" || c.pack === pack));
  const pool = packPool.length > 0 ? packPool : YCHA_CARDS.filter((c) => !c.fusionOnly);
  const targetTier = rollTier(minTier);
  const byTier = pool.filter((c) => c.tier === targetTier);
  if (byTier.length > 0) return byTier[randomInt(byTier.length)];
  const idx = YCHA_PACK_TIER_ORDER.indexOf(targetTier);
  for (let offset = 1; offset < YCHA_PACK_TIER_ORDER.length; offset++) {
    for (const dir of [1, -1]) {
      const candidate = YCHA_PACK_TIER_ORDER[idx + offset * dir];
      if (!candidate) continue;
      const hit = pool.filter((c) => c.tier === candidate);
      if (hit.length > 0) return hit[randomInt(hit.length)];
    }
  }
  return pool[randomInt(pool.length)];
}

export function computeDeckPower(cardsMap: Record<string, YchaCardProgress>): { deckPower: number; maxEnhance: number } {
  const powers: number[] = [];
  let maxEnhance = 0;
  for (const c of YCHA_CARDS) {
    const entry = cardsMap?.[c.id];
    if (!entry || (entry.count || 0) <= 0) continue;
    const lv = Math.max(0, Math.min(YCHA_MAX_ENHANCE, Number(entry.level) || 0));
    if (lv > maxEnhance) maxEnhance = lv;
    powers.push(computeCardPower(c.basePower, lv, entry.count));
  }
  powers.sort((a, b) => b - a);
  const deckPower = powers.slice(0, 6).reduce((s, p) => s + p, 0);
  return { deckPower, maxEnhance };
}

export function computeUnlockedAchIds(profile: YchaProfileDoc): string[] {
  const ownedIds = Object.keys(profile.cards).filter((id) => (profile.cards[id]?.count || 0) > 0);
  const cardById = new Map(YCHA_CARDS.map((c) => [c.id, c]));
  const rankIdx = (t: YchaTierKey) => YCHA_TIER_ORDER.indexOf(t);
  let bestRank = 99;
  let hasXr = false;
  let maxLv = 0;
  for (const id of ownedIds) {
    const c = cardById.get(id);
    if (c) bestRank = Math.min(bestRank, rankIdx(c.tier));
    const entry = profile.cards[id];
    if ((entry?.count || 0) >= YCHA_XR_COUNT) hasXr = true;
    if ((entry?.level || 0) > maxLv) maxLv = entry.level || 0;
  }
  const setsCompleted = YCHA_SETS.filter((s) => s.cardIds.every((cid) => (profile.cards[cid]?.count || 0) > 0)).length;
  const out: string[] = [];
  if (ownedIds.length >= 1) out.push("first_pack");
  if ((profile.totalPacksOpened || 0) >= 10) out.push("packs_10");
  if ((profile.totalPacksOpened || 0) >= 50) out.push("packs_50");
  if (bestRank <= rankIdx("SR")) out.push("got_sr");
  if (bestRank <= rankIdx("SSR")) out.push("got_ssr");
  if (bestRank <= rankIdx("UR")) out.push("got_ur");
  if (bestRank <= rankIdx("LR")) out.push("got_lr");
  if (bestRank <= rankIdx("MR")) out.push("got_mr");
  if (maxLv >= YCHA_MAX_ENHANCE) out.push("max_enhance_10");
  if (hasXr) out.push("xr_awaken");
  if (ownedIds.length >= 25) out.push("kinds_25");
  if (ownedIds.length >= 50) out.push("kinds_50");
  if (setsCompleted >= 1) out.push("set_1");
  if (setsCompleted >= 3) out.push("set_3");
  return out;
}

export function computeSetStatus(profile: YchaProfileDoc) {
  return YCHA_SETS.map((s) => {
    const ownedCount = s.cardIds.filter((id) => (profile.cards[id]?.count || 0) > 0).length;
    const completed = ownedCount >= s.cardIds.length;
    const claimed = profile.claimedSets.includes(s.id);
    return { ...s, ownedCount, totalCount: s.cardIds.length, completed, claimed };
  });
}

export const ychaCatalogView = {
  tiers: YCHA_TIERS,
  tierOrder: YCHA_TIER_ORDER,
  packTierOrder: YCHA_PACK_TIER_ORDER,
  packs: YCHA_PACKS,
  cards: YCHA_CARDS,
  sets: YCHA_SETS,
  achievements: YCHA_ACHIEVEMENTS,
  xrCount: YCHA_XR_COUNT,
  maxEnhance: YCHA_MAX_ENHANCE,
  enhanceSteps: YCHA_ENHANCE_STEPS,
  shatterLimits: YCHA_ENHANCE_SHATTER_LIMITS,
  tierSynthRules: YCHA_TIER_SYNTH_RULES,
  mythicRecipes: YCHA_MYTHIC_RECIPES,
};
