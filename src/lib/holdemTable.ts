// 👥 멀티 텍사스 홀덤 (노리밋) — 테이블 엔진 (2026-12-05)
//  ※ 서버(AIAL_Winner/src/lib/holdemTable.ts)와 웹(gacha2-web/src/lib/holdemTable.ts)에 같은 내용으로 둔다.
//    서버는 실전 테이블, 웹은 연습실(봇) 시뮬레이션에 쓴다.
//  - 사람끼리 칩을 주고받는 제로섬 (수수료 없음). 칩은 얼티밋 홀덤과 같은 holdemChips.
//  - 상태(TableState)는 그대로 JSON 으로 저장·복원할 수 있는 순수 객체. 함수들은 상태를 직접 고친다.
import { evaluate, newDeck, type Card } from './holdemEngine';

export const SEATS = 6;
export const SB = 1;
export const BB = 2;
export const BUYIN_MIN = 40;
export const BUYIN_MAX = 200;
export const TURN_MS = 25_000;
export const NEXT_HAND_MS = 6_000;
export const AWAY_MS = 90_000;
export const MAX_MISSED = 2;

export type Street = 'preflop' | 'flop' | 'turn' | 'river';

export interface TSeat {
  member: string;
  stack: number;
  sitOut: boolean;
  missed: number;
  lastSeen: number;
  leave: boolean; // 이번 판 끝나면 일어남
  bot?: boolean; // 연습실 전용
}
export interface THandPlayer {
  hole: Card[];
  bet: number; // 이번 스트리트에 낸 칩
  total: number; // 이번 판에 낸 칩 합
  folded: boolean;
  allIn: boolean;
  acted: boolean;
  last?: string; // 마지막 행동 표시
}
export interface TWinner {
  seat: number;
  member: string;
  amount: number;
  hand?: string;
}
export interface THandResult {
  winners: TWinner[];
  shown: Record<number, Card[]>; // 쇼다운에서 공개된 패
  handNames: Record<number, string>;
  best: Record<number, Card[]>;
  pot: number;
  showdown: boolean;
}
export interface THand {
  id: string;
  no: number;
  deck: Card[];
  salt?: string;
  deckHash?: string;
  button: number;
  sbSeat: number;
  bbSeat: number;
  street: Street;
  boardCount: number; // 공개된 보드 장수
  players: Record<number, THandPlayer>;
  toAct: number; // -1 = 없음
  currentBet: number;
  minRaise: number;
  deadline: number;
  ended: boolean;
  endedAt?: number;
  startedAt: number;
  result?: THandResult;
}
export interface TableLog {
  ts: number;
  text: string;
}
export interface TableState {
  id: string;
  seats: (TSeat | null)[];
  button: number;
  handNo: number;
  hand: THand | null;
  nextHandAt: number;
  log: TableLog[];
  version: number;
}
/** 칩을 돌려줄(또는 받을) 사람 — 호출 쪽(서버)이 DB 에 반영 */
export interface Credit {
  member: string;
  amount: number;
}

export function newTable(id: string): TableState {
  return { id, seats: Array(SEATS).fill(null), button: -1, handNo: 0, hand: null, nextHandAt: 0, log: [], version: 0 };
}

const pushLog = (s: TableState, text: string, now: number) => {
  s.log.push({ ts: now, text });
  if (s.log.length > 30) s.log.splice(0, s.log.length - 30);
};

export const seatOf = (s: TableState, member: string) => s.seats.findIndex((x) => x?.member === member);
const handActive = (s: TableState) => !!s.hand && !s.hand.ended;
const eligible = (s: TableState, i: number) => {
  const x = s.seats[i];
  return !!x && !x.sitOut && !x.leave && x.stack > 0;
};
/** from 다음 자리부터 시계방향으로 pred 를 만족하는 첫 자리 (없으면 -1) */
function nextSeat(from: number, pred: (i: number) => boolean): number {
  for (let k = 1; k <= SEATS; k++) {
    const i = (((from + k) % SEATS) + SEATS) % SEATS;
    if (pred(i)) return i;
  }
  return -1;
}

