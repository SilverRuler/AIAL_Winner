import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!/^gwin_[\w]+$/.test(id)) return NextResponse.json({ success: false, message: '잘못된 요청' }, { status: 400 });
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false, message: 'DB 연결 실패' }, { status: 500 });
  const doc = await db.collection('gacha_replays').findOne({ _id: id as any });
  if (!doc) return NextResponse.json({ success: false, message: '리플레이가 없습니다.' }, { status: 404 });
  return NextResponse.json(
    { success: true, replay: { id, ...doc, _id: undefined } },
    { headers: { 'Cache-Control': 'public, max-age=3600' } }
  );
}
