import { NextRequest } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { MEMBERS } from "@/constants/members";
import { isMemberName, jsonNoStore, kstDate } from "@/lib/arcade";
import { getGachaMachineOps, getAllMemberTicketBalances } from "@/lib/gachaServer";
import { YCHA_CARDS, YCHA_GUARANTEE_NEW_COST, YCHA_PACKS, YCHA_SOL_BUNDLES } from "@/lib/ychaCatalog";
import {
  computeDeckPower,
  computeSetStatus,
  computeUnlockedAchIds,
  getDailyCardForDate,
  getMemberAvailableSol,
  getOrInitYchaProfile,
  ychaCatalogView,
} from "@/lib/ychaServer";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: "DB 연결 실패" }, 500);

  const memberRaw = new URL(request.url).searchParams.get("member") || "";
  const member = isMemberName(memberRaw) ? memberRaw : MEMBERS[0].name;
  const today = kstDate();

  const [ops, allProfiles, recentLogs, rawNotices, ticketsByMember, avSol, profile] = await Promise.all([
    getGachaMachineOps(db),
    db.collection("ycha_profiles").find({}).toArray(),
    db.collection("ycha_logs").find({}).sort({ createdAt: -1 }).limit(30).toArray(),
    db.collection("ycha_notices").find({}).sort({ pinned: -1, createdAt: -1 }).limit(20).toArray(),
    getAllMemberTicketBalances(db),
    getMemberAvailableSol(db, member),
    getOrInitYchaProfile(db, member),
  ]);

  const profByMember = new Map((allProfiles as any[]).map((p) => [String(p._id), p]));
  const totalCards = YCHA_CARDS.length;
  const cardTierById = new Map(YCHA_CARDS.map((c) => [c.id, c.tier]));
  const ranking = MEMBERS.map((m) => {
    const p: any = profByMember.get(m.name);
    const cardsMap = p?.cards || {};
    const kinds = Object.values(cardsMap).filter((v: any) => (v?.count || 0) > 0).length;
    const xrCount = Object.values(cardsMap).filter((v: any) => (v?.count || 0) >= 10).length;
    const mrCount = Object.keys(cardsMap).filter((id) => (cardsMap[id]?.count || 0) > 0 && cardTierById.get(id) === "MR").length;
    const lrCount = Object.keys(cardsMap).filter((id) => (cardsMap[id]?.count || 0) > 0 && cardTierById.get(id) === "LR").length;
    const urCount = Object.keys(cardsMap).filter((id) => (cardsMap[id]?.count || 0) > 0 && cardTierById.get(id) === "UR").length;
    const { deckPower, maxEnhance } = computeDeckPower(cardsMap);
    return {
      member: m.name,
      kinds,
      total: totalCards,
      pct: Math.round((kinds / Math.max(1, totalCards)) * 100),
      xrCount,
      mrCount,
      lrCount,
      urCount,
      deckPower,
      maxEnhance,
      solSpent: Number(p?.totalSolSpent) || 0,
      packs: Number(p?.totalPacksOpened) || 0,
      challengeBest: Number(p?.challengeBestScore) || 0,
      equippedTitleId: p?.equippedTitleId || null,
    };
  }).sort((a, b) => b.deckPower - a.deckPower || b.kinds - a.kinds || a.member.localeCompare(b.member, "ko"));

  const unlockedAchIds = computeUnlockedAchIds(profile);
  const sets = computeSetStatus(profile);
  const dailyCard = getDailyCardForDate(today);
  const dailyClaimed = profile.dailyDates.includes(today);
  const myPower = computeDeckPower(profile.cards || {});

  return jsonNoStore({
    success: true,
    serverNow: Date.now(),
    today,
    suspended: Boolean(ops.suspended),
    members: MEMBERS.map((m) => m.name),
    member,
    availableSol: avSol.sol,
    earnedSol: avSol.earned,
    tickets: ticketsByMember[member]?.tickets ?? 0,
    profile: {
      points: profile.points || 0,
      unlockedPacks: profile.unlockedPacks || ["all"],
      cards: profile.cards || {},
      claimedSets: profile.claimedSets || [],
      favoriteShelf: profile.favoriteShelf || [],
      equippedTitleId: profile.equippedTitleId || null,
      totalPacksOpened: profile.totalPacksOpened || 0,
      totalCardsDrawn: profile.totalCardsDrawn || 0,
      totalSolSpent: profile.totalSolSpent || 0,
      challengeBestScore: profile.challengeBestScore || 0,
      challengeTotalRuns: profile.challengeTotalRuns || 0,
      deckPower: myPower.deckPower,
      maxEnhance: myPower.maxEnhance,
    },
    dailyCard,
    dailyClaimed,
    unlockedAchIds,
    sets,
    ranking,
    notices: (rawNotices as any[]).map((n) => ({
      id: String(n.id || n._id),
      title: String(n.title || ""),
      body: String(n.body || ""),
      pinned: Boolean(n.pinned),
      createdAt: Number(n.createdAt) || 0,
    })),
    recentLogs: (recentLogs as any[]).map((l) => ({
      id: String(l._id),
      member: l.member,
      text: l.text,
      tier: l.tier || null,
      createdAt: l.createdAt,
    })),
    pricing: {
      bundles: YCHA_SOL_BUNDLES,
      guaranteeNewCost: YCHA_GUARANTEE_NEW_COST,
      packUnlockCosts: Object.fromEntries(YCHA_PACKS.map((p) => [p.key, p.unlockCost])),
    },
    catalog: ychaCatalogView,
  });
}