export function canStartHand(s: TableState, now: number) {
  if (handActive(s) || now < s.nextHandAt) return false;
  let n = 0;
  for (let i = 0; i < SEATS; i++) if (eligible(s, i)) n++;
  return n >= 2;
}

function post(p: THandPlayer, seat: TSeat, amt: number) {
  const a = Math.min(amt, seat.stack);
  seat.stack -= a;
  p.bet += a;
  p.total += a;
  if (seat.stack === 0) p.allIn = true;
  return a;
}

export function startHand(s: TableState, now: number, opts: { rand?: () => number; salt?: string; hash?: (deck: Card[], salt: string) => string } = {}): Credit[] {
  const button = nextSeat(s.button, (i) => eligible(s, i));
  const dealt: number[] = [];
  for (let k = 1; k <= SEATS; k++) {
    const i = (button + k) % SEATS;
    if (eligible(s, i)) dealt.push(i);
  }
  const headsUp = dealt.length === 2;
  const sbSeat = headsUp ? button : nextSeat(button, (i) => eligible(s, i));
  const bbSeat = nextSeat(sbSeat, (i) => eligible(s, i));
  const deck = newDeck(opts.rand);
  const players: Record<number, THandPlayer> = {};
  // 카드는 SB 부터 한 장씩 두 바퀴 (보기용 순서일 뿐, 덱은 이미 섞여 있음)
  const order = [sbSeat, ...dealt.filter((i) => i !== sbSeat)].sort((a, b) => ((a - sbSeat + SEATS) % SEATS) - ((b - sbSeat + SEATS) % SEATS));
  order.forEach((i, k) => {
    players[i] = { hole: [deck[k], deck[k + order.length]], bet: 0, total: 0, folded: false, allIn: false, acted: false };
  });
  s.handNo += 1;
  s.button = button;
  const h: THand = {
    id: `${s.id}_${s.handNo}_${now}`,
    no: s.handNo,
    deck,
    button,
    sbSeat,
    bbSeat,
    street: 'preflop',
    boardCount: 0,
    players,
    toAct: -1,
    currentBet: BB,
    minRaise: BB,
    deadline: 0,
    ended: false,
    startedAt: now,
  };
  if (opts.salt && opts.hash) {
    h.salt = opts.salt;
    h.deckHash = opts.hash(deck, opts.salt);
  }
  s.hand = h;
  post(players[sbSeat], s.seats[sbSeat]!, SB);
  players[sbSeat].last = `SB ${players[sbSeat].bet}`;
  post(players[bbSeat], s.seats[bbSeat]!, BB);
  players[bbSeat].last = `BB ${players[bbSeat].bet}`;
  h.currentBet = Math.max(players[sbSeat].bet, players[bbSeat].bet, BB);
  pushLog(s, `#${h.no} 시작 — 딜러 ${s.seats[button]!.member} · SB ${s.seats[sbSeat]!.member} · BB ${s.seats[bbSeat]!.member}`, now);
  // 프리플랍 첫 행동: BB 다음 (헤즈업이면 버튼=SB)
  h.toAct = nextToAct(s, bbSeat);
  h.deadline = now + TURN_MS;
  if (h.toAct === -1) return advance(s, now, -1); // 전원 올인 등
  return [];
}

const boardOf = (h: THand) => {
  const n = Object.keys(h.players).length;
  return h.deck.slice(2 * n, 2 * n + 5);
};
export const visibleBoard = (h: THand) => boardOf(h).slice(0, h.boardCount);

/** from 다음으로 행동이 필요한 사람 */
function nextToAct(s: TableState, from: number): number {
  const h = s.hand!;
  return nextSeat(from, (i) => {
    const p = h.players[i];
    return !!p && !p.folded && !p.allIn && (!p.acted || p.bet < h.currentBet);
  });
}

export interface Legal {
  canCheck: boolean;
  callAmt: number;
  canRaise: boolean;
  minRaiseTo: number;
  maxRaiseTo: number;
}
export function legalFor(s: TableState, seat: number): Legal | null {
  const h = s.hand;
  if (!h || h.ended || h.toAct !== seat) return null;
  const p = h.players[seat];
  const st = s.seats[seat]!;
  const callAmt = Math.min(h.currentBet - p.bet, st.stack);
  const maxRaiseTo = p.bet + st.stack;
  const minRaiseTo = Math.min(h.currentBet + h.minRaise, maxRaiseTo);
  // 다른 사람이 모두 올인/폴드면 레이즈 의미 없음
  const others = Object.entries(h.players).filter(([i, q]) => Number(i) !== seat && !q.folded && !q.allIn).length;
  return { canCheck: p.bet >= h.currentBet, callAmt, canRaise: maxRaiseTo > h.currentBet && others > 0, minRaiseTo, maxRaiseTo };
}

