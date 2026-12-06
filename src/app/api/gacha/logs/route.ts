import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { LOG_ARCHIVE, LOG_MACHINE_VIEW_MAX } from '@/lib/gachaLogArchive';

export const dynamic = 'force-dynamic';

/**
 * 가챠 최근 상황 로그
 *  - (기본)          전체 최근 상황 — gacha_logs (최근 3일, 나머지는 gacha_logs_archive 로 옮겨짐)
 *  - ?machine=N      기기별 최근 상황 — 최대 100건까지만 (12-07)
 *  - ?member=이름    👤 개인 상황 — 그 사람 로그 전부 (최근 → 보관함까지 이어서, 개수 제한 없음) (12-07)
 */
const projection = { id: 1, type: 1, member: 1, message: 1, createdAt: 1, 'meta.machineIndex': 1 };
const fmt = (doc: any) => ({
  id: doc.id || String(doc._id),
  type: doc.type || 'info',
  member: doc.member || 'SYSTEM',
  message: doc.message || '',
  createdAt: typeof doc.createdAt === 'number' ? doc.createdAt : 0,
  machineIndex: typeof doc.meta?.machineIndex === 'number' ? doc.meta.machineIndex : undefined,
});

export async function GET(request: NextRequest) {
  try {
    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    }

    const { searchParams } = new URL(request.url);
    const pageRaw = Number(searchParams.get('page') || '1');
    const limitRaw = Number(searchParams.get('limit') || '10');
    const machineRaw = searchParams.get('machine');
    const machineIdx = machineRaw !== null && /^\d+$/.test(machineRaw) ? Number(machineRaw) : undefined;
    const member = (searchParams.get('member') || '').trim().slice(0, 40);
    const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
    const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(50, Math.floor(limitRaw)) : 10;
    const skip = (page - 1) * limit;
    const live = db.collection('gacha_logs');

    let totalCount = 0;
    let rawLogs: any[] = [];
    if (member) {
      // 개인 상황: 최근(gacha_logs) 다음에 보관함(gacha_logs_archive). 보관함은 항상 더 오래된 로그라 이어 붙이면 시간순이 맞다.
      const filter = { member };
      const arch = db.collection(LOG_ARCHIVE);
      const [c1, c2] = await Promise.all([live.countDocuments(filter), arch.countDocuments(filter)]);
      totalCount = c1 + c2;
      if (skip < c1) {
        rawLogs = await live.find(filter, { projection }).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray();
      }
      if (rawLogs.length < limit && skip + rawLogs.length < totalCount) {
        const archSkip = Math.max(0, skip - c1);
        const more = await arch.find(filter, { projection }).sort({ createdAt: -1, _id: -1 }).skip(archSkip).limit(limit - rawLogs.length).toArray();
        rawLogs = rawLogs.concat(more);
      }
    } else {
      const filter = machineIdx !== undefined ? { 'meta.machineIndex': machineIdx } : {};
      const cap = machineIdx !== undefined ? LOG_MACHINE_VIEW_MAX : Infinity;
      totalCount = Math.min(cap, await live.countDocuments(filter));
      if (skip < totalCount) {
        rawLogs = await live
          .find(filter, { projection })
          .sort({ createdAt: -1, _id: -1 })
          .skip(skip)
          .limit(Math.min(limit, totalCount - skip))
          .toArray();
      }
    }

    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    return NextResponse.json(
      { success: true, logs: rawLogs.map(fmt), page, limit, totalCount, totalPages },
      { headers: { 'Cache-Control': 'private, no-cache, no-store, must-revalidate' } }
    );
  } catch (error: any) {
    console.error('Failed to get gacha logs:', error);
    return NextResponse.json(
      { success: false, message: '가챠 최근 상황 로그 조회 실패', error: error.message },
      { status: 500 }
    );
  }
}
