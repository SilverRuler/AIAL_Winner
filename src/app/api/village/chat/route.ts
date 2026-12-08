/** 🧱 블록 마을 💬 채팅 — POST {member, cid, text} (받기는 /api/village/sync 의 chats) */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { isMemberName, jsonNoStore } from '@/lib/arcade';
import { claimVillage, ensureVillage, postChat } from '@/lib/village';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  await ensureVillage(db);
  const body = await request.json().catch(() => null);
  const member = String(body?.member || '');
  if (!isMemberName(member)) return jsonNoStore({ success: false, message: '멤버로 들어와야 채팅할 수 있어요.' }, 400);
  if (!claimVillage(member, String(body?.cid || ''))) return jsonNoStore({ success: false, message: `${member}님은 다른 기기에서 마을에 접속 중이에요.` }, 409);
  const r = await postChat(db, member, String(body?.text || ''));
  return jsonNoStore({ success: r.ok, message: r.message }, r.ok ? 200 : 400);
}