export type TAction = { kind: 'fold' } | { kind: 'check' } | { kind: 'call' } | { kind: 'raise'; to: number };

export function act(s: TableState, seat: number, a: TAction, now: number, auto = false): { error?: string; credits: Credit[] } {
  const L = legalFor(s, seat);
  if (!L) return { error: '지금은 내 차례가 아닙니다.', credits: [] };
  const h = s.hand!;
  const p = h.players[seat];
  const st = s.seats[seat]!;
  const name = st.member;
  if (a.kind === 'fold') {
    p.folded = true;
    p.last = '폴드';
  } else if (a.kind === 'check') {
    if (!L.canCheck) return { error: '체크할 수 없습니다. 콜 또는 폴드하세요.', credits: [] };
    p.last = '체크';
  } else if (a.kind === 'call') {
    if (L.canCheck) {
      p.last = '체크';
    } else {
      post(p, st, L.callAmt);
      p.last = p.allIn ? `올인 ${p.bet}` : `콜 ${p.bet}`;
    }
  } else {
    if (!L.canRaise) return { error: '레이즈할 수 없습니다.', credits: [] };
    const to = Math.floor(a.to);
    if (!(to >= L.minRaiseTo && to <= L.maxRaiseTo)) return { error: `레이즈는 ${L.minRaiseTo}~${L.maxRaiseTo} 사이로 해주세요.`, credits: [] };
    const prevBet = h.currentBet;
    const raiseBy = to - h.currentBet;
    post(p, st, to - p.bet);
    if (raiseBy >= h.minRaise) h.minRaise = raiseBy; // 모자란 올인 레이즈는 최소 레이즈 폭을 바꾸지 않음
    h.currentBet = Math.max(h.currentBet, p.bet);
    // 레이즈가 나오면 다른 사람들은 다시 행동해야 함
    for (const [i, q] of Object.entries(h.players)) if (Number(i) !== seat && !q.folded && !q.allIn) q.acted = false;
    p.last = p.allIn ? `올인 ${p.bet}` : prevBet > 0 ? `레이즈 ${p.bet}` : `벳 ${p.bet}`;
  }
  p.acted = true;
  if (!auto) st.missed = 0;
  pushLog(s, `${name}: ${p.last}`, now);
  return { credits: advance(s, now, seat) };
}

/** 행동 뒤 진행: 다음 사람 / 다음 스트리트 / 판 끝 */
function advance(s: TableState, now: number, from: number): Credit[] {
  const h = s.hand!;
  const live = Object.entries(h.players).filter(([, p]) => !p.folded);
  if (live.length === 1) return finish(s, now, false);
  const nxt = nextToAct(s, from === -1 ? h.button : from);
  if (nxt !== -1) {
    h.toAct = nxt;
    h.deadline = now + TURN_MS;
    return [];
  }
  // 이번 스트리트 끝
  const canAct = live.filter(([, p]) => !p.allIn);
  for (const p of Object.values(h.players)) {
    p.bet = 0;
    p.acted = false;
  }
  h.currentBet = 0;
  h.minRaise = BB;
  if (h.street === 'river' || canAct.length <= 1) {
    h.boardCount = 5;
    h.street = 'river';
    return finish(s, now, true);
  }
  h.street = h.street === 'preflop' ? 'flop' : h.street === 'flop' ? 'turn' : 'river';
  h.boardCount = h.street === 'flop' ? 3 : h.street === 'turn' ? 4 : 5;
  for (const p of Object.values(h.players)) if (!p.folded && !p.allIn) p.last = undefined;
  h.toAct = nextToAct(s, h.button);
  h.deadline = now + TURN_MS;
  if (h.toAct === -1) return advance(s, now, -1);
  return [];
}

