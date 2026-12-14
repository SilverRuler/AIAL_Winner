export type YchaTierKey = "MR" | "LR" | "UR" | "SSR" | "SR" | "R" | "N";
export type YchaPackKey = "all" | "aial" | "vtuber" | "game" | "variety" | "foodtech";

export interface YchaTierDef {
  key: YchaTierKey;
  label: string;
  rate: number; // percent (MR = 0: synthesis only)
  subCriterion: string;
  newPts: number;
  dupPts: number;
  pickCost: number; // 0 = cannot buy directly
  basePower: number;
  visualDesc: string;
}

export const YCHA_TIERS: Record<YchaTierKey, YchaTierDef> = {
  MR: { key: "MR", label: "MR", rate: 0, subCriterion: "합성 전용", newPts: 400, dupPts: 200, pickCost: 0, basePower: 44000, visualDesc: "코즈믹 성운 홀로 + 황금 광선 + 궤도 링 (최강)" },
  LR: { key: "LR", label: "LR", rate: 0.5, subCriterion: "200만+ / 레전드", newPts: 150, dupPts: 80, pickCost: 1500, basePower: 10000, visualDesc: "프리즘 레인보우 메탈 + 이중 홀로그램" },
  UR: { key: "UR", label: "UR", rate: 1.5, subCriterion: "150만+ / 특수", newPts: 60, dupPts: 30, pickCost: 750, basePower: 4200, visualDesc: "크림슨 샴페인 골드 + 레이저 포일" },
  SSR: { key: "SSR", label: "SSR", rate: 4.0, subCriterion: "70만 ~ 250만", newPts: 30, dupPts: 15, pickCost: 350, basePower: 1700, visualDesc: "24K 엠보싱 골드 + 시크릿 금박" },
  SR: { key: "SR", label: "SR", rate: 10.0, subCriterion: "35만 ~ 150만", newPts: 15, dupPts: 8, pickCost: 160, basePower: 750, visualDesc: "로열 아메지스트 메탈 + 코스믹 홀로" },
  R: { key: "R", label: "R", rate: 24.0, subCriterion: "10만 ~ 50만", newPts: 8, dupPts: 4, pickCost: 70, basePower: 320, visualDesc: "코발트 실버 + 사선 쿨 포일" },
  N: { key: "N", label: "N", rate: 60.0, subCriterion: "신예 · 기본", newPts: 5, dupPts: 2, pickCost: 30, basePower: 120, visualDesc: "헤어라인 실버 그레이 + 매트" },
};

export const YCHA_TIER_ORDER: YchaTierKey[] = ["MR", "LR", "UR", "SSR", "SR", "R", "N"];
export const YCHA_PACK_TIER_ORDER: YchaTierKey[] = ["LR", "UR", "SSR", "SR", "R", "N"];

export interface YchaPackDef {
  key: YchaPackKey;
  title: string;
  subtitle: string;
  icon: string;
  unlockCost: number;
  accent: string;
}

export const YCHA_PACKS: YchaPackDef[] = [
  { key: "all", title: "올스타 통합 팩", subtitle: "전 장르 모든 카드 출현", icon: "🌐", unlockCost: 0, accent: "#22d3ee" },
  { key: "aial", title: "AIAL · 피규어 스타즈", subtitle: "크레인 히로인 & 12인 크리에이터", icon: "🏆", unlockCost: 80, accent: "#f59e0b" },
  { key: "vtuber", title: "버튜버 · 아이돌 팩", subtitle: "버추얼 크루 · 아이돌 저격", icon: "🎤", unlockCost: 100, accent: "#ec4899" },
  { key: "game", title: "게임 · e스포츠 · 마크크루", subtitle: "LCK · 마인크래프트 · 종겜 스트리머", icon: "🎮", unlockCost: 100, accent: "#6366f1" },
  { key: "variety", title: "종합예능 · 토크 · 웹예능", subtitle: "토크 · 여행 · 스케치코미디", icon: "📺", unlockCost: 100, accent: "#f97316" },
  { key: "foodtech", title: "먹방 · 쿡방 · 지식리뷰", subtitle: "식사배틀 감성 · 레시피 · IT/과학", icon: "🍜", unlockCost: 100, accent: "#10b981" },
];

export const YCHA_SOL_BUNDLES = [
  { count: 1, cardsPerPack: 3, totalCards: 3, solCost: 0.0001, label: "1팩 (3장)", badge: "가벼운 1연" },
  { count: 5, cardsPerPack: 3, totalCards: 15, solCost: 0.00045, label: "5팩 (15장)", badge: "10% 할인 · SR↑ 1장 확정" },
  { count: 10, cardsPerPack: 3, totalCards: 30, solCost: 0.0008, label: "10팩 (30장)", badge: "20% 할인 · SSR↑ 1장 확정" },
] as const;

export const YCHA_GUARANTEE_NEW_COST = 250;
export const YCHA_XR_COUNT = 10;
export const YCHA_MAX_ENHANCE = 10;

export const YCHA_ENHANCE_SHATTER_LIMITS: Record<YchaTierKey, number | null> = {
  MR: 1,
  LR: 2,
  UR: 3,
  SSR: 4,
  SR: 5,
  R: null,
  N: null,
};

export interface YchaEnhanceStepDef {
  fromLevel: number;
  toLevel: number;
  successRate: number; // %
  ptsCost: number;
  powerMult: number;
}

export const YCHA_ENHANCE_STEPS: YchaEnhanceStepDef[] = [
  { fromLevel: 0, toLevel: 1, successRate: 100, ptsCost: 25, powerMult: 1.2 },
  { fromLevel: 1, toLevel: 2, successRate: 100, ptsCost: 45, powerMult: 1.4 },
  { fromLevel: 2, toLevel: 3, successRate: 100, ptsCost: 75, powerMult: 1.65 },
  { fromLevel: 3, toLevel: 4, successRate: 85, ptsCost: 110, powerMult: 1.95 },
  { fromLevel: 4, toLevel: 5, successRate: 75, ptsCost: 160, powerMult: 2.3 },
  { fromLevel: 5, toLevel: 6, successRate: 65, ptsCost: 220, powerMult: 2.65 },
  { fromLevel: 6, toLevel: 7, successRate: 55, ptsCost: 290, powerMult: 3.0 },
  { fromLevel: 7, toLevel: 8, successRate: 45, ptsCost: 380, powerMult: 3.35 },
  { fromLevel: 8, toLevel: 9, successRate: 35, ptsCost: 500, powerMult: 3.7 },
  { fromLevel: 9, toLevel: 10, successRate: 25, ptsCost: 680, powerMult: 4.2 },
];

