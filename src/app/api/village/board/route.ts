/** 🧱 블록 마을 🖍️ 학교 칠판 — GET {ver, strokes} · POST {member, cid, action:'add', strokes} | {action:'clear'} */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { isMemberName, jsonNoStore } from '@/lib/arcade';
import { addStrokes, claimVillage, clearBoard, ensureVillage, getBoard } from '@/lib/village';

export const dynamic = 'force-dynamic';

export async function GET() {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  return jsonNoStore({ success: true, ...(await getBoard(db)) });
}

export async function POST(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  await ensureVillage(db);
  const body = await request.json().catch(() => null);
  const member = String(body?.member || '');
  if (!isMemberName(member)) return jsonNoStore({ success: false, message: '멤버로 들어와야 낙서할 수 있어요.' }, 400);
  if (!claimVillage(member, String(body?.cid || ''))) return jsonNoStore({ success: false, message: `${member}님은 다른 기기에서 마을에 접속 중이에요.` }, 409);
  const r = body?.action === 'clear' ? await clearBoard(db, member) : await addStrokes(db, member, body?.strokes);
  return jsonNoStore({ success: r.ok, message: (r as any).message, ver: r.ver }, r.ok ? 200 : 400);
}
