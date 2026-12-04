import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { getGachaSharedRaw } from '@/lib/gachaStateCache';
import { formatMinigameWin, formatWin } from '@/lib/gachaWinFeed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/gacha/wins?offset=0&limit=10
 *  "최근 UFO 가챠 당첨 현황" 전체 목록 페이지 (SOL 당첨 + 미니게임 당첨, 최신순).
 *  state 와 같은 3초 공유 캐시를 쓰므로 DB 부담은 없다.
 */
export async function GET(request: NextRequest) {
  try {
    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    const sp = new URL(request.url).searchParams;
    const offset = Math.max(0, Math.floor(Number(sp.get('offset')) || 0));
    const limit = Math.min(50, Math.max(1, Math.floor(Number(sp.get('limit')) || 10)));
    const { allWinsRaw, minigameWinLogs } = await getGachaSharedRaw(db);
    const sol = (allWinsRaw as any[]).map((d) => ({ d, t: Number(d.createdAt) || 0, k: 0 }));
    const mini = (minigameWinLogs as any[]).map((d) => ({ d, t: typeof d.createdAt === 'number' ? d.createdAt : 0, k: 1 }));
    const merged = [...sol, ...mini].sort((a, b) => b.t - a.t);
    const items = merged.slice(offset, offset + limit).map((x) =>
      x.k === 0 ? { ...formatWin(x.d), kind: 'sol' } : { ...formatMinigameWin(x.d), kind: 'minigame' }
    );
    return NextResponse.json(
      { success: true, total: merged.length, offset, limit, items },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (e) {
    console.error('gacha wins feed error:', e);
    return NextResponse.json({ success: false, message: '당첨 목록 조회 실패' }, { status: 500 });
  }
}