export function computeCardPower(basePower: number, level = 0, count = 0): number {
  const lv = Math.max(0, Math.min(YCHA_MAX_ENHANCE, Math.floor(level)));
  const mult = lv === 0 ? 1 : (YCHA_ENHANCE_STEPS[lv - 1]?.powerMult ?? 1 + lv * 0.3);
  const xrMult = count >= YCHA_XR_COUNT ? 1.5 : 1.0;
  return Math.round(basePower * mult * xrMult);
}

export interface YchaTierSynthRule {
  fromTier: Exclude<YchaTierKey, "MR" | "LR">;
  toTier: Exclude<YchaTierKey, "MR" | "N">;
  materialCount: number;
  ptsCost: number;
}

export const YCHA_TIER_SYNTH_RULES: YchaTierSynthRule[] = [
  { fromTier: "N", toTier: "R", materialCount: 3, ptsCost: 20 },
  { fromTier: "R", toTier: "SR", materialCount: 3, ptsCost: 45 },
  { fromTier: "SR", toTier: "SSR", materialCount: 3, ptsCost: 90 },
  { fromTier: "SSR", toTier: "UR", materialCount: 3, ptsCost: 180 },
  { fromTier: "UR", toTier: "LR", materialCount: 4, ptsCost: 350 },
];

export interface YchaMythicRecipeDef {
  id: string;
  resultCardId: string;
  name: string;
  desc: string;
  coreCardId: string;
  coreMinLevel: number;
  materialCardIds: string[];
  ptsCost: number;
}

export const YCHA_MYTHIC_RECIPES: YchaMythicRecipeDef[] = [
  {
    id: "fuse_mr_aial",
    resultCardId: "c_mr_aial_goddess",
    name: "영원의 프리렌 & AIAL 히로인즈 각성",
    desc: "프리렌(+3강↑) + 레제 대형 + 아스카 + 오리히메 융합",
    coreCardId: "c_frieren_aial",
    coreMinLevel: 3,
    materialCardIds: ["c_frieren_aial", "c_reze_big", "c_asuka_aial", "c_orihime_aial"],
    ptsCost: 800,
  },
  {
    id: "fuse_mr_t1",
    resultCardId: "c_mr_t1_dynasty",
    name: "불사대마왕 페이커 · LCK 제국",
    desc: "Faker(+3강↑) + Keria + Gumayusi + Oner 융합",
    coreCardId: "c_faker",
    coreMinLevel: 3,
    materialCardIds: ["c_faker", "c_t1_keria", "c_t1_gumayusi", "c_t1_oner"],
    ptsCost: 700,
  },
  {
    id: "fuse_mr_wak",
    resultCardId: "c_mr_wak_universe",
    name: "우왁굳 & 이세돌 완전체",
    desc: "우왁굳(+3강↑) + 고세구 + 릴파 + 아이네 융합",
    coreCardId: "c_woowak",
    coreMinLevel: 3,
    materialCardIds: ["c_woowak", "c_ise_gosegu", "c_ise_lilpa", "c_ise_ine"],
    ptsCost: 700,
  },
  {
    id: "fuse_mr_mukbang",
    resultCardId: "c_mr_mukbang_god",
    name: "식사배틀 미식신 · 쯔양×백종원",
    desc: "쯔양(+3강↑) + 백종원 + 히밥 + 햄지 융합",
    coreCardId: "c_tzuyang",
    coreMinLevel: 3,
    materialCardIds: ["c_tzuyang", "c_paik", "c_heebab", "c_hamzy"],
    ptsCost: 700,
  },
  {
    id: "fuse_mr_allstar",
    resultCardId: "c_mr_korea_allstar",
    name: "대한민국 크리에이터 올스타",
    desc: "침착맨(+3강↑) + 곽튜브 + 빠니보틀 + 잠뜰 TV 융합",
    coreCardId: "c_chim",
    coreMinLevel: 3,
    materialCardIds: ["c_chim", "c_kwak", "c_pani", "c_sleepground"],
    ptsCost: 750,
  },
];

export interface YchaCardDef {
  id: string;
  name: string;
  handle: string;
  tier: YchaTierKey;
  pack: Exclude<YchaPackKey, "all">;
  subs: string;
  quote: string;
  emoji: string;
  color: string;
  basePower: number;
  fusionOnly?: boolean;
  img?: string;
  setId?: string;
}

