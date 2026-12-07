import { NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { getGachaSeasonStartAt } from '@/lib/gachaServer';
import { MEMBERS } from '@/constants/members';

/**
 * 🏆 12-07 시즌 랭킹 — 이번 시즌 상품 획득 수 순위 (SOL 금액이 아니라 개수)
 *  - 센다: 크레인·밀판·캡슐토이·메달 푸셔 캡슐·도어락(10초)·대형 크레인 등 실제 상품
 *  - 안 센다: 777 슬롯 잭팟(상품이 아님) · 운영자 지급 기록
 *  - 같은 개수면 같은 순위, 표시 순서는 레어(무지개·황금) 많은 순 → 먼저 달성한 순
 *  GET → { season, startAt, ranking: [{ member, rank, prizes, rainbow, gold, lastAt }] }
 */
export const dynamic = 'force-dynamic';

const g = globalThis as unknown as { __aialSeasonRank?: { at: number; body: any } };

export async function GET() {
  if (g.__aialSeasonRank && Date.now() - g.__aialSeasonRank.at < 15_000) {
    return NextResponse.json(g.__aialSeasonRank.body, { headers: { 'Cache-Control': 'no-store' } });
  }
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false }, { status: 500 });
  const [startAt, cur] = await Promise.all([getGachaSeasonStartAt(db), db.collection('gacha_seasons').findOne({ _id: 'current' as any })]);
  const wins = (await db
    .collection('gacha_wins')
    .find({ createdAt: { $gte: startAt }, adminGrant: { $ne: true } }, { projection: { member: 1, boxId: 1, rarity: 1, createdAt: 1 } })
    .toArray()) as any[];
  const by = new Map<string, { member: string; prizes: number; rainbow: number; gold: number; lastAt: number }>();
  for (const m of MEMBERS) by.set(m.name, { member: m.name, prizes: 0, rainbow: 0, gold: 0, lastAt: 0 });
  for (const w of wins) {
    if (String(w.boxId || '').startsWith('slot_')) continue; // 777 잭팟은 상품이 아님
    const e = by.get(w.member);
    if (!e) continue;
    e.prizes++;
    if (w.rarity === 'rainbow') e.rainbow++;
    if (w.rarity === 'gold') e.gold++;
    e.lastAt = Math.max(e.lastAt, Number(w.createdAt) || 0);
  }
  const list = [...by.values()].sort((a, b) => b.prizes - a.prizes || b.rainbow - a.rainbow || b.gold - a.gold || a.lastAt - b.lastAt);
  let rank = 0, prev = -1;
  const ranking = list.map((e, i) => {
    if (e.prizes !== prev) {
      rank = i + 1;
      prev = e.prizes;
    }
    return { ...e, rank: e.prizes > 0 ? rank : null };
  });
  const body = { success: true, season: Number((cur as any)?.season) || 1, startAt, ranking };
  g.__aialSeasonRank = { at: Date.now(), body };
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
}
