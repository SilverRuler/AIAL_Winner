/** 🧱 블록 마을 — 처음 입장: 청크 36개 + seq + 집 터 + 오늘 남은 블록 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { isMemberName, jsonNoStore } from '@/lib/arcade';
import { isAdminAuthorized } from '@/lib/gachaServer';
import { PLAZA, PLOTS, PLOT_SIZE, assignPlot, chunksB64, claimVillage, dailyInfo, ensureVillage, getInv, vs } from '@/lib/village';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  await ensureVillage(db);
  const sp = new URL(request.url).searchParams;
  const member = sp.get('member') || '';
  const cid = sp.get('cid') || '';
  const admin = isAdminAuthorized(request);
  let myPlot = -1, left: number | null = null, limit: number | null = null;
  let inv: Record<string, number> | null = null, extra: number | null = null;
  if (isMemberName(member)) {
    if (!admin && !claimVillage(member, cid)) return jsonNoStore({ success: false, message: `${member}님은 다른 기기에서 마을에 접속 중이에요.` }, 409);
    myPlot = await assignPlot(db, member);
    const d = await dailyInfo(db, member);
    left = Math.max(0, d.limit - d.placed); limit = d.limit;
    const iv = await getInv(db, member); inv = iv.inv; extra = iv.extra;
  }
  const st = vs();
  return jsonNoStore({
    success: true, seq: st.seq, chunks: chunksB64(),
    plots: PLOTS.map(([x0, z0], n) => ({ n: n + 1, x0, z0, x1: x0 + PLOT_SIZE - 1, z1: z0 + PLOT_SIZE - 1, member: st.plots[n] })),
    plaza: PLAZA, myPlot: myPlot >= 0 ? myPlot + 1 : null, left, limit, inv, extra, admin,
  });
}
