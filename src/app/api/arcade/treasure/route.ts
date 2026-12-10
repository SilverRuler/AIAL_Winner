import { NextRequest } from 'next/server';
import { randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate } from '@/lib/arcade';
import { getLobbyPositions, addLobbyChat } from '@/lib/lobbyHub';
import { grantGachaTickets, isAdminAuthorized, recordGachaLog } from '@/lib/gachaServer';

/**
 * 🎁 로비 보물(선물상자) 줍기 (2026-12-06)
 *  - 한국 시간 09~24시에 하루 최대 8번, 30~90분 간격으로 로비 어딘가에 선물상자가 떨어진다 (10분 지나면 사라짐).
 *  - 먼저 걸어가서 주운 사람이 가챠권 1~3장 (60% 1장 · 30% 2장 · 10% 3장).
 *  - 줍기 판정: 서버가 받은 내 캐릭터 위치(3초 이내)가 상자에서 1.3m 안.
 *  GET → { gift: {id,x,z,expiresAt} | null, last: {member,reward,at} | null }
 *  POST {action:'pickup', id} · {action:'spawn'} (관리자: 바로 떨어뜨리기)
 */
export const dynamic = 'force-dynamic';
const DAILY_MAX = 8;
const LIFE_MS = 10 * 60_000;
const PICK_DIST = 1.3;
// 통로·광장 쪽 시야가 탁 트인 빈자리만 엄선 (기계 뒤/기둥/트리/구석 사각지대 제거)
const SPOTS0: [number, number][] = [
  [-7.0, 1.4], [-7.0, -1.4], [-3.8, 0.0],
  [-3.2, 2.3], [-0.6, 2.4], [1.8, 2.4],
  [-2.8, -2.5], [-0.4, -2.5], [2.0, -2.5],
  [3.8, 0.8], [3.8, -1.0], [5.6, 0.0], [5.6, -2.0],
  [-3.6, 4.0], [-1.5, -4.4], [1.5, -4.4],
];
// 12-08 로비 1.3배 확장
const SPOTS: [number, number][] = SPOTS0.map(([x, z]) => [Math.round(x * 1.3 * 100) / 100, Math.round(z * 1.3 * 100) / 100]);
type Gift = { id: string; x: number; z: number; spawnAt: number; expiresAt: number };
type State = { _id: string; active: Gift | null; nextAt: number; date: string; count: number; last: { member: string; reward: number; at: number } | null };
const kstHour = (now: number) => new Date(now + 9 * 3600_000).getUTCHours();
/** 12-07 로그용 KST HH:MM */
const kstHm = (t: number) => new Date(t + 9 * 3600_000).toISOString().slice(11, 16);
const rand = (a: number, b: number) => a + randomInt(0, 1_000_000) / 1_000_000 * (b - a);

async function state(db: any, now: number): Promise<State> {
  const col = db.collection('lobby_events');
  let s = (await col.findOne({ _id: 'treasure' })) as State | null;
  if (!s) {
    s = { _id: 'treasure', active: null, nextAt: now + rand(5, 20) * 60_000, date: kstDate(now), count: 0, last: null };
    await col.updateOne({ _id: 'treasure' }, { $setOnInsert: s }, { upsert: true });
  }
  if (s.date !== kstDate(now)) {
    await col.updateOne({ _id: 'treasure' }, { $set: { date: kstDate(now), count: 0 } });
    s.date = kstDate(now);
    s.count = 0;
  }
  if (s.active && s.active.expiresAt < now) {
    const next = now + rand(30, 90) * 60_000;
    const gone = await col.updateOne({ _id: 'treasure', 'active.id': s.active.id }, { $set: { active: null, nextAt: next } });
    // 🔔 12-07 알림: 아무도 못 주워 사라짐 (한 번만)
    if (gone.modifiedCount) await recordGachaLog(db, { type: 'treasure_expire' as any, member: 'SYSTEM', message: `🎁 [로비 선물] ${kstHm(s.active.spawnAt || s.active.expiresAt - LIFE_MS)}에 떨어진 선물상자를 아무도 줍지 않아 ${kstHm(s.active.expiresAt)}에 사라졌어요`, meta: { id: s.active.id }, createdAt: now }).catch(() => {});
    s.active = null;
    s.nextAt = next;
  }
  const h = kstHour(now);
  if (!s.active && now >= s.nextAt && h >= 9 && s.count < DAILY_MAX) await spawn(db, s, now);
  return s;
}

