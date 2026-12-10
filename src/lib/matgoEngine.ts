import { randomInt } from 'crypto';

/**
 * 🎴 맞고(2인 고스톱) 엔진 — 서버 전용 (2026-12-08)
 *  카드 id 0~47: 월 = floor(id/4)+1, id%4 = 그 달의 0~3번째 패
 *  규칙(간단 맞고): 손패 10장·바닥 8장·더미 20장, 7점부터 고/스톱
 *   - 쪽·뻑·따닥·싹쓸이·뻑 먹기(3장 한꺼번에) → 상대 피 1장 가져오기
 *   - 점수: 광(3광 3 · 비광 낀 3광 2 · 4광 4 · 5광 15) · 열끗 5장 1점(+1) · 고도리 5 · 띠 5장 1점(+1) · 홍단/청단/초단 3 · 피 10장 1점(+1, 쌍피 2장)
 *   - 고: 1고 +1, 2고 +2, 3고부터 ×2씩 · 피박/광박/멍박 ×2
 *  흔들기·폭탄·총통·보너스패·국진 쌍피 선택은 넣지 않음.
 */
export type Kind = 'gwang' | 'yeol' | 'tti' | 'pi' | 'ssangpi';
export type Band = 'hong' | 'cheong' | 'cho' | null;
const KINDS: Kind[][] = [
  ['gwang', 'tti', 'pi', 'pi'], // 1 송학
  ['yeol', 'tti', 'pi', 'pi'], // 2 매조
  ['gwang', 'tti', 'pi', 'pi'], // 3 벚꽃
  ['yeol', 'tti', 'pi', 'pi'], // 4 흑싸리
  ['yeol', 'tti', 'pi', 'pi'], // 5 난초
  ['yeol', 'tti', 'pi', 'pi'], // 6 모란
  ['yeol', 'tti', 'pi', 'pi'], // 7 홍싸리
  ['gwang', 'yeol', 'pi', 'pi'], // 8 공산
  ['yeol', 'tti', 'pi', 'pi'], // 9 국진
  ['yeol', 'tti', 'pi', 'pi'], // 10 단풍
  ['gwang', 'ssangpi', 'pi', 'pi'], // 11 오동
  ['gwang', 'yeol', 'tti', 'ssangpi'], // 12 비
];
const BAND_OF: Record<number, Band> = { 1: 'hong', 2: 'hong', 3: 'hong', 4: 'cho', 5: 'cho', 7: 'cho', 6: 'cheong', 9: 'cheong', 10: 'cheong' };
export const monthOf = (id: number) => Math.floor(id / 4) + 1;
export const kindOf = (id: number): Kind => KINDS[monthOf(id) - 1][id % 4];
export const bandOf = (id: number): Band => (kindOf(id) === 'tti' ? BAND_OF[monthOf(id)] ?? null : null);
const isGodori = (id: number) => kindOf(id) === 'yeol' && [2, 4, 8].includes(monthOf(id));
const piVal = (id: number) => (kindOf(id) === 'ssangpi' ? 2 : kindOf(id) === 'pi' ? 1 : 0);

export type Score = { total: number; gwang: number; yeol: number; tti: number; pi: number; nGwang: number; nYeol: number; nTti: number; nPi: number; godori: boolean; hong: boolean; cheong: boolean; cho: boolean };
export function scoreOf(caps: number[]): Score {
  const g = caps.filter((c) => kindOf(c) === 'gwang');
  const y = caps.filter((c) => kindOf(c) === 'yeol');
  const t = caps.filter((c) => kindOf(c) === 'tti');
  const nPi = caps.reduce((s, c) => s + piVal(c), 0);
  const hasBi = g.includes(44);
  const gwang = g.length >= 5 ? 15 : g.length === 4 ? 4 : g.length === 3 ? (hasBi ? 2 : 3) : 0;
  const godori = y.filter(isGodori).length === 3;
  const yeol = (y.length >= 5 ? y.length - 4 : 0) + (godori ? 5 : 0);
  const has = (b: Band) => t.filter((c) => bandOf(c) === b).length === 3;
  const hong = has('hong'), cheong = has('cheong'), cho = has('cho');
  const tti = (t.length >= 5 ? t.length - 4 : 0) + (hong ? 3 : 0) + (cheong ? 3 : 0) + (cho ? 3 : 0);
  const pi = nPi >= 10 ? nPi - 9 : 0;
  return { total: gwang + yeol + tti + pi, gwang, yeol, tti, pi, nGwang: g.length, nYeol: y.length, nTti: t.length, nPi, godori, hong, cheong, cho };
}

