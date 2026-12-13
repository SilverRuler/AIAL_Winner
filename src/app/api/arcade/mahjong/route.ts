import { NextRequest } from 'next/server';
import { randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate, spendTickets } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';
import {
  ALL_TILES,
  WIND_LABELS,
  aiPickDiscard,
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
 * 🀄 정식 리치마작 1 vs 3 AI (4인 테이블 단판)
 *  - 입장료: 가챠권 1장 (하루 15판)
 *  - 좌석 0~3 (동·남·서·북), 플레이어는 랜덤 자풍(0~3), 나머지 3명은 AI
 *  - 정식 역(1역 이상 필수) · 리치(일발·우라도라) · 도라 · 안깡 · 펑 · 치(상가만) · 후리텐 적용
 *  - 플레이어 화료 보상: 1~4판 2장 · 만관(5판) 3장 · 하네만(6~7판) 4장 · 배만↑(8판↑) 5장
 */
export const dynamic = 'force-dynamic';
const DAILY = 15;

function makeDeck(): string[] {
  const d: string[] = [];
  for (const t of ALL_TILES) for (let i = 0; i < 4; i++) d.push(t);
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

type SeatState = {
  seat: number;
  name: string;
  isAi: boolean;
  hand: string[];
  melds: Meld[];
  discards: string[];
  riichi: boolean;
  riichiTurn: number; // 리치 선언 직후 일발 판정용
  riichiDiscardIdx: number;
  score: number;
};

type RiichiGame = {
  id: string;
  member: string;
  start: number;
  playerSeat: number;
  wall: string[];
  deadWall: string[]; // 왕패 14장
  doraCount: number; // 공개된 도라 표시패 수 (1~5)
  seats: SeatState[];
  currentSeat: number;
  drawn: string | null;
  pendingDiscard: { tile: string; fromSeat: number } | null;
  turn: 'player_discard' | 'player_claim' | 'done';
  turnSeq: number;
  done: boolean;
  winnerSeat: number | null;
  loserSeat: number | null; // 론 당한 사람 (쯔모면 null)
  winType: string;
  yaku: YakuResult | null;
  payout: number;
};

const G = globalThis as unknown as { __aialRiichi?: Map<string, RiichiGame> };
const games = () => (G.__aialRiichi ??= new Map());

function doraIndicators(g: RiichiGame): string[] {
  // 왕패 0..4번을 도라 표시패, 5..9번을 우라도라 표시패로 사용
  return g.deadWall.slice(0, g.doraCount);
}
function uraIndicators(g: RiichiGame): string[] {
  return g.deadWall.slice(5, 5 + g.doraCount);
}

function payoutFor(yaku: YakuResult): number {
  if (yaku.han >= 8) return 5;
  if (yaku.han >= 6) return 4;
  if (yaku.han >= 5) return 3;
  return 2;
}

function view(g: RiichiGame) {
  const ps = g.seats[g.playerSeat];
  const doraInd = doraIndicators(g);
  const uraInd = g.done && g.winnerSeat !== null && g.seats[g.winnerSeat].riichi ? uraIndicators(g) : [];

  const isPlayerDiscard = !g.done && g.turn === 'player_discard';
  const isPlayerClaim = !g.done && g.turn === 'player_claim' && !!g.pendingDiscard;

  // 대기패 & 후리텐 계산
  const needTenpaiLen = (4 - ps.melds.length) * 3 + 1;
  const waits = ps.hand.length === needTenpaiLen ? getTenpaiWaits(ps.hand, ps.melds) : [];
  const furiten = isFuriten(ps.discards, waits);

  // 플레이어 쯔모 가능 여부 (1역 이상)
  const canTsumo =
    isPlayerDiscard &&
    !!g.drawn &&
    !!evaluateYaku({
      hand: ps.hand,
      melds: ps.melds,
      winTile: g.drawn,
      isTsumo: true,
      isRiichi: ps.riichi,
      isIppatsu: ps.riichi && g.turnSeq - ps.riichiTurn <= 4,
      seatWindIdx: ps.seat,
      doraIndicators: doraInd,
      uraIndicators: uraIndicators(g),
    });

  // 리치 선언 가능 패 후보
  const riichiCandidates = isPlayerDiscard && !ps.riichi && ps.score >= 1000 && g.wall.length >= 4
    ? getRiichiDiscardCandidates(ps.hand, ps.melds)
    : [];

  // 안깡 가능 패
  const ankanOptions = isPlayerDiscard && !ps.riichi && g.doraCount < 5 && g.wall.length >= 2 ? getAnkanOptions(ps.hand) : [];

  // 론 / 펑 / 치
  let canRon = false;
  let canPonFlag = false;
  let chiOpts: string[][] = [];
  if (isPlayerClaim && g.pendingDiscard) {
    const { tile, fromSeat } = g.pendingDiscard;
    const pWaits = getTenpaiWaits(ps.hand, ps.melds);
    const pFuriten = isFuriten(ps.discards, pWaits);
    if (!pFuriten) {
      canRon = !!evaluateYaku({
        hand: [...ps.hand, tile],
        melds: ps.melds,
        winTile: tile,
        isTsumo: false,
        isRiichi: ps.riichi,
        isIppatsu: ps.riichi && g.turnSeq - ps.riichiTurn <= 4,
        seatWindIdx: ps.seat,
        doraIndicators: doraInd,
        uraIndicators: uraIndicators(g),
      });
    }
    if (!ps.riichi) {
      canPonFlag = canPon(ps.hand, tile);
      // 치는 직전 좌석(상가)이 버린 패만 가능
      if ((fromSeat + 1) % 4 === g.playerSeat) {
        chiOpts = getChiOptions(ps.hand, tile);
      }
    }
  }

  return {
    id: g.id,
    mode: 'ai4',
    playerSeat: g.playerSeat,
    wallLeft: g.wall.length,
    doraIndicators: doraInd,
    uraIndicators: uraInd,
    seats: g.seats.map((s) => ({
      seat: s.seat,
      wind: WIND_LABELS[s.seat],
      name: s.name,
      isAi: s.isAi,
      handCount: s.hand.length,
      hand: s.seat === g.playerSeat || g.done ? s.hand : undefined,
      melds: s.melds,
      discards: s.discards,
      riichi: s.riichi,
      riichiDiscardIdx: s.riichiDiscardIdx,
      score: s.score,
    })),
    currentSeat: g.currentSeat,
    drawn: g.drawn,
    pendingDiscard: g.pendingDiscard,
    turn: g.turn,
    canTsumo,
    riichiCandidates,
    ankanOptions,
    canRon,
    canPon: canPonFlag,
    chiOptions: chiOpts,
    waits,
    furiten,
    done: g.done,
    winnerSeat: g.winnerSeat,
    loserSeat: g.loserSeat,
    winType: g.winType,
    yaku: g.yaku,
    payout: g.payout,
  };
}

async function finishGame(
  db: any,
  g: RiichiGame,
  params: { winnerSeat: number | null; loserSeat: number | null; winType: string; yaku: YakuResult | null; payout: number }
) {
  g.done = true;
  g.turn = 'done';
  g.winnerSeat = params.winnerSeat;
  g.loserSeat = params.loserSeat;
  g.winType = params.winType;
  g.yaku = params.yaku;
  g.payout = params.payout;
  if (params.payout > 0) await grantGachaTickets(db, g.member, params.payout);
  if (params.winnerSeat === g.playerSeat && params.yaku) {
    await recordGachaLog(db, {
      type: 'mahjong' as any,
      member: g.member,
      message: `🀄 [리치마작 4인] ${g.member} ${params.winType} (${params.yaku.tier}, ${params.yaku.han}판)! +${params.payout}장`,
      createdAt: Date.now(),
    });
  }
}

function drawFromWall(g: RiichiGame, seatIdx: number): boolean {
  if (g.wall.length === 0) return false;
  const t = g.wall.pop()!;
  const s = g.seats[seatIdx];
  s.hand = sortTiles([...s.hand, t]);
  g.currentSeat = seatIdx;
  g.turnSeq++;
  if (seatIdx === g.playerSeat) {
    g.drawn = t;
    g.turn = 'player_discard';
    g.pendingDiscard = null;
  }
  return true;
}

async function handleExhaustiveDraw(db: any, g: RiichiGame) {
  const ps = g.seats[g.playerSeat];
  const waits = getTenpaiWaits(ps.hand, ps.melds);
  const payout = waits.length > 0 ? 1 : 0;
  await finishGame(db, g, {
    winnerSeat: null,
    loserSeat: null,
    winType: waits.length > 0 ? '유국 (텐파이 · 1장 반환)' : '유국 (노텐)',
    yaku: null,
    payout,
  });
}

async function advanceAiTurns(db: any, g: RiichiGame, startSeat: number) {
  let seat = startSeat;
  for (let step = 0; step < 12; step++) {
    if (g.done) return;
    if (seat === g.playerSeat) {
      if (!drawFromWall(g, g.playerSeat)) {
        await handleExhaustiveDraw(db, g);
      }
      return;
    }

    // AI 턴
    if (g.wall.length === 0) {
      await handleExhaustiveDraw(db, g);
      return;
    }
    const ai = g.seats[seat];
    const drawn = g.wall.pop()!;
    ai.hand = sortTiles([...ai.hand, drawn]);
    g.currentSeat = seat;
    g.turnSeq++;

    const doraInd = doraIndicators(g);
    const yakuWin = evaluateYaku({
      hand: ai.hand,
      melds: ai.melds,
      winTile: drawn,
      isTsumo: true,
      isRiichi: ai.riichi,
      isIppatsu: ai.riichi && g.turnSeq - ai.riichiTurn <= 4,
      seatWindIdx: ai.seat,
      doraIndicators: doraInd,
      uraIndicators: uraIndicators(g),
    });
    if (yakuWin) {
      ai.score += yakuWin.points;
      await finishGame(db, g, {
        winnerSeat: seat,
        loserSeat: null,
        winType: `${ai.name} 쯔모`,
        yaku: yakuWin,
        payout: 0,
      });
      return;
    }

    // 리치 체크
    if (!ai.riichi && ai.score >= 1000 && g.wall.length >= 4) {
      const rc = getRiichiDiscardCandidates(ai.hand, ai.melds);
      if (rc.length > 0) {
        ai.riichi = true;
        ai.riichiTurn = g.turnSeq;
        ai.score -= 1000;
        ai.riichiDiscardIdx = ai.discards.length;
      }
    }

    const disc = aiPickDiscard(ai.hand, ai.melds, ai.riichi, drawn);
    const idx = ai.hand.indexOf(disc);
    if (idx >= 0) ai.hand.splice(idx, 1);
    ai.hand = sortTiles(ai.hand);
    ai.discards.push(disc);

    // 다른 AI 론 체크 (플레이어 제외)
    for (let offset = 1; offset <= 3; offset++) {
      const otherIdx = (seat + offset) % 4;
      if (otherIdx === g.playerSeat) continue;
      const other = g.seats[otherIdx];
      const oWaits = getTenpaiWaits(other.hand, other.melds);
      if (isFuriten(other.discards, oWaits)) continue;
      const oy = evaluateYaku({
        hand: [...other.hand, disc],
        melds: other.melds,
        winTile: disc,
        isTsumo: false,
        isRiichi: other.riichi,
        isIppatsu: other.riichi && g.turnSeq - other.riichiTurn <= 4,
        seatWindIdx: other.seat,
        doraIndicators: doraInd,
        uraIndicators: uraIndicators(g),
      });
      if (oy) {
        other.hand = sortTiles([...other.hand, disc]);
        other.score += oy.points;
        ai.score -= oy.points;
        await finishGame(db, g, {
          winnerSeat: otherIdx,
          loserSeat: seat,
          winType: `${other.name} 론`,
          yaku: oy,
          payout: 0,
        });
        return;
      }
    }

    // 플레이어 론/펑/치 가능 체크
    const ps = g.seats[g.playerSeat];
    const pWaits = getTenpaiWaits(ps.hand, ps.melds);
    const pFuriten = isFuriten(ps.discards, pWaits);
    const pRon =
      !pFuriten &&
      !!evaluateYaku({
        hand: [...ps.hand, disc],
        melds: ps.melds,
        winTile: disc,
        isTsumo: false,
        isRiichi: ps.riichi,
        isIppatsu: ps.riichi && g.turnSeq - ps.riichiTurn <= 4,
        seatWindIdx: ps.seat,
        doraIndicators: doraInd,
        uraIndicators: uraIndicators(g),
      });
    const pPon = !ps.riichi && canPon(ps.hand, disc);
    const pChi = !ps.riichi && (seat + 1) % 4 === g.playerSeat && getChiOptions(ps.hand, disc).length > 0;

    if (pRon || pPon || pChi) {
      g.pendingDiscard = { tile: disc, fromSeat: seat };
      g.drawn = null;
      g.turn = 'player_claim';
      return;
    }

    seat = (seat + 1) % 4;
  }
}

export async function GET(request: NextRequest) {
  const sp = new URL(request.url).searchParams;
  const member = sp.get('member') || '';
  const db = await getDatabase();
  const date = kstDate();
  const quota =
    db && isMemberName(member)
      ? ((await db.collection('gacha_daily_limits').findOne({ _id: `${member}__mahjong_plays__${date}` as any })) as any)
      : null;
  const g = games().get(member);
  return jsonNoStore({
    success: true,
    dailyLimit: DAILY,
    usedToday: Math.max(0, Number(quota?.count) || 0),
    game: g && !g.done ? view(g) : null,
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const { member } = auth;
  const now = Date.now();
  const action = String(body?.action || '');

  if (action === 'start') {
    const cur = games().get(member);
    if (cur && !cur.done) {
      return jsonNoStore({ success: true, game: view(cur), resumed: true });
    }
    const q = await tryConsumeDailyQuota(db, member, 'mahjong_plays', 1, DAILY, now);
    if (!q.allowed) {
      return jsonNoStore({ success: false, message: `오늘 마작 ${DAILY}판을 모두 했어요.` }, 429);
    }
    if ((await spendTickets(db, member, 1)) === null) {
      await releaseDailyQuota(db, member, 'mahjong_plays', 1, now);
      return jsonNoStore({ success: false, message: '가챠권이 부족합니다.' }, 400);
    }

    const deck = makeDeck();
    const deadWall = deck.splice(0, 14);
    const playerSeat = randomInt(4);
    const seats: SeatState[] = [0, 1, 2, 3].map((seat) => ({
      seat,
      name: seat === playerSeat ? member : `AI ${WIND_LABELS[seat].slice(0, 1)}`,
      isAi: seat !== playerSeat,
      hand: sortTiles(deck.splice(0, 13)),
      melds: [],
      discards: [],
      riichi: false,
      riichiTurn: -1,
      riichiDiscardIdx: -1,
      score: 25000,
    }));

    const g: RiichiGame = {
      id: `rmj_${now}_${randomInt(1000, 9999)}`,
      member,
      start: now,
      playerSeat,
      wall: deck,
      deadWall,
      doraCount: 1,
      seats,
      currentSeat: 0,
      drawn: null,
      pendingDiscard: null,
      turn: 'player_discard',
      turnSeq: 0,
      done: false,
      winnerSeat: null,
      loserSeat: null,
      winType: '',
      yaku: null,
      payout: 0,
    };
    games().set(member, g);
    // 동가(0번)부터 시작
    await advanceAiTurns(db, g, 0);
    const balances = await getAllMemberTicketBalances(db);
    return jsonNoStore({ success: true, game: view(g), usedToday: q.usedAfter, ticketBalance: balances[member] ?? 0 });
  }

  const g = games().get(member);
  if (!g || g.id !== body?.id) return jsonNoStore({ success: false, message: '진행 중인 마작 판을 찾을 수 없어요.' }, 404);
  if (g.done) return jsonNoStore({ success: true, game: view(g) });

  const ps = g.seats[g.playerSeat];
  const doraInd = doraIndicators(g);

  if (action === 'tsumo') {
    if (g.turn !== 'player_discard' || !g.drawn) return jsonNoStore({ success: false, message: '쯔모할 수 없습니다.' }, 400);
    const yaku = evaluateYaku({
      hand: ps.hand,
      melds: ps.melds,
      winTile: g.drawn,
      isTsumo: true,
      isRiichi: ps.riichi,
      isIppatsu: ps.riichi && g.turnSeq - ps.riichiTurn <= 4,
      seatWindIdx: ps.seat,
      doraIndicators: doraInd,
      uraIndicators: uraIndicators(g),
    });
    if (!yaku) return jsonNoStore({ success: false, message: '역(Yaku)이 없어 화료할 수 없습니다.' }, 400);
    ps.score += yaku.points;
    await finishGame(db, g, {
      winnerSeat: g.playerSeat,
      loserSeat: null,
      winType: `${member} 쯔모`,
      yaku,
      payout: payoutFor(yaku),
    });
  } else if (action === 'ankan') {
    const tile = String(body?.tile || '');
    const opts = getAnkanOptions(ps.hand);
    if (g.turn !== 'player_discard' || ps.riichi || !opts.includes(tile) || g.doraCount >= 5 || g.wall.length < 2) {
      return jsonNoStore({ success: false, message: '안깡을 할 수 없습니다.' }, 400);
    }
    ps.hand = ps.hand.filter((t: string) => t !== tile);
    ps.melds.push({ type: 'ankan', tiles: [tile, tile, tile, tile] });
    g.doraCount++;
    // 영상패 보충
    const extra = g.wall.shift()!;
    ps.hand = sortTiles([...ps.hand, extra]);
    g.drawn = extra;
  } else if (action === 'discard' || action === 'riichi') {
    if (g.turn !== 'player_discard') return jsonNoStore({ success: false, message: '지금은 버릴 차례가 아닙니다.' }, 400);
    const tile = String(body?.tile || '');
    if (ps.riichi && g.drawn && tile !== g.drawn) {
      return jsonNoStore({ success: false, message: '리치 후에는 쯔모한 패만 버릴 수 있습니다.' }, 400);
    }
    if (action === 'riichi') {
      const cands = getRiichiDiscardCandidates(ps.hand, ps.melds);
      if (ps.riichi || ps.score < 1000 || !cands.includes(tile)) {
        return jsonNoStore({ success: false, message: '해당 패로 리치를 선언할 수 없습니다.' }, 400);
      }
      ps.riichi = true;
      ps.riichiTurn = g.turnSeq;
      ps.score -= 1000;
      ps.riichiDiscardIdx = ps.discards.length;
    }
    const idx = ps.hand.indexOf(tile);
    if (idx < 0) return jsonNoStore({ success: false, message: '손패에 없는 패입니다.' }, 400);
    ps.hand.splice(idx, 1);
    ps.hand = sortTiles(ps.hand);
    ps.discards.push(tile);
    g.drawn = null;

    // AI 론 체크
    let someoneWon = false;
    for (let offset = 1; offset <= 3; offset++) {
      const otherIdx = (g.playerSeat + offset) % 4;
      const other = g.seats[otherIdx];
      const oWaits = getTenpaiWaits(other.hand, other.melds);
      if (isFuriten(other.discards, oWaits)) continue;
      const oy = evaluateYaku({
        hand: [...other.hand, tile],
        melds: other.melds,
        winTile: tile,
        isTsumo: false,
        isRiichi: other.riichi,
        isIppatsu: other.riichi && g.turnSeq - other.riichiTurn <= 4,
        seatWindIdx: other.seat,
        doraIndicators: doraInd,
        uraIndicators: uraIndicators(g),
      });
      if (oy) {
        other.hand = sortTiles([...other.hand, tile]);
        other.score += oy.points;
        ps.score -= oy.points;
        await finishGame(db, g, {
          winnerSeat: otherIdx,
          loserSeat: g.playerSeat,
          winType: `${other.name} 론`,
          yaku: oy,
          payout: 0,
        });
        someoneWon = true;
        break;
      }
    }
    if (!someoneWon) {
      await advanceAiTurns(db, g, (g.playerSeat + 1) % 4);
    }
  } else if (action === 'ron') {
    if (g.turn !== 'player_claim' || !g.pendingDiscard) return jsonNoStore({ success: false, message: '론할 수 없습니다.' }, 400);
    const { tile, fromSeat } = g.pendingDiscard;
    const pWaits = getTenpaiWaits(ps.hand, ps.melds);
    if (isFuriten(ps.discards, pWaits)) return jsonNoStore({ success: false, message: '후리텐 상태에서는 론할 수 없습니다.' }, 400);
    const yaku = evaluateYaku({
      hand: [...ps.hand, tile],
      melds: ps.melds,
      winTile: tile,
      isTsumo: false,
      isRiichi: ps.riichi,
      isIppatsu: ps.riichi && g.turnSeq - ps.riichiTurn <= 4,
      seatWindIdx: ps.seat,
      doraIndicators: doraInd,
      uraIndicators: uraIndicators(g),
    });
    if (!yaku) return jsonNoStore({ success: false, message: '역(Yaku)이 없어 론할 수 없습니다.' }, 400);
    ps.hand = sortTiles([...ps.hand, tile]);
    ps.score += yaku.points;
    g.seats[fromSeat].score -= yaku.points;
    g.pendingDiscard = null;
    await finishGame(db, g, {
      winnerSeat: g.playerSeat,
      loserSeat: fromSeat,
      winType: `${member} 론`,
      yaku,
      payout: payoutFor(yaku),
    });
  } else if (action === 'pon') {
    if (g.turn !== 'player_claim' || !g.pendingDiscard || ps.riichi || !canPon(ps.hand, g.pendingDiscard.tile)) {
      return jsonNoStore({ success: false, message: '펑을 할 수 없습니다.' }, 400);
    }
    const { tile, fromSeat } = g.pendingDiscard;
    let removed = 0;
    ps.hand = ps.hand.filter((t: string) => {
      if (t === tile && removed < 2) {
        removed++;
        return false;
      }
      return true;
    });
    g.seats[fromSeat].discards.pop();
    ps.melds.push({ type: 'pon', tiles: [tile, tile, tile], fromSeat });
    g.pendingDiscard = null;
    g.currentSeat = g.playerSeat;
    g.turn = 'player_discard';
  } else if (action === 'chi') {
    if (g.turn !== 'player_claim' || !g.pendingDiscard || ps.riichi || (g.pendingDiscard.fromSeat + 1) % 4 !== g.playerSeat) {
      return jsonNoStore({ success: false, message: '치를 할 수 없습니다.' }, 400);
    }
    const pair = Array.isArray(body?.pair) ? body.pair.map(String) : [];
    const opts = getChiOptions(ps.hand, g.pendingDiscard.tile);
    const matched = opts.find((o) => o[0] === pair[0] && o[1] === pair[1]);
    if (!matched) return jsonNoStore({ success: false, message: '치 패 조합이 맞지 않습니다.' }, 400);
    for (const m of matched) {
      const idx = ps.hand.indexOf(m);
      if (idx >= 0) ps.hand.splice(idx, 1);
    }
    g.seats[g.pendingDiscard.fromSeat].discards.pop();
    ps.melds.push({ type: 'chi', tiles: sortTiles([g.pendingDiscard.tile, ...matched]), fromSeat: g.pendingDiscard.fromSeat });
    g.pendingDiscard = null;
    g.currentSeat = g.playerSeat;
    g.turn = 'player_discard';
  } else if (action === 'pass') {
    if (g.turn !== 'player_claim' || !g.pendingDiscard) return jsonNoStore({ success: false, message: '패스할 상황이 아닙니다.' }, 400);
    const nextSeat = (g.pendingDiscard.fromSeat + 1) % 4;
    g.pendingDiscard = null;
    await advanceAiTurns(db, g, nextSeat);
  } else {
    return jsonNoStore({ success: false, message: '알 수 없는 동작입니다.' }, 400);
  }

  const balances = await getAllMemberTicketBalances(db);
  return jsonNoStore({ success: true, game: view(g), ticketBalance: balances[member] ?? 0 });
}
