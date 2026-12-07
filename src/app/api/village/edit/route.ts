/** 🧱 블록 마을 — 편집 묶음 {member, cid, ops:[{x,y,z,b}]} (b=0 부수기). 판정은 전부 서버 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { isMemberName, jsonNoStore } from '@/lib/arcade';
import { isAdminAuthorized } from '@/lib/gachaServer';
import { applyEdits, claimVillage, ensureVillage } from '@/lib/village';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const body = await request.json().catch(() => null);
  const member = String(body?.member || '');
  const admin = isAdminAuthorized(request, body);
  if (!isMemberName(member) && !admin) return jsonNoStore({ success: false, message: '멤버를 먼저 선택해 주세요.' }, 400);
  if (!admin && !claimVillage(member, String(body?.cid || ''))) return jsonNoStore({ success: false, message: `${member}님은 다른 기기에서 마을에 접속 중이에요.` }, 409);
  const ops = Array.isArray(body?.ops) ? body.ops : [];
  if (!ops.length) return jsonNoStore({ success: false, message: '편집 내용이 없어요.' }, 400);
  await ensureVillage(db);
  const r = await applyEdits(db, member, admin, ops);
  return jsonNoStore({ success: true, ...r });
}