export const YCHA_CARDS: YchaCardDef[] = [
  // ===== MR (합성 전용 초월 최강) =====
  { id: "c_mr_aial_goddess", name: "영원의 프리렌 & AIAL 히로인즈", handle: "MYTHIC #01 · FUSION", tier: "MR", pack: "aial", subs: "초월 최강", quote: "모든 크레인의 여신들이 하나로 각성하다", emoji: "🌌", color: "#fbbf24", basePower: 48000, fusionOnly: true, img: "/assets/frieren.png", setId: "set_frieren" },
  { id: "c_mr_t1_dynasty", name: "불사대마왕 Faker · LCK 제국", handle: "MYTHIC #02 · FUSION", tier: "MR", pack: "game", subs: "초월 최강", quote: "역사 그 자체, 누구도 넘을 수 없는 왕좌", emoji: "⚔️", color: "#ef4444", basePower: 45000, fusionOnly: true, setId: "set_lck" },
  { id: "c_mr_wak_universe", name: "우왁굳 & 이세돌 완전체", handle: "MYTHIC #03 · FUSION", tier: "MR", pack: "vtuber", subs: "초월 최강", quote: "버추얼 유니버스의 정점, 킹아!", emoji: "👑", color: "#a855f7", basePower: 44000, fusionOnly: true, setId: "set_isedol" },
  { id: "c_mr_mukbang_god", name: "식사배틀 미식신 · 쯔양×백종원", handle: "MYTHIC #04 · FUSION", tier: "MR", pack: "foodtech", subs: "초월 최강", quote: "요리와 먹방이 결합한 궁극의 식사배틀", emoji: "🔱", color: "#f59e0b", basePower: 44000, fusionOnly: true, setId: "set_mukbang" },
  { id: "c_mr_korea_allstar", name: "대한민국 크리에이터 올스타", handle: "MYTHIC #05 · FUSION", tier: "MR", pack: "variety", subs: "초월 최강", quote: "예능·여행·게임을 평정한 레전드 연합", emoji: "🌠", color: "#22d3ee", basePower: 46000, fusionOnly: true, setId: "set_talk" },

  // ===== LR (0.5% 전설) =====
  { id: "c_faker", name: "T1 Faker", handle: "@T1Faker", tier: "LR", pack: "game", subs: "215만", quote: "모든 길은 나를 통한다", emoji: "👑", color: "#dc2626", basePower: 11200, setId: "set_lck" },
  { id: "c_chim", name: "침착맨", handle: "@ChimChakMan", tier: "LR", pack: "variety", subs: "268만", quote: "오히려 좋아", emoji: "🧔", color: "#f59e0b", basePower: 10800, setId: "set_talk" },
  { id: "c_tzuyang", name: "쯔양", handle: "@tzuyang6145", tier: "LR", pack: "foodtech", subs: "1,120만", quote: "오늘도 10인분 완식!", emoji: "🍖", color: "#ec4899", basePower: 11500, setId: "set_mukbang" },
  { id: "c_paik", name: "백종원", handle: "@paik_jongwon", tier: "LR", pack: "foodtech", subs: "650만", quote: "참 쉽쥬? 설탕 한 스푼!", emoji: "👨‍🍳", color: "#eab308", basePower: 11000, setId: "set_cook" },
  { id: "c_woowak", name: "우왁굳", handle: "@woowakgood", tier: "LR", pack: "vtuber", subs: "176만", quote: "알잘딱깔센으로 가자", emoji: "🕶️", color: "#10b981", basePower: 10600, setId: "set_isedol" },
  { id: "c_frieren_aial", name: "프리렌 (레전드 피규어)", handle: "#4 UFO 크레인", tier: "LR", pack: "aial", subs: "AIAL S2", quote: "천 년을 버틴 하시와타시", emoji: "✨", color: "#38bdf8", basePower: 12000, img: "/assets/frieren.png", setId: "set_frieren" },

  // ===== UR (1.5% — 리어레인지: 워크맨·양띵 등 대형 크리에이터 상향 배치) =====
  { id: "c_ise_gosegu", name: "고세구", handle: "@gosegu_official", tier: "UR", pack: "vtuber", subs: "89만", quote: "킹아! 팬치들 모여라", emoji: "🧊", color: "#38bdf8", basePower: 4300, setId: "set_isedol" },
  { id: "c_ise_lilpa", name: "릴파", handle: "@lilpa_official", tier: "UR", pack: "vtuber", subs: "86만", quote: "파워 보컬 버추얼 아이돌", emoji: "🦇", color: "#6366f1", basePower: 4250, setId: "set_isedol" },
  { id: "c_stel_kanna", name: "아이리 칸나", handle: "@AiriKanna", tier: "UR", pack: "vtuber", subs: "82만", quote: "최종병기 황금 보이스", emoji: "🐉", color: "#06b6d4", basePower: 4200, setId: "set_stella" },
  { id: "c_kwak", name: "곽튜브", handle: "@JBKWAK", tier: "UR", pack: "variety", subs: "205만", quote: "세계 곳곳 찐 여행 브이로그", emoji: "🧳", color: "#f97316", basePower: 4350, setId: "set_travel" },
  { id: "c_pani", name: "빠니보틀", handle: "@PaniBottle", tier: "UR", pack: "variety", subs: "234만", quote: "어디든 일단 가보는 여행러", emoji: "✈️", color: "#0ea5e9", basePower: 4400, setId: "set_travel" },
  { id: "c_workman", name: "워크맨", handle: "@workmanKP", tier: "UR", pack: "variety", subs: "410만", quote: "세상 모든 알바 정복기", emoji: "🧰", color: "#facc15", basePower: 4450, setId: "set_talk" },
  { id: "c_itssub", name: "ITSub잇섭", handle: "@ITSUB", tier: "UR", pack: "foodtech", subs: "262만", quote: "테크 리뷰의 기준, 잇섭입니다", emoji: "📱", color: "#3b82f6", basePower: 4300, setId: "set_knowledge" },
  { id: "c_syuka", name: "슈카월드", handle: "@syukaworld", tier: "UR", pack: "foodtech", subs: "345만", quote: "경제·시사 한 큐에 정리", emoji: "📈", color: "#22c55e", basePower: 4400, setId: "set_knowledge" },
  { id: "c_t1_keria", name: "T1 Keria", handle: "@Keria_minseok", tier: "UR", pack: "game", subs: "92만", quote: "역천괴 서포터의 시야", emoji: "🛡️", color: "#ef4444", basePower: 4350, setId: "set_lck" },
  { id: "c_sleepground", name: "잠뜰 TV", handle: "@sleepground", tier: "UR", pack: "game", subs: "229만", quote: "픽셀 네트워크 미스터리 크루", emoji: "🐋", color: "#38bdf8", basePower: 4300, setId: "set_pixel" },
  { id: "c_yd", name: "양띵", handle: "@yd0821", tier: "UR", pack: "game", subs: "165만", quote: "한국 마인크래프트의 살아있는 전설", emoji: "🌷", color: "#f472b6", basePower: 4200, setId: "set_swamp" },
  { id: "c_reze_big", name: "레제 수영복 (대형)", handle: "도어락 10.00초", tier: "UR", pack: "aial", subs: "AIAL S2", quote: "10초 00의 전설을 노려라", emoji: "💣", color: "#f43f5e", basePower: 4600, img: "/assets/reze_bigdoll.png", setId: "set_csm" },
  { id: "c_asuka_aial", name: "텐조인 아스카 (시소)", handle: "#20 특수 크레인", tier: "UR", pack: "aial", subs: "AIAL S2", quote: "2초 대기 후 발사되는 승부", emoji: "⚖️", color: "#ef4444", basePower: 4550, img: "/assets/asuka.png", setId: "set_special" },
  { id: "c_orihime_aial", name: "이노우에 오리히메 (자석)", handle: "#21 특수 크레인", tier: "UR", pack: "aial", subs: "AIAL S2", quote: "쇠구슬을 치워야만 얻는다", emoji: "🧲", color: "#f97316", basePower: 4550, img: "/assets/orihime.png", setId: "set_special" },

  // ===== SSR (4.0% — 리어레인지: 햄지·문복희·김계란·뜬뜬·너덜트 승격) =====
  { id: "c_ise_ine", name: "아이네", handle: "@INE_official", tier: "SSR", pack: "vtuber", subs: "74만", quote: "감미로운 음색의 맏언니", emoji: "🕊️", color: "#a855f7", basePower: 1850, setId: "set_isedol" },
  { id: "c_ise_jingburger", name: "징버거", handle: "@jingburger", tier: "SSR", pack: "vtuber", subs: "68만", quote: "버거단과 함께 그리는 꿈", emoji: "🍔", color: "#facc15", basePower: 1800, setId: "set_isedol" },
  { id: "c_ise_jururu", name: "주르르", handle: "@jururu_official", tier: "SSR", pack: "vtuber", subs: "61만", quote: "여우 같은 입담과 센스", emoji: "🦊", color: "#ec4899", basePower: 1750, setId: "set_isedol" },
  { id: "c_ise_vichan", name: "비챤", handle: "@viichan6", tier: "SSR", pack: "vtuber", subs: "64만", quote: "싱그러운 막내 보컬", emoji: "🌿", color: "#84cc16", basePower: 1750, setId: "set_isedol" },
  { id: "c_stel_yuni", name: "아야츠노 유니", handle: "@AyatsunoYuni", tier: "SSR", pack: "vtuber", subs: "55만", quote: "외계 공주의 K-버튜버 적응기", emoji: "🦄", color: "#a78bfa", basePower: 1700, setId: "set_stella" },
  { id: "c_stel_hina", name: "시라유키 히나", handle: "@ShirayukiHina", tier: "SSR", pack: "vtuber", subs: "44만", quote: "시원한 보컬과 예능감", emoji: "❄️", color: "#60a5fa", basePower: 1650, setId: "set_stella" },
  { id: "c_t1_gumayusi", name: "Gumayusi", handle: "@T1_Guma", tier: "SSR", pack: "game", subs: "68만", quote: "바텀은 내가 책임진다", emoji: "🏹", color: "#b91c1c", basePower: 1850, setId: "set_lck" },
  { id: "c_t1_oner", name: "T1 Oner", handle: "@T1_Oner", tier: "SSR", pack: "game", subs: "52만", quote: "정글 동선 설계 마스터", emoji: "🐯", color: "#f97316", basePower: 1800, setId: "set_lck" },
  { id: "c_chovy", name: "GEN Chovy", handle: "@Chovy_lol", tier: "SSR", pack: "game", subs: "57만", quote: "CS 100개는 기본이지", emoji: "⚡", color: "#facc15", basePower: 1820, setId: "set_lck" },
  { id: "c_pung", name: "풍월량", handle: "@hanryang1125", tier: "SSR", pack: "game", subs: "58만", quote: "아저씨 종합게임의 정석", emoji: "🐻", color: "#d97706", basePower: 1700 },
  { id: "c_psick", name: "피식대학", handle: "@PsickUniv", tier: "SSR", pack: "variety", subs: "285만", quote: "세계관 최강 스케치 코미디", emoji: "🎓", color: "#6366f1", basePower: 1900, setId: "set_comedy" },
  { id: "c_shortbox", name: "숏박스", handle: "@shortbox", tier: "SSR", pack: "variety", subs: "310만", quote: "현실 고증 200% 콩트", emoji: "🎬", color: "#f43f5e", basePower: 1920, setId: "set_comedy" },
  { id: "c_ddun", name: "뜬뜬 DdeunDdeun", handle: "@ddeunddeun", tier: "SSR", pack: "variety", subs: "215만", quote: "핑계고 수다 한 판", emoji: "☕", color: "#fb923c", basePower: 1820, setId: "set_talk" },
  { id: "c_nerdelt", name: "너덜트", handle: "@Nerdult", tier: "SSR", pack: "variety", subs: "195만", quote: "병맛과 고퀄 연출의 조화", emoji: "🎭", color: "#14b8a6", basePower: 1780, setId: "set_comedy" },
  { id: "c_vr_kimgy", name: "김계란 피지컬", handle: "@PhysicalGallery", tier: "SSR", pack: "variety", subs: "310만", quote: "3대 500 가보자고!", emoji: "🥚", color: "#22c55e", basePower: 1850 },
  { id: "c_orbit", name: "안될과학 궤도", handle: "@Unrealscience", tier: "SSR", pack: "foodtech", subs: "126만", quote: "이것도 결국 과학입니다", emoji: "🔭", color: "#8b5cf6", basePower: 1800, setId: "set_knowledge" },
  { id: "c_heebab", name: "히밥", handle: "@heebab", tier: "SSR", pack: "foodtech", subs: "164만", quote: "압도적 스피드의 먹방 여제", emoji: "🍜", color: "#fb7185", basePower: 1850, setId: "set_mukbang" },
  { id: "c_hamzy", name: "햄지 Hamzy", handle: "@Hamzy", tier: "SSR", pack: "foodtech", subs: "1,300만", quote: "집밥 스타일 리얼 ASMR 먹방", emoji: "🥘", color: "#fb7185", basePower: 1980, setId: "set_mukbang" },
  { id: "c_boki", name: "문복희", handle: "@eatwithBoki", tier: "SSR", pack: "foodtech", subs: "1,020만", quote: "한 입만 레전드", emoji: "🍣", color: "#f43f5e", basePower: 1950, setId: "set_mukbang" },
  { id: "c_fern_aial", name: "페른 (피규어 #1)", handle: "#1 UFO 크레인", tier: "SSR", pack: "aial", subs: "AIAL S2", quote: "기본에 충실한 하시와타시", emoji: "🪄", color: "#8b5cf6", basePower: 1850, img: "/assets/fern.png", setId: "set_frieren" },
  { id: "c_hancock_aial", name: "보아 핸콕 (줄 끊기)", handle: "#18 대형 크레인", tier: "SSR", pack: "aial", subs: "AIAL S2", quote: "칼날 CUT 타이밍을 노려라", emoji: "🐍", color: "#ec4899", basePower: 1900, img: "/assets/hancock_plush.png" },
  { id: "c_rangiku_aial", name: "란기쿠 (도어락 대형)", handle: "도어락 10.00초", tier: "SSR", pack: "aial", subs: "AIAL S2", quote: "120cm 대형 인형의 위엄", emoji: "🧡", color: "#fb923c", basePower: 1900, img: "/assets/rangiku_bigdoll.png" },

  // ===== SR (10.0% — 리어레인지: 랄로·짤툰·미미미누·사물궁이·육식맨 등 상향) =====
  { id: "c_stel_mashiro", name: "네네코 마시로", handle: "@Mashiro", tier: "SR", pack: "vtuber", subs: "36만", quote: "포근한 고양이 메이드 버튜버", emoji: "🐱", color: "#cbd5e1", basePower: 760, setId: "set_stella" },
  { id: "c_stel_rize", name: "아카네 리제", handle: "@AkaneLize", tier: "SR", pack: "vtuber", subs: "38만", quote: "뱀파이어 로커의 매력", emoji: "🩸", color: "#e11d48", basePower: 780, setId: "set_stella" },
  { id: "c_stel_tabi", name: "아라하시 타비", handle: "@ArahashiTabi", tier: "SR", pack: "vtuber", subs: "34만", quote: "씩씩한 해적 지망생", emoji: "🏴‍☠️", color: "#0284c7", basePower: 740, setId: "set_stella" },
  { id: "c_px_heptagram", name: "각별", handle: "@heptagram10", tier: "SR", pack: "game", subs: "78만", quote: "천재 공학자 별이 떴다", emoji: "⭐", color: "#facc15", basePower: 820, setId: "set_pixel" },
  { id: "c_px_suhyen", name: "수현", handle: "@suhyen", tier: "SR", pack: "game", subs: "62만", quote: "포근한 토끼 보이스", emoji: "🐰", color: "#a855f7", basePower: 790, setId: "set_pixel" },
  { id: "c_px_dino", name: "공룡", handle: "@dino_pixel", tier: "SR", pack: "game", subs: "65만", quote: "픽셀 크루 분위기 메이커", emoji: "🦖", color: "#22c55e", basePower: 800, setId: "set_pixel" },
  { id: "c_px_rader", name: "라더", handle: "@rader", tier: "SR", pack: "game", subs: "59만", quote: "불타는 상어 액션", emoji: "🦈", color: "#ef4444", basePower: 780, setId: "set_pixel" },
  { id: "c_px_duckgae", name: "덕개", handle: "@duckgae", tier: "SR", pack: "game", subs: "54만", quote: "직감 발동! 수사의 달인", emoji: "🐶", color: "#f97316", basePower: 770, setId: "set_pixel" },
  { id: "c_g식백과", name: "김성회의 G식백과", handle: "@gsikbaekgwa", tier: "SR", pack: "game", subs: "96만", quote: "게임 업계 역사와 진실", emoji: "📚", color: "#3b82f6", basePower: 840 },
  { id: "c_ralo", name: "랄로", handle: "@RALO24", tier: "SR", pack: "game", subs: "132만", quote: "진지한 듯 웃긴 명언 제조기", emoji: "💬", color: "#0ea5e9", basePower: 850 },
  { id: "c_gwai", name: "괴물쥐", handle: "@tmxk319", tier: "SR", pack: "game", subs: "98만", quote: "아이고~ 나 죽네~", emoji: "🐭", color: "#64748b", basePower: 820 },
  { id: "c_zzal", name: "짤툰", handle: "@Jjaltoon", tier: "SR", pack: "variety", subs: "240만", quote: "약 빤 애니메이션 코미디", emoji: "😜", color: "#f97316", basePower: 860, setId: "set_comedy" },
  { id: "c_vr_mimiminu", name: "미미미누", handle: "@mimiminu", tier: "SR", pack: "variety", subs: "150만", quote: "5수생의 입시·예능 정복기", emoji: "🎓", color: "#3b82f6", basePower: 840 },
  { id: "c_seungwoo", name: "승우아빠", handle: "@swab85", tier: "SR", pack: "foodtech", subs: "148만", quote: "집에서 따라 하는 파인다이닝", emoji: "🔪", color: "#64748b", basePower: 840, setId: "set_cook" },
  { id: "c_jeongyuk", name: "정육왕", handle: "@MeatKing", tier: "SR", pack: "foodtech", subs: "72만", quote: "고기는 굽는 온도가 생명", emoji: "🥩", color: "#dc2626", basePower: 800, setId: "set_cook" },
  { id: "c_hatnim", name: "입짧은햇님", handle: "@haetnim", tier: "SR", pack: "foodtech", subs: "176만", quote: "놀라운 토요일 먹방 여신", emoji: "🍰", color: "#f472b6", basePower: 860, setId: "set_mukbang" },
  { id: "c_ft_food1", name: "육식맨", handle: "@YOOXICMAN", tier: "SR", pack: "foodtech", subs: "132만", quote: "고기 요리의 극한을 탐구", emoji: "🍖", color: "#b91c1c", basePower: 830, setId: "set_cook" },
  { id: "c_ft_sci1", name: "사물궁이 잡학지식", handle: "@samulgoongi", tier: "SR", pack: "foodtech", subs: "172만", quote: "일상의 사소한 궁금증 해결", emoji: "🧐", color: "#10b981", basePower: 840 },
  { id: "c_rem_aial", name: "렘 (경사 피규어 #3)", handle: "#3 경사 크레인", tier: "SR", pack: "aial", subs: "AIAL S2", quote: "들어 올려 내리꽂는 경사 기술", emoji: "💠", color: "#38bdf8", basePower: 820, img: "/assets/rem.png" },
  { id: "c_reze_fig", name: "레제 (경사 피규어 #10)", handle: "#10 경사 크레인", tier: "SR", pack: "aial", subs: "AIAL S2", quote: "체인소맨 폭발의 승부수", emoji: "💥", color: "#a855f7", basePower: 830, img: "/assets/reze.png", setId: "set_csm" },
  { id: "c_nezuko_aial", name: "네즈코 (피규어 #9)", handle: "#9 UFO 크레인", tier: "SR", pack: "aial", subs: "AIAL S2", quote: "귀여운 상자 속 혈귀 여동생", emoji: "🎋", color: "#f472b6", basePower: 810, img: "/assets/nezuko.png" },
  { id: "c_sinobu_aial", name: "시노부 (피규어 #12)", handle: "#12 UFO 크레인", tier: "SR", pack: "aial", subs: "AIAL S2", quote: "나비처럼 가벼운 핀포인트 공략", emoji: "🦋", color: "#818cf8", basePower: 810, img: "/assets/sinobu.png" },
  { id: "c_albedo_aial", name: "알베도 (줄 끊기)", handle: "#19 대형 크레인", tier: "SR", pack: "aial", subs: "AIAL S2", quote: "타원 궤도를 읽어 끊어내라", emoji: "🖤", color: "#6366f1", basePower: 820, img: "/assets/albedo_plush.png" },

  // ===== R (24.0%) =====
  { id: "c_hz_hani", name: "허니즈 허니츄러스", handle: "@Honeychurros", tier: "R", pack: "vtuber", subs: "12만", quote: "달콤한 보컬 버추얼", emoji: "🍯", color: "#f59e0b", basePower: 320 },
  { id: "c_hz_dam", name: "담유이", handle: "@DamYui", tier: "R", pack: "vtuber", subs: "11만", quote: "청량한 음색의 스트리머", emoji: "🎶", color: "#06b6d4", basePower: 315 },
  { id: "c_vt_roze", name: "로제타", handle: "@RosettaVT", tier: "R", pack: "vtuber", subs: "9.5만", quote: "수녀님 컨셉 토크 강자", emoji: "🌹", color: "#f43f5e", basePower: 310 },
  { id: "c_vt_chobok", name: "미츄 초보", handle: "@Meechu", tier: "R", pack: "vtuber", subs: "10만", quote: "활기찬 신인 버튜버", emoji: "🎤", color: "#ec4899", basePower: 310 },
  { id: "c_lck_doran", name: "T1 Doran", handle: "@Doran_top", tier: "R", pack: "game", subs: "21만", quote: "단단한 탑솔러의 캐리", emoji: "⚔️", color: "#dc2626", basePower: 345, setId: "set_lck" },
  { id: "c_sw_kongkong", name: "콩콩", handle: "@KongKong", tier: "R", pack: "game", subs: "24만", quote: "늪지대 믿음직한 팀원", emoji: "🌱", color: "#10b981", basePower: 335, setId: "set_swamp" },
  { id: "c_sw_noonkkot", name: "눈꽃", handle: "@Noonkkot", tier: "R", pack: "game", subs: "31만", quote: "늪지대 피지컬 담당", emoji: "❄️", color: "#38bdf8", basePower: 340, setId: "set_swamp" },
  { id: "c_gm_paka", name: "파카", handle: "@PAKA", tier: "R", pack: "game", subs: "45만", quote: "한 마디로 웃기는 스트리머", emoji: "🦙", color: "#38bdf8", basePower: 360 },
  { id: "c_gm_wolf", name: "울프 Wolf", handle: "@Wolf_T1", tier: "R", pack: "game", subs: "38만", quote: "먹방·리뷰 만능 전 프로", emoji: "🐺", color: "#ef4444", basePower: 350 },
  { id: "c_oknyang", name: "옥냥이", handle: "@oknyang", tier: "R", pack: "game", subs: "34만", quote: "인디게임 감별사", emoji: "🐈", color: "#eab308", basePower: 345 },
  { id: "c_gian", name: "인생84", handle: "@life84", tier: "R", pack: "variety", subs: "115만", quote: "기안84식 날것의 일상", emoji: "🎨", color: "#f59e0b", basePower: 380, setId: "set_talk" },
  { id: "c_dex", name: "덱스101", handle: "@DEX101", tier: "R", pack: "variety", subs: "88만", quote: "플러팅과 생존 예능", emoji: "🔥", color: "#ef4444", basePower: 370 },
  { id: "c_chicken", name: "달려라치킨", handle: "@RunChicken", tier: "R", pack: "foodtech", subs: "110만", quote: "클레이 미니어처 장인", emoji: "🐥", color: "#facc15", basePower: 375 },
  { id: "c_ft_tech1", name: "주연 ZUYONI", handle: "@ZUYONI", tier: "R", pack: "foodtech", subs: "75만", quote: "감성 IT·데스크셋업 리뷰", emoji: "💻", color: "#06b6d4", basePower: 360 },
  { id: "c_marine_aial", name: "마린 (인형 #2)", handle: "#2 인형 크레인", tier: "R", pack: "aial", subs: "AIAL S2", quote: "4집게 기본 인형 뽑기", emoji: "🎀", color: "#f472b6", basePower: 340, img: "/assets/kitagawa_marine_plush.png" },
  { id: "c_miku_aial", name: "미쿠 (확률기 #8)", handle: "#8 인형 크레인", tier: "R", pack: "aial", subs: "AIAL S2", quote: "강력 그립을 기대해봐", emoji: "🎵", color: "#22d3ee", basePower: 340, img: "/assets/miku_plush.png" },
  { id: "c_makima_aial", name: "마키마 (양갈래 #13)", handle: "#13 인형 크레인", tier: "R", pack: "aial", subs: "AIAL S2", quote: "양갈래 2집게의 극한 난이도", emoji: "⛓️", color: "#dc2626", basePower: 350, img: "/assets/makima_plush.png", setId: "set_csm" },
  { id: "c_turntable_aial", name: "회전판 크레인 (#16)", handle: "#16 특수 크레인", tier: "R", pack: "aial", subs: "AIAL S2", quote: "돌아가는 원판을 정확히 조준!", emoji: "💿", color: "#a855f7", basePower: 360, setId: "set_special" },
  { id: "c_gimmick_aial", name: "기믹 크레인 (#17)", handle: "#17 특수 크레인", tier: "R", pack: "aial", subs: "AIAL S2", quote: "강철·얼음·오뚝이 기믹 돌파", emoji: "🧩", color: "#38bdf8", basePower: 360, setId: "set_special" },
  { id: "c_lucy_aial", name: "루시 (피규어 #7)", handle: "#7 UFO 크레인", tier: "R", pack: "aial", subs: "AIAL S2", quote: "사이버펑크 감성 피규어", emoji: "🌆", color: "#06b6d4", basePower: 345, img: "/assets/lucy.png" },

  // ===== N (60.0% — 입문 & 합성 재료) =====
  { id: "c_tayama_aial", name: "타야마 (삼발이 #5)", handle: "#5 인형 크레인", tier: "N", pack: "aial", subs: "AIAL S2", quote: "3집게의 손맛", emoji: "🧸", color: "#94a3b8", basePower: 125, img: "/assets/tayama_plush.png" },
  { id: "c_sandrone_aial", name: "산드로네 (높은벽 #11)", handle: "#11 인형 크레인", tier: "N", pack: "aial", subs: "AIAL S2", quote: "높은 배출구 벽을 넘겨라", emoji: "⚙️", color: "#64748b", basePower: 125, img: "/assets/sandrone_plush.png" },
  { id: "c_vanica_aial", name: "바니카 (피규어 #6)", handle: "#6 UFO 크레인", tier: "N", pack: "aial", subs: "AIAL S2", quote: "정석 2-Bar 공략", emoji: "🩸", color: "#ef4444", basePower: 125, img: "/assets/vanica.png" },
  { id: "c_poke_see", name: "이상해씨 (밀판/메달)", handle: "AIAL 포켓몬", tier: "N", pack: "aial", subs: "AIAL S2", quote: "밀판의 영원한 친구", emoji: "🌱", color: "#10b981", basePower: 130, img: "/assets/pokemon_see.png", setId: "set_poke" },
  { id: "c_poke_ggobu", name: "꼬부기 (밀판/메달)", handle: "AIAL 포켓몬", tier: "N", pack: "aial", subs: "AIAL S2", quote: "시원한 물대포 푸셔", emoji: "💧", color: "#0ea5e9", basePower: 130, img: "/assets/pokemon_ggobu.png", setId: "set_poke" },
  { id: "c_poke_fire", name: "파이리 (밀판/메달)", handle: "AIAL 포켓몬", tier: "N", pack: "aial", subs: "AIAL S2", quote: "불꽃 꼬리 잭팟 캡슐", emoji: "🔥", color: "#f97316", basePower: 130, img: "/assets/pokemon_fire.png", setId: "set_poke" },
  { id: "c_cap_zero", name: "제로투 (캡슐 #15)", handle: "AIAL 캡슐토이", tier: "N", pack: "aial", subs: "AIAL S2", quote: "레버 돌릴 때 두근두근", emoji: "💊", color: "#fb7185", basePower: 120, img: "/assets/capsule_zerotwo.png" },
  { id: "c_cap_nami", name: "나미 (캡슐 #15)", handle: "AIAL 캡슐토이", tier: "N", pack: "aial", subs: "AIAL S2", quote: "황금 보물을 향해", emoji: "🍊", color: "#f59e0b", basePower: 120, img: "/assets/capsule_nami.png" },
  { id: "c_cap_yor", name: "요르 포져 (캡슐 #15)", handle: "AIAL 캡슐토이", tier: "N", pack: "aial", subs: "AIAL S2", quote: "가시공주의 한 방", emoji: "🗡️", color: "#60a5fa", basePower: 120, img: "/assets/capsule_yor.png" },
  { id: "c_sw_daju", name: "다주", handle: "@Daju_swamp", tier: "N", pack: "game", subs: "26만", quote: "유쾌한 늪지대 홍일점", emoji: "🎀", color: "#f472b6", basePower: 135, setId: "set_swamp" },
  { id: "c_sw_manjok", name: "만득", handle: "@Mandeuk", tier: "N", pack: "game", subs: "22만", quote: "늪지대 건축과 예능", emoji: "🧱", color: "#f59e0b", basePower: 135, setId: "set_swamp" },
  { id: "c_vt_gomem1", name: "비밀소녀", handle: "@SecretGirl_VT", tier: "N", pack: "vtuber", subs: "8만", quote: "고멤 아카데미의 4차원", emoji: "🔮", color: "#a855f7", basePower: 120 },
  { id: "c_vt_gomem2", name: "독고혜지", handle: "@DokgoHyeji", tier: "N", pack: "vtuber", subs: "9만", quote: "묵직한 보이스의 매력", emoji: "🎸", color: "#64748b", basePower: 120 },
  { id: "c_vt_indie1", name: "루리웹 남궁루리", handle: "@Namgung", tier: "N", pack: "vtuber", subs: "5.8만", quote: "친근한 방송 토크", emoji: "🎙️", color: "#0284c7", basePower: 120 },
  { id: "c_vr_jooho", name: "주호민(펄)", handle: "@PearlTube", tier: "N", pack: "variety", subs: "50만", quote: "파괴왕의 토크쇼", emoji: "🥚", color: "#eab308", basePower: 140 },
];

