import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { jsonNoStore } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

/**
 * GET /api/gacha/plays?machine=N&offset=0&limit=10  — 최근 플레이 리플레이 목록 (12-05, machine 생략 시 전체)
 *  당첨·꽝 모두. 꽝 리플레이는 30일 보관(gacha_plays.expireAt TTL + 저장소 파일 정리).
 */
export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const sp = new URL(request.url).searchParams;
  const machine = Number(sp.get('machine'));
  const limit = Math.min(30, Math.max(1, Math.floor(Number(sp.get('limit')) || 10)));
  const offset = Math.max(0, Math.floor(Number(sp.get('offset')) || 0));
  const q: Record<string, unknown> = {};
  if (sp.get('machine') !== null && Number.isInteger(machine) && machine >= 0) q.machineIndex = machine;
  const member = sp.get('member');
  if (member) q.member = member;
  const game = sp.get('game');
  if (game === 'crane') q.game = { $exists: false };
  else if (game === 'holdem') q.game = { $in: ['holdem', 'holdem_table'] };
  else if (game) q.game = game;
  const col = db.collection('gacha_plays');
  const [total, rows] = await Promise.all([
    col.countDocuments(q),
    col
    .find(q, { projection: { _id: 1, game: 1, machineIndex: 1, member: 1, won: 1, boxLabel: 1, rarity: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .skip(offset)
      .limit(limit)
      .toArray(),
  ]);
  return jsonNoStore({ success: true, total, offset, limit, plays: rows.map((r: any) => ({ id: String(r._id), game: r.game || 'crane', machineIndex: r.machineIndex, member: r.member, won: !!r.won, boxLabel: r.boxLabel, rarity: r.rarity, createdAt: r.createdAt })) });
}
