/** 🧱 블록 마을 🏠 완성 집 짓기 — POST {member, cid, house} (관리자: {adminId, adminPw, plot(1~13), house}) */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { isMemberName, jsonNoStore } from '@/lib/arcade';
import { isAdminAuthorized } from '@/lib/gachaServer';
import { buildHouse, claimVillage, ensureVillage, getInv, vs } from '@/lib/village';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  await ensureVillage(db);
  const body = await request.json().catch(() => null);
  const admin = isAdminAuthorized(request, body);
  const member = String(body?.member || '');
  const house = String(body?.house || '');
  if (admin && body?.plot) {
    const r = await buildHouse(db, member || '관리자', true, Number(body.plot) - 1, house);
    return jsonNoStore(r, r.success ? 200 : 400);
  }
  if (!isMemberName(member)) return jsonNoStore({ success: false, message: '멤버로 들어와야 지을 수 있어요.' }, 400);
  if (!admin && !claimVillage(member, String(body?.cid || ''))) return jsonNoStore({ success: false, message: `${member}님은 다른 기기에서 마을에 접속 중이에요.` }, 409);
  const n = vs().plots.indexOf(member);
  const r = await buildHouse(db, member, false, n, house);
  const mine = await getInv(db, member);
  return jsonNoStore({ ...r, ...mine }, r.success ? 200 : 400);
}
