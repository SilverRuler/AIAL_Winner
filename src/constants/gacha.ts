import { GachaBoxItem, GachaColorTheme, GachaRarity } from '@/types/gacha';

/**
 * UFO 브릿지 크레인 (2-Bar 하시와타시) + 인형 가챠 + 밀판 물리 및 스테이지 상수
 * Three.js, Rapier3D, Jolt-Physics 및 서버가 동일한 좌표계와 치수를 사용하도록 단일 소스에서 관리
 */
export const GACHA_PHYSICS = {
  // 4개의 평행 Bar (중앙 빨간색 낙하용 2개 Bar 틈새 0.73으로 소폭 좁혀 난이도 상향 + 앞/뒤 외곽 높은 보조 Bar 2개)
  BAR_Y: 0.72,
  BAR_RADIUS: 0.09,
  BAR_HALF_Z: 0.455,      // 중앙 앞 Bar: +0.455, 뒤 Bar: -0.455 (중심 간격 0.91, 내경 틈새 0.73)
  OUTER_BAR_Y: 1.06,      // 외곽 Bar 높이 (중앙 Bar보다 Y축으로 높게 배치)
  OUTER_BAR_HALF_Z: 1.02, // 외곽 앞 Bar: +1.02, 뒤 Bar: -1.02 (중앙 Bar보다 바깥쪽에 배치)
  BAR_LENGTH: 3.6,        // 개별 1상품 전용 컴팩트 UFO 브릿지 (상품 간 충돌 원천 제거 & 확대 시야)

  // 상품 상자 크기 (기본 참조 치수)
  BOX_W: 0.60,
  BOX_H: 0.60,
  BOX_D: 1.46,
  BOX_MASS: 1.55,

  // 낙하 승리 판정 Y 임계값 (Bar/밀판 아래 WIN 슈트 영역 진입)
  DROP_Y_THRESHOLD: -0.28,

  // 외곽 안전 벽 / 경사 가이드 범위
  CABINET_HALF_X: 1.78,
  CABINET_HALF_Z: 2.02,

  // 크레인 이동 범위 및 속도
  CLAW_HOME_X: -1.36,
  CLAW_HOME_Z: 1.42,
  CLAW_HOME_Y: 3.24,
  CLAW_MIN_X: -1.36,
  CLAW_MAX_X: 1.36,
  CLAW_MIN_Z: -1.18,
  CLAW_MAX_Z: 1.42,
  CLAW_DROP_Y: 1.44,
  CLAW_LIFT_Y: 3.04,
  MOVE_SPEED_X: 0.825,
  MOVE_SPEED_Z: 0.625,
  CLAW_DESCEND_SPEED: 0.475,

  // 턴 락 타임아웃 (25초 - 플레이 중 8초마다 하트비트로 자동 연장, 비정상 이탈 시 25초 내 자동 해제)
  LOCK_TTL_MS: 25 * 1000,
};

export const GACHA_SLOT_X = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const;
export const GACHA_TOTAL_SLOTS = 21; // 12-13: #20 아스카(시소) · #21 오리히메(자석) 추가
export const GACHA_MACHINE_COUNT = GACHA_TOTAL_SLOTS;
export const GACHA_ALL_SLOT_INDICES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] as const;

export type GachaMachineCategory = 'figure' | 'plush' | 'pusher' | 'capsule' | 'special';

export function getMachineDocId(machineIndex: number): string {
  const safeIdx = Math.max(0, Math.min(GACHA_MACHINE_COUNT - 1, Math.floor(machineIndex || 0)));
  return `ufo_machine_${safeIdx}`;
}

export function normalizeMachineIndex(raw: unknown, fallback = 0): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 0 || n >= GACHA_MACHINE_COUNT) return fallback;
  return n;
}

/**
 * 슬롯별(1번~14번) 상품 규격 및 난이도 단계 (피규어 8종 + 인형 5종 + 밀판 1종)
 */
export const GACHA_SLOT_BOX_DIMS = [
  { w: 0.58, h: 0.54, d: 1.38, mass: 1.40 }, // #1 페른(피규어)
  { w: 1.06, h: 0.46, d: 1.08, mass: 1.46 }, // #2 키타가와 마린(인형)
  { w: 0.64, h: 0.58, d: 1.52, mass: 1.64 }, // #3 렘(피규어)
  { w: 0.54, h: 0.52, d: 1.32, mass: 1.25 }, // #4 프리렌(피규어)
  { w: 0.52, h: 0.44, d: 1.56, mass: 1.60 }, // #5 타야마(인형)
  { w: 0.90, h: 0.58, d: 1.08, mass: 1.58 }, // #6 바니카(피규어)
  { w: 0.62, h: 0.58, d: 1.48, mass: 1.56 }, // #7 루시(피규어)
  { w: 0.94, h: 0.44, d: 1.44, mass: 1.52 }, // #8 하쿠네 미쿠(인형)
  { w: 0.60, h: 0.56, d: 1.44, mass: 1.48 }, // #9 네즈코(피규어)
  { w: 0.66, h: 0.64, d: 1.58, mass: 1.76 }, // #10 레제(피규어)
  { w: 0.96, h: 0.44, d: 1.36, mass: 1.32 }, // #11 산드로네(인형)
  { w: 0.56, h: 0.54, d: 1.36, mass: 1.34 }, // #12 시노부(피규어)
  { w: 0.53, h: 0.44, d: 1.54, mass: 1.58 }, // #13 마키마(인형)
  { w: 0.33, h: 0.28, d: 0.33, mass: 0.42 }, // #14 포켓몬(밀판 · 소형 캡슐)
  { w: 0.34, h: 0.34, d: 0.34, mass: 0.30 }, // #15 캡슐토이(캡슐)
  { w: 0.96, h: 0.44, d: 1.36, mass: 1.40 }, // #16 회전판 크레인 (대표값 · 실제 인형 규격은 자리별 스킨)
  { w: 0.52, h: 0.40, d: 0.52, mass: 1.20 }, // #17 기믹 크레인 (대표값 · 실제 규격은 자리별 기믹)
  { w: 2.997, h: 1.15, d: 4.5, mass: 3.0 }, // #18 보아 핸콕 — 12-07 줄 끊기: 매달린 대형 인형 1개 (×0.75: 폭 약 2.2 · 키 약 3.4)
  { w: 3.119, h: 1.15, d: 4.5, mass: 3.0 }, // #19 알베도 — 12-07 줄 끊기
  { w: 0.27, h: 0.19, d: 0.45, mass: 0.85 }, // #20 아스카(시소) — 원본 이미지(0.6) 비율 긴 피규어 박스 (LAUNCH 3 + 바닥 5)
  { w: 0.28, h: 0.16, d: 0.50, mass: 0.55 }, // #21 오리히메(자석) — 원본 이미지(0.56) 비율 직사각 자석 블록
] as const;

/** #16 회전판 크레인: 인형 기계와 같은 4집게 + 천천히 도는 원판 위의 인형 5개 */
export function isTurntableSlot(slotIndex: number): boolean {
  return slotIndex === 15;
}

/** #17 기믹 크레인: 인형 기계와 같은 4집게 + 무거운/미끄러운/굴러가는/쌓인 기믹 상품 */
export function isGimmickSlot(slotIndex: number): boolean {
  return slotIndex === 16;
}

/** #20 아스카(시소): 지렛대(시소) + 무거운 쇠추 낙하 반동 뽑기 */
export function isSeesawSlot(slotIndex: number): boolean {
  return slotIndex === 19;
}

/** #21 오리히메(자석): 전자석 헤드로 금속 캡슐/쇠구슬 낚시 뽑기 */
export function isMagnetSlot(slotIndex: number): boolean {
  return slotIndex === 20;
}

/** 신규 특수 기계(#16 회전판 · #17 기믹 · #20 아스카(시소) · #21 오리히메(자석)) */
export function isSpecialSlot(slotIndex: number): boolean {
  return isTurntableSlot(slotIndex) || isGimmickSlot(slotIndex) || isSeesawSlot(slotIndex) || isMagnetSlot(slotIndex);
}

