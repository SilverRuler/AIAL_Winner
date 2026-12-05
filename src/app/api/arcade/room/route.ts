/**
 * 🏠 마이룸 (2026-12-05) — 도감 피규어를 전시하는 내 방. 다른 사람이 놀러 와서 구경할 수 있다.
 *  - GET ?owner=X[&viewer=Y] → 최근 방문자 12명 · 좋아요 수 · (viewer 가) 오늘 좋아요 눌렀는지
 *  - POST {member, cid, owner, action:'visit'|'like'} → 방문 기록 / 좋아요 (하루 1번, 내 방은 제외)
 *  전시물(도감·업적)은 /api/arcade/profile?member=X 를 그대로 쓴다.
 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const sp = new URL(request.url).searchParams;
  const owner = sp.get('owner') || '';
  const viewer = sp.get('viewer') || '';
  if (!isMemberName(owner)) return jsonNoStore({ success: false, message: '멤버를 선택하세요.' }, 400);
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const d = (await db.collection('lobby_rooms').findOne({ _id: owner as any })) as any;
  return jsonNoStore({
    success: true,
    owner,
    visitors: Array.isArray(d?.visits) ? d.visits.slice(0, 12) : [],
    likes: Number(d?.likeCount) || 0,
    liked: Boolean(viewer && d?.likedBy?.[viewer] === kstDate()),
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const owner = String(body?.owner || '');
  if (!isMemberName(owner)) return jsonNoStore({ success: false, message: '없는 방이에요.' }, 400);
  if (owner === auth.member) return jsonNoStore({ success: true, self: true });
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const col = db.collection('lobby_rooms');
  const now = Date.now();
  if (body?.action === 'visit') {
    await col.updateOne({ _id: owner as any }, { $pull: { visits: { member: auth.member } } as any }, { upsert: true });
    await col.updateOne({ _id: owner as any }, { $push: { visits: { $each: [{ member: auth.member, at: now }], $position: 0, $slice: 30 } } as any });
    return jsonNoStore({ success: true });
  }
  if (body?.action === 'like') {
    const today = kstDate();
    const r = await col.updateOne(
      { _id: owner as any, [`likedBy.${auth.member}`]: { $ne: today } },
      { $set: { [`likedBy.${auth.member}`]: today }, $inc: { likeCount: 1 } }
    );
    if (!r.modifiedCount) {
      // 문서가 아직 없을 때
      const ex = await col.findOne({ _id: owner as any });
      if (ex) return jsonNoStore({ success: false, message: '좋아요는 하루에 한 번만 누를 수 있어요.' }, 429);
      await col.insertOne({ _id: owner as any, visits: [], likeCount: 1, likedBy: { [auth.member]: today } } as any);
    }
    const d = (await col.findOne({ _id: owner as any })) as any;
    return jsonNoStore({ success: true, likes: Number(d?.likeCount) || 0, liked: true });
  }
  return jsonNoStore({ success: false }, 400);
}
