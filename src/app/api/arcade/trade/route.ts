/**
 * 📈 팀 내 가상 모의투자 (시즌2 · 시스템 4)
 *  - 주간 시즌(KST 월 00:00 ~ 일 24:00), 시작 시드 1,000만 PT. 종목: 업비트 KRW 마켓 BTC·ETH·SOL·DOGE·XRP
 *  - 시세는 5분마다(KST :00 :05 …) 갱신된 값으로 표시·체결 (12-05 사용자 결정). 수수료 0.05%, 같은 종목 재매매 30초 쿨다운
 *  - 매수(롱)·매도에 더해 공매도(숏, 1배): 증거금 = 주문 금액, 평가액 = 2×진입금액 − 수량×현재가 (최소 0, 최대 손실 = 증거금)
 *  - 주간 정산(게으르게): 지난 시즌이 끝났고 정산 기록이 없으면 → 시즌 마지막 1분봉 종가로 평가 → 그 주 거래한 멤버 중 1~3위 가챠권 10/5/3장
 */
import { NextRequest } from 'next/server';
import type { Db } from 'mongodb';
import { getDatabase } from '@/lib/mongodb';
import { acquireMemberSolLock, getGachaSeasonStartAt, grantGachaTickets, isAdminAuthorized, recordGachaLog, releaseMemberSolLock } from '@/lib/gachaServer';
import { GACHA_DEFAULT_REWARD_AMOUNT } from '@/constants/gacha';
import { isClaimedBy, isValidClientId } from '@/lib/memberClaim';
import { announce, arcadeAuth, arcadeSuspended, isMemberName, jsonNoStore, kstWeekId, kstWeekStart } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

export const KRW_SYMBOLS = ['BTC', 'ETH', 'SOL', 'DOGE', 'XRP'] as const;
export const USD_SYMBOLS = ['SOXL', 'TQQQ', 'ANT', 'CRWV', 'AAPL'] as const;
export const SYMBOLS = [...KRW_SYMBOLS, ...USD_SYMBOLS] as const;
type Sym = (typeof SYMBOLS)[number];
const isUsdSym = (s: string): s is (typeof USD_SYMBOLS)[number] => (USD_SYMBOLS as readonly string[]).includes(s);

const NEXT_WEEK_START_MS = Date.parse('2026-12-14T00:00:00+09:00');
const seedAiFor = (t = Date.now()) => (t >= NEXT_WEEK_START_MS ? 500_000 : 10_000_000); // 다음주(월 00:00)부터 50만 AI
const seedAlFor = (t = Date.now()) => (t >= NEXT_WEEK_START_MS ? 0 : 50_000_000); // 다음주(월 00:00)부터 0 AL
const DEFAULT_FX_RATE = 1350;
const FEE = 0.0005;
const COOLDOWN_MS = 30_000;
const PRICE_PERIOD_MS = 5 * 60_000; // 시세 갱신 주기
const REWARDS = [10, 5, 3]; // 12-05: 1·2·3위 가챠권 10·5·3장

interface Price { price: number; change: number; at: number; currency: 'AI' | 'AL' }
const g = globalThis as unknown as {
  __aialPrices5m?: { slot: number; data: Record<string, Price>; fxRate: number; pending: Promise<{ data: Record<string, Price>; fxRate: number }> | null };
};
const priceSlot = (t: number) => Math.floor(t / PRICE_PERIOD_MS);