/** 🧸 12-06 대형 인형 크레인 (#18 보아 핸콕 · #19 알베도): 인형 기계와 같은 4집게, 사람만 한 인형 4개로 꽉 찬 기계 */
export function isBigCraneSlot(slotIndex: number): boolean {
  return slotIndex === 17 || slotIndex === 18;
}
export const BIG_CRANE_COUNT = 1; // 12-07: 줄 끊기 — 아주 큰 인형 1개 (매달린 자세는 Unity 가 그림)

export function isPlushSlot(slotIndex: number): boolean {
  return slotIndex === 1 || slotIndex === 4 || slotIndex === 7 || slotIndex === 10 || slotIndex === 12 || isSpecialSlot(slotIndex) || isBigCraneSlot(slotIndex);
}

export function isPusherSlot(slotIndex: number): boolean {
  return slotIndex === 13;
}

export function isCapsuleSlot(slotIndex: number): boolean {
  return slotIndex === 14;
}

export function isFigureSlot(slotIndex: number): boolean {
  return !isPlushSlot(slotIndex) && !isPusherSlot(slotIndex) && !isCapsuleSlot(slotIndex);
}

export function getMachineCategory(slotIndex: number): GachaMachineCategory {
  if (isSpecialSlot(slotIndex)) return 'special';
  if (isCapsuleSlot(slotIndex)) return 'capsule';
  if (isPusherSlot(slotIndex)) return 'pusher';
  if (isPlushSlot(slotIndex)) return 'plush';
  return 'figure';
}

export const PLUSH_MOUND_COUNT = 5;
export const PLUSH_MOUND_SCALE = 0.75;
export const PLUSH_FLOOR_Y = 0.00;
export const PLUSH_CHUTE_WALL_HEIGHT = 1.55;
export const PLUSH_CHUTE_HOME_X = -1.11;
export const PLUSH_CHUTE_HOME_Z = 1.07;

// #16 회전판 크레인: 원판 (Rapier 좌표 · 배출구(좌전방)를 피해 오른쪽 필드에 배치)
export const TURNTABLE_CENTER_X = 0.56;
export const TURNTABLE_CENTER_Z = -0.12;
export const TURNTABLE_RADIUS = 1.18;
export const TURNTABLE_TOP_Y = 0.05;
export const TURNTABLE_SPEED = 0.42; // rad/s (약 15초에 1바퀴)
/** 회전판 인형 스킨: 기존 인형 기계(#2 마린 · #5 타야마 · #8 미쿠 · #11 산드로네 · #13 마키마)를 자리별로 */
export const TURNTABLE_SKIN_SLOTS = [1, 4, 7, 10, 12] as const;
export const TURNTABLE_SKIN_NAMES = ['마린', '타야마', '미쿠', '산드로네', '마키마'] as const;

export type GachaGimmick = 'heavy' | 'slippery' | 'ball' | 'tower' | 'dice' | 'roly';
/** #17 기믹 상품 (자리 번호로 고정, 2026-12-04 개편: 5개 전부 다른 기믹 · 더 어렵게)
 *  0 무거운 강철 상자 · 1 미끄러운 얼음판(납작) · 2 통통 튀는 공 · 3 꼬마 주사위 · 4 오뚝이 */
export const GIMMICK_SEATS: ReadonlyArray<{ gimmick: GachaGimmick; name: string; w: number; h: number; d: number; x: number; z: number; layer: number; yaw: number }> = [
  { gimmick: 'heavy', name: '무거운 강철 상자', w: 0.52, h: 0.40, d: 0.52, x: 0.24, z: -1.10, layer: 0, yaw: 0.5 },
  { gimmick: 'slippery', name: '미끄러운 얼음판', w: 0.58, h: 0.24, d: 0.66, x: 1.18, z: -0.50, layer: 0, yaw: -0.7 },
  { gimmick: 'ball', name: '통통 튀는 공', w: 0.40, h: 0.40, d: 0.40, x: -1.06, z: -1.08, layer: 0, yaw: 0 },
  { gimmick: 'dice', name: '꼬마 주사위', w: 0.24, h: 0.24, d: 0.24, x: 0.66, z: 0.50, layer: 0, yaw: 0.35 },
  { gimmick: 'roly', name: '오뚝이', w: 0.36, h: 0.52, d: 0.36, x: -0.16, z: -0.28, layer: 0, yaw: 0 },
];

export function getTurntableSkinSlot(seatIndex: number): number {
  const n = TURNTABLE_SKIN_SLOTS.length;
  return TURNTABLE_SKIN_SLOTS[((Math.floor(seatIndex || 0) % n) + n) % n];
}

export function getGimmickSeat(seatIndex: number) {
  const n = GIMMICK_SEATS.length;
  return GIMMICK_SEATS[((Math.floor(seatIndex || 0) % n) + n) % n];
}

/** 상품 1개의 실제 규격 (회전판은 자리별 인형 스킨, 기믹은 자리별 기믹 규격) */
export function getItemDimensions(slotIndex: number, seatIndex: number = 0): { w: number; h: number; d: number; mass: number } {
  if (isTurntableSlot(slotIndex)) return getBoxDimensions(getTurntableSkinSlot(seatIndex));
  if (isGimmickSlot(slotIndex)) {
    const g = getGimmickSeat(seatIndex);
    return { w: g.w, h: g.h, d: g.d, mass: getBoxDimensions(slotIndex).mass };
  }
  return getBoxDimensions(slotIndex);
}

// #14 포켓몬(밀판) 스테이지 상수
export const PUSHER_DECK_COUNT = 5;
export const PUSHER_PIT_COUNT = 20;
export const PUSHER_TOTAL_COUNT = PUSHER_DECK_COUNT + PUSHER_PIT_COUNT; // 25개 캡슐
export const PUSHER_CAPSULE_RADIUS = 0.165;
export const PUSHER_CAPSULE_HEIGHT = 0.28;
export const PUSHER_DECK_Y = 0.36;           // 밀판 하단 고정 선반 윗면 Y
export const PUSHER_DECK_FRONT_Z = 0.519;    // 12-07 밑판 +5% (2.285→2.399, 앞 끝 0.405→0.519).
// (이전) PUSHER_DECK_FRONT_Z = 0.405;    // 2026-12-06 밑판 길이 -20% (뒤 끝 -1.88 고정, 길이 2.856→2.285, 앞 끝 0.976→0.405). 이 Z를 넘어가면 좌전방 WIN 배출구로 낙하
export const PUSHER_BARRICADE_X = -0.41;     // 좌측 밀판·투입구 vs 우측 캡슐존 사이 ㅣ 바리케이트
export const PUSHER_BARRICADE_H = 1.24;
export const PUSHER_SLIDER_WIDTH = 1.24;
export const PUSHER_SLIDER_HEIGHT = 0.26;
export const PUSHER_SLIDER_DEPTH = 0.90;     // halfD = 0.45
export const PUSHER_SLIDER_Z_BACK = -1.50;   // 후퇴 끝 (앞면 -1.05)
export const PUSHER_SLIDER_Z_FRONT = -0.96;  // 전진 끝 (앞면 -0.51)
export const PUSHER_SLIDER_SPEED = 2.35;     // rad/s (~2.67초 1왕복)
export const PUSHER_DROP_HOME_X = -1.10;     // 크레인 시작 & 밀판 위 드롭 지점 X
export const PUSHER_DROP_HOME_Z = -0.74;     // 크레인 시작 & 밀판 위 드롭 지점 Z (후퇴 밀대와 8개 캡슐 사이)
export const PUSHER_CHUTE_CENTER_X = -1.10;
export const PUSHER_CHUTE_CENTER_Z = 1.20;

export const POKEMON_CAPSULE_TYPES = [
  { key: 'see', name: '이상해씨', imgSrc: '/assets/pokemon_see.png', color: '#10b981', rim: '#6ee7b7' },
  { key: 'ggobu', name: '꼬부기', imgSrc: '/assets/pokemon_ggobu.png', color: '#0ea5e9', rim: '#7dd3fc' },
  { key: 'fire', name: '파이리', imgSrc: '/assets/pokemon_fire.png', color: '#f97316', rim: '#fdba74' },
] as const;

