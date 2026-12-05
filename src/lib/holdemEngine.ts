// 🃏 얼티밋 텍사스 홀덤 (Ultimate Texas Hold'em) — 규칙 엔진 (2026-12-05)
//  ※ 이 파일은 서버(AIAL_Winner/src/lib/holdemEngine.ts)와 웹(gacha2-web/src/lib/holdemEngine.ts)에
//    "같은 내용"으로 둔다. 서버는 실전 판정, 웹은 연습실(sandbox) 시뮬레이션에 쓴다.
//
// 진행
//  1) 앤티 = 블라인드(같은 액수) + 선택: 트립스 → 플레이어 2장, 딜러 2장(비공개)
//  2) 프리플랍: 체크 또는 앤티의 3배/4배 레이즈
//  3) 플랍(3장) 후: (아직 안 올렸으면) 체크 또는 2배 레이즈
//  4) 턴·리버(2장) 후: (아직 안 올렸으면) 1배 레이즈 또는 폴드
//  5) 쇼다운. 딜러는 원페어 이상이어야 "자격" — 자격 미달이면 앤티만 무승부(반환)
//  - 블라인드: 이겼을 때 스트레이트 이상이면 배당, 아니면 반환 / 지면 몰수
//  - 트립스: 딜러와 무관하게 내 족보가 트리플 이상이면 배당 (폴드해도 판정)

export type Card = string; // 'As' 'Td' '9h' ... (rank + suit)
export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc';

export const HAND_NAMES = ['하이카드', '원페어', '투페어', '트리플', '스트레이트', '플러시', '풀하우스', '포카드', '스트레이트 플러시', '로열 플러시'] as const;
export const ANTE_CHOICES = [2, 4, 6] as const; // 블라인드 3:2 배당이 정수가 되도록 짝수
export const CHIPS_PER_TICKET = 10;

// 블라인드 배당 (이겼을 때만, 카테고리 → 배수. 스트레이트 미만은 반환)
export const BLIND_PAY: Record<number, number> = { 9: 500, 8: 50, 7: 10, 6: 3, 5: 1.5, 4: 1 };
// 트립스 배당 (트리플 이상)
export const TRIPS_PAY: Record<number, number> = { 9: 50, 8: 40, 7: 30, 6: 8, 5: 7, 4: 4, 3: 3 };

