import { NextRequest } from 'next/server';
import { randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate, spendTickets } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';

/**
 * 🀄 미니 마작 1:1 (컴퓨터와 대결)
 *  - 한 판 = 가챠권 1장 베팅 (하루 15판). 이기면 2장, 유국(무승부) 1장 반환.
 *  - 136장 표준 마작패(만·통·삭 1~9 각 4장 + 동남서북백발중 각 4장).
 *  - 4몸통(커쯔/슌쯔) + 1머리 또는 치또이(7쌍) 완성 시 쯔모/론 화료!
 *  - 컴퓨터 버림패에 대해 론(화료) · 펑(커쯔) · 치(슌쯔) 가능.
 */
export const dynamic = 'force-dynamic';
const DAILY = 15;

export type Suit = 'm' | 'p' | 's' | 'z';
// z: 1z=동, 2z=남, 3z=서, 4z=북, 5z=백, 6z=발, 7z=중
const ALL_TILES: string[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}m`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}p`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}s`),
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => `${n}z`),
];

const TILE_ORDER = new Map(ALL_TILES.map((t, i) => [t, i]));
const sortTiles = (ts: string[]) => [...ts].sort((a, b) => (TILE_ORDER.get(a) ?? 99) - (TILE_ORDER.get(b) ?? 99));

function makeDeck(): string[] {
  const d: string[] = [];
  for (const t of ALL_TILES) for (let i = 0; i < 4; i++) d.push(t);
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

function tileCounts(tiles: string[]): number[] {
  const c = new Array(34).fill(0);
  for (const t of tiles) {
    const idx = TILE_ORDER.get(t);
    if (idx !== undefined) c[idx]++;
  }
  return c;
}

function canFormMelds(c: number[], needMelds: number): boolean {
  if (needMelds === 0) return c.every((x) => x === 0);
  const i = c.findIndex((x) => x > 0);
  if (i === -1) return false;
  // 커쯔(3장 동일)
  if (c[i] >= 3) {
    c[i] -= 3;
    if (canFormMelds(c, needMelds - 1)) {
      c[i] += 3;
      return true;
    }
    c[i] += 3;
  }
  // 슌쯔(숫자패 연속 3장: 만 0..8, 통 9..17, 삭 18..26)
  if (i < 27 && i % 9 <= 6 && c[i + 1] > 0 && c[i + 2] > 0) {
    c[i]--;
    c[i + 1]--;
    c[i + 2]--;
    if (canFormMelds(c, needMelds - 1)) {
      c[i]++;
      c[i + 1]++;
      c[i + 2]++;
      return true;
    }
    c[i]++;
    c[i + 1]++;
    c[i + 2]++;
  }
  return false;
}

function isWinningHand(hand: string[], meldCount = 0): boolean {
  const needMelds = 4 - meldCount;
  if (hand.length !== needMelds * 3 + 2) return false;
  const c = tileCounts(hand);
  // 치또이(7쌍, 부로 없을 때만)
  if (meldCount === 0 && c.filter((x) => x === 2).length === 7) return true;
  // 1머리 + needMelds 몸통
  for (let i = 0; i < 34; i++) {
    if (c[i] >= 2) {
      c[i] -= 2;
      if (canFormMelds(c, needMelds)) {
        c[i] += 2;
        return true;
      }
      c[i] += 2;
    }
  }
  return false;
}

function getTenpaiWaits(hand: string[], meldCount = 0): string[] {
  if (hand.length !== (4 - meldCount) * 3 + 1) return [];
  const waits: string[] = [];
  for (const t of ALL_TILES) {
    if (isWinningHand([...hand, t], meldCount)) waits.push(t);
  }
  return waits;
}

/** 컴퓨터 AI 버릴 패 선택: 고립패 우선 */
function aiPickDiscard(hand: string[]): string {
  const c = tileCounts(hand);
  let bestTile = hand[hand.length - 1];
  let bestScore = Infinity;
  for (const t of hand) {
    const idx = TILE_ORDER.get(t)!;
    let score = (c[idx] - 1) * 10;
    if (idx < 27) {
      const n = idx % 9;
      if (n > 0 && c[idx - 1] > 0) score += 6;
      if (n < 8 && c[idx + 1] > 0) score += 6;
      if (n > 1 && c[idx - 2] > 0) score += 2;
      if (n < 7 && c[idx + 2] > 0) score += 2;
      if (n === 0 || n === 8) score -= 1; // 1,9패 약간 우선 버림
    } else {
      score -= 2; // 자패 고립 시 우선 버림
    }
    if (score < bestScore) {
      bestScore = score;
      bestTile = t;
    }
  }
  return bestTile;
}

function canPon(hand: string[], tile: string): boolean {
  return hand.filter((t) => t === tile).length >= 2;
}

function getChiOptions(hand: string[], tile: string): string[][] {
  const idx = TILE_ORDER.get(tile);
  if (idx === undefined || idx >= 27) return [];
  const suit = tile[1];
  const n = Number(tile[0]);
  const opts: string[][] = [];
  const has = (num: number) => hand.includes(`${num}${suit}`);
  if (n >= 3 && has(n - 2) && has(n - 1)) opts.push([`${n - 2}${suit}`, `${n - 1}${suit}`]);
  if (n >= 2 && n <= 8 && has(n - 1) && has(n + 1)) opts.push([`${n - 1}${suit}`, `${n + 1}${suit}`]);
  if (n <= 7 && has(n + 1) && has(n + 2)) opts.push([`${n + 1}${suit}`, `${n + 2}${suit}`]);
  return opts;
}

type Meld = { type: 'pon' | 'chi'; tiles: string[] };
type MahjongGame = {
  id: string;
  member: string;
  start: number;
  wall: string[];
  player: string[];
  playerMelds: Meld[];
  playerDiscards: string[];
  ai: string[];
  aiDiscards: string[];
  drawn: string | null; // 방금 플레이어가 쯔모한 패
  pendingDiscard: string | null; // 방금 AI가 버린 패 (플레이어가 론/펑/치 가능 여부 판단 중)
  turn: 'player_discard' | 'player_claim' | 'done';
  done: boolean;
  result: string;
  payout: number;
  winType?: string;
};

const G = globalThis as unknown as { __aialMahjong?: Map<string, MahjongGame> };
const games = () => (G.__aialMahjong ??= new Map());

function view(g: MahjongGame) {
  const waits = g.done
    ? []
    : g.turn === 'player_claim'
      ? getTenpaiWaits(g.player, g.playerMelds.length)
      : g.player.length === (4 - g.playerMelds.length) * 3 + 2
        ? []
        : getTenpaiWaits(g.player, g.playerMelds.length);
  const canTsumo = !g.done && g.turn === 'player_discard' && isWinningHand(g.player, g.playerMelds.length);
  const canRon = !g.done && g.turn === 'player_claim' && !!g.pendingDiscard && isWinningHand([...g.player, g.pendingDiscard], g.playerMelds.length);
  const canPonFlag = !g.done && g.turn === 'player_claim' && !!g.pendingDiscard && canPon(g.player, g.pendingDiscard);
  const chiOpts = !g.done && g.turn === 'player_claim' && g.pendingDiscard ? getChiOptions(g.player, g.pendingDiscard) : [];
  return {
    id: g.id,
    wallLeft: g.wall.length,
    player: g.player,
    playerMelds: g.playerMelds,
    playerDiscards: g.playerDiscards,
    aiCount: g.ai.length,
    aiHand: g.done ? g.ai : undefined,
    aiDiscards: g.aiDiscards,
    drawn: g.drawn,
    pendingDiscard: g.pendingDiscard,
    turn: g.turn,
    canTsumo,
    canRon,
    canPon: canPonFlag,
    chiOptions: chiOpts,
    waits,
    done: g.done,
    result: g.result,
    payout: g.payout,
    winType: g.winType || '',
  };
}

async function finish(db: any, g: MahjongGame, result: string, payout: number, winType = '') {
  g.done = true;
  g.turn = 'done';
  g.result = result;
  g.payout = payout;
  g.winType = winType;
  if (payout > 0) await grantGachaTickets(db, g.member, payout);
  if (result === 'player') {
    await recordGachaLog(db, {
      type: 'mahjong' as any,
      member: g.member,
      message: `🀄 [마작] ${g.member} 승리 (${winType || '화료'})! +${payout}장`,
      createdAt: Date.now(),
    });
  }
}

function drawForPlayer(g: MahjongGame): boolean {
  if (g.wall.length === 0) return false;
  const t = g.wall.pop()!;
  g.drawn = t;
  g.player = sortTiles([...g.player, t]);
  g.turn = 'player_discard';
  g.pendingDiscard = null;
  return true;
}

async function runAiTurn(db: any, g: MahjongGame) {
  if (g.wall.length === 0) {
    await finish(db, g, 'draw', 1, '유국 (무승부)');
    return;
  }
  const drawn = g.wall.pop()!;
  g.ai.push(drawn);
  if (isWinningHand(g.ai, 0)) {
    g.ai = sortTiles(g.ai);
    await finish(db, g, 'ai', 0, '컴퓨터 쯔모');
    return;
  }
  const disc = aiPickDiscard(g.ai);
  const idx = g.ai.indexOf(disc);
  if (idx >= 0) g.ai.splice(idx, 1);
  g.ai = sortTiles(g.ai);
  g.aiDiscards.push(disc);

  // 플레이어가 론/펑/치 가능한지 확인
  const ron = isWinningHand([...g.player, disc], g.playerMelds.length);
  const pon = canPon(g.player, disc);
  const chi = getChiOptions(g.player, disc).length > 0;
  if (ron || pon || chi) {
    g.pendingDiscard = disc;
    g.drawn = null;
    g.turn = 'player_claim';
    return;
  }
  // 바로 플레이어 쯔모
  if (!drawForPlayer(g)) {
    await finish(db, g, 'draw', 1, '유국 (무승부)');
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
    const wall = makeDeck();
    const player = sortTiles(wall.splice(0, 13));
    const ai = sortTiles(wall.splice(0, 13));
    const first = wall.pop()!;
    const g: MahjongGame = {
      id: `mj_${now}_${randomInt(1000, 9999)}`,
      member,
      start: now,
      wall,
      player: sortTiles([...player, first]),
      playerMelds: [],
      playerDiscards: [],
      ai,
      aiDiscards: [],
      drawn: first,
      pendingDiscard: null,
      turn: 'player_discard',
      done: false,
      result: '',
      payout: 0,
    };
    games().set(member, g);
    const balances = await getAllMemberTicketBalances(db);
    return jsonNoStore({ success: true, game: view(g), usedToday: q.usedAfter, ticketBalance: balances[member] ?? 0 });
  }

  const g = games().get(member);
  if (!g || g.id !== body?.id) return jsonNoStore({ success: false, message: '진행 중인 마작 판을 찾을 수 없어요.' }, 404);
  if (g.done) return jsonNoStore({ success: true, game: view(g) });

  if (action === 'tsumo') {
    if (g.turn !== 'player_discard' || !isWinningHand(g.player, g.playerMelds.length)) {
      return jsonNoStore({ success: false, message: '화료(쯔모) 조건이 되지 않습니다.' }, 400);
    }
    await finish(db, g, 'player', 2, '쯔모 화료');
  } else if (action === 'discard') {
    if (g.turn !== 'player_discard') return jsonNoStore({ success: false, message: '지금은 버릴 차례가 아닙니다.' }, 400);
    const tile = String(body?.tile || '');
    const idx = g.player.indexOf(tile);
    if (idx < 0) return jsonNoStore({ success: false, message: '손패에 없는 패입니다.' }, 400);
    g.player.splice(idx, 1);
    g.player = sortTiles(g.player);
    g.drawn = null;
    g.playerDiscards.push(tile);

    // 컴퓨터 론 체크
    if (isWinningHand([...g.ai, tile], 0)) {
      g.ai = sortTiles([...g.ai, tile]);
      await finish(db, g, 'ai', 0, '컴퓨터 론');
    } else {
      await runAiTurn(db, g);
    }
  } else if (action === 'ron') {
    if (g.turn !== 'player_claim' || !g.pendingDiscard || !isWinningHand([...g.player, g.pendingDiscard], g.playerMelds.length)) {
      return jsonNoStore({ success: false, message: '론 화료 조건이 되지 않습니다.' }, 400);
    }
    g.player = sortTiles([...g.player, g.pendingDiscard]);
    g.pendingDiscard = null;
    await finish(db, g, 'player', 2, '론 화료');
  } else if (action === 'pon') {
    if (g.turn !== 'player_claim' || !g.pendingDiscard || !canPon(g.player, g.pendingDiscard)) {
      return jsonNoStore({ success: false, message: '펑을 할 수 없습니다.' }, 400);
    }
    const target = g.pendingDiscard;
    let removed = 0;
    g.player = g.player.filter((t: string) => {
      if (t === target && removed < 2) {
        removed++;
        return false;
      }
      return true;
    });
    g.aiDiscards.pop();
    g.playerMelds.push({ type: 'pon', tiles: [target, target, target] });
    g.pendingDiscard = null;
    g.turn = 'player_discard';
  } else if (action === 'chi') {
    const pair = Array.isArray(body?.pair) ? body.pair.map(String) : [];
    const opts = g.pendingDiscard ? getChiOptions(g.player, g.pendingDiscard) : [];
    const matched = opts.find((o) => o[0] === pair[0] && o[1] === pair[1]);
    if (g.turn !== 'player_claim' || !g.pendingDiscard || !matched) {
      return jsonNoStore({ success: false, message: '치를 할 수 없습니다.' }, 400);
    }
    const target = g.pendingDiscard;
    for (const m of matched) {
      const idx = g.player.indexOf(m);
      if (idx >= 0) g.player.splice(idx, 1);
    }
    g.aiDiscards.pop();
    g.playerMelds.push({ type: 'chi', tiles: sortTiles([target, ...matched]) });
    g.pendingDiscard = null;
    g.turn = 'player_discard';
  } else if (action === 'pass') {
    if (g.turn !== 'player_claim') return jsonNoStore({ success: false, message: '패스할 상황이 아닙니다.' }, 400);
    g.pendingDiscard = null;
    if (!drawForPlayer(g)) {
      await finish(db, g, 'draw', 1, '유국 (무승부)');
    }
  } else {
    return jsonNoStore({ success: false, message: '알 수 없는 동작입니다.' }, 400);
  }

  const balances = await getAllMemberTicketBalances(db);
  return jsonNoStore({ success: true, game: view(g), ticketBalance: balances[member] ?? 0 });
}