export function getPokemonCapsuleInfo(seatIndex: number, label?: string) {
  if (label) {
    if (label.includes('이상해씨')) return POKEMON_CAPSULE_TYPES[0];
    if (label.includes('꼬부기')) return POKEMON_CAPSULE_TYPES[1];
    if (label.includes('파이리')) return POKEMON_CAPSULE_TYPES[2];
  }
  const idx = Math.abs(Math.floor(seatIndex || 0)) % POKEMON_CAPSULE_TYPES.length;
  return POKEMON_CAPSULE_TYPES[idx];
}

export const SEESAW_PRIZE_COUNT = 8; // LAUNCH 3개 + 주변 바닥 산개 5개
export const MAGNET_PRIZE_COUNT = 5;

// #15 캡슐토이: 투명 드럼 내부 실제 유한 풀 (당첨 6 [각 캐릭터 2개씩] + 꽝 30 = 36개)
export const CAPSULE_POOL_PRIZES = [
  { key: 'zerotwo', name: '제로투', colorTheme: 'rose' as GachaColorTheme, imgSrc: '/assets/capsule_zerotwo.png', ring: '#fb7185' },
  { key: 'nami', name: '나미', colorTheme: 'gold' as GachaColorTheme, imgSrc: '/assets/capsule_nami.png', ring: '#f59e0b' },
  { key: 'yor', name: '요르 포져', colorTheme: 'purple' as GachaColorTheme, imgSrc: '/assets/capsule_yor.png', ring: '#8b5cf6' },
] as const;
export const CAPSULE_POOL_PRIZE_COPIES = 2;
export const CAPSULE_POOL_PRIZE_COUNT = CAPSULE_POOL_PRIZES.length * CAPSULE_POOL_PRIZE_COPIES; // 6개
export const CAPSULE_POOL_MISS_COUNT = 30;
export const CAPSULE_POOL_TOTAL = CAPSULE_POOL_PRIZE_COUNT + CAPSULE_POOL_MISS_COUNT; // 36개

export function getCapsulePoolInfo(item: Pick<GachaBoxItem, 'label' | 'seatIndex'>): {
  key: string;
  name: string;
  isMiss: boolean;
  ring: string;
  imgSrc?: string;
  colorTheme: GachaColorTheme;
} {
  const lbl = String(item.label || '');
  if (!lbl || lbl.includes('꽝')) {
    return { key: 'miss', name: '꽝', isMiss: true, ring: '#64748b', colorTheme: 'gold' };
  }
  const byName = CAPSULE_POOL_PRIZES.find((p) => lbl.includes(p.name));
  if (byName) return { ...byName, isMiss: false };
  const idx = Math.abs(Math.floor(item.seatIndex || 0));
  if (idx < CAPSULE_POOL_PRIZES.length) return { ...CAPSULE_POOL_PRIZES[idx], isMiss: false };
  return { key: 'miss', name: '꽝', isMiss: true, ring: '#64748b', colorTheme: 'gold' };
}

export function getCapsulePoolStats(items: ReadonlyArray<GachaBoxItem>) {
  let prizeCount = 0;
  let missCount = 0;
  let goldCount = 0;
  let rainbowCount = 0;
  for (const it of items) {
    const info = getCapsulePoolInfo(it);
    if (info.isMiss) {
      missCount++;
    } else {
      prizeCount++;
      if (it.rarity === 'gold') goldCount++;
      else if (it.rarity === 'rainbow') rainbowCount++;
    }
  }
  return {
    total: items.length,
    prizeCount,
    missCount,
    goldCount,
    rainbowCount,
  };
}

export function getMachineFullItemCount(slotIndex: number): number {
  if (isCapsuleSlot(slotIndex)) return CAPSULE_POOL_TOTAL;
  if (isPusherSlot(slotIndex)) return PUSHER_TOTAL_COUNT;
  if (isBigCraneSlot(slotIndex)) return BIG_CRANE_COUNT;
  if (isSeesawSlot(slotIndex)) return SEESAW_PRIZE_COUNT;
  if (isMagnetSlot(slotIndex)) return MAGNET_PRIZE_COUNT;
  if (isPlushSlot(slotIndex)) return PLUSH_MOUND_COUNT;
  return 1;
}

type PlushSeat = { x: number; z: number; layer: number; yaw: number };

function buildPlushScatterLayout5(): readonly PlushSeat[] {
  const seats: PlushSeat[] = [];
  const push = (x: number, z: number, yawDeg: number) => {
    const yaw = Number(((yawDeg * Math.PI) / 180).toFixed(3));
    seats.push({ x: Number(x.toFixed(3)), z: Number(z.toFixed(3)), layer: 0, yaw });
  };

  // 바닥 L자 필드 전역에 여유 있게 5개 산개 배치
  const wideScatter: Array<[number, number, number]> = [
    [-1.08, -1.10,   32],
    [ 0.24, -1.16,  -46],
    [ 1.18, -0.58,  124],
    [ 0.28,  0.22, -138],
    [ 1.06,  0.96,   54],
  ];
  wideScatter.forEach(([x, z, deg]) => push(x, z, deg));

  return seats;
}

const PLUSH_MOUND_LAYOUT: readonly PlushSeat[] = buildPlushScatterLayout5();

type PusherSeat = { x: number; y: number; z: number; yaw: number };

function buildPusherCapsuleLayout28(): readonly PusherSeat[] {
  const seats: PusherSeat[] = [];
  const deckY = Number((PUSHER_DECK_Y + PUSHER_CAPSULE_HEIGHT / 2 + 0.008).toFixed(3));
  const pitY0 = Number((PLUSH_FLOOR_Y + PUSHER_CAPSULE_HEIGHT / 2 + 0.008).toFixed(3));
  const pitY1 = Number((PLUSH_FLOOR_Y + PUSHER_CAPSULE_HEIGHT * 1.5 + 0.014).toFixed(3));

  const add = (x: number, y: number, z: number, deg: number) => {
    seats.push({
      x: Number(x.toFixed(3)),
      y,
      z: Number(z.toFixed(3)),
      yaw: Number(((deg * Math.PI) / 180).toFixed(3)),
    });
  };

  // 1) 좌측 밀판 위 기본 8개 캡슐 (앞줄 3 + 중줄 3 + 뒷줄 2, 배출구 경계 +0.50 직전에 아슬아슬하게 배치)
  const deckCoords: Array<[number, number, number]> = [
    // 12-06: 밑판이 짧아져(앞 끝 0.405) 세 줄 모두 0.10 뒤로 — 앞줄은 예전처럼 끝에서 캡슐 반지름만큼 안쪽
    [-1.46,  0.24,   12],
    [-1.10,  0.25,  -18],
    [-0.74,  0.24,   25],
    [-1.42, -0.10,  -30],
    [-1.08, -0.11,   15],
    [-0.75, -0.09,  -12],
    [-1.28, -0.44,   28],
    [-0.92, -0.44,  -22],
  ];
  deckCoords.forEach(([x, z, deg]) => add(x, deckY, z, deg));

  // 2) ㅣ 바리케이트(X=-0.41) 우측 상품 존 20개 캡슐 (바닥 14개 + 상단 6개 풍성하게 산개)
  const pitBottom14: Array<[number, number, number]> = [
    [-0.08, -1.36,   15],
    [ 0.44, -1.40,  -35],
    [ 0.96, -1.34,   48],
    [ 1.44, -1.26,  -20],
    [-0.04, -0.72,  -50],
    [ 0.50, -0.78,   22],
    [ 1.04, -0.68,  -14],
    [ 1.48, -0.56,   62],
    [-0.06, -0.04,   34],
    [ 0.48,  0.02,  -28],
    [ 1.02,  0.08,   18],
    [ 1.46,  0.22,  -45],
    [ 0.14,  0.82,   40],
    [ 0.92,  0.96,  -30],
  ];
  pitBottom14.forEach(([x, z, deg]) => add(x, pitY0, z, deg));

  const pitTop6: Array<[number, number, number]> = [
    [ 0.18, -1.06,  -18],
    [ 0.74, -1.04,   36],
    [ 1.24, -0.94,  -42],
    [ 0.22, -0.36,   52],
    [ 0.76, -0.32,  -25],
    [ 0.54,  0.48,   28],
  ];
  pitTop6.forEach(([x, z, deg]) => add(x, pitY1, z, deg));

  return seats;
}

