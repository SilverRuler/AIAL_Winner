/**
 * 📺 로비 전광판 (2026-12-05) — 최근 당첨 · 오늘의 SOL 순위 · 식사배틀 최근 우승 · 모의투자 지난주 1위
 *  GET → 5초 캐시. 지갑 주소 같은 개인 정보는 넣지 않는다.
 */
import { getDatabase } from '@/lib/mongodb';
import { jsonNoStore, kstDate, kstToEpoch } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

const g = globalThis as unknown as { __aialBoard?: { at: number; data: any } };

export async function GET() {
  if (g.__aialBoard && Date.now() - g.__aialBoard.at < 5_000) return jsonNoStore(g.__aialBoard.data);
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const dayStart = kstToEpoch(kstDate(), 0);
  const [wins, today, meal, season] = await Promise.all([
    db.collection('gacha_wins').find({}, { projection: { id: 1, member: 1, boxId: 1, boxLabel: 1, rewardAmount: 1, rarity: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(10).toArray(),
    db
      .collection('gacha_wins')
      .aggregate([{ $match: { createdAt: { $gte: dayStart } } }, { $group: { _id: '$member', sol: { $sum: { $ifNull: ['$rewardAmount', 0] } }, n: { $sum: 1 } } }, { $sort: { sol: -1 } }, { $limit: 3 }])
      .toArray(),
    db.collection('meals').find({ isWinner: true }, { projection: { member: 1, date: 1, slot: 1, score: 1 } }).sort({ date: -1, createdAt: -1 }).limit(1).toArray(),
    db.collection('mock_seasons').find({}, { projection: { seasonId: 1, ranking: { $slice: 1 } } }).sort({ settledAt: -1 }).limit(1).toArray(),
  ]);
  const data = {
    success: true,
    at: Date.now(),
    wins: (wins as any[]).map((w) => {
      const box = String(w.boxId || '');
      const amount = typeof w.rewardAmount === 'number' ? w.rewardAmount : 0;
      const rarity = w.rarity === 'gold' || w.rarity === 'rainbow' ? w.rarity : undefined;
      const jackpot = box.startsWith('slot_') && String(w.boxLabel || '').includes('잭팟');
      return { id: String(w.id || w._id), member: w.member, label: String(w.boxLabel || ''), amount, rarity, jackpot, at: w.createdAt || 0, big: Boolean(rarity || jackpot || box.startsWith('medal_')) };
    }),
    today: (today as any[]).map((t) => ({ member: t._id, sol: Math.round(t.sol * 1000) / 1000, n: t.n })),
    meal: meal[0] ? { member: (meal[0] as any).member, date: (meal[0] as any).date, slot: (meal[0] as any).slot, score: (meal[0] as any).score } : null,
    trade: (season[0] as any)?.ranking?.[0] ? { member: (season[0] as any).ranking[0].member, pct: (season[0] as any).ranking[0].pct, seasonId: (season[0] as any).seasonId } : null,
  };
  g.__aialBoard = { at: Date.now(), data };
  return jsonNoStore(data);
}