/** 카드 가치(컴퓨터 판단용) */
const worth = (id: number) => {
  const k = kindOf(id);
  if (k === 'gwang') return id === 44 ? 16 : 20;
  if (k === 'yeol') return isGodori(id) ? 13 : 9;
  if (k === 'tti') return bandOf(id) ? 9 : 6;
  if (k === 'ssangpi') return 7;
  return 4;
};

export type Ev = { who: 0 | 1; kind: 'play' | 'flip' | 'take' | 'steal' | 'jjok' | 'ppuk' | 'ddadak' | 'sweep' | 'eatppuk' | 'bomb' | 'pass' | 'go' | 'stop' | 'shake'; cards?: number[]; n?: number };
export type Result = { winner: 0 | 1 | null; points: number; base: number; mult: string[]; goBy: number };
export type Game = {
  hands: [number[], number[]];
  floor: number[];
  pile: number[];
  caps: [number[], number[]];
  go: [number, number];
  /** 흔들기 (처음 손패에 같은 달 3장을 보여 주면 이겼을 때 ×2) */
  shake: [boolean, boolean];
  /** 폭탄 사용 횟수 (손패 3장 + 바닥 1장 한꺼번에 4장 먹기 → 승리 시 2^n배) */
  bomb: [number, number];
  /** 폭탄 사용으로 생긴 패스 횟수 (폭탄 1회당 +2회, 손패 없이 더미만 뒤집기) */
  passTokens: [number, number];
  goScore: [number, number];
  turn: 0 | 1;
  phase: 'play' | 'gostop' | 'over';
  events: Ev[];
  result: Result | null;
  turns: number;
};