const PUSHER_CAPSULE_LAYOUT: readonly PusherSeat[] = buildPusherCapsuleLayout28();

function quatFromYaw(yaw: number): [number, number, number, number] {
  const half = yaw / 2;
  return [0, Number(Math.sin(half).toFixed(4)), 0, Number(Math.cos(half).toFixed(4))];
}

function isInChuteZone(x: number, z: number, padX = -0.20, padZ = 0.00): boolean {
  return x < padX && z > padZ;
}

function scatterFloorCoords(opts: {
  count: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  minDist: number;
  isForbidden?: (x: number, z: number) => boolean;
  seedPts?: Array<[number, number]>;
}): Array<[number, number]> {
  const { count, xMin, xMax, zMin, zMax, minDist, isForbidden } = opts;
  const pts: Array<[number, number]> = [];
  const allPts: Array<[number, number]> = opts.seedPts ? [...opts.seedPts] : [];
  let minD = minDist;

  for (let round = 0; round < 3 && pts.length < count; round++) {
    const reqDistSq = minD * minD;
    for (let attempt = 0; attempt < 900 && pts.length < count; attempt++) {
      const x = Number((xMin + Math.random() * (xMax - xMin)).toFixed(3));
      const z = Number((zMin + Math.random() * (zMax - zMin)).toFixed(3));
      if (isForbidden?.(x, z)) continue;
      let tooClose = false;
      for (let i = 0; i < allPts.length; i++) {
        const dx = x - allPts[i][0];
        const dz = z - allPts[i][1];
        if (dx * dx + dz * dz < reqDistSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        const pt: [number, number] = [x, z];
        pts.push(pt);
        allPts.push(pt);
      }
    }
    minD *= 0.86;
  }

  // 격자 폴백: 어떤 경우에도 count 개수만큼 겹치지 않게 보장
  if (pts.length < count) {
    const cols = 10;
    const rows = 10;
    const candidates: Array<[number, number]> = [];
    for (let ix = 0; ix < cols; ix++) {
      for (let iz = 0; iz < rows; iz++) {
        const x = xMin + ((ix + 0.5) / cols) * (xMax - xMin);
        const z = zMin + ((iz + 0.5) / rows) * (zMax - zMin);
        if (!isForbidden?.(x, z)) candidates.push([Number(x.toFixed(3)), Number(z.toFixed(3))]);
      }
    }
    const order = shuffleIndices(candidates.map((_, i) => i));
    for (const idx of order) {
      if (pts.length >= count) break;
      const [x, z] = candidates[idx];
      const ok = allPts.every(([ox, oz]) => (x - ox) ** 2 + (z - oz) ** 2 >= (minD * 0.72) ** 2);
      if (ok) {
        pts.push([x, z]);
        allPts.push([x, z]);
      }
    }
    for (const idx of order) {
      if (pts.length >= count) break;
      pts.push(candidates[idx]);
    }
  }

  return pts.slice(0, count);
}

function generatePusherRandomLayout(count: number): Array<{ pose: { position: [number, number, number]; quaternion: [number, number, number, number] }; seatIndex: number }> {
  const deckY = Number((PUSHER_DECK_Y + PUSHER_CAPSULE_HEIGHT / 2 + 0.008).toFixed(3));
  const pitY0 = Number((PLUSH_FLOOR_Y + PUSHER_CAPSULE_HEIGHT / 2 + 0.008).toFixed(3));
  const pitY1 = Number((PLUSH_FLOOR_Y + PUSHER_CAPSULE_HEIGHT * 1.5 + 0.014).toFixed(3));

  const deckCount = Math.min(PUSHER_DECK_COUNT, count);
  const pitTotal = Math.max(0, count - deckCount);
  const pitTopCount = pitTotal > 14 ? Math.min(6, pitTotal - 14) : 0;
  const pitBaseCount = pitTotal - pitTopCount;

  const deckPts = scatterFloorCoords({
    count: deckCount,
    xMin: -1.46,
    xMax: -0.74,
    zMin: -0.34,
    zMax: 0.20,
    minDist: 0.37,
  });
  const pitBasePts = scatterFloorCoords({
    count: pitBaseCount,
    xMin: -0.18,
    xMax: 1.50,
    zMin: -1.42,
    zMax: 1.12,
    minDist: 0.36,
  });
  const pitTopPts = scatterFloorCoords({
    count: pitTopCount,
    xMin: 0.04,
    xMax: 1.36,
    zMin: -1.24,
    zMax: 0.86,
    minDist: 0.42,
  });

  // 포켓몬 종류(이상해씨/꼬부기/파이리)를 랜덤 셔플
  const typeSlots = shuffleIndices(Array.from({ length: count }, (_, i) => i));
  const poses: Array<{ position: [number, number, number]; quaternion: [number, number, number, number] }> = [
    ...deckPts.map(([x, z]) => ({ position: [x, deckY, z] as [number, number, number], quaternion: quatFromYaw(Math.random() * Math.PI * 2) })),
    ...pitBasePts.map(([x, z]) => ({ position: [x, pitY0, z] as [number, number, number], quaternion: quatFromYaw(Math.random() * Math.PI * 2) })),
    ...pitTopPts.map(([x, z]) => ({ position: [x, pitY1, z] as [number, number, number], quaternion: quatFromYaw(Math.random() * Math.PI * 2) })),
  ];
  return poses.map((pose, i) => ({ pose, seatIndex: typeSlots[i] ?? i }));
}

function quatFromTiltAndYaw(tiltZ: number, yaw: number): [number, number, number, number] {
  const hz = tiltZ / 2;
  const hy = yaw / 2;
  const sz = Math.sin(hz), cz = Math.cos(hz);
  const sy = Math.sin(hy), cy = Math.cos(hy);
  // qZ(tiltZ) * qY(yaw)
  return [
    Number((-sz * sy).toFixed(4)),
    Number((cz * sy).toFixed(4)),
    Number((sz * cy).toFixed(4)),
    Number((cz * cy).toFixed(4)),
  ];
}

function generateSeesawRandomLayout(count: number): Array<{ pose: { position: [number, number, number]; quaternion: [number, number, number, number] }; seatIndex: number }> {
  const floorY = Number((PLUSH_FLOOR_Y + 0.105).toFixed(3));
  const results: Array<{ pose: { position: [number, number, number]; quaternion: [number, number, number, number] }; seatIndex: number }> = [];

  // 1) 최소 1개(1~2개 랜덤)는 LAUNCH PAD 위 랜덤 위치에 고정 배치
  const launchCount = Math.min(count, Math.random() < 0.55 ? 1 : 2);
  const launchCoords: Array<[number, number]> = [];
  if (launchCount === 1) {
    launchCoords.push([
      Number((0.84 + Math.random() * 0.62).toFixed(3)),
      Number((0.16 + Math.random() * 0.40).toFixed(3)),
    ]);
  } else {
    // 2개일 때 X축 분리 또는 Z축 분리 중 무작위 선택으로 겹침 방지
    if (Math.random() < 0.5) {
      launchCoords.push(
        [Number((0.84 + Math.random() * 0.16).toFixed(3)), Number((0.14 + Math.random() * 0.44).toFixed(3))],
        [Number((1.30 + Math.random() * 0.16).toFixed(3)), Number((0.14 + Math.random() * 0.44).toFixed(3))]
      );
    } else {
      launchCoords.push(
        [Number((0.86 + Math.random() * 0.56).toFixed(3)), Number((0.08 + Math.random() * 0.10).toFixed(3))],
        [Number((0.86 + Math.random() * 0.56).toFixed(3)), Number((0.48 + Math.random() * 0.12).toFixed(3))]
      );
    }
  }
  launchCoords.forEach(([lx, lz]) => {
    const ly = Number((PLUSH_FLOOR_Y + 0.496 - 0.141 * (lx - 0.66)).toFixed(3));
    const lyaw = (Math.random() < 0.5 ? 0 : Math.PI) + (Math.random() - 0.5) * 0.45;
    results.push({
      pose: { position: [lx, ly, lz], quaternion: quatFromTiltAndYaw(-0.14, lyaw) },
      seatIndex: results.length,
    });
  });

  // 2) 나머지 바닥 배치:
  //  - DROP 존(x < -0.22 && z > -0.04) 배치 X
  //  - 추가 있는 라인과 DROP+LAUNCH PAD 사이 및 선반 전체(x >= -0.78 && z <= 0.00) 배치 X
  //  - DROP+LAUNCH PAD 바로 아래 딱 붙은 구간(x >= -0.50 && z >= 0.78 && z < 1.22) 배치 X
  //  -> 좌상단 넓은 바닥(x: -1.18..-0.92, z: -1.10..-0.06)과 충분히 떨어진 앞쪽 여유 바닥(x: -0.10..1.34, z: 1.28..1.38)에 구간별 겹침 없이 랜덤 분배
  const remaining = Math.max(0, count - results.length);
  const backLeftTarget = Math.min(3, Math.max(2, Math.floor(remaining / 2)));
  const frontTarget = remaining - backLeftTarget;

  if (backLeftTarget > 0) {
    const zSpan = 1.04 / backLeftTarget; // [-1.10, -0.06]
    const order = shuffleIndices(Array.from({ length: backLeftTarget }, (_, i) => i));
    order.forEach((slotIdx) => {
      const zCenter = -1.10 + (slotIdx + 0.5) * zSpan;
      const zJit = (Math.random() - 0.5) * Math.max(0.02, zSpan - 0.30);
      const bz = Number(Math.max(-1.10, Math.min(-0.08, zCenter + zJit)).toFixed(3));
      const bx = Number((-1.18 + Math.random() * 0.26).toFixed(3));
      const byaw = (Math.random() < 0.5 ? Math.PI / 2 : -Math.PI / 2) + (Math.random() - 0.5) * 0.28;
      results.push({
        pose: { position: [bx, floorY, bz], quaternion: quatFromYaw(byaw) },
        seatIndex: results.length,
      });
    });
  }

  if (frontTarget > 0) {
    const xSpan = 1.44 / frontTarget; // [-0.10, +1.34]
    const order = shuffleIndices(Array.from({ length: frontTarget }, (_, i) => i));
    order.forEach((slotIdx) => {
      const xCenter = -0.10 + (slotIdx + 0.5) * xSpan;
      const xJit = (Math.random() - 0.5) * Math.max(0.02, xSpan - 0.31);
      const fx = Number(Math.max(-0.10, Math.min(1.34, xCenter + xJit)).toFixed(3));
      const fz = Number((1.28 + Math.random() * 0.10).toFixed(3));
      const fyaw = (Math.random() < 0.5 ? 0 : Math.PI) + (Math.random() - 0.5) * 0.28;
      results.push({
        pose: { position: [fx, floorY, fz], quaternion: quatFromYaw(fyaw) },
        seatIndex: results.length,
      });
    });
  }

  return results;
}

function generateMachineRandomPoses(
  slotIndex: number,
  count: number,
  existingSeatIndices?: number[]
): Array<{ pose: { position: [number, number, number]; quaternion: [number, number, number, number] }; seatIndex: number }> {
  const safeSlot = normalizeMachineIndex(slotIndex, 0);

  if (isPusherSlot(safeSlot)) {
    return generatePusherRandomLayout(count);
  }
  if (isSeesawSlot(safeSlot)) {
    return generateSeesawRandomLayout(count);
  }
  if (isMagnetSlot(safeSlot)) {
    const pts = scatterFloorCoords({
      count,
      xMin: -1.22,
      xMax: 1.22,
      zMin: -1.12,
      zMax: 1.24,
      minDist: 0.56,
      isForbidden: (x, z) => isInChuteZone(x, z, -0.22, 0.04),
    });
    return pts.map(([x, z], i) => ({
      pose: { position: [x, Number((PLUSH_FLOOR_Y + 0.09).toFixed(3)), z], quaternion: quatFromYaw(Math.random() * Math.PI * 2) },
      seatIndex: existingSeatIndices?.[i] ?? i,
    }));
  }
  if (isTurntableSlot(safeSlot)) {
    const seats = existingSeatIndices && existingSeatIndices.length === count
      ? [...existingSeatIndices]
      : shuffleIndices([0, 1, 2, 3, 4]).slice(0, count);
    const baseAngle = Math.random() * Math.PI * 2;
    const onDiscCount = Math.min(3, count);
    const floorCount = Math.max(0, count - onDiscCount);
    const floorPts = scatterFloorCoords({
      count: floorCount,
      xMin: -1.22,
      xMax: 1.32,
      zMin: -1.24,
      zMax: 1.30,
      minDist: 0.72,
      isForbidden: (x, z) =>
        isInChuteZone(x, z, -0.22, 0.04) ||
        Math.hypot(x - TURNTABLE_CENTER_X, z - TURNTABLE_CENTER_Z) < TURNTABLE_RADIUS + 0.34,
    });
    return seats.map((seatIdx, i) => {
      const { h: th } = getItemDimensions(safeSlot, seatIdx);
      if (i < onDiscCount) {
        const ang = baseAngle + (i * 2 * Math.PI) / 3 + (Math.random() - 0.5) * 0.45;
        const radius = 0.44 + Math.random() * 0.28;
        const px = Number((TURNTABLE_CENTER_X + Math.cos(ang) * radius).toFixed(3));
        const pz = Number((TURNTABLE_CENTER_Z + Math.sin(ang) * radius).toFixed(3));
        const tYaw = -ang + (Math.random() - 0.5) * 0.4;
        return {
          pose: {
            position: [px, Number((TURNTABLE_TOP_Y + (th * PLUSH_MOUND_SCALE) / 2 + 0.02).toFixed(3)), pz],
            quaternion: quatFromYaw(tYaw),
          },
          seatIndex: seatIdx,
        };
      }
      const [fx, fz] = floorPts[i - onDiscCount] ?? [1.28, 1.24];
      return {
        pose: {
          position: [fx, Number((PLUSH_FLOOR_Y + (th * PLUSH_MOUND_SCALE) / 2 + 0.02).toFixed(3)), fz],
          quaternion: quatFromYaw(Math.random() * Math.PI * 2),
        },
        seatIndex: seatIdx,
      };
    });
  }
  if (isGimmickSlot(safeSlot)) {
    const seats = existingSeatIndices && existingSeatIndices.length === count
      ? [...existingSeatIndices]
      : shuffleIndices([0, 1, 2, 3, 4]).slice(0, count);
    const pts = scatterFloorCoords({
      count,
      xMin: -1.20,
      xMax: 1.20,
      zMin: -1.10,
      zMax: 1.22,
      minDist: 0.66,
      isForbidden: (x, z) => isInChuteZone(x, z, -0.22, 0.04),
    });
    return seats.map((seatIdx, i) => {
      const g = getGimmickSeat(seatIdx);
      const [gx, gz] = pts[i] ?? [g.x, g.z];
      const gy = Number((PLUSH_FLOOR_Y + g.h / 2 + 0.02).toFixed(3));
      return {
        pose: { position: [gx, gy, gz], quaternion: quatFromYaw(Math.random() * Math.PI * 2) },
        seatIndex: seatIdx,
      };
    });
  }
  if (isCapsuleSlot(safeSlot)) {
    const seats = existingSeatIndices && existingSeatIndices.length === count
      ? [...existingSeatIndices]
      : shuffleIndices(Array.from({ length: count }, (_, i) => i));
    return seats.map((seatIdx, i) => {
      const ang = (i * 2.39996) + (Math.random() - 0.5) * 0.4;
      const rad = 0.12 + Math.sqrt((i + 0.5) / Math.max(1, count)) * 0.43;
      const px = Number((Math.cos(ang) * rad).toFixed(3));
      const pz = Number((Math.sin(ang) * rad).toFixed(3));
      const py = Number((1.16 + (i % 4) * 0.22 + Math.random() * 0.08).toFixed(3));
      return {
        pose: { position: [px, py, pz], quaternion: quatFromYaw(Math.random() * Math.PI * 2) },
        seatIndex: seatIdx,
      };
    });
  }
  if (isBigCraneSlot(safeSlot)) {
    const { h: bh } = getBoxDimensions(safeSlot);
    const by = Number((PLUSH_FLOOR_Y + (bh * PLUSH_MOUND_SCALE) / 2 + 0.02).toFixed(3));
    return Array.from({ length: count }, (_, i) => ({
      pose: {
        position: [0, by, -0.25] as [number, number, number],
        quaternion: quatFromYaw((Math.random() - 0.5) * 0.9),
      },
      seatIndex: existingSeatIndices?.[i] ?? i,
    }));
  }
  if (isPlushSlot(safeSlot)) {
    const { h } = getBoxDimensions(safeSlot);
    const baseY = Number((PLUSH_FLOOR_Y + (h * PLUSH_MOUND_SCALE) / 2 + 0.02).toFixed(3));
    const pts = scatterFloorCoords({
      count,
      xMin: -1.18,
      xMax: 1.18,
      zMin: -1.10,
      zMax: 1.22,
      minDist: 0.72,
      isForbidden: (x, z) => isInChuteZone(x, z, -0.22, 0.04),
    });
    return pts.map(([x, z], i) => ({
      pose: { position: [x, baseY, z], quaternion: quatFromYaw(Math.random() * Math.PI * 2) },
      seatIndex: existingSeatIndices?.[i] ?? i,
    }));
  }

  // 일반 2-Bar 피규어(#1,#3,#4,#6,#7,#9,#10,#12) 및 캡슐(#15): 브릿지 위 X·Z 랜덤 위치 + 안정 각도
  const [_, restY, __] = getRestingBoxPosition(safeSlot, 0);
  return Array.from({ length: count }, (_, i) => {
    const rx = Number(((Math.random() - 0.5) * 1.60).toFixed(3)); // [-0.80, +0.80]
    const rz = Number(((Math.random() - 0.5) * 0.08).toFixed(3)); // [-0.04, +0.04]
    const flip = Math.random() < 0.5 ? 0 : Math.PI;
    const ryaw = flip + (Math.random() - 0.5) * 0.62; // ±18° 기울기로 양쪽 봉 위에 안정 안착
    return {
      pose: { position: [rx, restY, rz] as [number, number, number], quaternion: quatFromYaw(ryaw) },
      seatIndex: existingSeatIndices?.[i] ?? i,
    };
  });
}

export function resetMachineItemsRandomly(machineIndex: number, existingItems: GachaBoxItem[]): GachaBoxItem[] {
  const safeSlot = normalizeMachineIndex(machineIndex, 0);
  if (existingItems.length === 0) return [];
  const generated = generateMachineRandomPoses(
    safeSlot,
    existingItems.length,
    existingItems.map((it) => it.seatIndex ?? 0)
  );
  return existingItems.map((item, idx) => {
    const g = generated[idx];
    return {
      ...item,
      slotIndex: safeSlot,
      seatIndex: g.seatIndex,
      position: g.pose.position,
      quaternion: g.pose.quaternion,
      isInitialState: true,
    };
  });
}

export function getPusherCapsulePose(
  seatIndex: number = 0
): { position: [number, number, number]; quaternion: [number, number, number, number] } {
  const seat = PUSHER_CAPSULE_LAYOUT[seatIndex % PUSHER_CAPSULE_LAYOUT.length];
  const halfYaw = seat.yaw / 2;
  return {
    position: [seat.x, seat.y, seat.z],
    quaternion: [0, Number(Math.sin(halfYaw).toFixed(4)), 0, Number(Math.cos(halfYaw).toFixed(4))],
  };
}

export function getPlushMoundPose(
  slotIndex: number,
  seatIndex: number = 0
): { position: [number, number, number]; quaternion: [number, number, number, number] } {
  const safeSlot = Math.max(0, Math.min(GACHA_TOTAL_SLOTS - 1, slotIndex));
  if (isTurntableSlot(safeSlot)) {
    // 원판 위 3개(120° 간격, 긴 쪽이 원둘레 방향) + 원판 밖 고정 바닥 2개(앞오른쪽 · 뒤왼쪽 구석)
    const { h: th } = getItemDimensions(safeSlot, seatIndex);
    const k = ((Math.floor(seatIndex || 0) % 5) + 5) % 5;
    let px: number, pz: number, tYaw: number;
    if (k < 3) {
      const ang = 0.4 + (k * 2 * Math.PI) / 3;
      px = TURNTABLE_CENTER_X + Math.cos(ang) * 0.6;
      pz = TURNTABLE_CENTER_Z + Math.sin(ang) * 0.6;
      tYaw = -ang;
    } else {
      px = k === 3 ? 1.32 : -1.15;
      pz = k === 3 ? 1.3 : -1.25;
      tYaw = 0;
    }
    const onDisc = k < 3;
    return {
      position: [
        Number(px.toFixed(3)),
        Number(((onDisc ? TURNTABLE_TOP_Y : PLUSH_FLOOR_Y) + (th * PLUSH_MOUND_SCALE) / 2 + 0.02).toFixed(3)),
        Number(pz.toFixed(3)),
      ],
      quaternion: [0, Number(Math.sin(tYaw / 2).toFixed(4)), 0, Number(Math.cos(tYaw / 2).toFixed(4))],
    };
  }
  if (isSeesawSlot(safeSlot)) {
    // #20 아스카(시소): LAUNCH 발사대 3개 + 주변 바닥 산개 5개 (총 8개)
    const floorY = Number((PLUSH_FLOOR_Y + 0.105).toFixed(3));
    const halfTilt = -0.07;
    const tiltQ: [number, number, number, number] = [0, 0, Number(Math.sin(halfTilt).toFixed(4)), Number(Math.cos(halfTilt).toFixed(4))];
    const yawQ = (yaw: number): [number, number, number, number] => [
      0,
      Number(Math.sin(yaw / 2).toFixed(4)),
      0,
      Number(Math.cos(yaw / 2).toFixed(4)),
    ];
    const SEESAW_SEATS: Array<{ pos: [number, number, number]; quat: [number, number, number, number] }> = [
      // LAUNCH 라인 위 3개 (x=0.85, 1.15, 1.45, z=0.36)
      { pos: [0.85, Number((PLUSH_FLOOR_Y + 0.47).toFixed(3)), 0.36], quat: tiltQ },
      { pos: [1.15, Number((PLUSH_FLOOR_Y + 0.43).toFixed(3)), 0.36], quat: tiltQ },
      { pos: [1.45, Number((PLUSH_FLOOR_Y + 0.39).toFixed(3)), 0.36], quat: tiltQ },
      // 주변 바닥 산개 5개
      { pos: [-1.08, floorY, -0.25], quat: yawQ(0.35) },
      { pos: [-1.02, floorY, -1.08], quat: yawQ(-0.28) },
      { pos: [0.15, floorY, 1.24], quat: yawQ(0.55) },
      { pos: [1.08, floorY, 1.24], quat: yawQ(-0.45) },
      { pos: [0.55, floorY, -0.45], quat: yawQ(1.52) },
    ];
    const k = ((Math.floor(seatIndex || 0) % SEESAW_SEATS.length) + SEESAW_SEATS.length) % SEESAW_SEATS.length;
    return {
      position: SEESAW_SEATS[k].pos,
      quaternion: SEESAW_SEATS[k].quat,
    };
  }
  if (isMagnetSlot(safeSlot)) {
    // #21 오리히메(자석): 바닥 5곳에 직사각 자석 블록 배치 (쇠구슬 함정 사이)
    const MAGNET_SEATS: Array<[number, number]> = [
      [-1.02, -1.08],
      [0.22, -1.14],
      [1.14, -0.60],
      [0.28, 0.24],
      [1.06, 1.02],
    ];
    const k = ((Math.floor(seatIndex || 0) % MAGNET_SEATS.length) + MAGNET_SEATS.length) % MAGNET_SEATS.length;
    const [mx, mz] = MAGNET_SEATS[k];
    return {
      position: [mx, Number((PLUSH_FLOOR_Y + 0.09).toFixed(3)), mz],
      quaternion: [0, 0, 0, 1],
    };
  }
  if (isBigCraneSlot(safeSlot)) {
    // 12-06 대형 인형 3개 (×1.5): 뒤쪽 가로로 하나 · 오른쪽 세로로 하나 · 그 위에 비스듬히 하나 (배출구 쪽은 비움)
    // [x, z, yaw°, 층]
    const BIG_SEATS: Array<[number, number, number, number]> = [
      [0, -0.25, 0, 0],
    ];
    const [bx, bz, deg, layer] = BIG_SEATS[((Math.floor(seatIndex || 0) % BIG_SEATS.length) + BIG_SEATS.length) % BIG_SEATS.length];
    const { h: bh } = getBoxDimensions(safeSlot);
    const by = PLUSH_FLOOR_Y + (bh * PLUSH_MOUND_SCALE) / 2 + 0.02 + layer * bh * PLUSH_MOUND_SCALE * 0.8;
    const yaw = (deg * Math.PI) / 180;
    return {
      position: [bx, Number(by.toFixed(3)), bz],
      quaternion: [0, Number(Math.sin(yaw / 2).toFixed(4)), 0, Number(Math.cos(yaw / 2).toFixed(4))],
    };
  }
  if (isGimmickSlot(safeSlot)) {
    // 기믹 상품은 실제 규격 그대로 (인형 축소 배율 없음)
    const g = getGimmickSeat(seatIndex);
    const gy = PLUSH_FLOOR_Y + g.h / 2 + 0.02 + g.layer * (g.h + 0.01);
    return {
      position: [g.x, Number(gy.toFixed(3)), g.z],
      quaternion: [0, Number(Math.sin(g.yaw / 2).toFixed(4)), 0, Number(Math.cos(g.yaw / 2).toFixed(4))],
    };
  }
  const { h } = getBoxDimensions(safeSlot);
  const scaledH = h * PLUSH_MOUND_SCALE;
  const seat = PLUSH_MOUND_LAYOUT[seatIndex % PLUSH_MOUND_LAYOUT.length];
  const baseY = PLUSH_FLOOR_Y + scaledH / 2 + 0.02;
  const y = baseY + seat.layer * (scaledH + 0.015);
  const halfYaw = seat.yaw / 2;
  return {
    position: [seat.x, Number(y.toFixed(3)), seat.z],
    quaternion: [0, Number(Math.sin(halfYaw).toFixed(4)), 0, Number(Math.cos(halfYaw).toFixed(4))],
  };
}

export function getBoxDimensions(slotIndex: number) {
  const safeIdx = Math.max(0, Math.min(GACHA_SLOT_BOX_DIMS.length - 1, slotIndex));
  return GACHA_SLOT_BOX_DIMS[safeIdx];
}

export function getSandboxRedBarSpec(machineIndex: number): {
  halfZ: number;
  passWidth: number;
  physicsGap: number;
  passMode: 'width' | 'side';
} {
  const safeIdx = normalizeMachineIndex(machineIndex, 0);
  const dims = getBoxDimensions(safeIdx);
  const useSidePass = isPlushSlot(safeIdx) || dims.w > dims.d - 0.35;
  const passWidth = useSidePass ? dims.h : dims.w;
  const ringRadius = GACHA_PHYSICS.BAR_RADIUS + 0.006;
  const desiredPhysicsGap = passWidth + 0.058;
  const halfZ = Number((desiredPhysicsGap / 2 + ringRadius).toFixed(3));
  const physicsGap = Number((halfZ * 2 - ringRadius * 2).toFixed(3));
  return {
    halfZ,
    passWidth,
    physicsGap,
    passMode: useSidePass ? 'side' : 'width',
  };
}

export function getSandboxRedBarHalfZ(machineIndex: number): number {
  return getSandboxRedBarSpec(machineIndex).halfZ;
}

export const GACHA_COLOR_THEMES: GachaColorTheme[] = [
  'purple', 'rose', 'cyan', 'gold', 'rose', 'rose',
  'cyan', 'cyan', 'cyan', 'purple', 'gold', 'purple', 'rose', 'gold', 'rose', 'purple', 'gold',
  'rose', 'purple', // 12-06 #18 보아 핸콕 · #19 알베도
  'rose', 'gold',   // 12-13 #20 아스카(시소) · #21 오리히메(자석)
];

export const GACHA_DEFAULT_REWARD_AMOUNT = 0.01;

/**
 * 슬롯별(1번~14번) 상품 리워드 금액 (SOL)
 */
/** 💸 가챠 시즌2 (2026-12-03): 모든 SOL 리워드 = 시즌1 × 1/10 (서버 constants/gacha.ts 와 동일) */
export const GACHA_SOL_SCALE = 0.1;
export const scaleGachaSol = (sol: number) => Number((sol * GACHA_SOL_SCALE).toFixed(6));

export const GACHA_SLOT_REWARD_AMOUNTS = [
  0.0015, 0.001, 0.0025, 0.001, 0.001, 0.002,
  0.0025, 0.001, 0.002, 0.003, 0.001, 0.0015, 0.001, 0.001, 0.005, 0.002, 0.002,
  0.0008, 0.0008, // #18 보아 핸콕 · #19 알베도 (줄 끊기, 12-07(2차): 1/10 → 시즌2 지급 0.00008 SOL)
  0.0025, 0.0025, // #20 아스카(시소) · #21 오리히메(자석) (시즌2 지급 0.00025 SOL)
] as const;

export const GACHA_RARITY_TABLE = {
  rainbow: { chance: 0.03, multiplier: 5, label: '🌈 무지개' },
  gold: { chance: 0.12, multiplier: 2, label: '✨ 황금' },
} as const;

export function rollMachineRarity(): GachaRarity | undefined {
  const r = Math.random();
  if (r < GACHA_RARITY_TABLE.rainbow.chance) return 'rainbow';
  if (r < GACHA_RARITY_TABLE.rainbow.chance + GACHA_RARITY_TABLE.gold.chance) return 'gold';
  return undefined;
}

export function getRarityMultiplier(rarity?: GachaRarity | null): number {
  return rarity && GACHA_RARITY_TABLE[rarity] ? GACHA_RARITY_TABLE[rarity].multiplier : 1;
}

export function getRarityLabel(rarity?: GachaRarity | null): string {
  return rarity && GACHA_RARITY_TABLE[rarity] ? GACHA_RARITY_TABLE[rarity].label : '';
}

/** 상품 목록 중 1개에 레어 등급을 굴려서 부여 (원본 배열을 그대로 수정해 반환) */
export function applyMachineRarity(items: GachaBoxItem[]): GachaBoxItem[] {
  const rarity = rollMachineRarity();
  if (rarity && items.length > 0) {
    items[Math.floor(Math.random() * items.length)].rarity = rarity;
  }
  return items;
}

export function getBoxRewardAmount(slotIndex: number): number {
  const safeIdx = Math.max(0, Math.min(GACHA_SLOT_REWARD_AMOUNTS.length - 1, slotIndex));
  return scaleGachaSol(GACHA_SLOT_REWARD_AMOUNTS[safeIdx]);
}

/**
 * 개별 가챠판(1판 1상품) 중앙 정위치 안착 좌표 반환 (x = 0, z = 0)
 */
export function getRestingBoxPosition(
  slotIndex: number,
  _seatIndex: number = 0
): [number, number, number] {
  const safeSlot = Math.max(0, Math.min(GACHA_TOTAL_SLOTS - 1, slotIndex));
  const { h } = getBoxDimensions(safeSlot);
  const y = GACHA_PHYSICS.BAR_Y + GACHA_PHYSICS.BAR_RADIUS + h / 2 + 0.01;
  return [0, y, 0];
}

/**
 * Fisher-Yates 무작위 셔플 유틸리티
 */
export function shuffleIndices(indices: number[], avoidIdentity = false): number[] {
  const arr = [...indices];
  const runShuffle = () => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  };
  runShuffle();
  if (avoidIdentity && arr.length > 1 && arr.every((v, i) => v === indices[i])) {
    runShuffle();
    if (arr.every((v, i) => v === indices[i])) {
      [arr[0], arr[1]] = [arr[1], arr[0]];
    }
  }
  return arr;
}