export function newDeck(rand: () => number = Math.random): Card[] {
  const d: Card[] = [];
  for (const r of RANKS) for (const s of SUITS) d.push(r + s);
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

const rv = (c: Card) => RANKS.indexOf(c[0]) + 2; // 2..14

export interface HandValue {
  cat: number; // 0 하이카드 ~ 9 로열
  score: number; // 비교용 (큰 쪽 승)
  best: Card[]; // 최고 5장
  name: string;
}

function eval5(cs: Card[]): { cat: number; score: number } {
  const vals = cs.map(rv).sort((a, b) => b - a);
  const flush = cs.every((c) => c[1] === cs[0][1]);
  const uniq = [...new Set(vals)];
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (vals[0] - vals[4] === 4) straightHigh = vals[0];
    else if (vals[0] === 14 && vals[1] === 5) straightHigh = 5; // A-2-3-4-5
  }
  const cnt = new Map<number, number>();
  for (const v of vals) cnt.set(v, (cnt.get(v) || 0) + 1);
  // 개수 많은 순 → 숫자 큰 순
  const groups = [...cnt.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const kick = groups.map((g) => g[0]);
  let cat: number;
  let ks: number[];
  if (straightHigh && flush) {
    cat = straightHigh === 14 ? 9 : 8;
    ks = [straightHigh];
  } else if (groups[0][1] === 4) {
    cat = 7;
    ks = kick;
  } else if (groups[0][1] === 3 && groups[1][1] === 2) {
    cat = 6;
    ks = kick;
  } else if (flush) {
    cat = 5;
    ks = vals;
  } else if (straightHigh) {
    cat = 4;
    ks = [straightHigh];
  } else if (groups[0][1] === 3) {
    cat = 3;
    ks = kick;
  } else if (groups[0][1] === 2 && groups[1][1] === 2) {
    cat = 2;
    ks = kick;
  } else if (groups[0][1] === 2) {
    cat = 1;
    ks = kick;
  } else {
    cat = 0;
    ks = vals;
  }
  // 로열은 스트레이트 플러시와 같은 서열로 비교 (cat 9 > 8 이므로 자연히 최고)
  let score = cat;
  for (let i = 0; i < 5; i++) score = score * 15 + (ks[i] || 0);
  return { cat, score };
}

/** 5~7장 중 최고 5장 */
export function evaluate(cards: Card[]): HandValue {
  if (cards.length < 5 || cards.length > 7) throw new Error('evaluate: 5~7장이 필요합니다');
  let best: { cat: number; score: number; cs: Card[] } | null = null;
  const n = cards.length;
  // n장 중 5장 조합 = (n-5)장을 빼는 조합
  for (let a = 0; a < n; a++)
    for (let b = a; b < n; b++) {
      const drop = n - 5;
      if (drop === 0 && (a > 0 || b > 0)) continue;
      if (drop === 1 && b !== a) continue;
      if (drop === 2 && b === a) continue;
      const cs = drop === 0 ? cards.slice() : cards.filter((_, i) => i !== a && i !== b);
      const v = eval5(cs);
      if (!best || v.score > best.score) best = { ...v, cs };
    }
  return { cat: best!.cat, score: best!.score, best: best!.cs, name: HAND_NAMES[best!.cat] };
}

// ── 한 판 상태 ──
export type Stage = 'preflop' | 'flop' | 'river' | 'done';

export interface HoldemRound {
  deck: Card[]; // 서버만 보관 (index 0,1 = 플레이어, 2,3 = 딜러, 4..8 = 보드)
  ante: number;
  trips: number; // 0 = 안 걸음
  play: number; // 레이즈 액수 (0 = 아직/안 함)
  stage: Stage;
  folded: boolean;
}

export const playerCards = (r: HoldemRound) => r.deck.slice(0, 2);
export const dealerCards = (r: HoldemRound) => r.deck.slice(2, 4);
export const boardCards = (r: HoldemRound) => r.deck.slice(4, 9);
/** 현재 단계에서 공개된 보드 장수 */
export const visibleBoard = (r: HoldemRound) => (r.stage === 'preflop' ? 0 : r.stage === 'flop' ? 3 : 5);

/** 판 시작 시 차감할 칩 (앤티 + 블라인드 + 트립스) */
export const initialStake = (ante: number, trips: boolean) => ante * 2 + (trips ? ante : 0);
/** 판 시작에 필요한 최소 보유 칩 — 최대 레이즈(4배)까지 감당할 수 있어야 시작 가능 */
export const requiredChips = (ante: number, trips: boolean) => initialStake(ante, trips) + ante * 4;

export type HoldemAction = { kind: 'check' } | { kind: 'raise'; mult: number } | { kind: 'fold' };

/** 단계별 허용 행동 검사 → 다음 상태 (잘못된 행동이면 에러 메시지) */
export function applyAction(r: HoldemRound, a: HoldemAction): { next: HoldemRound; extraStake: number } | { error: string } {
  if (r.stage === 'done') return { error: '이미 끝난 판입니다.' };
  const allowed: Record<Exclude<Stage, 'done'>, number[]> = { preflop: [3, 4], flop: [2], river: [1] };
  if (a.kind === 'raise') {
    if (!allowed[r.stage as Exclude<Stage, 'done'>].includes(a.mult)) return { error: '이 단계에서 할 수 없는 레이즈입니다.' };
    const play = r.ante * a.mult;
    return { next: { ...r, play, stage: 'done' }, extraStake: play };
  }
  if (a.kind === 'check') {
    if (r.stage === 'river') return { error: '리버에서는 1배 레이즈 또는 폴드만 할 수 있습니다.' };
    return { next: { ...r, stage: r.stage === 'preflop' ? 'flop' : 'river' }, extraStake: 0 };
  }
  if (r.stage !== 'river') return { error: '폴드는 리버(마지막 결정)에서만 할 수 있습니다.' };
  return { next: { ...r, folded: true, stage: 'done' }, extraStake: 0 };
}

export interface Settlement {
  player: HandValue;
  dealer: HandValue;
  dealerQualifies: boolean;
  outcome: 'win' | 'lose' | 'push' | 'fold';
  // 각 베팅별 돌려받는 총액(원금 포함, 0 = 몰수)
  anteReturn: number;
  blindReturn: number;
  playReturn: number;
  tripsReturn: number;
  totalStake: number;
  totalReturn: number;
  net: number;
}

export function settle(r: HoldemRound): Settlement {
  const board = boardCards(r);
  const player = evaluate([...playerCards(r), ...board]);
  const dealer = evaluate([...dealerCards(r), ...board]);
  const dealerQualifies = dealer.cat >= 1;
  const { ante, trips, play } = r;
  const tripsReturn = trips > 0 && TRIPS_PAY[player.cat] ? trips * (1 + TRIPS_PAY[player.cat]) : 0;
  let anteReturn = 0;
  let blindReturn = 0;
  let playReturn = 0;
  let outcome: Settlement['outcome'];
  if (r.folded) {
    outcome = 'fold';
  } else if (player.score > dealer.score) {
    outcome = 'win';
    playReturn = play * 2;
    anteReturn = dealerQualifies ? ante * 2 : ante;
    blindReturn = BLIND_PAY[player.cat] ? ante + Math.floor(ante * BLIND_PAY[player.cat]) : ante;
  } else if (player.score < dealer.score) {
    outcome = 'lose';
    anteReturn = dealerQualifies ? 0 : ante;
  } else {
    outcome = 'push';
    playReturn = play;
    anteReturn = ante;
    blindReturn = ante;
  }
  const totalStake = ante * 2 + trips + play;
  const totalReturn = anteReturn + blindReturn + playReturn + tripsReturn;
  return { player, dealer, dealerQualifies, outcome, anteReturn, blindReturn, playReturn, tripsReturn, totalStake, totalReturn, net: totalReturn - totalStake };
}
