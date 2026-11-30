import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { MEMBERS } from '@/constants/members';
import { getTelegramConfig, grantGachaTickets, recordGachaLog } from '@/lib/gachaServer';
import { getClientIp, normalizeIp } from '@/lib/ip';

export const dynamic = 'force-dynamic';

const ATTENDANCE_REWARD_TICKETS = 3;
const KST_OFFSET_MS = 9 * 3600 * 1000;

type AttendanceSlotKey = 'daily';

function getKstAttendanceWindow(nowMs: number): {
  kstDate: string;
  kstTime: string;
  hour: number;
  minute: number;
  activeWindow: AttendanceSlotKey | null;
  activeWindowLabel: string | null;
  nextWindowLabel: string;
} {
  const kst = new Date(nowMs + KST_OFFSET_MS);
  const yyyy = kst.getUTCFullYear();
  const mm = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(kst.getUTCDate()).padStart(2, '0');
  const hour = kst.getUTCHours();
  const minute = kst.getUTCMinutes();
  const second = kst.getUTCSeconds();

  const kstDate = `${yyyy}-${mm}-${dd}`;
  const kstTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;

  return {
    kstDate,
    kstTime,
    hour,
    minute,
    activeWindow: 'daily',
    activeWindowLabel: '일일 출석 (00:00~23:59)',
    nextWindowLabel: '내일 00:00~23:59',
  };
}

async function getTodayClaimedMembers(db: any, kstDate: string) {
  const docs = await db
    .collection('gacha_attendance')
    .find({ date: kstDate }, { projection: { member: 1, kstTime: 1, createdAt: 1 } })
    .toArray();
  const byMember = new Map<string, { member: string; kstTime: string; createdAt: number }>();
  for (const d of docs as any[]) {
    if (!d.member) continue;
    byMember.set(d.member, {
      member: d.member,
      kstTime: String(d.kstTime || ''),
      createdAt: Number(d.createdAt) || 0,
    });
  }
  return Array.from(byMember.values()).sort((a, b) => a.createdAt - b.createdAt || a.member.localeCompare(b.member, 'ko'));
}

function parseMonthParam(raw: string | null) {
  const now = new Date(Date.now() + KST_OFFSET_MS);
  const fallback = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const m = String(raw || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) return fallback;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (year < 2024 || year > 2100 || month < 1 || month > 12) return fallback;
  return `${m[1]}-${m[2]}`;
}