/** 5분 구간마다 한 번만 시세 + USD/KRW 환율을 받아 그 구간 동안 그대로 쓴다 */
async function getMarketSnapshot(): Promise<{ data: Record<string, Price>; fxRate: number }> {
  const c = (g.__aialPrices5m = g.__aialPrices5m || { slot: -1, data: {}, fxRate: DEFAULT_FX_RATE, pending: null });
  if (c.slot === priceSlot(Date.now()) && Object.keys(c.data).length) return { data: c.data, fxRate: c.fxRate };
  if (c.pending) return c.pending;
  c.pending = (async () => {
    try {
      const now = Date.now();
      const [upbitRes, binanceRes, fxRes] = await Promise.all([
        fetch(`https://api.upbit.com/v1/ticker?markets=${KRW_SYMBOLS.map((s) => `KRW-${s}`).join(',')}`, { signal: AbortSignal.timeout(4000), cache: 'no-store' }).catch(() => null),
        fetch('https://fapi.binance.com/fapi/v1/ticker/24hr', { signal: AbortSignal.timeout(5000), cache: 'no-store' }).catch(() => null),
        fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(4000), cache: 'no-store' }).catch(() => null),
      ]);

      const data: Record<string, Price> = { ...c.data };
      if (upbitRes?.ok) {
        const arr = (await upbitRes.json()) as any[];
        for (const d of arr) {
          const sym = String(d.market).replace('KRW-', '');
          if (Number(d.trade_price) > 0) {
            data[sym] = { price: Number(d.trade_price), change: Number(d.signed_change_rate) * 100, at: now, currency: 'AI' };
          }
        }
      }
      if (binanceRes?.ok) {
        const arr = (await binanceRes.json()) as any[];
        const bySym = new Map<string, any>();
        for (const item of arr) bySym.set(String(item.symbol), item);
        for (const s of USD_SYMBOLS) {
          const item = bySym.get(`${s}USDT`);
          const px = Number(item?.lastPrice);
          if (px > 0) {
            data[s] = { price: px, change: Number(item?.priceChangePercent) || 0, at: now, currency: 'AL' };
          }
        }
      }
      let fxRate = c.fxRate || DEFAULT_FX_RATE;
      if (fxRes?.ok) {
        const fxJson = (await fxRes.json()) as any;
        const krw = Number(fxJson?.rates?.KRW);
        if (krw > 500 && krw < 5000) fxRate = Math.round(krw * 100) / 100;
      }

      if (KRW_SYMBOLS.every((s) => data[s]?.price > 0)) {
        c.data = data;
        c.fxRate = fxRate;
        c.slot = priceSlot(now);
      }
    } catch (e) {
      console.warn('market snapshot fetch failed', e);
    } finally {
      c.pending = null;
    }
    return { data: c.data, fxRate: c.fxRate };
  })();
  return c.pending;
}

