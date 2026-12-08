/** 🧱 블록 마을 — 1초 주기: 내 위치 보내고, since 이후 남들 편집 + 접속자 위치 받기 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { isMemberName, jsonNoStore } from '@/lib/arcade';
import { activePlayers, boardVer, chatsSince, claimVillage, ensureVillage, opsSince, savePos, setPlayer, vs } from '@/lib/village';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  await ensureVillage(db);
  const body = await request.json().catch(() => null);
  const member = String(body?.member || '');
  if (isMemberName(member)) {
    if (!claimVillage(member, String(body?.cid || ''))) return jsonNoStore({ success: false, kicked: true, message: `${member}님은 다른 기기에서 마을에 접속 중이에요.` }, 409);
    if (body?.pos) { setPlayer(member, body.pos); savePos(db, member).catch(() => {}); }
  }
  const { ops, resync } = opsSince(Number(body?.since) || 0);
  return jsonNoStore({ success: true, seq: vs().seq, resync, ops: ops.map((o) => ({ s: o.seq, x: o.x, y: o.y, z: o.z, b: o.b, m: o.member })), players: activePlayers().filter((p) => p.member !== member), chats: chatsSince(Number(body?.chatSince) || 0), boardVer: boardVer() });
}
