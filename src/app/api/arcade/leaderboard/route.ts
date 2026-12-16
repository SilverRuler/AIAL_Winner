/**
 * 🏆 부문별 리더보드 (시즌2 · 시스템 2) — GET ?period=week|month|all
 *  식사 우승 수 · 식사 평균 점수(3끼 이상) · 가챠 획득 SOL · 예측 적중 · 모의투자(이번 주 수익률)
 *  60초 캐시 (기간별)
 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { MEMBERS } from '@/constants/members';
import { jsonNoStore, kstDate, kstToEpoch, kstWeekId, kstWeekStart } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

const g = globalThis as unknown as { __aialBoardCache?: Record<string, { at: number; data: unknown }> };

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const p = new URL(request.url).searchParams.get('period');
  const period = p === 'week' || p === 'month' ? p : 'all';
  g.__aialBoardCache = g.__aialBoardCache || {};
  const hit = g.__aialBoardCache[period];
  if (hit && Date.now() - hit.at < 60_000) return jsonNoStore(hit.data);

  const now = Date.now();
  const today = kstDate(now);
  const since =
    period === 'week' ? kstWeekStart(now) : period === 'month' ? kstToEpoch(`${today.slice(0, 7)}-01`, 0) : 0;
  const sinceDate = since ? kstDate(since) : '0000-00-00';

  const isPersistent = now >= Date.parse('2026-12-14T00:00:00+09:00');
  const [meals, wins, bets, portfolios] = await Promise.all([
    db.collection('meals').find({ date: { $gte: sinceDate } }, { projection: { member: 1, isWinner: 1, score: 1 } }).toArray(),
    db.collection('gacha_wins').find({ createdAt: { $gte: since } }, { projection: { member: 1, rewardAmount: 1, rewardType: 1 } }).toArray(),
    db.collection('prediction_bets').find({ createdAt: { $gte: since }, settled: true }, { projection: { member: 1, hit: 1, payout: 1, amount: 1 } }).toArray(),
    db.collection('mock_portfolios').find(isPersistent ? { seasonId: 'persistent', weekId: kstWeekId(now) } : { seasonId: kstWeekId(now) }, { projection: { member: 1, lastValue: 1, lastPct: 1, alCash: 1, tradeCount: 1, weekTradeCount: 1 } }).toArray(),
  ]);
  const names = MEMBERS.map((m) => m.name);
  const rank = (val: (n: string) => number | null, fmt: (v: number) => string) => {
    const sorted = names
      .map((n) => ({ member: n, v: val(n) }))
      .filter((r): r is { member: string; v: number } => r.v !== null && r.v > 0)
      .sort((a, b) => b.v - a.v || a.member.localeCompare(b.member, 'ko'))
      .slice(0, 12)
      .map((r) => ({ member: r.member, value: r.v, text: fmt(r.v), rank: 1, tied: false }));
    for (let i = 0; i < sorted.length; i++) {
      sorted[i].rank = i > 0 && sorted[i].value === sorted[i - 1].value ? sorted[i - 1].rank : i + 1;
    }
    const counts = new Map<number, number>();
    for (const r of sorted) counts.set(r.rank, (counts.get(r.rank) || 0) + 1);
    for (const r of sorted) r.tied = (counts.get(r.rank) || 0) > 1;
    return sorted;
  };

  const mealWins = (n: string) => meals.filter((m: any) => m.member === n && m.isWinner).length;
  const avgScore = (n: string) => {
    const s = meals.filter((m: any) => m.member === n && typeof m.score === 'number').map((m: any) => m.score);
    return s.length >= 3 ? Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 10) / 10 : null;
  };
  const sol = (n: string) =>
    Math.round(wins.filter((w: any) => w.member === n && (w.rewardType || 'SOL') === 'SOL').reduce((a, w: any) => a + (Number(w.rewardAmount) || 0), 0) * 10000) / 10000;
  const hits = (n: string) => bets.filter((b: any) => b.member === n && b.hit).length;
  const trade = (n: string) => {
    const pf = portfolios.find((x: any) => x.member === n) as any;
    const tc = isPersistent ? pf?.weekTradeCount : pf?.tradeCount;
    if (!pf || !tc || !pf.lastValue) return null;
    if (typeof pf.lastPct === 'number') return pf.lastPct + 1000;
    const base = pf.alCash !== undefined ? 10_000_000 + Number(pf.alCash) * 1350 : 10_000_000;
    return Math.round((pf.lastValue / base - 1) * 10000) / 100 + 1000; // 양수로 정렬하려고 +1000 (표시는 fmt 에서)
  };
  const data = {
    success: true,
    period,
    boards: [
      { key: 'mealWins', title: '🍱 식사 우승', rows: rank(mealWins, (v) => `${v}회`) },
      { key: 'avgScore', title: '⭐ 식사 평균 점수 (3끼↑)', rows: rank(avgScore, (v) => `${v}점`) },
      { key: 'sol', title: '🪙 가챠 획득 SOL', rows: rank(sol, (v) => `${v} SOL`) },
      { key: 'predict', title: '🎯 예측 적중', rows: rank(hits, (v) => `${v}회`) },
      { key: 'trade', title: '📈 모의투자 (이번 주)', rows: rank(trade, (v) => `${(v - 1000 >= 0 ? '+' : '')}${(v - 1000).toFixed(2)}%`) },
    ],
  };
  g.__aialBoardCache[period] = { at: Date.now(), data };
  return jsonNoStore(data);
}
