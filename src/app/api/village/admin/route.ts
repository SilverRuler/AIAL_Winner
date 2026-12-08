/** 🧱 블록 마을 🛠️ 관리자 — POST {action: 'login'(id,pw) | 'logout' | 'me' | 'status' | 'restoreBase'} · 세션은 HttpOnly 쿠키 */
import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { baseStatus, ensureVillage, restoreBase } from '@/lib/village';
import { checkLogin, clientIp, isVillageAdmin, loginBlocked, makeToken, setAdminCookie } from '@/lib/villageAdmin';

export const dynamic = 'force-dynamic';
const J = (o: object, status = 200) => NextResponse.json(o, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const action = String(body?.action || 'me');
  if (action === 'login') {
    const ip = clientIp(request);
    if (loginBlocked(ip)) return J({ success: false, message: '로그인 시도가 너무 많아요. 10분 뒤에 다시 해 주세요.' }, 429);
    await new Promise((r) => setTimeout(r, 400)); // 무차별 대입 늦추기
    if (!checkLogin(ip, body?.id || '', body?.pw || '')) return J({ success: false, message: '아이디 또는 비밀번호가 맞지 않아요.' }, 401);
    return setAdminCookie(J({ success: true }), makeToken());
  }
  if (action === 'logout') return setAdminCookie(J({ success: true }), null);
  const admin = isVillageAdmin(request);
  if (action === 'me') return J({ success: true, admin });
  if (!admin) return J({ success: false, message: '관리자 로그인이 필요해요.' }, 401);
  const db = await getDatabase();
  if (!db) return J({ success: false, message: 'DB 연결 실패' }, 500);
  await ensureVillage(db);
  if (action === 'status') return J({ success: true, ...(await baseStatus(db)) });
  if (action === 'restoreBase') {
    const r = await restoreBase(db);
    return J({ success: true, count: r.count, message: r.count ? `🛠️ 기본 지형 ${r.count}칸을 복구했어요` : '부서진 기본 지형이 없어요' });
  }
  return J({ success: false, message: '알 수 없는 기능이에요' }, 400);
}
