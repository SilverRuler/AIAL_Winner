/**
 * 🎮 아케이드(시즌2 신규 시스템) 공용 헬퍼 — /api/arcade/*
 *  - 멤버·기기 클레임 확인 (관리자 예외), 조건부(원자적) 가챠권 차감, KST 시간 계산, 공지(텔레그램 + 로비 채팅)
 */
import type { Db } from 'mongodb';
import { NextRequest, NextResponse } from 'next/server';
import { MEMBERS } from '@/constants/members';
import { claimMember, isValidClientId } from '@/lib/memberClaim';
import { getGachaMachineOps, getTelegramConfig, isAdminAuthorized, kstDateString, type GachaMinigameKey } from '@/lib/gachaServer';
import { addLobbyChat } from '@/lib/lobbyHub';

export const KST_MS = 9 * 3600_000;
export const isMemberName = (m: unknown): m is string => typeof m === 'string' && MEMBERS.some((x) => x.name === m);
export const kstDate = (now = Date.now()) => kstDateString(now);
/** KST 자정 기준 그날의 분 (0~1439) */
export const kstMinuteOfDay = (now = Date.now()) => Math.floor(((now + KST_MS) % 86_400_000) / 60_000);
/** KST 'YYYY-MM-DD' + 분 → epoch ms */
export function kstToEpoch(date: string, minute: number): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 0, 0, 0) - KST_MS + minute * 60_000;
}
export function addDays(date: string, n: number): string {
  return kstDateString(kstToEpoch(date, 12 * 60) + n * 86_400_000);
}

export const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** 이 기기가 잡고 있는 멤버인지 (관리자는 통과) */
export function arcadeAuth(
  request: NextRequest,
  body: any
): { ok: true; member: string; admin: boolean } | { ok: false; res: NextResponse } {
  const member = String(body?.member || '');
  if (!isMemberName(member)) return { ok: false, res: jsonNoStore({ success: false, message: '멤버를 먼저 선택하세요.' }, 400) };
  const admin = isAdminAuthorized(request, body);
  if (!admin && (!isValidClientId(body?.cid) || !claimMember(member, body.cid).ok)) {
    return { ok: false, res: jsonNoStore({ success: false, message: `${member}님은 다른 기기에서 접속 중이에요.` }, 409) };
  }
  return { ok: true, member, admin };
}

/** 잔액이 충분할 때만 차감 (동시에 눌러도 음수가 되지 않음). 성공하면 차감 후 잔액, 실패하면 null */
export async function spendTickets(db: Db, member: string, n: number): Promise<number | null> {
  if (!(n > 0)) return null;
  const r = (await db
    .collection('gacha_tickets')
    .findOneAndUpdate(
      { _id: member as any, tickets: { $gte: n } },
      { $inc: { tickets: -n }, $set: { updatedAt: Date.now() } },
      { returnDocument: 'after' }
    )) as any;
  return r ? Math.max(0, Number(r.tickets) || 0) : null;
}

export async function getTicketBalance(db: Db, member: string): Promise<number> {
  const d = (await db.collection('gacha_tickets').findOne({ _id: member as any })) as any;
  return Math.max(0, Number(d?.tickets) || 0);
}

/** 운영 중단 여부 — withGlobal: 전 기기 운영 중단(개발 모드)에도 멈출지 (재화가 오가는 기능은 true) */
export async function arcadeSuspended(db: Db, key: GachaMinigameKey, withGlobal = true): Promise<boolean> {
  const ops = await getGachaMachineOps(db);
  return (withGlobal && ops.suspended) || ops.suspendedMinigames.includes(key);
}

/** 텔레그램(HTML) + 로비 채팅 시스템 메시지 */
export async function announce(telegramHtml: string | null, lobbyText: string | null) {
  if (lobbyText) addLobbyChat('SYSTEM', lobbyText, Date.now(), true);
  if (!telegramHtml) return;
  try {
    const { token, chatId } = getTelegramConfig();
    if (!token || !chatId) return;
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: telegramHtml, parse_mode: 'HTML' }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    /* 공지 실패는 무시 */
  }
}

/** ISO 주차 (KST 월요일 00:00 시작) — 'YYYY-Www' */
export function kstWeekId(now = Date.now()): string {
  const d = new Date(now + KST_MS);
  const day = (d.getUTCDay() + 6) % 7; // 월=0
  const thursday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
/** 이번 주 월요일 00:00 KST (epoch ms) */
export function kstWeekStart(now = Date.now()): number {
  const d = new Date(now + KST_MS);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day) - KST_MS;
}