export const GACHA_SLOT_LABELS = [
  '페른 피규어 #1',
  '키타가와 마린 인형 #2',
  '렘 피규어 #3',
  '프리렌 피규어 #4',
  '타야마 인형 #5',
  '바니카 피규어 #6',
  '루시 피규어 #7',
  '하쿠네 미쿠 인형 #8',
  '네즈코 피규어 #9',
  '레제 피규어 #10',
  '산드로네 인형 #11',
  '시노부 피규어 #12',
  '마키마 인형 #13',
  '포켓몬 밀판 #14',
  '캡슐토이 가챠 #15',
  '회전판 크레인 #16',
  '기믹 크레인 #17',
  '보아 핸콕(크레인) #18',
  '알베도(크레인) #19',
  '텐조인 아스카(시소) #20',
  '이노우에 오리히메(자석) #21',
] as const;

export const GACHA_SLOT_SHORT_LABELS = [
  '1.페른(피규어)',
  '2.마린(인형)',
  '3.렘(피규어)',
  '4.프리렌(피규어)',
  '5.타야마(인형)',
  '6.바니카(피규어)',
  '7.루시(피규어)',
  '8.미쿠(인형)',
  '9.네즈코(피규어)',
  '10.레제(피규어)',
  '11.산드로네(인형)',
  '12.시노부(피규어)',
  '13.마키마(인형)',
  '14.포켓몬(밀판)',
  '15.캡슐토이(캡슐)',
  '16.회전판(신규)',
  '17.기믹(신규)',
  '18.보아 핸콕(크레인)',
  '19.알베도(크레인)',
  '20.텐조인 아스카(시소)',
  '21.이노우에 오리히메(자석)',
] as const;