/** 시즌 마지막 시각의 1분봉 종가 (정산용) */
async function getCloseAt(endMs: number): Promise<Record<string, number> | null> {
  const to = new Date(endMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const out: Record<string, number> = {};
  for (const s of KRW_SYMBOLS) {
    try {
      const r = await fetch(`https://api.upbit.com/v1/candles/minutes/1?market=KRW-${s}&to=${to}&count=1`, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
      const [c] = (await r.json()) as any[];
      if (!(c?.trade_price > 0)) return null;
      out[s] = Number(c.trade_price);
      await new Promise((res) => setTimeout(res, 120));
    } catch {
      return null;
    }
  }
  for (const s of USD_SYMBOLS) {
    try {
      const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}USDT&interval=1m&endTime=${endMs}&limit=1`, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
      const arr = (await r.json()) as any[];
      const closePx = Number(arr?.[0]?.[4]);
      if (closePx > 0) out[s] = closePx;
    } catch {
      // 신규 종목 미보유 시즌 호환
    }
  }
  return out;
}

/** 숏 포지션 평가액: 증거금(=진입금액) + 손익(진입금액 − 수량×현재가), 0 미만이면 0 (청산) */
const shortValue = (sh: any, price: number) => Math.max(0, 2 * (Number(sh?.cost) || 0) - (Number(sh?.qty) || 0) * price);
const alOf = (pf: any, fallbackAl = 0) => (pf?.alCash === undefined ? fallbackAl : Number(pf.alCash) || 0);
const valueOf = (pf: any, px: (s: string) => number, fxRate: number, fallbackAl = 0) => {
  const aiPart =
    (Number(pf?.cash) || 0) +
    KRW_SYMBOLS.reduce((a, s) => a + (Number(pf?.holdings?.[s]?.qty) || 0) * px(s) + shortValue(pf?.shorts?.[s], px(s)), 0);
  const alPart =
    alOf(pf, fallbackAl) +
    USD_SYMBOLS.reduce((a, s) => a + (Number(pf?.holdings?.[s]?.qty) || 0) * px(s) + shortValue(pf?.shorts?.[s], px(s)), 0);
  return aiPart + alPart * fxRate;
};
const effectiveValueOf = (pf: any, px: (s: string) => number, fxRate: number, t: number) => {
  const sAl = seedAlFor(t);
  return valueOf(pf, px, fxRate, sAl) - (t < NEXT_WEEK_START_MS ? sAl * fxRate : 0);
};

const isPersistentMode = (t = Date.now()) => t >= NEXT_WEEK_START_MS;
const portfolioIdOf = (seasonId: string, member: string, t = Date.now()) =>
  isPersistentMode(t) ? `persistent__${member}` : `${seasonId}__${member}`;

async function settlePrevSeason(db: Db, now: number) {
  const thisStart = kstWeekStart(now);
  const prevT = thisStart - 3600_000;
  const prevId = kstWeekId(prevT);
  if (await db.collection('mock_seasons').findOne({ _id: prevId as any })) return;
  const prevWasPersistent = isPersistentMode(prevT);
  const pfs = (await db
    .collection('mock_portfolios')
    .find(prevWasPersistent ? { seasonId: 'persistent', weekId: prevId } : { seasonId: prevId })
    .toArray()) as any[];
  const close = pfs.length ? await getCloseAt(thisStart - 1000) : {};
  if (!close) return; // 시세를 못 받으면 다음 기회에
  const { fxRate } = await getMarketSnapshot();
  const prevSeedAi = seedAiFor(prevT);
  const ranking = pfs
    .filter((p) => ((prevWasPersistent ? p.weekTradeCount : p.tradeCount) || 0) > 0)
    .map((p) => ({
      member: p.member as string,
      value: Math.round(effectiveValueOf(p, (s) => (close as any)[s] || 0, fxRate, prevT)),
      base: prevWasPersistent ? Math.max(10_000, Number(p.weekStartValue) || prevSeedAi) : prevSeedAi,
    }))
    .sort((a, b) => b.value / b.base - a.value / a.base)
    .map((r, i) => ({ member: r.member, value: r.value, rank: i + 1, pct: Math.round((r.value / r.base - 1) * 10000) / 100, reward: REWARDS[i] || 0 }));
  try {
    await db.collection('mock_seasons').insertOne({ _id: prevId as any, seasonId: prevId, ranking, close, settledAt: now });
  } catch (e: any) {
    if (e?.code === 11000) return; // 다른 요청이 먼저 정산
    throw e;
  }
  for (const r of ranking) if (r.reward) await grantGachaTickets(db, r.member, r.reward);
  if (ranking.length) {
    const top = ranking.slice(0, 3).map((r) => `${r.rank}위 ${r.member} ${r.pct >= 0 ? '+' : ''}${r.pct}% (+${r.reward}장)`);
    await recordGachaLog(db, { type: 'mock_trade', member: 'SYSTEM', message: `📈 [모의투자] ${prevId} 정산: ${top.join(' · ')}`, meta: { seasonId: prevId }, createdAt: now });
    announce(`📈 <b>[모의투자] ${prevId} 주간 정산</b>\n${top.join('\n')}`, `📈 모의투자 ${prevId} 결과 · ${top.join(' · ')}`);
  }
}

const roundCur = (v: number, usd: boolean) => (usd ? Math.round(v * 100) / 100 : Math.round(v));

/** 보유 종목 요약 (본인·관리자에게만) */
const positionsOf = (pf: any, px: (s: string) => number) => [
  ...SYMBOLS.filter((s) => (pf?.holdings?.[s]?.qty || 0) > 0).map((s) => {
    const usd = isUsdSym(s);
    const cost = roundCur(pf.holdings[s].cost || 0, usd);
    const value = roundCur(pf.holdings[s].qty * px(s), usd);
    return { symbol: s, side: 'long', currency: usd ? 'AL' : 'AI', qty: pf.holdings[s].qty, cost, value };
  }),
  ...SYMBOLS.filter((s) => (pf?.shorts?.[s]?.qty || 0) > 0).map((s) => {
    const usd = isUsdSym(s);
    const cost = roundCur(pf.shorts[s].cost || 0, usd);
    const value = roundCur(shortValue(pf.shorts[s], px(s)), usd);
    return { symbol: s, side: 'short', currency: usd ? 'AL' : 'AI', qty: pf.shorts[s].qty, cost, value };
  }),
];

const roundSol = (val: number) => Math.round(val * 1e6) / 1e6;

async function getAvailableSol(db: Db, member: string): Promise<number> {
  const seasonStartAt = await getGachaSeasonStartAt(db);
  const [wins, apps, exs] = await Promise.all([
    db.collection('gacha_wins').find({ member, createdAt: { $gte: seasonStartAt } }).toArray(),
    db.collection('gacha_reward_applications').find({ member, status: { $ne: 'rejected' }, createdAt: { $gte: seasonStartAt } }).toArray(),
    db.collection('gacha_sol_exchanges').find({ member, createdAt: { $gte: seasonStartAt } }).toArray(),
  ]);
  const totalWon = (wins as any[]).reduce((acc, w) => (w.rewardType && w.rewardType !== 'SOL' ? acc : acc + (Number(w.rewardAmount) || GACHA_DEFAULT_REWARD_AMOUNT)), 0);
  const totalApplied = (apps as any[]).reduce((acc, a) => acc + (Number(a.amount) || 0), 0);
  const totalExchanged = (exs as any[]).reduce((acc, e) => acc + (Number(e.solAmount) || 0), 0);
  return Math.max(0, roundSol(totalWon - totalApplied - totalExchanged));
}

async function getPortfolio(db: Db, seasonId: string, member: string, px?: (s: string) => number, fxRate = DEFAULT_FX_RATE) {
  const now = Date.now();
  const persistent = isPersistentMode(now);
  const _id = portfolioIdOf(seasonId, member, now);
  const curSeedAi = seedAiFor(now);
  const curSeedAl = seedAlFor(now);
  await db.collection('mock_portfolios').updateOne(
    { _id: _id as any },
    {
      $setOnInsert: {
        seasonId: persistent ? 'persistent' : seasonId,
        weekId: seasonId,
        member,
        cash: curSeedAi,
        alCash: curSeedAl,
        holdings: {},
        shorts: {},
        weekStartValue: curSeedAi,
        weekTradeCount: 0,
        tradeCount: 0,
        createdAt: now,
      },
    },
    { upsert: true }
  );
  if (!persistent) {
    await db.collection('mock_portfolios').updateOne(
      { _id: _id as any, alCash: { $exists: false } },
      { $set: { alCash: curSeedAl } }
    );
  }
  const doc = (await db.collection('mock_portfolios').findOne({ _id: _id as any })) as any;
  if (persistent && doc && doc.weekId !== seasonId && px) {
    await settlePrevSeason(db, now).catch(() => {});
    const rolloverVal = Math.max(10_000, Math.round(valueOf(doc, px, fxRate, 0)));
    await db.collection('mock_portfolios').updateOne(
      { _id: _id as any, weekId: { $ne: seasonId } },
      { $set: { weekId: seasonId, weekStartValue: rolloverVal, weekTradeCount: 0 } }
    );
    return (await db.collection('mock_portfolios').findOne({ _id: _id as any })) as any;
  }
  return doc;
}

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  const persistent = isPersistentMode(now);
  const curSeedAi = seedAiFor(now);
  const curSeedAl = seedAlFor(now);
  await settlePrevSeason(db, now).catch((e) => console.warn('mock settle failed', e));
  const sp = new URL(request.url).searchParams;
  const member = sp.get('member') || '';
  const cid = sp.get('cid') || '';
  // 12-05: 남이 무엇에 투자했는지는 결과(수익률)만 공개. 내 종목은 그 멤버로 인증(cid)된 화면에서만, 관리자는 전부
  const admin = isAdminAuthorized(request);
  const self = isMemberName(member) && (admin || (isValidClientId(cid) && isClaimedBy(member, cid))) ? member : '';
  const seasonId = kstWeekId(now);
  if (!persistent) {
    await db.collection('mock_portfolios').updateMany(
      { seasonId, alCash: { $exists: false } },
      { $set: { alCash: curSeedAl } }
    );
  }
  const queryFilter = persistent ? { seasonId: 'persistent' } : { seasonId };
  const [snap, allRaw, last, trades, suspended, availableSol] = await Promise.all([
    getMarketSnapshot(),
    db.collection('mock_portfolios').find(queryFilter).toArray(),
    db.collection('mock_seasons').find({}).sort({ settledAt: -1 }).limit(1).toArray(),
    self
      ? db
          .collection('mock_trades')
          .find(persistent ? { member: self } : { seasonId, member: self }, { projection: { _id: 0 } })
          .sort({ createdAt: -1 })
          .limit(15)
          .toArray()
      : [],
    arcadeSuspended(db, 'trade'),
    self ? getAvailableSol(db, self) : Promise.resolve(0),
  ]);
  const { data: prices, fxRate } = snap;
  const px = (s: string) => prices[s]?.price || 0;
  let all = allRaw as any[];
  if (persistent) {
    // 새 주가 시작됐으면 현금·포지션은 유지한 채 주간 기준점만 롤오버
    let rolled = false;
    for (const p of all) {
      if (p.weekId !== seasonId) {
        const rolloverVal = Math.max(10_000, Math.round(valueOf(p, px, fxRate, 0)));
        await db.collection('mock_portfolios').updateOne(
          { _id: p._id as any, weekId: { $ne: seasonId } },
          { $set: { weekId: seasonId, weekStartValue: rolloverVal, weekTradeCount: 0 } }
        );
        rolled = true;
      }
    }
    if (rolled) all = (await db.collection('mock_portfolios').find(queryFilter).toArray()) as any[];
  }
  const ranking = all
    .map((p) => {
      const val = Math.round(effectiveValueOf(p, px, fxRate, now));
      const base = persistent ? Math.max(10_000, Number(p.weekStartValue) || curSeedAi) : curSeedAi;
      const tCount = persistent ? (p.weekTradeCount || 0) : (p.tradeCount || 0);
      return { member: p.member, value: val, base, tradeCount: tCount };
    })
    .sort((a, b) => b.value / b.base - a.value / a.base)
    .map((r) => ({ member: r.member, value: r.value, tradeCount: r.tradeCount, pct: Math.round((r.value / r.base - 1) * 10000) / 100 }));
  const canSee = (m: string) => admin || (!!self && m === self);
  const rankingOut = ranking.map((r) => {
    if (!canSee(r.member)) return r;
    const pf = (all as any[]).find((p) => p.member === r.member);
    return { ...r, positions: positionsOf(pf, px) };
  });
  // 지난 주 결과: 정산 종가 기준 보유 종목 (본인·관리자)
  const lastDoc = last[0] as any;
  let lastRanking = lastDoc?.ranking || [];
  if (lastDoc && (admin || self)) {
    const who = admin ? undefined : self;
    const prevPfs = (await db.collection('mock_portfolios').find({ seasonId: lastDoc.seasonId, ...(who ? { member: who } : {}) }).toArray()) as any[];
    const cpx = (s: string) => Number(lastDoc.close?.[s]) || 0;
    lastRanking = lastRanking.map((r: any) => {
      if (!canSee(r.member)) return r;
      const pf = prevPfs.find((p) => p.member === r.member);
      return pf ? { ...r, positions: positionsOf(pf, cpx) } : r;
    });
  }
  // 리더보드용 평가액 및 수익률 기록 (가볍게, 실패 무시)
  for (const r of ranking) db.collection('mock_portfolios').updateOne({ _id: portfolioIdOf(seasonId, r.member, now) as any }, { $set: { lastValue: r.value, lastPct: r.pct } }).catch(() => {});
  const mine = self ? ((all as any[]).find((p) => p.member === self) || { cash: curSeedAi, alCash: curSeedAl, weekStartValue: curSeedAi, holdings: {}, shorts: {}, tradeCount: 0 }) : null;
  const mySeed = persistent && mine ? Math.max(10_000, Number(mine.weekStartValue) || curSeedAi) : curSeedAi;
  const pAt = Math.max(0, ...SYMBOLS.map((s) => prices[s]?.at || 0));
  return jsonNoStore({
    success: true,
    serverNow: now,
    suspended,
    seasonId,
    seasonEndsAt: kstWeekStart(now) + 7 * 86_400_000,
    seed: mySeed,
    seedAi: curSeedAi,
    seedAl: curSeedAl,
    fxRate,
    fee: FEE,
    cooldownMs: COOLDOWN_MS,
    symbols: SYMBOLS,
    krwSymbols: KRW_SYMBOLS,
    usdSymbols: USD_SYMBOLS,
    prices,
    priceAt: pAt || null,
    nextPriceAt: (priceSlot(now) + 1) * PRICE_PERIOD_MS,
    pricePeriodMs: PRICE_PERIOD_MS,
    ranking: rankingOut,
    lastSeason: lastDoc ? { seasonId: lastDoc.seasonId, ranking: lastRanking } : null,
    admin,
    self: self || null,
    availableSol,
    portfolio: mine
      ? {
          cash: Math.round(mine.cash || 0),
          alCash: Math.round(alOf(mine, curSeedAl) * 100) / 100,
          value: Math.round(effectiveValueOf(mine, px, fxRate, now)),
          tradeCount: mine.tradeCount || 0,
          holdings: SYMBOLS.filter((s) => (mine.holdings?.[s]?.qty || 0) > 0).map((s) => {
            const usd = isUsdSym(s);
            return {
              symbol: s,
              currency: usd ? 'AL' : 'AI',
              qty: mine.holdings[s].qty,
              cost: roundCur(mine.holdings[s].cost || 0, usd),
              value: roundCur(mine.holdings[s].qty * px(s), usd),
              lastAt: mine.holdings[s].lastAt || 0,
            };
          }),
          shorts: SYMBOLS.filter((s) => (mine.shorts?.[s]?.qty || 0) > 0).map((s) => {
            const usd = isUsdSym(s);
            return {
              symbol: s,
              currency: usd ? 'AL' : 'AI',
              qty: mine.shorts[s].qty,
              cost: roundCur(mine.shorts[s].cost || 0, usd),
              value: roundCur(shortValue(mine.shorts[s], px(s)), usd),
              lastAt: mine.shorts[s].lastAt || 0,
            };
          }),
        }
      : null,
    trades,
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  if (await arcadeSuspended(db, 'trade')) return jsonNoStore({ success: false, message: '모의투자는 점검 중입니다.' }, 423);
  const { member } = auth;
  const now = Date.now();
  const seasonId = kstWeekId(now);
  const snap = await getMarketSnapshot();
  const { data: prices, fxRate } = snap;
  const px = (s: string) => prices[s]?.price || 0;
  const pf = await getPortfolio(db, seasonId, member, px, fxRate);
  const _id = portfolioIdOf(seasonId, member, now);

  // 환전 (AI <-> AL, SOL -> AI)
  if (body?.side === 'EXCHANGE') {
    const dir =
      body?.direction === 'AL_TO_AI'
        ? 'AL_TO_AI'
        : body?.direction === 'AI_TO_AL'
          ? 'AI_TO_AL'
          : body?.direction === 'SOL_TO_AI'
            ? 'SOL_TO_AI'
            : null;
    if (!dir) return jsonNoStore({ success: false, message: '환전 방향을 확인해주세요.' }, 400);
    const amount = Number(body?.amount);
    if (!Number.isFinite(amount) || amount <= 0) return jsonNoStore({ success: false, message: '환전 금액을 입력해주세요.' }, 400);

    if (dir === 'SOL_TO_AI') {
      const units = Math.floor(amount);
      if (units < 1 || units > 10000) return jsonNoStore({ success: false, message: '0.001 SOL 단위(1 이상 정수)로 입력해주세요.' }, 400);
      const solCost = roundSol(units * 0.001);
      const gainAi = units * 100_000;
      const lockToken = await acquireMemberSolLock(db, member);
      if (!lockToken) return jsonNoStore({ success: false, message: '이미 처리 중인 SOL 요청이 있습니다. 잠시 후 다시 시도하세요.' }, 429);
      try {
        const avail = await getAvailableSol(db, member);
        if (avail + 1e-9 < solCost) {
          return jsonNoStore({ success: false, message: `사용 가능 SOL이 부족합니다 (보유: ${avail} SOL).` }, 400);
        }
        await db.collection('gacha_sol_exchanges').insertOne({
          id: `sol_ai_${now}_${Math.random().toString(36).slice(2, 6)}`,
          member,
          solAmount: solCost,
          ticketCount: 0,
          exchangeTarget: 'AI',
          aiAmount: gainAi,
          createdAt: now,
        });
        await db.collection('mock_portfolios').updateOne(
          { _id: _id as any },
          { $inc: { cash: gainAi, weekStartValue: gainAi }, $set: { updatedAt: now } }
        );
        await recordGachaLog(db, {
          type: 'trade' as any,
          member,
          message: `💱 [모의투자 환전] ${member} ${solCost} SOL → ${gainAi.toLocaleString()} AI`,
          createdAt: now,
        });
        return jsonNoStore({ success: true, side: 'EXCHANGE', direction: dir, spent: solCost, gained: gainAi, fxRate });
      } finally {
        await releaseMemberSolLock(db, member, lockToken).catch(() => {});
      }
    } else if (dir === 'AI_TO_AL') {
      const spendAi = Math.floor(amount);
      if (spendAi < Math.ceil(fxRate)) return jsonNoStore({ success: false, message: `최소 ${Math.ceil(fxRate).toLocaleString()} AI 이상부터 환전할 수 있어요.` }, 400);
      const gainAl = Math.floor((spendAi / fxRate) * 100) / 100;
      if (!(gainAl > 0)) return jsonNoStore({ success: false, message: '환전 금액이 너무 적어요.' }, 400);
      const r = await db.collection('mock_portfolios').updateOne(
        { _id: _id as any, cash: { $gte: spendAi } },
        { $inc: { cash: -spendAi, alCash: gainAl }, $set: { updatedAt: now } }
      );
      if (!r.modifiedCount) return jsonNoStore({ success: false, message: 'AI 잔액이 부족합니다.' }, 409);
      return jsonNoStore({ success: true, side: 'EXCHANGE', direction: dir, spent: spendAi, gained: gainAl, fxRate });
    } else {
      const spendAl = Math.floor(amount * 100) / 100;
      if (spendAl < 1) return jsonNoStore({ success: false, message: '최소 1 AL 이상부터 환전할 수 있어요.' }, 400);
      const gainAi = Math.floor(spendAl * fxRate);
      if (!(gainAi > 0)) return jsonNoStore({ success: false, message: '환전 금액이 너무 적어요.' }, 400);
      const r = await db.collection('mock_portfolios').updateOne(
        { _id: _id as any, alCash: { $gte: spendAl } },
        { $inc: { alCash: -spendAl, cash: gainAi }, $set: { updatedAt: now } }
      );
      if (!r.modifiedCount) return jsonNoStore({ success: false, message: 'AL 잔액이 부족합니다.' }, 409);
      return jsonNoStore({ success: true, side: 'EXCHANGE', direction: dir, spent: spendAl, gained: gainAi, fxRate });
    }
  }

  const sym = String(body?.symbol || '') as Sym;
  const side = (['BUY', 'SELL', 'SHORT', 'COVER'] as const).find((x) => x === body?.side) || null;
  if (!SYMBOLS.includes(sym) || !side) return jsonNoStore({ success: false, message: '주문을 다시 확인해주세요.' }, 400);
  const p = prices[sym];
  if (!p || now - p.at > PRICE_PERIOD_MS + 60_000) return jsonNoStore({ success: false, message: '시세를 불러오지 못했어요. 잠시 후 다시 시도하세요.' }, 503);

  const usd = isUsdSym(sym);
  const cashField = usd ? 'alCash' : 'cash';
  const unitLabel = usd ? 'AL' : 'AI';
  const book = side === 'SHORT' || side === 'COVER' ? 'shorts' : 'holdings';
  const h = pf[book]?.[sym] || { qty: 0, cost: 0, lastAt: 0 };
  if (now - (h.lastAt || 0) < COOLDOWN_MS) {
    return jsonNoStore({ success: false, message: `${sym} 는 ${Math.ceil((COOLDOWN_MS - (now - h.lastAt)) / 1000)}초 뒤에 다시 거래할 수 있어요.` }, 429);
  }
  const cooldownFilter = { $or: [{ [`${book}.${sym}.lastAt`]: { $exists: false } }, { [`${book}.${sym}.lastAt`]: { $lte: now - COOLDOWN_MS } }] };
  let qty = 0, total = 0, fee = 0;
  if (side === 'BUY' || side === 'SHORT') {
    const rawAmt = Number(body?.krw);
    const amt = usd ? Math.floor(rawAmt * 100) / 100 : Math.floor(rawAmt);
    const minAmt = usd ? 10 : 5000;
    if (!(amt >= minAmt)) return jsonNoStore({ success: false, message: `${minAmt.toLocaleString()} ${unitLabel} 이상부터 살 수 있어요.` }, 400);
    fee = usd ? Math.round(amt * FEE * 100) / 100 : Math.ceil(amt * FEE);
    const spend = amt - fee;
    qty = Math.floor((spend / p.price) * 1e8) / 1e8;
    if (!(qty > 0)) return jsonNoStore({ success: false, message: '금액이 너무 적어요.' }, 400);
    total = amt;
    const r = await db.collection('mock_portfolios').updateOne(
      { _id: _id as any, [cashField]: { $gte: amt }, ...cooldownFilter },
      { $inc: { [cashField]: -amt, [`${book}.${sym}.qty`]: qty, [`${book}.${sym}.cost`]: spend, tradeCount: 1, weekTradeCount: 1 }, $set: { [`${book}.${sym}.lastAt`]: now, updatedAt: now } }
    );
    if (!r.modifiedCount) return jsonNoStore({ success: false, message: `${unitLabel} 현금이 부족하거나 방금 거래했어요.` }, 409);
  } else {
    const want = Number(body?.qty);
    qty = Math.min(h.qty, Math.floor(want * 1e8) / 1e8);
    if (!(qty > 0)) return jsonNoStore({ success: false, message: side === 'COVER' ? '정리할 숏 수량이 없어요.' : '팔 수량이 없어요.' }, 400);
    const costPart = h.qty > 0 ? (h.cost || 0) * (qty / h.qty) : 0;
    const notional = qty * p.price;
    fee = usd ? Math.round(notional * FEE * 100) / 100 : Math.ceil(notional * FEE);
    const rawTotal = side === 'COVER' ? Math.max(0, 2 * costPart - notional - fee) : Math.max(0, notional - fee);
    total = usd ? Math.floor(rawTotal * 100) / 100 : Math.floor(rawTotal);
    const r = await db.collection('mock_portfolios').updateOne(
      { _id: _id as any, [`${book}.${sym}.qty`]: h.qty, ...cooldownFilter },
      { $inc: { [cashField]: total, [`${book}.${sym}.qty`]: -qty, [`${book}.${sym}.cost`]: -costPart, tradeCount: 1, weekTradeCount: 1 }, $set: { [`${book}.${sym}.lastAt`]: now, updatedAt: now } }
    );
    if (!r.modifiedCount) return jsonNoStore({ success: false, message: '방금 다른 주문이 처리됐어요. 다시 시도하세요.' }, 409);
  }
  await db.collection('mock_trades').insertOne({ id: `mt_${now}_${Math.random().toString(36).slice(2, 6)}`, seasonId, member, symbol: sym, side, currency: unitLabel, qty, price: p.price, fee, totalAmount: total, createdAt: now });
  return jsonNoStore({ success: true, side, symbol: sym, currency: unitLabel, qty, price: p.price, fee, total });
}
