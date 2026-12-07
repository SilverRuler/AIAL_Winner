/** 🧱 블록 마을 — 활동 기록 (부수기·남의 블록 부순 것 포함). ?filter=all|break|mine&member=&page= */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { jsonNoStore } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const sp = new URL(request.url).searchParams;
  const filter = sp.get('filter') || 'all';
  const member = sp.get('member') || '';
  const page = Math.max(0, Number(sp.get('page')) || 0);
  const q: Record<string, unknown> = {};
  if (filter === 'break') q.to = 0;
  if (filter === 'all') q.system = { $ne: true };
  if (filter === 'mine') { q.fromOwner = member; q.to = 0; q.member = { $ne: member }; }
  const docs = (await db.collection('village_edits').find(q).sort({ seq: -1 }).skip(page * 200).limit(200).toArray()) as any[];
  // 같은 사람 · 같은 종류(놓기/부수기) · 같은 원래 주인 · 1분 안 → 한 줄로 묶기
  const rows: { member: string; kind: 'place' | 'break' | 'house'; owner: string; count: number; at: number; x: number; y: number; z: number; area: string; house?: string }[] = [];
  for (const d of docs) {
    if (d.house) { rows.push({ member: d.member, kind: 'house', owner: '', count: d.count || 0, at: d.at, x: d.x, y: d.y, z: d.z, area: d.area, house: d.house }); continue; }
    const kind = d.to === 0 ? 'break' : 'place';
    const owner = kind === 'break' ? String(d.fromOwner || '') : '';
    const last = rows[rows.length - 1];
    if (last && last.member === d.member && last.kind === kind && last.owner === owner && last.at - d.at < 60_000) { last.count++; continue; }
    rows.push({ member: d.member, kind, owner, count: 1, at: d.at, x: d.x, y: d.y, z: d.z, area: d.area });
  }
  return jsonNoStore({ success: true, rows: rows.slice(0, 40) });
}