function finish(s: TableState, now: number, showdown: boolean): Credit[] {
  const h = s.hand!;
  const entries = Object.entries(h.players).map(([i, p]) => ({ seat: Number(i), p }));
  const pot = entries.reduce((a, e) => a + e.p.total, 0);
  const won: Record<number, number> = {};
  const result: THandResult = { winners: [], shown: {}, handNames: {}, best: {}, pot, showdown };
  const live = entries.filter((e) => !e.p.folded);
  if (!showdown || live.length === 1) {
    // 나머지 전원 폴드 — 남은 한 명이 팟 전부
    won[live[0].seat] = pot;
    result.showdown = false;
  } else {
    const board = boardOf(h);
    const score: Record<number, number> = {};
    for (const e of live) {
      const v = evaluate([...e.p.hole, ...board]);
      score[e.seat] = v.score;
      result.shown[e.seat] = e.p.hole;
      result.handNames[e.seat] = v.name;
      result.best[e.seat] = v.best;
    }
    // 사이드 팟: 낸 칩 단계별로 나눠, 그 단계까지 낸(폴드 안 한) 사람끼리 비교
    const levels = [...new Set(entries.map((e) => e.p.total).filter((t) => t > 0))].sort((a, b) => a - b);
    let prev = 0;
    for (const lv of levels) {
      const layer = entries.reduce((a, e) => a + Math.max(0, Math.min(e.p.total, lv) - prev), 0);
      const elig = live.filter((e) => e.p.total >= lv);
      prev = lv;
      if (!layer) continue;
      if (!elig.length) {
        // (이론상 없음) 낸 사람이 모두 폴드한 단계 → 살아있는 사람 중 최고에게
        const top = Math.max(...live.map((e) => score[e.seat]));
        const w = live.filter((e) => score[e.seat] === top);
        w.forEach((e, k) => (won[e.seat] = (won[e.seat] || 0) + Math.floor(layer / w.length) + (k < layer % w.length ? 1 : 0)));
        continue;
      }
      const top = Math.max(...elig.map((e) => score[e.seat]));
      // 나머지 칩은 버튼 왼쪽부터
      const w = elig.filter((e) => score[e.seat] === top).sort((a, b) => ((a.seat - h.button + SEATS - 1) % SEATS) - ((b.seat - h.button + SEATS - 1) % SEATS));
      w.forEach((e, k) => (won[e.seat] = (won[e.seat] || 0) + Math.floor(layer / w.length) + (k < layer % w.length ? 1 : 0)));
    }
  }
  for (const [seatStr, amt] of Object.entries(won)) {
    const i = Number(seatStr);
    const st = s.seats[i];
    if (st) st.stack += amt;
    const net = amt - h.players[i].total;
    result.winners.push({ seat: i, member: st?.member || '?', amount: amt, hand: result.handNames[i] });
    pushLog(s, `${st?.member} ${net > 0 ? `+${net}` : `팟 ${amt}`}${result.handNames[i] ? ` (${result.handNames[i]})` : ''}`, now);
  }
  h.result = result;
  h.ended = true;
  h.endedAt = now;
  h.toAct = -1;
  s.nextHandAt = now + NEXT_HAND_MS;
  // 판이 끝나면: 일어나기 예약 · 칩이 0 인 사람 · 두 번 연속 시간초과는 자리 비움
  const credits: Credit[] = [];
  for (let i = 0; i < SEATS; i++) {
    const st = s.seats[i];
    if (!st) continue;
    if (st.missed >= MAX_MISSED) st.sitOut = true;
    if (st.leave || st.stack <= 0) {
      if (st.stack > 0 && !st.bot) credits.push({ member: st.member, amount: st.stack });
      pushLog(s, `${st.member} 퇴장${st.stack > 0 ? ` (칩 ${st.stack} 반환)` : ''}`, now);
      s.seats[i] = null;
    }
  }
  return credits;
}