export interface YchaSetDef {
  id: string;
  name: string;
  desc: string;
  rewardPts: number;
  titleReward: string;
  cardIds: string[];
}

export const YCHA_SETS: YchaSetDef[] = [
  { id: "set_isedol", name: "이세계 크루 세트", desc: "우왁굳 + 이세돌 6인", rewardPts: 350, titleReward: "이세계 오너", cardIds: ["c_woowak", "c_ise_gosegu", "c_ise_lilpa", "c_ise_ine", "c_ise_jingburger", "c_ise_jururu", "c_ise_vichan"] },
  { id: "set_stella", name: "스텔라 유니버스 세트", desc: "칸나 · 유니 · 히나 · 마시로 · 리제 · 타비", rewardPts: 300, titleReward: "별빛 프로듀서", cardIds: ["c_stel_kanna", "c_stel_yuni", "c_stel_hina", "c_stel_mashiro", "c_stel_rize", "c_stel_tabi"] },
  { id: "set_lck", name: "LCK 레전드 세트", desc: "페이커 · 케리아 · 구마유시 · 오너 · 쵸비 · 도란", rewardPts: 380, titleReward: "소환사의 협곡 지배자", cardIds: ["c_faker", "c_t1_keria", "c_t1_gumayusi", "c_t1_oner", "c_chovy", "c_lck_doran"] },
  { id: "set_pixel", name: "픽셀 미스터리 크루", desc: "잠뜰 · 각별 · 수현 · 공룡 · 라더 · 덕개", rewardPts: 260, titleReward: "픽셀 탐정", cardIds: ["c_sleepground", "c_px_heptagram", "c_px_suhyen", "c_px_dino", "c_px_rader", "c_px_duckgae"] },
  { id: "set_swamp", name: "늪지대 레전드", desc: "양띵 · 콩콩 · 눈꽃 · 다주 · 만득", rewardPts: 240, titleReward: "늪지대 개척자", cardIds: ["c_yd", "c_sw_kongkong", "c_sw_noonkkot", "c_sw_daju", "c_sw_manjok"] },
  { id: "set_talk", name: "예능 토크 왕국", desc: "침착맨 · 워크맨 · 뜬뜬 · 인생84", rewardPts: 280, titleReward: "오히려 좋아", cardIds: ["c_chim", "c_workman", "c_ddun", "c_gian"] },
  { id: "set_comedy", name: "스케치 코미디 크루", desc: "피식대학 · 숏박스 · 너덜트 · 짤툰", rewardPts: 260, titleReward: "웃음 수저", cardIds: ["c_psick", "c_shortbox", "c_nerdelt", "c_zzal"] },
  { id: "set_mukbang", name: "식사배틀 먹방 5대장", desc: "쯔양 · 히밥 · 입짧은햇님 · 햄지 · 문복희", rewardPts: 360, titleReward: "위장의 지배자", cardIds: ["c_tzuyang", "c_heebab", "c_hatnim", "c_hamzy", "c_boki"] },
  { id: "set_cook", name: "미슐랭 쿡방 세트", desc: "백종원 · 승우아빠 · 정육왕 · 육식맨", rewardPts: 280, titleReward: "마스터 셰프", cardIds: ["c_paik", "c_seungwoo", "c_jeongyuk", "c_ft_food1"] },
  { id: "set_special", name: "AIAL 특수 크레인 4종", desc: "회전판 · 기믹 · 아스카 시소 · 오리히메 자석", rewardPts: 300, titleReward: "특수 기믹 마스터", cardIds: ["c_turntable_aial", "c_gimmick_aial", "c_asuka_aial", "c_orihime_aial"] },
  { id: "set_csm", name: "체인소맨 트리오", desc: "레제 대형 · 레제 피규어 · 마키마", rewardPts: 240, titleReward: "공안 특이4과", cardIds: ["c_reze_big", "c_reze_fig", "c_makima_aial"] },
  { id: "set_poke", name: "포켓몬 밀판 트리오", desc: "이상해씨 · 꼬부기 · 파이리", rewardPts: 140, titleReward: "태초마을 트레이너", cardIds: ["c_poke_see", "c_poke_ggobu", "c_poke_fire"] },
];

