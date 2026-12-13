/**
 * 🀄 정식 리치마작 (4인 테이블) 공용 엔진
 *  - 136장 표준 패 (만/통/삭 1~9 + 자패 동남서북백발중)
 *  - 왕패 14장 + 도라 표시패 + 우라도라
 *  - 정식 역(Yaku) 판정 + 후리텐(振聴) + 리치 + 쯔모/론/펑/치/안깡
 */

export const ALL_TILES: string[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}m`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}p`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}s`),
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => `${n}z`),
];

export const TILE_ORDER = new Map(ALL_TILES.map((t, i) => [t, i]));

export const WIND_LABELS = ['동(東)', '남(南)', '서(西)', '북(北)'];
export const WIND_TILES = ['1z', '2z', '3z', '4z'];

export function sortTiles(ts: string[]): string[] {
  return [...ts].sort((a, b) => (TILE_ORDER.get(a) ?? 99) - (TILE_ORDER.get(b) ?? 99));
}

export function tileCounts(tiles: string[]): number[] {
  const c = new Array(34).fill(0);
  for (const t of tiles) {
    const idx = TILE_ORDER.get(t);
    if (idx !== undefined) c[idx]++;
  }
  return c;
}

export function doraNext(ind: string): string {
  const suit = ind[ind.length - 1];
  const n = Number(ind.slice(0, -1));
  if (suit === 'z') {
    if (n <= 4) return `${(n % 4) + 1}z`;
    return `${((n - 5 + 1) % 3) + 5}z`;
  }
  return `${(n % 9) + 1}${suit}`;
}

export type Meld = { type: 'pon' | 'chi' | 'ankan'; tiles: string[]; fromSeat?: number };

type Decomp = { pair: number; melds: Array<{ type: 'tri' | 'seq'; start: number; concealed: boolean }> };

function findDecomps(
  c: number[],
  needMelds: number,
  curMelds: Array<{ type: 'tri' | 'seq'; start: number; concealed: boolean }>,
  out: Decomp[],
  pair: number
) {
  if (needMelds === 0) {
    if (c.every((x) => x === 0)) out.push({ pair, melds: [...curMelds] });
    return;
  }
  const i = c.findIndex((x) => x > 0);
  if (i === -1) return;
  if (c[i] >= 3) {
    c[i] -= 3;
    curMelds.push({ type: 'tri', start: i, concealed: true });
    findDecomps(c, needMelds - 1, curMelds, out, pair);
    curMelds.pop();
    c[i] += 3;
  }
  if (i < 27 && i % 9 <= 6 && c[i + 1] > 0 && c[i + 2] > 0) {
    c[i]--;
    c[i + 1]--;
    c[i + 2]--;
    curMelds.push({ type: 'seq', start: i, concealed: true });
    findDecomps(c, needMelds - 1, curMelds, out, pair);
    curMelds.pop();
    c[i]++;
    c[i + 1]++;
    c[i + 2]++;
  }
}

export function isShapeWinning(hand: string[], meldCount = 0): boolean {
  const needMelds = 4 - meldCount;
  if (hand.length !== needMelds * 3 + 2) return false;
  const c = tileCounts(hand);
  // 치또이츠 (7쌍)
  if (meldCount === 0 && c.filter((x) => x === 2).length === 7) return true;
  // 국사무쌍 (13요구)
  if (meldCount === 0) {
    const terms = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
    if (terms.every((i) => c[i] >= 1) && terms.some((i) => c[i] === 2)) return true;
  }
  for (let i = 0; i < 34; i++) {
    if (c[i] >= 2) {
      c[i] -= 2;
      const out: Decomp[] = [];
      findDecomps(c, needMelds, [], out, i);
      c[i] += 2;
      if (out.length > 0) return true;
    }
  }
  return false;
}

export function getTenpaiWaits(hand: string[], melds: Meld[]): string[] {
  const need = (4 - melds.length) * 3 + 1;
  if (hand.length !== need) return [];
  const waits: string[] = [];
  for (const t of ALL_TILES) {
    if (hand.filter((x) => x === t).length >= 4) continue;
    if (isShapeWinning([...hand, t], melds.length)) waits.push(t);
  }
  return waits;
}

export function isFuriten(discards: string[], waits: string[]): boolean {
  if (!waits.length) return false;
  const dset = new Set(discards);
  return waits.some((w) => dset.has(w));
}

export function getRiichiDiscardCandidates(hand: string[], melds: Meld[]): string[] {
  // 멘젠(안깡 제외 부로 없음)일 때만 리치 가능
  if (melds.some((m) => m.type !== 'ankan')) return [];
  if (hand.length !== (4 - melds.length) * 3 + 2) return [];
  const cands = new Set<string>();
  for (let i = 0; i < hand.length; i++) {
    const t = hand[i];
    if (cands.has(t)) continue;
    const rem = [...hand.slice(0, i), ...hand.slice(i + 1)];
    if (getTenpaiWaits(rem, melds).length > 0) cands.add(t);
  }
  return [...cands];
}

export interface YakuResult {
  han: number;
  yakus: Array<{ name: string; han: number }>;
  doraCount: number;
  points: number; // 정식 리치마작 점수 (만관 8000 / 친 12000 등)
  tier: string;
}

const isTerminalOrHonor = (idx: number) => idx >= 27 || idx % 9 === 0 || idx % 9 === 8;

export function evaluateYaku(params: {
  hand: string[]; // 14 - 3*melds 장 (화료패 포함)
  melds: Meld[];
  winTile: string;
  isTsumo: boolean;
  isRiichi: boolean;
  isIppatsu: boolean;
  seatWindIdx: number; // 0=동, 1=남, 2=서, 3=북
  doraIndicators: string[];
  uraIndicators: string[];
}): YakuResult | null {
  const { hand, melds, winTile, isTsumo, isRiichi, isIppatsu, seatWindIdx, doraIndicators, uraIndicators } = params;
  const isMenzen = melds.every((m) => m.type === 'ankan');
  const allTiles = [...hand, ...melds.flatMap((m) => m.tiles)];
  const allCounts = tileCounts(allTiles);

  // 도라 계산
  const doraTargets = doraIndicators.map(doraNext);
  const uraTargets = isRiichi ? uraIndicators.map(doraNext) : [];
  let doraCount = 0;
  for (const t of allTiles) {
    for (const d of doraTargets) if (t === d) doraCount++;
    for (const u of uraTargets) if (t === u) doraCount++;
  }

  // 국사무쌍 체크
  if (melds.length === 0) {
    const terms = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
    const hc = tileCounts(hand);
    if (terms.every((i) => hc[i] >= 1) && terms.some((i) => hc[i] === 2)) {
      const yakus = [{ name: '국사무쌍(역만)', han: 13 }];
      return {
        han: 13,
        yakus,
        doraCount: 0,
        points: seatWindIdx === 0 ? 48000 : 32000,
        tier: '역만',
      };
    }
  }

  // 치또이츠 체크
  const hc = tileCounts(hand);
  const isChiitoi = melds.length === 0 && hc.filter((x) => x === 2).length === 7;

  // 일반 4몸통 + 1머리 분해 수집
  const decomps: Decomp[] = [];
  const needMelds = 4 - melds.length;
  for (let i = 0; i < 34; i++) {
    if (hc[i] >= 2) {
      hc[i] -= 2;
      findDecomps(hc, needMelds, [], decomps, i);
      hc[i] += 2;
    }
  }

  if (!isChiitoi && decomps.length === 0) return null;

  const evalCommon = (yakus: Array<{ name: string; han: number }>) => {
    if (isRiichi) yakus.push({ name: '리치', han: 1 });
    if (isRiichi && isIppatsu) yakus.push({ name: '일발', han: 1 });
    if (isMenzen && isTsumo) yakus.push({ name: '멘젠쯔모', han: 1 });

    // 탕야오 (2~8만통삭만)
    if (allCounts.every((cnt, idx) => cnt === 0 || !isTerminalOrHonor(idx))) {
      yakus.push({ name: '탕야오', han: 1 });
    }

    // 혼노두 (1,9,자패만)
    if (!isChiitoi && allCounts.every((cnt, idx) => cnt === 0 || isTerminalOrHonor(idx))) {
      yakus.push({ name: '혼노두', han: 2 });
    }

    // 혼일색 / 청일색
    const hasMan = allCounts.slice(0, 9).some((x) => x > 0);
    const hasPin = allCounts.slice(9, 18).some((x) => x > 0);
    const hasSou = allCounts.slice(18, 27).some((x) => x > 0);
    const hasHon = allCounts.slice(27, 34).some((x) => x > 0);
    const suitCount = [hasMan, hasPin, hasSou].filter(Boolean).length;
    if (suitCount === 1) {
      if (!hasHon) yakus.push({ name: '청일색', han: isMenzen ? 6 : 5 });
      else yakus.push({ name: '혼일색', han: isMenzen ? 3 : 2 });
    }
  };

  let best: YakuResult | null = null;
  const pickBest = (yakus: Array<{ name: string; han: number }>) => {
    const baseHan = yakus.reduce((a, b) => a + b.han, 0);
    if (baseHan <= 0) return; // 역이 없으면 화료 불가!
    const totalHan = baseHan + doraCount;
    const allY = doraCount > 0 ? [...yakus, { name: `도라 ${doraCount}`, han: doraCount }] : yakus;
    const isDealer = seatWindIdx === 0;
    let pts = 1000;
    let tier = `${totalHan}판`;
    if (totalHan >= 13) {
      pts = isDealer ? 48000 : 32000;
      tier = '헤아림 역만';
    } else if (totalHan >= 11) {
      pts = isDealer ? 36000 : 24000;
      tier = '삼배만';
    } else if (totalHan >= 8) {
      pts = isDealer ? 24000 : 16000;
      tier = '배만';
    } else if (totalHan >= 6) {
      pts = isDealer ? 18000 : 12000;
      tier = '하네만';
    } else if (totalHan === 5) {
      pts = isDealer ? 12000 : 8000;
      tier = '만관';
    } else if (totalHan === 4) {
      pts = isDealer ? 11600 : 7700;
    } else if (totalHan === 3) {
      pts = isDealer ? 5800 : 3900;
    } else if (totalHan === 2) {
      pts = isDealer ? 2900 : 2000;
    } else {
      pts = isDealer ? 1500 : 1000;
    }
    if (!best || totalHan > best.han || (totalHan === best.han && pts > best.points)) {
      best = { han: totalHan, yakus: allY, doraCount, points: pts, tier };
    }
  };

  if (isChiitoi) {
    const yakus: Array<{ name: string; han: number }> = [{ name: '치또이츠', han: 2 }];
    evalCommon(yakus);
    pickBest(yakus);
  }

  for (const dec of decomps) {
    const yakus: Array<{ name: string; han: number }> = [];
    evalCommon(yakus);

    // 부로 몸통 포함 전체 4몸통 구성
    const openMelds = melds.map((m) => {
      const idx0 = TILE_ORDER.get(m.tiles[0])!;
      if (m.type === 'chi') return { type: 'seq' as const, start: idx0, concealed: false };
      return { type: 'tri' as const, start: idx0, concealed: m.type === 'ankan' };
    });
    const winIdx = TILE_ORDER.get(winTile)!;
    const allM = [...dec.melds, ...openMelds];

    // 역패: 백(31), 발(32), 중(33), 장풍 동(27), 자풍(27+seatWindIdx)
    for (const m of allM) {
      if (m.type !== 'tri') continue;
      if (m.start === 31) yakus.push({ name: '역패(백)', han: 1 });
      if (m.start === 32) yakus.push({ name: '역패(발)', han: 1 });
      if (m.start === 33) yakus.push({ name: '역패(중)', han: 1 });
      if (m.start === 27) yakus.push({ name: '장풍패(동)', han: 1 });
      if (m.start === 27 + seatWindIdx) yakus.push({ name: `자풍패(${WIND_LABELS[seatWindIdx].slice(0, 1)})`, han: 1 });
    }

    // 대삼원
    const dragonTris = allM.filter((m) => m.type === 'tri' && m.start >= 31 && m.start <= 33).length;
    if (dragonTris === 3) yakus.push({ name: '대삼원(역만)', han: 13 });

    // 또이또이 / 삼안커 / 스안커
    const tris = allM.filter((m) => m.type === 'tri');
    if (tris.length === 4) yakus.push({ name: '또이또이', han: 2 });
    const concealedTris = tris.filter((m) => m.concealed && (isTsumo || m.start !== winIdx));
    if (concealedTris.length === 4) yakus.push({ name: '스안커(역만)', han: 13 });
    else if (concealedTris.length === 3) yakus.push({ name: '삼안커', han: 2 });

    // 핑후: 멘젠 + 모두 슌쯔 + 머리가 역패 아님 + 양면 대기
    const isDragonOrSeatOrRound = (p: number) => p >= 31 || p === 27 || p === 27 + seatWindIdx;
    if (isMenzen && allM.every((m) => m.type === 'seq') && !isDragonOrSeatOrRound(dec.pair)) {
      const hasRyanmen = dec.melds.some((m) => {
        const n = m.start % 9;
        return (m.start === winIdx && n <= 5) || (m.start + 2 === winIdx && n >= 2);
      });
      if (hasRyanmen) yakus.push({ name: '핑후', han: 1 });
    }

    // 이페코 (멘젠 + 같은 슌쯔 2조)
    if (isMenzen) {
      const seqCounts = new Map<number, number>();
      for (const m of allM) if (m.type === 'seq') seqCounts.set(m.start, (seqCounts.get(m.start) || 0) + 1);
      const pairs = [...seqCounts.values()].filter((v) => v >= 2).length;
      if (pairs >= 2) yakus.push({ name: '량페코', han: 3 });
      else if (pairs === 1) yakus.push({ name: '이페코', han: 1 });
    }

    // 삼색동순 (만/통/삭 같은 시작 숫자 슌쯔)
    const seqs = allM.filter((m) => m.type === 'seq');
    for (let n = 0; n <= 6; n++) {
      if (seqs.some((s) => s.start === n) && seqs.some((s) => s.start === 9 + n) && seqs.some((s) => s.start === 18 + n)) {
        yakus.push({ name: '삼색동순', han: isMenzen ? 2 : 1 });
        break;
      }
    }

    // 일기통관 (한 수트 123, 456, 789)
    for (const base of [0, 9, 18]) {
      if (seqs.some((s) => s.start === base) && seqs.some((s) => s.start === base + 3) && seqs.some((s) => s.start === base + 6)) {
        yakus.push({ name: '일기통관', han: isMenzen ? 2 : 1 });
        break;
      }
    }

    pickBest(yakus);
  }

  return best;
}

export function canPon(hand: string[], tile: string): boolean {
  return hand.filter((t) => t === tile).length >= 2;
}

export function getChiOptions(hand: string[], tile: string): string[][] {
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

export function getAnkanOptions(hand: string[]): string[] {
  const c = tileCounts(hand);
  const out: string[] = [];
  for (let i = 0; i < 34; i++) if (c[i] === 4) out.push(ALL_TILES[i]);
  return out;
}

export function aiPickDiscard(hand: string[], melds: Meld[], isRiichi: boolean, drawn: string | null): string {
  if (isRiichi && drawn && hand.includes(drawn)) return drawn;
  // 리치 가능하면 리치 선언용 패 우선 선택
  const rc = getRiichiDiscardCandidates(hand, melds);
  if (rc.length > 0) return rc[0];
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
      if (n === 0 || n === 8) score -= 1;
    } else {
      score -= 2;
    }
    if (score < bestScore) {
      bestScore = score;
      bestTile = t;
    }
  }
  return bestTile;
}
