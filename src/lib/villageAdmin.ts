/** 🧱 블록 마을 관리자 세션 — 로그인 성공 시 서버 서명 토큰을 HttpOnly 쿠키로 (비밀번호는 브라우저에 남지 않음) */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { ADMIN_ID, ADMIN_PW } from '@/lib/gachaServer';

export const VA_COOKIE = 'aial_village_admin';
const TTL = 12 * 60 * 60 * 1000; // 12시간
const key = () => createHash('sha256').update(`village-admin|${ADMIN_ID}|${ADMIN_PW}|${process.env.MONGODB_URI || ''}`).digest();
const sign = (s: string) => createHmac('sha256', key()).update(s).digest('base64url');
const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export function makeToken(now = Date.now()) {
  const body = `${now + TTL}.${randomBytes(9).toString('base64url')}`;
  return `${body}.${sign(body)}`;
}
export function isVillageAdmin(request: NextRequest): boolean {
  const t = request.cookies.get(VA_COOKIE)?.value || '';
  const i = t.lastIndexOf('.'); if (i < 0) return false;
  const body = t.slice(0, i), sig = t.slice(i + 1);
  if (!eq(sig, sign(body))) return false;
  return Number(body.split('.')[0]) > Date.now();
}
export function setAdminCookie(res: NextResponse, token: string | null) {
  res.cookies.set(VA_COOKIE, token || '', { httpOnly: true, secure: true, sameSite: 'strict', path: '/api/village', maxAge: token ? TTL / 1000 : 0 });
  return res;
}

// 로그인 시도 제한: IP 당 5번 틀리면 10분 잠금
const fails = ((globalThis as any).__vaFails ??= new Map<string, { n: number; until: number }>()) as Map<string, { n: number; until: number }>;
export function clientIp(request: NextRequest) {
  return (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown';
}
export function loginBlocked(ip: string) { const f = fails.get(ip); return !!f && f.until > Date.now(); }
export function checkLogin(ip: string, id: string, pw: string): boolean {
  const ok = eq(String(id), ADMIN_ID) && eq(String(pw), ADMIN_PW);
  if (ok) { fails.delete(ip); return true; }
  const f = fails.get(ip) || { n: 0, until: 0 };
  f.n++; if (f.n >= 5) { f.until = Date.now() + 10 * 60 * 1000; f.n = 0; }
  fails.set(ip, f);
  return false;
}
