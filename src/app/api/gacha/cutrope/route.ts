import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { getMachineDocId } from '@/constants/gacha';
import { CUT_DMG, CUT_HP_MAX, CUT_ROPE_MACHINES, cutRopeView, effectiveCutHp, loadCutRopes, type CutRopeDoc } from '@/lib/cutRope';

/**
 * 🧵 12-07 대형 뽑기 줄 끊기 — 줄 체력
 *  GET                       → { ropes: {17: view, 18: view} }
 *  POST {machineIndex, turnId, member, cid, grade} → 지금 내 턴(잠금)일 때만, 턴당 1번 깎는다.
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false }, { status: 500 });
  return NextResponse.json({ success: true, ropes: await loadCutRopes(db, Date.now()) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const machineIndex = Number(body?.machineIndex);
  const grade = String(body?.grade || '');
  const turnId = String(body?.turnId || '');
  const member = String(body?.member || '');
  if (!CUT_ROPE_MACHINES.includes(machineIndex) || !(grade in CUT_DMG) || !turnId || !member)
    return NextResponse.json({ success: false, message: '잘못된 요청' }, { status: 400 });
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false }, { status: 500 });
  const now = Date.now();
  const m = (await db.collection('gacha_machine').findOne({ _id: getMachineDocId(machineIndex) as any })) as any;
  const lock = m?.lock;
  const okTurn = lock?.turnId === turnId && lock?.member === member && !(lock?.cid && lock.cid !== body?.cid) && (!lock?.expiresAt || now <= lock.expiresAt + 20_000);
  if (!okTurn) return NextResponse.json({ success: false, message: '유효하지 않은 턴' }, { status: 409 });

  const id = `rope_${machineIndex}`;
  const cur = (await db.collection('cut_ropes').findOne({ _id: id as any })) as any as CutRopeDoc | null;
  if (cur?.lastTurnId === turnId) return NextResponse.json({ success: true, dup: true, rope: cutRopeView(cur, now) });
  const before = effectiveCutHp(cur, now);
  const dmg = CUT_DMG[grade];
  let hp = Math.round((before + dmg) * 100) / 100;
  const snapped = dmg > 0 && hp >= CUT_HP_MAX - 0.01;
  if (snapped) hp = 0; // 끊김 → 다음 인형은 새 줄
  // MISS 는 회복 시계를 건드리지 않는다 (지금까지 회복된 양은 체력에 반영해서 저장)
  const lastHitAt = dmg > 0 ? now : cur?.lastHitAt || now;
  const store = dmg > 0 ? hp : cur ? Math.round((cur.hp) * 100) / 100 : 0;
  await db.collection('cut_ropes').updateOne(
    { _id: id as any },
    { $set: { machineIndex, hp: snapped ? 0 : store, lastHitAt, lastTurnId: turnId, updatedAt: now } },
    { upsert: true }
  );
  const after = (await db.collection('cut_ropes').findOne({ _id: id as any })) as any as CutRopeDoc;
  return NextResponse.json({ success: true, before, grade, snapped, rope: cutRopeView(after, now) });
}