function shuffled(): number[] {
  const a = Array.from({ length: 48 }, (_, i) => i);
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const four = (cards: number[]) => {
  const c: Record<number, number> = {};
  for (const x of cards) c[monthOf(x)] = (c[monthOf(x)] || 0) + 1;
  return Object.values(c).some((n) => n >= 4);
};

export function newGame(): Game {
  for (;;) {
    const d = shuffled();
    const g: Game = {
      hands: [d.slice(0, 10), d.slice(10, 20)],
      floor: d.slice(20, 28),
      pile: d.slice(28),
      caps: [[], []],
      go: [0, 0],
      shake: [false, false],
      bomb: [0, 0],
      passTokens: [0, 0],
      goScore: [0, 0],
      turn: 0,
      phase: 'play',
      events: [],
      result: null,
      turns: 0,
    };
    // 바닥·손패에 같은 달 4장(총통)이 깔리면 다시 섞는다
    if (four(g.floor) || four(g.hands[0]) || four(g.hands[1])) continue;
    return g;
  }
}

function stealPi(g: Game, who: 0 | 1) {
  const opp = g.caps[1 - who];
  let i = opp.findIndex((c) => kindOf(c) === 'pi');
  if (i < 0) i = opp.findIndex((c) => kindOf(c) === 'ssangpi');
  if (i < 0) return;
  const [c] = opp.splice(i, 1);
  g.caps[who].push(c);
  g.events.push({ who, kind: 'steal', cards: [c] });
}
const best = (ids: number[]) => ids.slice().sort((a, b) => worth(b) - worth(a))[0];

/** 내 카드(또는 뒤집은 카드) 하나를 바닥에 낸다 → 가져갈 카드들 (없으면 바닥에 놓임) */
function resolve(g: Game, who: 0 | 1, c: number, pick: number | undefined, take: number[]): number {
  const m = g.floor.filter((x) => monthOf(x) === monthOf(c));
  if (m.length === 0) {
    g.floor.push(c);
    return 0;
  }
  if (m.length === 3) {
    take.push(c, ...m);
    g.floor = g.floor.filter((x) => !m.includes(x));
    g.events.push({ who, kind: 'eatppuk', cards: [c, ...m] });
    return 1; // 피 1장 가져오기
  }
  const t = m.length === 1 ? m[0] : pick !== undefined && m.includes(pick) ? pick : best(m);
  take.push(c, t);
  g.floor = g.floor.filter((x) => x !== t);
  return 0;
}

/** 손패 3장 + 바닥 1장(이상)으로 폭탄 가능한 달 목록 */
export function bombMonths(hand: number[], floor: number[]): number[] {
  const hc: Record<number, number> = {};
  const fc: Record<number, number> = {};
  for (const x of hand) hc[monthOf(x)] = (hc[monthOf(x)] || 0) + 1;
  for (const x of floor) fc[monthOf(x)] = (fc[monthOf(x)] || 0) + 1;
  return Object.keys(hc)
    .map(Number)
    .filter((m) => hc[m] >= 3 && (fc[m] || 0) >= 1);
}

/** who 가 손패 card 를 낸다 (pick: 바닥에 같은 달 2장일 때 고를 카드, isBomb: 폭탄 사용 여부) */
export function play(g: Game, who: 0 | 1, card: number, pick?: number, isBomb = false): string | null {
  if (g.phase !== 'play' || g.turn !== who) return '지금은 낼 수 없어요.';
  const hi = g.hands[who].indexOf(card);
  if (hi < 0) return '손에 없는 패예요.';
  const targetMonth = monthOf(card);
  const canDoBomb = isBomb && bombMonths(g.hands[who], g.floor).includes(targetMonth);
  const take: number[] = [];
  let steals = 0;

  if (canDoBomb) {
    const handSame = g.hands[who].filter((x) => monthOf(x) === targetMonth);
    const floorSame = g.floor.filter((x) => monthOf(x) === targetMonth);
    g.hands[who] = g.hands[who].filter((x) => monthOf(x) !== targetMonth);
    g.floor = g.floor.filter((x) => monthOf(x) !== targetMonth);
    take.push(...handSame, ...floorSame);
    g.bomb[who]++;
    g.passTokens[who] += 2;
    steals++;
    g.events.push({ who, kind: 'bomb', cards: [...handSame, ...floorSame] });
    const flip = g.pile.pop();
    if (flip !== undefined) {
      g.events.push({ who, kind: 'flip', cards: [flip] });
      steals += resolve(g, who, flip, undefined, take);
    }
  } else {
    g.hands[who].splice(hi, 1);
    g.events.push({ who, kind: 'play', cards: [card] });
    const flip = g.pile.pop();
    const mm = g.floor.filter((x) => monthOf(x) === monthOf(card));
    if (flip !== undefined) g.events.push({ who, kind: 'flip', cards: [flip] });
    if (flip !== undefined && monthOf(flip) === monthOf(card) && mm.length < 3) {
      if (mm.length === 0) {
        take.push(card, flip);
        steals++;
        g.events.push({ who, kind: 'jjok' });
      } else if (mm.length === 1) {
        g.floor.push(card, flip); // 뻑 — 3장이 바닥에 남는다
        g.events.push({ who, kind: 'ppuk' });
      } else {
        take.push(card, flip, ...mm);
        g.floor = g.floor.filter((x) => !mm.includes(x));
        steals++;
        g.events.push({ who, kind: 'ddadak' });
      }
    } else {
      steals += resolve(g, who, card, pick, take);
      if (flip !== undefined) steals += resolve(g, who, flip, undefined, take);
    }
  }
  if (take.length) {
    g.caps[who].push(...take);
    g.events.push({ who, kind: 'take', cards: take });
  }
  if (take.length && g.floor.length === 0 && g.pile.length > 0) {
    steals++;
    g.events.push({ who, kind: 'sweep' });
  }
  for (let i = 0; i < steals; i++) stealPi(g, who);
  g.turns++;
  afterTurn(g, who);
  return null;
}

/** 폭탄 사용으로 생긴 패스권으로 손패를 내지 않고 더미만 뒤집기 */
export function passTurn(g: Game, who: 0 | 1): string | null {
  if (g.phase !== 'play' || g.turn !== who) return '지금은 패스할 수 없어요.';
  if ((g.passTokens?.[who] || 0) <= 0) return '사용할 수 있는 폭탄 패스가 없어요.';
  g.passTokens[who]--;
  g.events.push({ who, kind: 'pass' });
  const take: number[] = [];
  let steals = 0;
  const flip = g.pile.pop();
  if (flip !== undefined) {
    g.events.push({ who, kind: 'flip', cards: [flip] });
    steals += resolve(g, who, flip, undefined, take);
  }
  if (take.length) {
    g.caps[who].push(...take);
    g.events.push({ who, kind: 'take', cards: take });
  }
  if (take.length && g.floor.length === 0 && g.pile.length > 0) {
    steals++;
    g.events.push({ who, kind: 'sweep' });
  }
  for (let i = 0; i < steals; i++) stealPi(g, who);
  g.turns++;
  afterTurn(g, who);
  return null;
}

function afterTurn(g: Game, who: 0 | 1) {
  const s = scoreOf(g.caps[who]).total;
  const noMoves = (w: 0 | 1) => g.hands[w].length === 0 && (g.passTokens?.[w] || 0) === 0;
  const last = (noMoves(0) && noMoves(1)) || g.pile.length === 0;
  if (s >= 7 && s > g.goScore[who]) {
    if (noMoves(who) || last) return finish(g, who);
    g.phase = 'gostop';
    return;
  }
  if (last) return finish(g, null);
  g.turn = (1 - who) as 0 | 1;
}

export function goStop(g: Game, who: 0 | 1, go: boolean): string | null {
  if (g.phase !== 'gostop' || g.turn !== who) return '지금은 고/스톱을 할 수 없어요.';
  if (!go) {
    g.events.push({ who, kind: 'stop' });
    finish(g, who);
    return null;
  }
  g.go[who]++;
  g.goScore[who] = scoreOf(g.caps[who]).total;
  g.events.push({ who, kind: 'go', n: g.go[who] });
  g.phase = 'play';
  g.turn = (1 - who) as 0 | 1;
  return null;
}

function finish(g: Game, winner: 0 | 1 | null) {
  g.phase = 'over';
  if (winner === null) {
    g.result = { winner: null, points: 0, base: 0, mult: ['나가리'], goBy: g.go[0] + g.go[1] };
    return;
  }
  const me = scoreOf(g.caps[winner]);
  const op = scoreOf(g.caps[1 - winner]);
  const n = g.go[winner];
  let pts = me.total + Math.min(n, 2);
  if (n >= 3) pts *= 2 ** (n - 2);
  const mult: string[] = [];
  if (n) mult.push(`${n}고`);
  if (me.pi > 0 && op.nPi > 0 && op.nPi <= 5) (pts *= 2), mult.push('피박');
  if (me.gwang > 0 && op.nGwang === 0) (pts *= 2), mult.push('광박');
  if (me.nYeol >= 7) (pts *= 2), mult.push('멍박');
  if (g.shake[winner]) (pts *= 2), mult.push('흔들기');
  if ((g.bomb?.[winner] || 0) > 0) (pts *= 2 ** g.bomb[winner]), mult.push(g.bomb[winner] > 1 ? `폭탄×${2 ** g.bomb[winner]}` : '폭탄');
  if (g.go[1 - winner] > 0) mult.push('고박');
  g.result = { winner, points: pts, base: me.total, mult, goBy: n };
}

/** 컴퓨터 차례 (한 번) */
export function aiTurn(g: Game) {
  if (g.phase === 'gostop' && g.turn === 1) {
    const s = scoreOf(g.caps[1]).total;
    const opp = scoreOf(g.caps[0]).total;
    const go = g.go[1] < 2 && s < 10 && opp < 5 && g.pile.length >= 8;
    goStop(g, 1, go);
    return;
  }
  if (g.phase !== 'play' || g.turn !== 1) return;
  const hand = g.hands[1];
  const bms = bombMonths(hand, g.floor);
  if (bms.length > 0) {
    const card = hand.find((c) => monthOf(c) === bms[0])!;
    play(g, 1, card, undefined, true);
    return;
  }
  if (hand.length === 0 && (g.passTokens?.[1] || 0) > 0) {
    passTurn(g, 1);
    return;
  }
  let bestCard = hand[0], bestVal = -Infinity, bestPick: number | undefined;
  for (const c of hand) {
    const m = g.floor.filter((x) => monthOf(x) === monthOf(c));
    let v: number, p: number | undefined;
    if (m.length === 0) {
      // 버릴 패: 싼 패, 내 손에 같은 달이 있으면(다음에 먹을 수 있게) 좋다
      const pair = hand.some((h) => h !== c && monthOf(h) === monthOf(c));
      v = -worth(c) + (pair ? 3 : 0) - 30;
    } else if (m.length === 3) v = worth(c) + m.reduce((s, x) => s + worth(x), 0) + 8;
    else {
      p = best(m);
      v = worth(c) + worth(p);
    }
    v += Math.random() * 2;
    if (v > bestVal) (bestVal = v), (bestCard = c), (bestPick = p);
  }
  play(g, 1, bestCard, bestPick);
}

/** 손패에 같은 달 3장 이상이 있는지 */
export function canShake(hand: number[]) {
  const c: Record<number, number> = {};
  for (const x of hand) c[monthOf(x)] = (c[monthOf(x)] || 0) + 1;
  return Object.values(c).some((n) => n >= 3);
}

/** 화면용: 내(0) 시점 */
export function view(g: Game) {
  const s0 = scoreOf(g.caps[0]);
  const s1 = scoreOf(g.caps[1]);
  return {
    hand: g.hands[0].slice().sort((a, b) => a - b),
    oppCount: g.hands[1].length,
    floor: g.floor.slice(),
    pile: g.pile.length,
    caps: [g.caps[0].slice(), g.caps[1].slice()],
    score: [s0, s1],
    go: g.go,
    shake: g.shake,
    bomb: g.bomb || [0, 0],
    passTokens: g.passTokens || [0, 0],
    bombMonths: bombMonths(g.hands[0], g.floor),
    turn: g.turn,
    phase: g.phase,
    result: g.result,
    events: g.events.slice(),
  };
}