export async function GET(request: NextRequest) {
  try {
    const nowMs = Date.now();
    const info = getKstAttendanceWindow(nowMs);
    const db = await getDatabase();
    if (!db) {
      return NextResponse.json(
        { success: false, message: '데이터베이스 연결 실패' },
        { status: 500 }
      );
    }

    const url = new URL(request.url);
    if (url.searchParams.get('history') === '1') {
      const month = parseMonthParam(url.searchParams.get('month'));
      const docs = await db
        .collection('gacha_attendance')
        .find({ date: { $regex: `^${month}-` } }, { projection: { date: 1, member: 1, kstTime: 1, createdAt: 1 } })
        .toArray();
      const byDate: Record<string, Array<{ member: string; kstTime: string; createdAt: number }>> = {};
      for (const d of docs as any[]) {
        const date = String(d.date || '');
        const member = String(d.member || '');
        if (!date || !member) continue;
        if (!byDate[date]) byDate[date] = [];
        if (!byDate[date].some((r) => r.member === member)) {
          byDate[date].push({ member, kstTime: String(d.kstTime || ''), createdAt: Number(d.createdAt) || 0 });
        }
      }
      for (const k of Object.keys(byDate)) byDate[k].sort((a, b) => a.createdAt - b.createdAt || a.member.localeCompare(b.member, 'ko'));
      return NextResponse.json(
        { success: true, month, byDate },
        { headers: { 'Cache-Control': 'private, no-cache, no-store, must-revalidate' } }
      );
    }

    const claimedRecords = await getTodayClaimedMembers(db, info.kstDate);
    const claimedMembers = claimedRecords.map((r) => r.member);

    return NextResponse.json(
      {
        success: true,
        serverNow: nowMs,
        kstDate: info.kstDate,
        kstTime: info.kstTime,
        activeWindow: info.activeWindow,
        activeWindowLabel: info.activeWindowLabel,
        nextWindowLabel: info.nextWindowLabel,
        rewardTickets: ATTENDANCE_REWARD_TICKETS,
        claimedMembers,
        claimedRecords,
        claimedMorning: claimedMembers,
        claimedAfternoon: [],
      },
      {
        headers: {
          'Cache-Control': 'private, no-cache, no-store, must-revalidate',
        },
      }
    );
  } catch (error: any) {
    console.error('Failed to get attendance state:', error);
    return NextResponse.json(
      { success: false, message: '출석보상 정보 조회 실패', error: error.message },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const member = String(body?.member || '').trim();

    if (!member || !MEMBERS.some((m) => m.name === member)) {
      return NextResponse.json(
        { success: false, message: '올바른 유저 닉네임을 선택해주세요.' },
        { status: 400 }
      );
    }

    const nowMs = Date.now();
    const info = getKstAttendanceWindow(nowMs);

    if (!info.activeWindow || !info.activeWindowLabel) {
      return NextResponse.json(
        {
          success: false,
          message: `출석보상은 매일 00:00~23:59 (KST)에 받을 수 있습니다. (현재 ${info.kstTime})`,
          serverNow: nowMs,
          kstTime: info.kstTime,
          activeWindow: null,
        },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json(
        { success: false, message: '데이터베이스 연결 실패' },
        { status: 500 }
      );
    }

    const docId = `att_${info.kstDate}_daily_${member}`;
    const rawIp = getClientIp(request);
    const clientIp = normalizeIp(rawIp) || rawIp || '';

    try {
      await db.collection('gacha_attendance').insertOne({
        _id: docId as any,
        id: docId,
        date: info.kstDate,
        slot: 'daily',
        member,
        ticketsGranted: ATTENDANCE_REWARD_TICKETS,
        ip: clientIp,
        kstTime: info.kstTime,
        createdAt: nowMs,
      });
    } catch (err: any) {
      if (err?.code === 11000) {
        return NextResponse.json(
          {
            success: false,
            message: `${member}님은 오늘 이미 출석보상을 받으셨습니다!`,
          },
          { status: 409 }
        );
      }
      throw err;
    }

    const newTickets = await grantGachaTickets(db, member, ATTENDANCE_REWARD_TICKETS);
    await recordGachaLog(db, {
      type: 'attendance',
      member,
      message: `📅 [출석보상] ${member}님이 일일 출석으로 가챠권 +${ATTENDANCE_REWARD_TICKETS}장을 받았습니다! (보유 ${newTickets}장)`,
      meta: {
        date: info.kstDate,
        slot: 'daily',
        ticketsGranted: ATTENDANCE_REWARD_TICKETS,
        newTickets,
        ip: clientIp,
      },
      createdAt: nowMs,
    });

    try {
      const { token: teleToken, chatId: teleChatId } = getTelegramConfig();
      if (teleToken && teleChatId) {
        const telegramText =
          `📅 <b>[AIAL Winner] 출석보상 알림</b>\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `👤 <b>출석 멤버:</b> <b>${member}</b>\n` +
          `🎟️ <b>지급된 가챠권:</b> +${ATTENDANCE_REWARD_TICKETS}장 (보유 ${newTickets}장)\n` +
          `⏰ <b>출석 시각:</b> ${info.kstDate} ${info.kstTime} (KST)\n` +
          `━━━━━━━━━━━━━━━━━━`;
        const teleResp = await fetch(`https://api.telegram.org/bot${teleToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: teleChatId, text: telegramText, parse_mode: 'HTML' }),
          signal: AbortSignal.timeout(5000),
        });
        if (!teleResp.ok) {
          console.warn('Telegram attendance alert failed:', await teleResp.text());
        }
      }
    } catch (teleErr) {
      console.error('Telegram attendance alert error:', teleErr);
    }

    const claimedRecords = await getTodayClaimedMembers(db, info.kstDate);
    const claimedMembers = claimedRecords.map((r) => r.member);

    return NextResponse.json({
      success: true,
      message: `🎉 ${member}님 출석보상 완료! 가챠권 +${ATTENDANCE_REWARD_TICKETS}장이 지급되었습니다. (보유 ${newTickets}장)`,
      member,
      ticketsGranted: ATTENDANCE_REWARD_TICKETS,
      newTickets,
      slot: 'daily',
      slotLabel: info.activeWindowLabel,
      claimedMembers,
      claimedRecords,
      claimedMorning: claimedMembers,
      claimedAfternoon: [],
    });
  } catch (error: any) {
    console.error('Failed to claim attendance reward:', error);
    return NextResponse.json(
      { success: false, message: '출석보상 지급 처리 중 오류가 발생했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
