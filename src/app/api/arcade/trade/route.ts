/**
 * 📈 팀 내 가상 모의투자 (시즌2 · 시스템 4)
 *  - 주간 시즌(KST 월 00:00 ~ 일 24:00), 시작 시드 1,000만 PT. 종목: 업비트 KRW 마켓 BTC·ETH·SOL·DOGE·XRP
 *  - 시세 캐시 5초 이하 (오래된 가격으로 사는 꼼수 방지). 수수료 0.05%, 같은 종목 재매매 30초 쿨다운
 *  - 주간 정산(게으르게): 지난 시즌이 끝났고 정산 기록이 없으면 → 시즌 마지막 1분봉 종가로 평가 → 그 주 거래한 멤버 중 1~3위 가챠권 3/2/1장
 */
import { NextRequest } from 'next/server';
import type { Db } from 'mongodb';
import { getDatabase } from '@/lib/mongodb';
import { grantGachaTickets, recordGachaLog } from '@/lib/gachaServer';
import { announce, arcadeAuth, arcadeSuspended, isMemberName, jsonNoStore, kstWeekId, kstWeekStart } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

export const SYMBOLS = ['BTC', 'ETH', 'SOL', 'DOGE', 'XRP'] as const;
type Sym = (typeof SYMBOLS)[number];
const SEED = 10_000_000;
const FEE = 0.0005;
const COOLDOWN_MS = 30_000;
const PRICE_TTL_MS = 5_000;
const REWARDS = [3, 2, 1];

interface Price { price: number; change: number; at: number }
const g = globalThis as unknown as { __aialPrices?: { at: number; data: Record<string, Price>; pending: Promise<Record<string, Price>> | null } };