/** 주기적으로 (요청이 올 때마다) — 시간초과 자동 처리 · 자리 비운 사람 정리 · 다음 판 시작 */
export function tick(s: TableState, now: number, startOpts?: Parameters<typeof startHand>[2]): { changed: boolean; credits: Credit[] } {
  let changed = false;
  const credits: Credit[] = [];
  for (let i = 0; i < SEATS; i++) {
    const st = s.seats[i];
    if (st && !st.bot && !st.leave && now - st.lastSeen > AWAY_MS) {
      st.leave = true;
      changed = true;
      pushLog(s, `${st.member} 연결 끊김 — 판이 끝나면 퇴장`, now);
    }
  }
  const h = s.hand;
  if (h && !h.ended && h.toAct >= 0) {
    const st = s.seats[h.toAct];
    if (now > h.deadline || !st || st.leave) {
      const L = legalFor(s, h.toAct)!;
      if (st && now > h.deadline) st.missed += 1;
      const r = act(s, h.toAct, L.canCheck ? { kind: 'check' } : { kind: 'fold' }, now, true);
      credits.push(...r.credits);
      changed = true;
    }
  }
  if (!handActive(s)) {
    for (let i = 0; i < SEATS; i++) {
      const st = s.seats[i];
      if (st && st.leave) {
        if (st.stack > 0 && !st.bot) credits.push({ member: st.member, amount: st.stack });
        pushLog(s, `${st.member} 퇴장${st.stack > 0 ? ` (칩 ${st.stack} 반환)` : ''}`, now);
        s.seats[i] = null;
        changed = true;
      }
    }
    if (canStartHand(s, now)) {
      credits.push(...startHand(s, now, startOpts)); // 시작하자마자 끝날 수도 있음(전원 올인)
      changed = true;
    }
  }
  if (changed) s.version += 1;
  return { changed, credits };
}

export function sit(s: TableState, member: string, seat: number, buyIn: number, now: number, bot = false): string | null {
  if (seatOf(s, member) >= 0) return '이미 테이블에 앉아 있습니다.';
  if (!(seat >= 0 && seat < SEATS) || s.seats[seat]) return '빈 자리가 아닙니다.';
  if (!(buyIn >= BUYIN_MIN && buyIn <= BUYIN_MAX)) return `바이인은 칩 ${BUYIN_MIN}~${BUYIN_MAX}개입니다.`;
  s.seats[seat] = { member, stack: buyIn, sitOut: false, missed: 0, lastSeen: now, leave: false, ...(bot ? { bot: true } : {}) };
  // 판 사이에 앉으면 다음 판까지 살짝 기다려 다른 사람도 앉을 시간을 줌
  if (!handActive(s)) s.nextHandAt = Math.max(s.nextHandAt, now + 2500);
  pushLog(s, `${member} 착석 (칩 ${buyIn})`, now);
  s.version += 1;
  return null;
}

/** 일어나기: 판 중이면 폴드하고 판이 끝나면 칩 반환, 아니면 바로 반환 */
export function leave(s: TableState, member: string, now: number): { error?: string; credits: Credit[] } {
  const i = seatOf(s, member);
  if (i < 0) return { error: '테이블에 앉아 있지 않습니다.', credits: [] };
  const st = s.seats[i]!;
  const h = s.hand;
  s.version += 1;
  if (h && !h.ended && h.players[i] && !h.players[i].folded) {
    st.leave = true;
    if (h.toAct === i) return act(s, i, { kind: 'fold' }, now);
    h.players[i].folded = true;
    h.players[i].last = '폴드';
    pushLog(s, `${member}: 폴드 (일어남)`, now);
    const live = Object.values(h.players).filter((p) => !p.folded);
    if (live.length === 1) return { credits: finishByFold(s, now) };
    return { credits: [] };
  }
  if (h && !h.ended && h.players[i]) {
    st.leave = true; // 이미 폴드 — 판 끝나면 정리
    return { credits: [] };
  }
  s.seats[i] = null;
  pushLog(s, `${member} 퇴장${st.stack > 0 ? ` (칩 ${st.stack} 반환)` : ''}`, now);
  return { credits: st.stack > 0 && !st.bot ? [{ member, amount: st.stack }] : [] };
}
const finishByFold = (s: TableState, now: number) => finish(s, now, false);

