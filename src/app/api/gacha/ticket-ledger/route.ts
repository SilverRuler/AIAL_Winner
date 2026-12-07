import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { LEDGER, routeFromRequest } from '@/lib/ticketLedger';

/**
 * 🔔 12-07 가챠권 내역 — GET ?member=이름&page=1&limit=20
 *  → { items: [{delta, after, source, at}], total, summary7d: [{source, in, out}], balance }
 */
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false }, { status: 500 });
  const sp = req.nextUrl.searchParams;
  const member = (sp.get('member') || '').trim().slice(0, 40);
  if (!member) return NextResponse.json({ success: false, message: '멤버를 골라주세요.' }, { status: 400 });
  const page = Math.max(1, Math.floor(Number(sp.get('page')) || 1));
  const limit = Math.min(50, Math.max(1, Math.floor(Number(sp.get('limit')) || 20)));
  const col = db.collection(LEDGER);
  const since = Date.now() - 7 * 86_400_000;
  const [total, items, summary, bal] = await Promise.all([
    col.countDocuments({ member }),
    col.find({ member }, { projection: { _id: 0, delta: 1, after: 1, source: 1, at: 1 } }).sort({ at: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    col
      .aggregate([
        { $match: { member, at: { $gte: since } } },
        { $group: { _id: '$source', in: { $sum: { $cond: [{ $gt: ['$delta', 0] }, '$delta', 0] } }, out: { $sum: { $cond: [{ $lt: ['$delta', 0] }, '$delta', 0] } } } },
        { $sort: { in: -1 } },
      ])
      .toArray(),
    db.collection('gacha_tickets').findOne({ _id: member as any }, { projection: { tickets: 1 } }),
  ]);
  return NextResponse.json(
    {
      success: true,
      ctx: routeFromRequest(), // 출처 판별 동작 확인용
      member,
      balance: Math.floor(Number((bal as any)?.tickets) || 0),
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      items,
      summary7d: summary.map((s: any) => ({ source: s._id, in: s.in, out: -s.out })),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