async function getPrices(maxAge = PRICE_TTL_MS): Promise<Record<string, Price>> {
  const c = (g.__aialPrices = g.__aialPrices || { at: 0, data: {}, pending: null });
  if (Date.now() - c.at < maxAge && Object.keys(c.data).length) return c.data;
  if (c.pending) return c.pending;
  c.pending = (async () => {
    try {
      const r = await fetch(`https://api.upbit.com/v1/ticker?markets=${SYMBOLS.map((s) => `KRW-${s}`).join(',')}`, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
      const arr = (await r.json()) as any[];
      const now = Date.now();
      const data: Record<string, Price> = {};
      for (const d of arr) data[String(d.market).replace('KRW-', '')] = { price: Number(d.trade_price), change: Number(d.signed_change_rate) * 100, at: now };
      if (SYMBOLS.every((s) => data[s]?.price > 0)) {
        c.data = data;
        c.at = now;
      }
    } catch (e) {
      console.warn('upbit price fetch failed', e);
    } finally {
      c.pending = null;
    }
    return c.data;
  })();
  return c.pending;
}

/** 시즌 마지막 시각의 1분봉 종가 (정산용) */
async function getCloseAt(endMs: number): Promise<Record<string, number> | null> {
  const to = new Date(endMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const out: Record<string, number> = {};
  for (const s of SYMBOLS) {
    try {
      const r = await fetch(`https://api.upbit.com/v1/candles/minutes/1?market=KRW-${s}&to=${to}&count=1`, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
      const [c] = (await r.json()) as any[];
      if (!(c?.trade_price > 0)) return null;
      out[s] = Number(c.trade_price);
      await new Promise((res) => setTimeout(res, 120)); // 업비트 요청 제한 배려
    } catch {
      return null;
    }
  }
  return out;
}

const valueOf = (pf: any, px: (s: string) => number) =>
  (Number(pf?.cash) || 0) + SYMBOLS.reduce((a, s) => a + (Number(pf?.holdings?.[s]?.qty) || 0) * px(s), 0);

async function settlePrevSeason(db: Db, now: number) {
  const thisStart = kstWeekStart(now);
  const prevId = kstWeekId(thisStart - 3600_000);
  if (await db.collection('mock_seasons').findOne({ _id: prevId as any })) return;
  const pfs = (await db.collection('mock_portfolios').find({ seasonId: prevId }).toArray()) as any[];
  const close = pfs.length ? await getCloseAt(thisStart - 1000) : {};
  if (!close) return; // 시세를 못 받으면 다음 기회에
  const ranking = pfs
    .filter((p) => (p.tradeCount || 0) > 0)
    .map((p) => ({ member: p.member as string, value: Math.round(valueOf(p, (s) => (close as any)[s] || 0)) }))
    .sort((a, b) => b.value - a.value)
    .map((r, i) => ({ ...r, rank: i + 1, pct: Math.round((r.value / SEED - 1) * 10000) / 100, reward: REWARDS[i] || 0 }));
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

async function getPortfolio(db: Db, seasonId: string, member: string) {
  const _id = `${seasonId}__${member}`;
  await db.collection('mock_portfolios').updateOne(
    { _id: _id as any },
    { $setOnInsert: { seasonId, member, cash: SEED, holdings: {}, tradeCount: 0, createdAt: Date.now() } },
    { upsert: true }
  );
  return (await db.collection('mock_portfolios').findOne({ _id: _id as any })) as any;
}

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  settlePrevSeason(db, now).catch((e) => console.warn('mock settle failed', e));
  const member = new URL(request.url).searchParams.get('member') || '';
  const seasonId = kstWeekId(now);
  const [prices, all, last, trades, suspended] = await Promise.all([
    getPrices(),
    db.collection('mock_portfolios').find({ seasonId }).toArray(),
    db.collection('mock_seasons').find({}).sort({ settledAt: -1 }).limit(1).toArray(),
    isMemberName(member) ? db.collection('mock_trades').find({ seasonId, member }, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(15).toArray() : [],
    arcadeSuspended(db, 'trade'),
  ]);
  const px = (s: string) => prices[s]?.price || 0;
  const ranking = (all as any[])
    .map((p) => ({ member: p.member, value: Math.round(valueOf(p, px)), tradeCount: p.tradeCount || 0 }))
    .sort((a, b) => b.value - a.value)
    .map((r) => ({ ...r, pct: Math.round((r.value / SEED - 1) * 10000) / 100 }));
  // 리더보드용 평가액 기록 (가볍게, 실패 무시)
  for (const r of ranking) db.collection('mock_portfolios').updateOne({ _id: `${seasonId}__${r.member}` as any }, { $set: { lastValue: r.value } }).catch(() => {});
  const mine = isMemberName(member) ? ((all as any[]).find((p) => p.member === member) || { cash: SEED, holdings: {}, tradeCount: 0 }) : null;
  return jsonNoStore({
    success: true,
    serverNow: now,
    suspended,
    seasonId,
    seasonEndsAt: kstWeekStart(now) + 7 * 86_400_000,
    seed: SEED,
    fee: FEE,
    cooldownMs: COOLDOWN_MS,
    symbols: SYMBOLS,
    prices,
    ranking,
    lastSeason: last[0] ? { seasonId: (last[0] as any).seasonId, ranking: (last[0] as any).ranking } : null,
    portfolio: mine
      ? {
          cash: Math.round(mine.cash),
          value: Math.round(valueOf(mine, px)),
          tradeCount: mine.tradeCount || 0,
          holdings: SYMBOLS.filter((s) => (mine.holdings?.[s]?.qty || 0) > 0).map((s) => ({
            symbol: s,
            qty: mine.holdings[s].qty,
            cost: Math.round(mine.holdings[s].cost || 0),
            value: Math.round(mine.holdings[s].qty * px(s)),
            lastAt: mine.holdings[s].lastAt || 0,
          })),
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
  const sym = String(body?.symbol || '') as Sym;
  const side = body?.side === 'SELL' ? 'SELL' : body?.side === 'BUY' ? 'BUY' : null;
  if (!SYMBOLS.includes(sym) || !side) return jsonNoStore({ success: false, message: '주문을 다시 확인해주세요.' }, 400);
  const now = Date.now();
  const seasonId = kstWeekId(now);
  const prices = await getPrices();
  const p = prices[sym];
  if (!p || now - p.at > 15_000) return jsonNoStore({ success: false, message: '시세를 불러오지 못했어요. 잠시 후 다시 시도하세요.' }, 503);
  const pf = await getPortfolio(db, seasonId, member);
  const h = pf.holdings?.[sym] || { qty: 0, cost: 0, lastAt: 0 };
  if (now - (h.lastAt || 0) < COOLDOWN_MS) {
    return jsonNoStore({ success: false, message: `${sym} 는 ${Math.ceil((COOLDOWN_MS - (now - h.lastAt)) / 1000)}초 뒤에 다시 거래할 수 있어요.` }, 429);
  }
  const _id = `${seasonId}__${member}`;
  const cooldownFilter = { $or: [{ [`holdings.${sym}.lastAt`]: { $exists: false } }, { [`holdings.${sym}.lastAt`]: { $lte: now - COOLDOWN_MS } }] };
  let qty = 0, total = 0, fee = 0;
  if (side === 'BUY') {
    const krw = Math.floor(Number(body?.krw));
    if (!(krw >= 5000)) return jsonNoStore({ success: false, message: '5,000 PT 이상부터 살 수 있어요.' }, 400);
    fee = Math.ceil(krw * FEE);
    const spend = krw - fee;
    qty = Math.floor((spend / p.price) * 1e8) / 1e8;
    if (!(qty > 0)) return jsonNoStore({ success: false, message: '금액이 너무 적어요.' }, 400);
    total = krw;
    const r = await db.collection('mock_portfolios').updateOne(
      { _id: _id as any, cash: { $gte: krw }, ...cooldownFilter },
      { $inc: { cash: -krw, [`holdings.${sym}.qty`]: qty, [`holdings.${sym}.cost`]: spend, tradeCount: 1 }, $set: { [`holdings.${sym}.lastAt`]: now, updatedAt: now } }
    );
    if (!r.modifiedCount) return jsonNoStore({ success: false, message: '현금이 부족하거나 방금 거래했어요.' }, 409);
  } else {
    const want = Number(body?.qty);
    qty = Math.min(h.qty, Math.floor(want * 1e8) / 1e8);
    if (!(qty > 0)) return jsonNoStore({ success: false, message: '팔 수량이 없어요.' }, 400);
    const gross = qty * p.price;
    fee = Math.ceil(gross * FEE);
    total = Math.floor(gross - fee);
    const costPart = h.qty > 0 ? (h.cost || 0) * (qty / h.qty) : 0;
    const r = await db.collection('mock_portfolios').updateOne(
      { _id: _id as any, [`holdings.${sym}.qty`]: h.qty, ...cooldownFilter }, // 읽은 수량 그대로일 때만 (동시 주문 방지)
      { $inc: { cash: total, [`holdings.${sym}.qty`]: -qty, [`holdings.${sym}.cost`]: -costPart, tradeCount: 1 }, $set: { [`holdings.${sym}.lastAt`]: now, updatedAt: now } }
    );
    if (!r.modifiedCount) return jsonNoStore({ success: false, message: '방금 다른 주문이 처리됐어요. 다시 시도하세요.' }, 409);
  }
  await db.collection('mock_trades').insertOne({ id: `mt_${now}_${Math.random().toString(36).slice(2, 6)}`, seasonId, member, symbol: sym, side, qty, price: p.price, fee, totalAmount: total, createdAt: now });
  return jsonNoStore({ success: true, side, symbol: sym, qty, price: p.price, fee, total });
}
