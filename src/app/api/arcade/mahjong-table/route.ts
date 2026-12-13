import { NextRequest } from 'next/server';
import { randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, jsonNoStore, spendTickets } from '@/lib/arcade';
import { grantGachaTickets, recordGachaLog } from '@/lib/gachaServer';
import {
  ALL_TILES,
  WIND_LABELS,
  canPon,
  evaluateYaku,
  getAnkanOptions,
  getChiOptions,
  getRiichiDiscardCandidates,
  getTenpaiWaits,
  isFuriten,
  sortTiles,
  type Meld,
  type YakuResult,
} from '@/lib/riichiMahjong';

/**
 * 👥 4인 멀티 리치마작 테이블 (멤버 4명 모이면 자동 시작)
 *  - 참가비: 각 1장 (총 4장 풀) → 화료자 4장 독식! (유국 시 4장 분배/반환)
 *  - 대기 중 퇴장(leave) 시 1장 즉시 환불. 턴 30초 / 울기(론·펑·치) 15초 타임아웃 자동 처리.
 */
export const dynamic = 'force-dynamic';

const TURN_MS = 30_000;
const CLAIM_MS = 15_000;
const RESET_AFTER_MS = 12_000;

function makeDeck(): string[] {
  const d: string[] = [];
  for (const t of ALL_TILES) for (let i = 0; i < 4; i++) d.push(t);
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

type MultiSeat = {
  seat: number;
  member: string;
  hand: string[];
  melds: Meld[];
  discards: string[];
  riichi: boolean;
  riichiTurn: number;
  riichiDiscardIdx: number;
  score: number;
  lastSeen: number;
};

type ClaimOption = {
  seat: number;
  canRon: boolean;
  canPon: boolean;
  chiOptions: string[][];
  decided?: 'ron' | 'pon' | 'chi' | 'pass';
  chiPair?: string[];
};

type MultiTable = {
  phase: 'waiting' | 'playing' | 'claiming' | 'done';
  seats: Array<MultiSeat | null>;
  wall: string[];
  deadWall: string[];
  doraCount: number;
  currentSeat: number;
  drawn: string | null;
  pendingDiscard: { tile: string; fromSeat: number } | null;
  claims: ClaimOption[];
  deadline: number;
  turnSeq: number;
  winnerSeat: number | null;
  loserSeat: number | null;
  winType: string;
  yaku: YakuResult | null;
  payouts: number[];
  doneAt: number;
};

const G = globalThis as unknown as { __aialRiichiTable?: { state: MultiTable; chain: Promise<unknown> } };
function tableBox() {
  if (!G.__aialRiichiTable) {
    G.__aialRiichiTable = {
      state: {
        phase: 'waiting',
        seats: [null, null, null, null],
        wall: [],
        deadWall: [],
        doraCount: 1,
        currentSeat: 0,
        drawn: null,
        pendingDiscard: null,
        claims: [],
        deadline: 0,
        turnSeq: 0,
        winnerSeat: null,
        loserSeat: null,
        winType: '',
        yaku: null,
        payouts: [0, 0, 0, 0],
        doneAt: 0,
      },
      chain: Promise.resolve(),
    };
  }
  return G.__aialRiichiTable;
}

function locked<T>(fn: () => Promise<T>): Promise<T> {
  const b = tableBox();
  const run = b.chain.then(fn, fn);
  b.chain = run.catch(() => {});
  return run;
}

const doraIndicators = (t: MultiTable) => t.deadWall.slice(0, t.doraCount);
const uraIndicators = (t: MultiTable) => t.deadWall.slice(5, 5 + t.doraCount);

async function finishMulti(
  db: any,
  t: MultiTable,
  params: { winnerSeat: number | null; loserSeat: number | null; winType: string; yaku: YakuResult | null; payouts: number[] }
) {
  t.phase = 'done';
  t.winnerSeat = params.winnerSeat;
  t.loserSeat = params.loserSeat;
  t.winType = params.winType;
  t.yaku = params.yaku;
  t.payouts = params.payouts;
  t.doneAt = Date.now();
  for (let i = 0; i < 4; i++) {
    const s = t.seats[i];
    const p = params.payouts[i] || 0;
    if (s && p > 0) await grantGachaTickets(db, s.member, p);
  }
  if (params.winnerSeat !== null && t.seats[params.winnerSeat] && params.yaku) {
    const wName = t.seats[params.winnerSeat]!.member;
    await recordGachaLog(db, {
      type: 'mahjong' as any,
      member: wName,
      message: `🀄 [4인 멀티 마작] ${wName} ${params.winType} (${params.yaku.tier}, ${params.yaku.han}판)! +${params.payouts[params.winnerSeat]}장`,
      createdAt: Date.now(),
    });
  }
}

async function finishDrawMulti(db: any, t: MultiTable) {
  const tenpaiSeats: number[] = [];
  for (let i = 0; i < 4; i++) {
    const s = t.seats[i];
    if (s && getTenpaiWaits(s.hand, s.melds).length > 0) tenpaiSeats.push(i);
  }
  const payouts = [0, 0, 0, 0];
  if (tenpaiSeats.length === 0 || tenpaiSeats.length === 4) {
    for (let i = 0; i < 4; i++) payouts[i] = 1;
  } else if (tenpaiSeats.length === 1) {
    payouts[tenpaiSeats[0]] = 4;
  } else if (tenpaiSeats.length === 2) {
    for (const i of tenpaiSeats) payouts[i] = 2;
  } else {
    // 3명 텐파이: 각 1장 반환 + 선착 1명 추가 1장
    for (const i of tenpaiSeats) payouts[i] = 1;
    payouts[tenpaiSeats[0]] += 1;
  }
  await finishMulti(db, t, {
    winnerSeat: null,
    loserSeat: null,
    winType: tenpaiSeats.length ? `유국 (텐파이 ${tenpaiSeats.map((i) => t.seats[i]?.member).join(', ')})` : '유국 (전원 노텐 · 1장씩 반환)',
    yaku: null,
    payouts,
  });
}

async function drawForSeat(db: any, t: MultiTable, seatIdx: number) {
  if (t.wall.length === 0) {
    await finishDrawMulti(db, t);
    return;
  }
  const s = t.seats[seatIdx]!;
  const tile = t.wall.pop()!;
  s.hand = sortTiles([...s.hand, tile]);
  t.currentSeat = seatIdx;
  t.drawn = tile;
  t.pendingDiscard = null;
  t.claims = [];
  t.turnSeq++;
  t.phase = 'playing';
  t.deadline = Date.now() + TURN_MS;
}

function startMultiRound(t: MultiTable) {
  const deck = makeDeck();
  t.deadWall = deck.splice(0, 14);
  t.wall = deck;
  t.doraCount = 1;
  for (let i = 0; i < 4; i++) {
    const s = t.seats[i]!;
    s.hand = sortTiles(t.wall.splice(0, 13));
    s.melds = [];
    s.discards = [];
    s.riichi = false;
    s.riichiTurn = -1;
    s.riichiDiscardIdx = -1;
    s.score = 25000;
  }
  t.winnerSeat = null;
  t.loserSeat = null;
  t.winType = '';
  t.yaku = null;
  t.payouts = [0, 0, 0, 0];
  t.turnSeq = 1;
  t.currentSeat = 0;
  const first = t.wall.pop()!;
  t.seats[0]!.hand = sortTiles([...t.seats[0]!.hand, first]);
  t.drawn = first;
  t.pendingDiscard = null;
  t.claims = [];
  t.phase = 'playing';
  t.deadline = Date.now() + TURN_MS;
}

async function resolveClaimsOrAdvance(db: any, t: MultiTable) {
  if (t.phase !== 'claiming' || !t.pendingDiscard) return;
  const now = Date.now();
  const allDecided = t.claims.every((c) => c.decided !== undefined);
  if (!allDecided && now < t.deadline) return;

  // 우선순위: 론 > 펑 > 치
  const ronClaim = t.claims.find((c) => c.decided === 'ron');
  if (ronClaim) {
    const s = t.seats[ronClaim.seat]!;
    const { tile, fromSeat } = t.pendingDiscard;
    const yaku = evaluateYaku({
      hand: [...s.hand, tile],
      melds: s.melds,
      winTile: tile,
      isTsumo: false,
      isRiichi: s.riichi,
      isIppatsu: s.riichi && t.turnSeq - s.riichiTurn <= 4,
      seatWindIdx: s.seat,
      doraIndicators: doraIndicators(t),
      uraIndicators: uraIndicators(t),
    })!;
    s.hand = sortTiles([...s.hand, tile]);
    s.score += yaku.points;
    t.seats[fromSeat]!.score -= yaku.points;
    const payouts = [0, 0, 0, 0];
    payouts[ronClaim.seat] = 4;
    t.pendingDiscard = null;
    t.claims = [];
    await finishMulti(db, t, { winnerSeat: ronClaim.seat, loserSeat: fromSeat, winType: `${s.member} 론`, yaku, payouts });
    return;
  }

  const ponClaim = t.claims.find((c) => c.decided === 'pon');
  if (ponClaim) {
    const s = t.seats[ponClaim.seat]!;
    const { tile, fromSeat } = t.pendingDiscard;
    let rem = 0;
    s.hand = s.hand.filter((x) => {
      if (x === tile && rem < 2) {
        rem++;
        return false;
      }
      return true;
    });
    t.seats[fromSeat]!.discards.pop();
    s.melds.push({ type: 'pon', tiles: [tile, tile, tile], fromSeat });
    t.currentSeat = ponClaim.seat;
    t.drawn = null;
    t.pendingDiscard = null;
    t.claims = [];
    t.phase = 'playing';
    t.deadline = Date.now() + TURN_MS;
    return;
  }

  const chiClaim = t.claims.find((c) => c.decided === 'chi' && c.chiPair?.length === 2);
  if (chiClaim && chiClaim.chiPair) {
    const s = t.seats[chiClaim.seat]!;
    const { tile, fromSeat } = t.pendingDiscard;
    for (const m of chiClaim.chiPair) {
      const idx = s.hand.indexOf(m);
      if (idx >= 0) s.hand.splice(idx, 1);
    }
    t.seats[fromSeat]!.discards.pop();
    s.melds.push({ type: 'chi', tiles: sortTiles([tile, ...chiClaim.chiPair]), fromSeat });
    t.currentSeat = chiClaim.seat;
    t.drawn = null;
    t.pendingDiscard = null;
    t.claims = [];
    t.phase = 'playing';
    t.deadline = Date.now() + TURN_MS;
    return;
  }

  // 전원 패스 또는 타임아웃 → 다음 좌석 드로우
  const nextSeat = (t.pendingDiscard.fromSeat + 1) % 4;
  t.pendingDiscard = null;
  t.claims = [];
  await drawForSeat(db, t, nextSeat);
}

async function performDiscard(db: any, t: MultiTable, seatIdx: number, tile: string, isRiichiDecl: boolean) {
  const s = t.seats[seatIdx]!;
  if (isRiichiDecl) {
    s.riichi = true;
    s.riichiTurn = t.turnSeq;
    s.score -= 1000;
    s.riichiDiscardIdx = s.discards.length;
  }
  const idx = s.hand.indexOf(tile);
  if (idx >= 0) s.hand.splice(idx, 1);
  s.hand = sortTiles(s.hand);
  s.discards.push(tile);
  t.drawn = null;

  // 다른 3명 울기/론 가능 여부 체크
  const doraInd = doraIndicators(t);
  const claims: ClaimOption[] = [];
  for (let off = 1; off <= 3; off++) {
    const otherIdx = (seatIdx + off) % 4;
    const os = t.seats[otherIdx]!;
    const waits = getTenpaiWaits(os.hand, os.melds);
    const furiten = isFuriten(os.discards, waits);
    const canRon =
      !furiten &&
      !!evaluateYaku({
        hand: [...os.hand, tile],
        melds: os.melds,
        winTile: tile,
        isTsumo: false,
        isRiichi: os.riichi,
        isIppatsu: os.riichi && t.turnSeq - os.riichiTurn <= 4,
        seatWindIdx: os.seat,
        doraIndicators: doraInd,
        uraIndicators: uraIndicators(t),
      });
    const pPon = !os.riichi && canPon(os.hand, tile);
    const pChi = !os.riichi && off === 1 ? getChiOptions(os.hand, tile) : [];
    if (canRon || pPon || pChi.length > 0) {
      claims.push({ seat: otherIdx, canRon, canPon: pPon, chiOptions: pChi });
    }
  }
  if (claims.length > 0) {
    t.pendingDiscard = { tile, fromSeat: seatIdx };
    t.claims = claims;
    t.phase = 'claiming';
    t.deadline = Date.now() + CLAIM_MS;
  } else {
    await drawForSeat(db, t, (seatIdx + 1) % 4);
  }
}

async function tickTable(db: any, t: MultiTable) {
  const now = Date.now();
  if (t.phase === 'done' && now - t.doneAt >= RESET_AFTER_MS) {
    t.phase = 'waiting';
    t.seats = [null, null, null, null];
    t.wall = [];
    t.deadWall = [];
    t.claims = [];
    t.pendingDiscard = null;
    t.winnerSeat = null;
    t.yaku = null;
    return;
  }
  if (t.phase === 'playing' && now >= t.deadline) {
    const s = t.seats[t.currentSeat];
    if (s && s.hand.length > 0) {
      const tile = t.drawn && s.hand.includes(t.drawn) ? t.drawn : s.hand[s.hand.length - 1];
      await performDiscard(db, t, t.currentSeat, tile, false);
    }
  } else if (t.phase === 'claiming' && now >= t.deadline) {
    for (const c of t.claims) if (!c.decided) c.decided = 'pass';
    await resolveClaimsOrAdvance(db, t);
  }
}

function viewTable(t: MultiTable, viewerMember: string) {
  const mySeat = t.seats.findIndex((s) => s?.member === viewerMember);
  const myClaim = mySeat >= 0 && t.phase === 'claiming' ? t.claims.find((c) => c.seat === mySeat && !c.decided) || null : null;
  const ms = mySeat >= 0 ? t.seats[mySeat] : null;
  const doraInd = doraIndicators(t);
  const uraInd = t.phase === 'done' && t.winnerSeat !== null && t.seats[t.winnerSeat]?.riichi ? uraIndicators(t) : [];

  const isMyTurn = t.phase === 'playing' && mySeat >= 0 && t.currentSeat === mySeat && !!ms;
  const waits = ms && ms.hand.length === (4 - ms.melds.length) * 3 + 1 ? getTenpaiWaits(ms.hand, ms.melds) : [];
  const furiten = ms ? isFuriten(ms.discards, waits) : false;

  const canTsumo =
    isMyTurn &&
    !!ms &&
    !!t.drawn &&
    !!evaluateYaku({
      hand: ms.hand,
      melds: ms.melds,
      winTile: t.drawn,
      isTsumo: true,
      isRiichi: ms.riichi,
      isIppatsu: ms.riichi && t.turnSeq - ms.riichiTurn <= 4,
      seatWindIdx: ms.seat,
      doraIndicators: doraInd,
      uraIndicators: uraIndicators(t),
    });

  const riichiCandidates =
    isMyTurn && !!ms && !ms.riichi && ms.score >= 1000 && t.wall.length >= 4
      ? getRiichiDiscardCandidates(ms.hand, ms.melds)
      : [];
  const ankanOptions = isMyTurn && !!ms && !ms.riichi && t.doraCount < 5 && t.wall.length >= 2 ? getAnkanOptions(ms.hand) : [];

  return {
    phase: t.phase,
    mySeat,
    wallLeft: t.wall.length,
    doraIndicators: doraInd,
    uraIndicators: uraInd,
    currentSeat: t.currentSeat,
    drawn: isMyTurn ? t.drawn : null,
    pendingDiscard: t.pendingDiscard,
    deadline: t.deadline,
    serverNow: Date.now(),
    seats: t.seats.map((s, idx) =>
      s
        ? {
            seat: s.seat,
            wind: WIND_LABELS[idx],
            name: s.member,
            handCount: s.hand.length,
            hand: idx === mySeat || t.phase === 'done' ? s.hand : undefined,
            melds: s.melds,
            discards: s.discards,
            riichi: s.riichi,
            riichiDiscardIdx: s.riichiDiscardIdx,
            score: s.score,
          }
        : { seat: idx, wind: WIND_LABELS[idx], name: null }
    ),
    canTsumo,
    riichiCandidates,
    ankanOptions,
    myClaim,
    waits,
    furiten,
    winnerSeat: t.winnerSeat,
    loserSeat: t.loserSeat,
    winType: t.winType,
    yaku: t.yaku,
    payouts: t.payouts,
  };
}

export async function GET(request: NextRequest) {
  const member = new URL(request.url).searchParams.get('member') || '';
  const db = await getDatabase();
  return locked(async () => {
    const t = tableBox().state;
    if (db) await tickTable(db, t);
    const s = t.seats.find((x) => x?.member === member);
    if (s) s.lastSeen = Date.now();
    return jsonNoStore({ success: true, table: viewTable(t, member) });
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const { member } = auth;
  const action = String(body?.action || '');

  return locked(async () => {
    const t = tableBox().state;
    await tickTable(db, t);

    if (action === 'sit') {
      if (t.phase !== 'waiting') return jsonNoStore({ success: false, message: '현재 판이 진행 중입니다. 끝나면 앉을 수 있어요.' }, 409);
      if (t.seats.some((s) => s?.member === member)) return jsonNoStore({ success: true, table: viewTable(t, member) });
      const wantSeat = Number(body?.seat);
      const seatIdx = Number.isInteger(wantSeat) && wantSeat >= 0 && wantSeat < 4 && !t.seats[wantSeat] ? wantSeat : t.seats.findIndex((s) => !s);
      if (seatIdx < 0) return jsonNoStore({ success: false, message: '자리가 모두 찼습니다.' }, 409);
      if ((await spendTickets(db, member, 1)) === null) {
        return jsonNoStore({ success: false, message: '가챠권이 부족합니다.' }, 400);
      }
      t.seats[seatIdx] = {
        seat: seatIdx,
        member,
        hand: [],
        melds: [],
        discards: [],
        riichi: false,
        riichiTurn: -1,
        riichiDiscardIdx: -1,
        score: 25000,
        lastSeen: Date.now(),
      };
      if (t.seats.every(Boolean)) {
        startMultiRound(t);
      }
      return jsonNoStore({ success: true, table: viewTable(t, member) });
    }

    if (action === 'leave') {
      if (t.phase !== 'waiting') return jsonNoStore({ success: false, message: '게임 시작 후에는 나갈 수 없습니다.' }, 400);
      const idx = t.seats.findIndex((s) => s?.member === member);
      if (idx >= 0) {
        t.seats[idx] = null;
        await grantGachaTickets(db, member, 1);
      }
      return jsonNoStore({ success: true, table: viewTable(t, member) });
    }

    const mySeat = t.seats.findIndex((s) => s?.member === member);
    if (mySeat < 0) return jsonNoStore({ success: false, message: '테이블에 착석하지 않았습니다.' }, 403);
    const ms = t.seats[mySeat]!;

    if (t.phase === 'playing') {
      if (t.currentSeat !== mySeat) return jsonNoStore({ success: false, message: '내 차례가 아닙니다.' }, 400);
      if (action === 'tsumo') {
        if (!t.drawn) return jsonNoStore({ success: false, message: '쯔모할 수 없습니다.' }, 400);
        const yaku = evaluateYaku({
          hand: ms.hand,
          melds: ms.melds,
          winTile: t.drawn,
          isTsumo: true,
          isRiichi: ms.riichi,
          isIppatsu: ms.riichi && t.turnSeq - ms.riichiTurn <= 4,
          seatWindIdx: ms.seat,
          doraIndicators: doraIndicators(t),
          uraIndicators: uraIndicators(t),
        });
        if (!yaku) return jsonNoStore({ success: false, message: '역(Yaku)이 없어 화료할 수 없습니다.' }, 400);
        ms.score += yaku.points;
        const payouts = [0, 0, 0, 0];
        payouts[mySeat] = 4;
        await finishMulti(db, t, { winnerSeat: mySeat, loserSeat: null, winType: `${member} 쯔모`, yaku, payouts });
      } else if (action === 'ankan') {
        const tile = String(body?.tile || '');
        if (ms.riichi || !getAnkanOptions(ms.hand).includes(tile) || t.doraCount >= 5 || t.wall.length < 2) {
          return jsonNoStore({ success: false, message: '안깡을 할 수 없습니다.' }, 400);
        }
        ms.hand = ms.hand.filter((x) => x !== tile);
        ms.melds.push({ type: 'ankan', tiles: [tile, tile, tile, tile] });
        t.doraCount++;
        const extra = t.wall.shift()!;
        ms.hand = sortTiles([...ms.hand, extra]);
        t.drawn = extra;
        t.deadline = Date.now() + TURN_MS;
      } else if (action === 'discard' || action === 'riichi') {
        const tile = String(body?.tile || '');
        if (!ms.hand.includes(tile)) return jsonNoStore({ success: false, message: '손패에 없는 패입니다.' }, 400);
        if (ms.riichi && t.drawn && tile !== t.drawn) {
          return jsonNoStore({ success: false, message: '리치 후에는 쯔모한 패만 버릴 수 있습니다.' }, 400);
        }
        if (action === 'riichi') {
          const cands = getRiichiDiscardCandidates(ms.hand, ms.melds);
          if (ms.riichi || ms.score < 1000 || !cands.includes(tile)) {
            return jsonNoStore({ success: false, message: '리치를 선언할 수 없습니다.' }, 400);
          }
        }
        await performDiscard(db, t, mySeat, tile, action === 'riichi');
      } else {
        return jsonNoStore({ success: false, message: '잘못된 동작입니다.' }, 400);
      }
      return jsonNoStore({ success: true, table: viewTable(t, member) });
    }

    if (t.phase === 'claiming') {
      const claim = t.claims.find((c) => c.seat === mySeat && !c.decided);
      if (!claim) return jsonNoStore({ success: false, message: '응답 대상이 아닙니다.' }, 400);
      if (action === 'ron' && claim.canRon) claim.decided = 'ron';
      else if (action === 'pon' && claim.canPon) claim.decided = 'pon';
      else if (action === 'chi') {
        const pair = Array.isArray(body?.pair) ? body.pair.map(String) : [];
        if (!claim.chiOptions.some((o) => o[0] === pair[0] && o[1] === pair[1])) {
          return jsonNoStore({ success: false, message: '치 패 조합이 맞지 않습니다.' }, 400);
        }
        claim.decided = 'chi';
        claim.chiPair = pair;
      } else if (action === 'pass') claim.decided = 'pass';
      else return jsonNoStore({ success: false, message: '선택할 수 없는 동작입니다.' }, 400);

      await resolveClaimsOrAdvance(db, t);
      return jsonNoStore({ success: true, table: viewTable(t, member) });
    }

    return jsonNoStore({ success: false, message: '지금은 동작할 수 없습니다.' }, 400);
  });
}
