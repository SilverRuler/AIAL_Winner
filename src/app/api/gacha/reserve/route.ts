import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { MEMBERS } from '@/constants/members';
import { normalizeMachineIndex } from '@/constants/gacha';
import { getGachaMachineOps, getOrInitMachineState } from '@/lib/gachaServer';
import {
  joinReservation,
  leaveReservation,
  resolveReservationFor,
} from '@/lib/gachaReservation';

export const dynamic = 'force-dynamic';

/**
 * POST /api/gacha/reserve  { member, machineIndex, action: 'join' | 'leave' }
 * 누군가 플레이 중인 가챠판의 "다음 순번"을 예약/취소한다.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const member = String(body?.member || '').trim();
    const action = body?.action === 'leave' ? 'leave' : 'join';
    const machineIndex = normalizeMachineIndex(body?.machineIndex, 0);

    if (!member || !MEMBERS.some((m) => m.name === member)) {
      return NextResponse.json({ success: false, message: '유효한 활동 멤버를 선택해주세요.' }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    }

    const now = Date.now();
    const machine = await getOrInitMachineState(db, machineIndex);

    if (action === 'leave') {
      await leaveReservation(db, machineIndex, member);
      const reservation = await resolveReservationFor(db, machine, { now });
      return NextResponse.json({ success: true, machineIndex, reservation, serverNow: now });
    }

    const ops = await getGachaMachineOps(db);
    if (ops.suspended || (ops.suspendedMachines || []).includes(machineIndex)) {
      return NextResponse.json(
        { success: false, message: '운영 중단(점검중) 상태인 가챠판은 예약할 수 없습니다.' },
        { status: 503 }
      );
    }

    const current = await resolveReservationFor(db, machine, { now, touchMember: member });
    const lockLive = Boolean(machine.lock?.active && machine.lock.expiresAt && machine.lock.expiresAt > now);
    const heldByOther = Boolean(current.hold && current.hold.member !== member && current.hold.until > now);
    if (current.hold?.member === member) {
      return NextResponse.json({
        success: true,
        machineIndex,
        reservation: current,
        message: '지금 바로 시작할 수 있는 차례입니다!',
        serverNow: now,
      });
    }
    if (!lockLive && !heldByOther) {
      return NextResponse.json(
        { success: false, machineIndex, reservation: current, message: '지금 비어 있는 가챠판입니다. 바로 시작하세요!' },
        { status: 409 }
      );
    }

    await joinReservation(db, machineIndex, member);
    const reservation = await resolveReservationFor(db, machine, { now, touchMember: member });
    const pos = reservation.queue.indexOf(member) + 1;
    return NextResponse.json({
      success: true,
      machineIndex,
      reservation,
      message: pos > 0 ? `[${machineIndex + 1}번 가챠판] ${pos}번째로 예약되었습니다.` : '예약되었습니다.',
      serverNow: now,
    });
  } catch (error: any) {
    console.error('Failed to reserve gacha turn:', error);
    return NextResponse.json({ success: false, message: '예약 처리 중 오류가 발생했습니다.' }, { status: 500 });
  }
}