async function spawn(db: any, s: State, now: number, forceRelocate = false) {
  const prev = s.active;
  const candidates = prev
    ? SPOTS.filter(([sx, sz]) => Math.hypot(sx - prev.x, sz - prev.z) >= 2.0)
    : SPOTS;
  const pool = candidates.length ? candidates : SPOTS;
  const [x, z] = pool[randomInt(0, pool.length)];
  const gift: Gift = { id: `gift_${now}_${randomInt(1000, 9999)}`, x: x + rand(-0.25, 0.25), z: z + rand(-0.25, 0.25), spawnAt: now, expiresAt: now + LIFE_MS };
  if (forceRelocate) {
    await db.collection('lobby_events').updateOne(
      { _id: 'treasure' },
      { $set: { active: gift }, ...(prev ? {} : { $inc: { count: 1 } }) }
    );
    s.active = gift;
    if (!prev) s.count++;
    addLobbyChat('🎁', prev ? '관리자가 선물상자 위치를 새로 옮겼어요! 로비에서 찾아보세요 🎁' : '로비 어딘가에 선물상자가 떨어졌어요! 먼저 줍는 사람이 가챠권을 받아요 🎁', now, true);
    await recordGachaLog(db, { type: 'treasure_spawn' as any, member: 'ADMIN', message: `🎁 [로비 선물] ${kstHm(now)} 관리자가 선물상자를 ${prev ? '재배치' : '드랍'}했습니다`, meta: { id: gift.id, x: gift.x, z: gift.z }, createdAt: now }).catch(() => {});
    return;
  }
  const r = await db.collection('lobby_events').updateOne({ _id: 'treasure', active: null }, { $set: { active: gift }, $inc: { count: 1 } });
  if (r.modifiedCount) {
    s.active = gift;
    s.count++;
    addLobbyChat('🎁', '로비 어딘가에 선물상자가 떨어졌어요! 먼저 줍는 사람이 가챠권을 받아요 🎁', now, true);
    await recordGachaLog(db, { type: 'treasure_spawn' as any, member: 'SYSTEM', message: `🎁 [로비 선물] ${kstHm(now)} 로비 어딘가에 선물상자(가챠권 1~3장)가 떨어졌어요! ${kstHm(gift.expiresAt)}까지 먼저 줍는 사람이 가져가요`, meta: { id: gift.id }, createdAt: now }).catch(() => {});
  }
}

const pub = (s: State) => ({
  gift: s.active ? { id: s.active.id, x: Math.round(s.active.x * 100) / 100, z: Math.round(s.active.z * 100) / 100, expiresAt: s.active.expiresAt } : null,
  last: s.last,
});

export async function GET() {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false }, 500);
  const now = Date.now();
  const s = await state(db, now);
  return jsonNoStore({ success: true, ...pub(s), now });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false }, 500);
  const now = Date.now();
  if (body?.action === 'spawn' || body?.action === 'relocate') {
    if (!isAdminAuthorized(request, body)) return jsonNoStore({ success: false, message: '관리자만 할 수 있어요.' }, 401);
    const s = await state(db, now);
    const force = body?.action === 'relocate' || Boolean(body?.force);
    if (force || !s.active) await spawn(db, s, now, force);
    return jsonNoStore({ success: true, ...pub(await state(db, now)) });
  }
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const me = auth.member;
  if (body?.action !== 'pickup') return jsonNoStore({ success: false }, 400);
  const s = await state(db, now);
  const g = s.active;
  if (!g || g.id !== String(body.id || '')) return jsonNoStore({ success: false, message: '이미 누군가 주웠거나 사라졌어요.', ...pub(s) }, 409);
  const pos = getLobbyPositions(now).find((p) => p.member === me);
  if (!pos || now - pos.at > 3000 || Math.hypot(pos.x - g.x, pos.z - g.z) > PICK_DIST)
    return jsonNoStore({ success: false, message: '선물상자에 더 가까이 가 주세요.', far: true }, 409);
  const roll = randomInt(0, 100);
  const reward = roll < 60 ? 1 : roll < 90 ? 2 : 3;
  const last = { member: me, reward, at: now };
  const r = await db.collection('lobby_events').updateOne(
    { _id: 'treasure' as any, 'active.id': g.id },
    { $set: { active: null, last, nextAt: now + rand(30, 90) * 60_000 } }
  );
  if (!r.modifiedCount) return jsonNoStore({ success: false, message: '한발 늦었어요! 누군가 먼저 주웠어요.' }, 409);
  await grantGachaTickets(db, me, reward);
  await recordGachaLog(db, { type: 'treasure' as any, member: me, message: `🎁 [로비 선물] ${me}님이 ${kstHm(g.spawnAt || g.expiresAt - LIFE_MS)}에 떨어진 선물상자를 ${kstHm(now)}에 주워 가챠권 +${reward}장`, meta: { id: g.id, reward }, createdAt: now });
  addLobbyChat('🎁', `${me}님이 선물상자를 주워 가챠권 +${reward}장을 받았어요! 🎉`, now, true);
  return jsonNoStore({ success: true, reward, gift: null, last });
}
