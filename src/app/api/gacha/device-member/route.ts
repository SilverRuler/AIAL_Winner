import { NextRequest } from 'next/server';
import { createHash } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { getClientIp } from '@/lib/ip';
import { isMemberName, jsonNoStore } from '@/lib/arcade';

/**
 * 📌 기기별 "내 멤버" 기억 (2026-12-06)
 *  - 가챠 화면에서 직접 고른 멤버를 기기 id(cid) + 브라우저 지문(User-Agent·IP 해시)에 묶어 둔다.
 *  - 다음 접속 때 이 값이 URL ?member= 나 위너 사이트에서 넘어온 값보다 우선한다.
 *  - GET ?cid= → { member }  (cid 우선, 없으면 UA+IP 지문)
 *  - POST { cid, member }   (직접 고를 때만 호출)
 */
export const dynamic = 'force-dynamic';
const COL = 'gacha_device_members';
const uaKey = (req: NextRequest) =>
  'ua:' + createHash('sha256').update(`${req.headers.get('user-agent') || ''}|${getClientIp(req)}`).digest('hex').slice(0, 32);
const cidOk = (c: unknown): c is string => typeof c === 'string' && /^[\w-]{8,64}$/.test(c);

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false }, 500);
  const cid = request.nextUrl.searchParams.get('cid');
  const col = db.collection(COL);
  let doc: any = cidOk(cid) ? await col.findOne({ _id: ('cid:' + cid) as any }) : null;
  let via = 'cid';
  if (!doc) {
    doc = await col.findOne({ _id: uaKey(request) as any });
    via = 'ua';
  }
  const member = doc && isMemberName(doc.member) ? doc.member : null;
  return jsonNoStore({ success: true, member, via: member ? via : null });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const member = body?.member;
  if (!isMemberName(member)) return jsonNoStore({ success: false, message: '멤버가 올바르지 않아요.' }, 400);
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false }, 500);
  const now = Date.now();
  const ua = (request.headers.get('user-agent') || '').slice(0, 300);
  const col = db.collection(COL);
  const ops = [col.updateOne({ _id: uaKey(request) as any }, { $set: { member, ua, updatedAt: now } }, { upsert: true })];
  if (cidOk(body?.cid)) ops.push(col.updateOne({ _id: ('cid:' + body.cid) as any }, { $set: { member, ua, updatedAt: now } }, { upsert: true }));
  await Promise.all(ops);
  return jsonNoStore({ success: true, member });
}