export const GACHA_SLOT_DIFFICULTY_TEXT = [
  '난이도 5.5 (피규어)',
  '난이도 7 (인형)',
  '난이도 7.5 (피규어)',
  '난이도 5 (피규어)',
  '난이도 8 (인형)',
  '난이도 6.5 (피규어)',
  '난이도 7 (피규어)',
  '난이도 7.5 (인형)',
  '난이도 6 (피규어)',
  '난이도 8 (피규어)',
  '난이도 6.5 (인형)',
  '난이도 5.5 (피규어)',
  '난이도 7.5 (인형)',
  '난이도 6.5 (밀판)',
  '난이도 - (캡슐토이)',
  '난이도 7 (회전판)',
  '난이도 8.5 (기믹)',
  '난이도 8 (줄 끊기 CUT)',
  '난이도 8 (줄 끊기 CUT)',
  '난이도 7.5 (시소 추 낙하)',
  '난이도 7 (전자석 크레인)',
] as const;

export function getMachineLabel(machineIndex: number): string {
  const safeIdx = normalizeMachineIndex(machineIndex, 0);
  return GACHA_SLOT_LABELS[safeIdx] || `미스터리 가챠 #${safeIdx + 1}`;
}

export function createBoxForSlot(
  slotIndex: number,
  nowTs = Date.now(),
  seatIndex: number = 0
): GachaBoxItem {
  const safeSlot = Math.max(0, Math.min(GACHA_TOTAL_SLOTS - 1, slotIndex));
  const theme = GACHA_COLOR_THEMES[safeSlot % GACHA_COLOR_THEMES.length];
  const isPlush = isPlushSlot(safeSlot);
  const isPusher = isPusherSlot(safeSlot);
  const poke = isPusher ? getPokemonCapsuleInfo(seatIndex) : null;
  const charLabel = isCapsuleSlot(safeSlot)
    ? seatIndex < CAPSULE_POOL_PRIZE_COUNT
      ? `${CAPSULE_POOL_PRIZES[seatIndex % CAPSULE_POOL_PRIZES.length].name} 캡슐 #15`
      : '꽝 캡슐 #15'
    : isPusher && poke
    ? `${poke.name} 캡슐 #14`
    : isTurntableSlot(safeSlot)
    ? `${TURNTABLE_SKIN_NAMES[TURNTABLE_SKIN_SLOTS.indexOf(getTurntableSkinSlot(seatIndex) as any)] || '랜덤'} 인형 · 회전판 #16`
    : isGimmickSlot(safeSlot)
    ? `${getGimmickSeat(seatIndex).name} · 기믹 #17`
    : GACHA_SLOT_LABELS[safeSlot] || `미스터리 피규어 #${safeSlot + 1}`;
  const pose = isPusher
    ? getPusherCapsulePose(seatIndex)
    : isPlush
    ? getPlushMoundPose(safeSlot, seatIndex)
    : {
        position: getRestingBoxPosition(safeSlot, 0),
        quaternion: [0, 0, 0, 1] as [number, number, number, number],
      };
  return {
    id: `box_s${safeSlot}_${nowTs}_${seatIndex}_${Math.random().toString(36).substring(2, 7)}`,
    slotIndex: safeSlot,
    seatIndex,
    label: charLabel,
    colorTheme: theme,
    position: pose.position,
    quaternion: pose.quaternion,
    isInitialState: true,
    rewardType: 'SOL',
    rewardAmount: getBoxRewardAmount(safeSlot),
  };
}