export interface YchaAchDef {
  id: string;
  title: string;
  desc: string;
  badge: string;
}

export const YCHA_ACHIEVEMENTS: YchaAchDef[] = [
  { id: "first_pack", title: "첫 카드 오픈", desc: "Y챠에서 첫 카드 1장 이상 획득", badge: "🃏" },
  { id: "packs_10", title: "카드 매니아", desc: "누적 10팩 이상 개봉", badge: "📦" },
  { id: "packs_50", title: "헤비 컬렉터", desc: "누적 50팩 이상 개봉", badge: "🔥" },
  { id: "got_sr", title: "보라빛 행운", desc: "SR 이상 등급 카드 1장 이상 획득", badge: "💜" },
  { id: "got_ssr", title: "24K 금박 오너", desc: "SSR 이상 등급 카드 1장 이상 획득", badge: "🪙" },
  { id: "got_ur", title: "샴페인 레이저", desc: "UR 이상 등급 카드 1장 이상 획득", badge: "⚡" },
  { id: "got_lr", title: "신화의 증명", desc: "LR(0.5%) 카드 1장 이상 획득", badge: "🌈" },
  { id: "got_mr", title: "초월 최강 MR", desc: "합성 전용 초월 최강 MR 카드 획득", badge: "🌌" },
  { id: "max_enhance_10", title: "+10강 초월 장인", desc: "카드 1장을 최대 +10강까지 강화 완료", badge: "🔨" },
  { id: "xr_awaken", title: "XR 한계돌파", desc: "동일 카드 10장 누적으로 블랙골드 XR 각성 달성", badge: "🖤" },
  { id: "kinds_25", title: "도감 수집가", desc: "서로 다른 카드 25종 이상 수집", badge: "📖" },
  { id: "kinds_50", title: "백과사전", desc: "서로 다른 카드 50종 이상 수집", badge: "🏛️" },
  { id: "set_1", title: "크루 완성자", desc: "세트 도감 1개 이상 완성", badge: "🏅" },
  { id: "set_3", title: "유니버스 오너", desc: "세트 도감 3개 이상 완성", badge: "👑" },
];
