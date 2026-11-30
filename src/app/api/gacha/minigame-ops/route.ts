import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import {
  GACHA_MINIGAME_KEYS,
  GACHA_MINIGAME_LABELS,
  GachaMinigameKey,
  getGachaMachineOps,
  isAdminAuthorized,
  recordGachaLog,
  setMinigameSuspended,
} from '@/lib/gachaServer';

/**
 * GET  /api/gacha/minigame-ops → 현재 미니게임별 운영 중단 상태 조회 (인증 불필요, 클라이언트 표시용)
 * POST /api/gacha/minigame-ops { key, suspended } → 개별 미니게임 운영 중단/재개 (관리자 전용)
 */
export async function GET() {
  try {
    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    }
    const ops = await getGachaMachineOps(db);
    return NextResponse.json(
      {
        success: true,
        suspended: ops.suspended,
        suspendedMinigames: ops.suspendedMinigames,
        labels: GACHA_MINIGAME_LABELS,
      },
      { headers: { 'Cache-Control': 'private, no-cache, no-store, must-revalidate' } }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: '미니게임 운영 상태 조회 실패', error: error.message },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));

    if (!isAdminAuthorized(request, body)) {
      return NextResponse.json({ success: false, message: '관리자 인증에 실패했습니다.' }, { status: 401 });
    }

    const key = String(body?.key || '') as GachaMinigameKey;
    if (!GACHA_MINIGAME_KEYS.includes(key)) {
      return NextResponse.json(
        { success: false, message: `key는 ${GACHA_MINIGAME_KEYS.join(' / ')} 중 하나여야 합니다.` },
        { status: 400 }
      );
    }
    const suspended = Boolean(body?.suspended);

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    }

    const ops = await setMinigameSuspended(db, key, suspended, 'admin_api');
    const label = GACHA_MINIGAME_LABELS[key];

    await recordGachaLog(db, {
      type: 'admin_ops',
      member: 'SYSTEM',
      message: suspended
        ? `🛠️ [운영] ${label} 운영 중단(점검중) 전환`
        : `✅ [운영] ${label} 운영 재개`,
      meta: { key, suspended, suspendedMinigames: ops.suspendedMinigames },
    });

    return NextResponse.json({
      success: true,
      key,
      label,
      suspended,
      suspendedMinigames: ops.suspendedMinigames,
      message: suspended ? `${label}을 운영 중단했습니다.` : `${label}을 운영 재개했습니다.`,
    });
  } catch (error: any) {
    console.error('Failed to update minigame ops:', error);
    return NextResponse.json(
      { success: false, message: '미니게임 운영 상태 변경 실패', error: error.message },
      { status: 500 }
    );
  }
}
