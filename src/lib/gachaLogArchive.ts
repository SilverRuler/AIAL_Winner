/**
 * 🗂️ 12-07 가챠 로그 정리
 *  - gacha_logs 에는 최근 3일만 둔다 (전체 최근 상황은 3일치만 보임).
 *  - 3일 지난 로그는 gacha_logs_archive 로 옮겨 그대로 보관 (지우지 않음). 개인 상황은 두 곳을 이어서 전부 보여준다.
 *  - 10분에 한 번 (state 요청 때) 1000건씩 옮긴다.
 */
import type { Db } from 'mongodb';

export const LOG_VIEW_DAYS = 3;
export const LOG_MACHINE_VIEW_MAX = 100;
export const LOG_ARCHIVE = 'gacha_logs_archive';
const RUN_EVERY_MS = 10 * 60 * 1000;
const g = globalThis as any;

export function archiveOldGachaLogsSoon(db: Db, now = Date.now()) {
  if (now - (g.__aialLogArchiveAt || 0) < RUN_EVERY_MS || g.__aialLogArchiveRunning) return;
  g.__aialLogArchiveAt = now;
  g.__aialLogArchiveRunning = true;
  archiveOldGachaLogs(db, now)
    .catch((e) => console.error('log archive', e))
    .finally(() => (g.__aialLogArchiveRunning = false));
}

export async function archiveOldGachaLogs(db: Db, now = Date.now()): Promise<number> {
  const cutoff = now - LOG_VIEW_DAYS * 86_400_000;
  const live = db.collection('gacha_logs');
  const arch = db.collection(LOG_ARCHIVE);
  if (!g.__aialLogArchiveIdx) {
    g.__aialLogArchiveIdx = true;
    await Promise.all([
      arch.createIndex({ createdAt: -1 }),
      arch.createIndex({ member: 1, createdAt: -1 }),
      live.createIndex({ member: 1, createdAt: -1 }),
      live.createIndex({ 'meta.machineIndex': 1, createdAt: -1 }),
    ]).catch(() => {});
  }
  let moved = 0;
  for (let round = 0; round < 50; round++) {
    const batch = await live.find({ createdAt: { $lt: cutoff } }).sort({ createdAt: 1 }).limit(1000).toArray();
    if (!batch.length) break;
    try {
      await arch.insertMany(batch, { ordered: false });
    } catch (e: any) {
      // 이미 옮겨진 것(중복 _id)은 무시 — 그 외 오류면 지우지 않고 멈춘다
      if (e?.code !== 11000 && !(e?.writeErrors || []).every((w: any) => w?.code === 11000)) throw e;
    }
    const ids = batch.map((d) => d._id);
    const del = await live.deleteMany({ _id: { $in: ids } });
    moved += del.deletedCount || 0;
  }
  if (moved) console.log(`[log archive] moved ${moved} logs older than ${LOG_VIEW_DAYS}d`);
  return moved;
}