export function isBoxAtInitialPose(
  box: Pick<GachaBoxItem, 'slotIndex' | 'position' | 'quaternion' | 'isInitialState'>
): boolean {
  if (typeof box.isInitialState === 'boolean') {
    return box.isInitialState;
  }
  const restPos = getRestingBoxPosition(box.slotIndex, 0);
  const dx = Math.abs((box.position?.[0] ?? 0) - restPos[0]);
  const dy = Math.abs((box.position?.[1] ?? 0) - restPos[1]);
  const dz = Math.abs((box.position?.[2] ?? 0) - restPos[2]);
  const qw = Math.abs(box.quaternion?.[3] ?? 0);
  return dx <= 0.04 && dz <= 0.04 && dy <= 0.06 && qw >= 0.9985;
}

export function createSingleMachineItems(machineIndex: number, nowTs = Date.now()): GachaBoxItem[] {
  const safeSlot = normalizeMachineIndex(machineIndex, 0);
  const cnt = isCapsuleSlot(safeSlot)
    ? CAPSULE_POOL_TOTAL
    : isPusherSlot(safeSlot)
    ? PUSHER_TOTAL_COUNT
    : isBigCraneSlot(safeSlot)
      ? BIG_CRANE_COUNT
      : isSeesawSlot(safeSlot)
        ? SEESAW_PRIZE_COUNT
        : isMagnetSlot(safeSlot)
          ? MAGNET_PRIZE_COUNT
          : isPlushSlot(safeSlot)
            ? PLUSH_MOUND_COUNT
            : 1;
  const generated = generateMachineRandomPoses(safeSlot, cnt);
  const built = generated.map(({ pose, seatIndex }, i) => {
    const item = createBoxForSlot(safeSlot, nowTs + i, seatIndex);
    const nextItem: GachaBoxItem = {
      ...item,
      position: pose.position,
      quaternion: pose.quaternion,
      isInitialState: true,
    };
    if (isCapsuleSlot(safeSlot) && !getCapsulePoolInfo(nextItem).isMiss) {
      const r = rollMachineRarity();
      if (r) nextItem.rarity = r;
    }
    return nextItem;
  });
  return isCapsuleSlot(safeSlot) ? built : applyMachineRarity(built);
}

export function createInitialGachaBoxes(): GachaBoxItem[] {
  const nowTs = Date.now();
  const shuffledSlotTypes = shuffleIndices([...GACHA_ALL_SLOT_INDICES], true);
  return shuffledSlotTypes.map((slotType, seatIdx) =>
    createBoxForSlot(slotType, nowTs + seatIdx, seatIdx)
  );
}

export function getNearestSeatIndex(x: number): number {
  let bestSeat = 0;
  let bestDist = Infinity;
  for (let i = 0; i < GACHA_SLOT_X.length; i++) {
    const d = Math.abs(x - GACHA_SLOT_X[i]);
    if (d < bestDist) {
      bestDist = d;
      bestSeat = i;
    }
  }
  return bestSeat;
}

export function sanitizeBoxForClient(box: GachaBoxItem): Omit<GachaBoxItem, 'rewardType' | 'rewardAmount'> {
  return {
    id: box.id,
    slotIndex: box.slotIndex,
    seatIndex: box.seatIndex,
    label: box.label,
    colorTheme: box.colorTheme,
    position: box.position,
    quaternion: box.quaternion,
    isInitialState: isBoxAtInitialPose(box),
    ...(box.rarity ? { rarity: box.rarity } : {}),
  };
}
