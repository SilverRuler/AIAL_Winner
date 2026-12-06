import { NextRequest, NextResponse } from 'next/server';
import { GACHA_MACHINE_COUNT } from '@/constants/gacha';
import { addCheer, CHEER_EMOJIS, getCheers } from '@/lib/gachaReplay';

export const dynamic = 'force-dynamic';

const validIdx = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= GACHA_MACHINE_COUNT + 9 ? n : -1; // 12-06 기계 19대: 17 = 메달 푸셔, 18~26 = 미니게임, 27·28 = #18 보아 핸콕 · #19 알베도 크레인 (웹 machineCheerChannel) · 26 = 레제 수영복(도어락), 17 = 메달 푸셔, 18~21 = 777·짱켄맨·파친코·룰렛, 22 = 얼티밋 홀덤, 24 = 다트, 25 = 란기쿠 인형(대형) 응원 채널
};

export async function GET(request: NextRequest) {
  const sp = new URL(request.url).searchParams;
  const idx = validIdx(sp.get('machineIndex'));
  if (idx < 0) return NextResponse.json({ success: false }, { status: 400 });
  const since = Number(sp.get('since')) || 0;
  return NextResponse.json({ success: true, now: Date.now(), cheers: getCheers(idx, since) });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const idx = validIdx(body?.machineIndex);
  const emoji = String(body?.emoji || '');
  const member = (typeof body?.member === 'string' && body.member.trim().slice(0, 20)) || '관전자';
  if (idx < 0 || !(CHEER_EMOJIS as readonly string[]).includes(emoji)) {
    return NextResponse.json({ success: false, message: '잘못된 응원입니다.' }, { status: 400 });
  }
  const ev = addCheer(idx, member, emoji);
  if (!ev) return NextResponse.json({ success: false, throttled: true }, { status: 429 });
  return NextResponse.json({ success: true, cheer: ev });
}