export function setSitOut(s: TableState, member: string, on: boolean, now: number): string | null {
  const i = seatOf(s, member);
  if (i < 0) return '테이블에 앉아 있지 않습니다.';
  const st = s.seats[i]!;
  st.sitOut = on;
  st.missed = 0;
  if (!on && !handActive(s)) s.nextHandAt = Math.max(s.nextHandAt, now + 1500);
  pushLog(s, `${member} ${on ? '자리 비움' : '복귀'}`, now);
  s.version += 1;
  return null;
}

export function topUp(s: TableState, member: string, amount: number, now: number): string | null {
  const i = seatOf(s, member);
  if (i < 0) return '테이블에 앉아 있지 않습니다.';
  const h = s.hand;
  if (h && !h.ended && h.players[i]) return '판이 끝난 뒤에 칩을 추가할 수 있습니다.';
  const st = s.seats[i]!;
  if (!(amount >= 1) || st.stack + amount > BUYIN_MAX) return `테이블 칩은 최대 ${BUYIN_MAX}개까지입니다.`;
  st.stack += amount;
  pushLog(s, `${member} 칩 추가 +${amount}`, now);
  s.version += 1;
  return null;
}

/** 서버 재시작 등으로 진행 중이던 판을 되돌림 — 이번 판에 낸 칩을 각자 돌려준다 */
export function voidHand(s: TableState, now: number) {
  const h = s.hand;
  if (!h || h.ended) return;
  for (const [i, p] of Object.entries(h.players)) {
    const st = s.seats[Number(i)];
    if (st) st.stack += p.total;
  }
  s.hand = null;
  s.nextHandAt = now + NEXT_HAND_MS;
  pushLog(s, `#${h.no} 서버 재시작으로 무효 — 낸 칩 반환`, now);
  s.version += 1;
}

// ── 화면에 보낼 공개 정보 (남의 패는 쇼다운 때만) ──
export interface TableView {
  id: string;
  version: number;
  mySeat: number;
  seats: (null | {
    member: string;
    stack: number;
    sitOut: boolean;
    leave: boolean;
    bot?: boolean;
    inHand: boolean;
    bet: number;
    total: number;
    folded: boolean;
    allIn: boolean;
    last?: string;
    cards: Card[] | null; // 내 패 · 쇼다운 공개 패 (그 외 null)
  })[];
  hand: null | {
    id: string;
    no: number;
    street: Street;
    board: Card[];
    button: number;
    sbSeat: number;
    bbSeat: number;
    toAct: number;
    deadline: number;
    currentBet: number;
    pot: number;
    ended: boolean;
    result: THandResult | null;
    deckHash?: string;
    reveal?: { deck: Card[]; salt: string } | null;
  };
  legal: Legal | null;
  nextHandAt: number;
  log: TableLog[];
}
export function viewFor(s: TableState, member: string): TableView {
  const h = s.hand;
  const mySeat = member ? seatOf(s, member) : -1;
  return {
    id: s.id,
    version: s.version,
    mySeat,
    seats: s.seats.map((st, i) => {
      if (!st) return null;
      const p = h?.players[i];
      const shown = h?.ended && h.result?.shown[i];
      return {
        member: st.member,
        stack: st.stack,
        sitOut: st.sitOut,
        leave: st.leave,
        ...(st.bot ? { bot: true } : {}),
        inHand: !!p,
        bet: p?.bet || 0,
        total: p?.total || 0,
        folded: !!p?.folded,
        allIn: !!p?.allIn,
        last: p?.last,
        cards: p && (i === mySeat || shown) ? p.hole : null,
      };
    }),
    hand: h
      ? {
          id: h.id,
          no: h.no,
          street: h.street,
          board: visibleBoard(h),
          button: h.button,
          sbSeat: h.sbSeat,
          bbSeat: h.bbSeat,
          toAct: h.toAct,
          deadline: h.deadline,
          currentBet: h.currentBet,
          pot: Object.values(h.players).reduce((a, p) => a + p.total, 0),
          ended: h.ended,
          result: h.ended ? h.result || null : null,
          deckHash: h.deckHash,
          reveal: h.ended && h.salt ? { deck: h.deck, salt: h.salt } : null,
        }
      : null,
    legal: mySeat >= 0 ? legalFor(s, mySeat) : null,
    nextHandAt: s.nextHandAt,
    log: s.log.slice(-12),
  };
}
