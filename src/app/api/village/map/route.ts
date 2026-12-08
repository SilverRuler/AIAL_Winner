/** 🧱 블록 마을 🗺️ 전체 맵 — GET (칸마다 가장 위 블록) */
import { getDatabase } from '@/lib/mongodb';
import { jsonNoStore } from '@/lib/arcade';
import { ensureVillage, topMap, vs } from '@/lib/village';

export const dynamic = 'force-dynamic';

export async function GET() {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  await ensureVillage(db);
  return jsonNoStore({ success: true, seq: vs().seq, ...topMap() });
}
