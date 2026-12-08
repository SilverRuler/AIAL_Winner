/** 🧱 블록 마을 🛠️ 관리자 — POST {adminId, adminPw, action: 'check' | 'status' | 'restoreBase'} */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { jsonNoStore } from '@/lib/arcade';
import { isAdminAuthorized } from '@/lib/gachaServer';
import { baseStatus, ensureVillage, restoreBase } from '@/lib/village';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (!isAdminAuthorized(request, body)) return jsonNoStore({ success: false, message: '관리자 아이디 또는 비밀번호가 맞지 않아요.' }, 401);
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  await ensureVillage(db);
  const action = String(body?.action || 'check');
  if (action === 'check') return jsonNoStore({ success: true });
  if (action === 'status') return jsonNoStore({ success: true, ...(await baseStatus(db)) });
  if (action === 'restoreBase') {
    const r = await restoreBase(db);
    return jsonNoStore({ success: true, count: r.count, message: r.count ? `🛠️ 기본 지형 ${r.count}칸을 복구했어요` : '부서진 기본 지형이 없어요' });
  }
  return jsonNoStore({ success: false, message: '알 수 없는 기능이에요' }, 400);
}
