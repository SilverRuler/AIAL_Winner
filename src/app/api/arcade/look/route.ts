/**
 * 👗 로비 아바타 꾸미기 (치장실) — 2026-12-05
 *  - GET            → 전체 멤버의 꾸미기 { looks: { 멤버: look } } (로비에서 캐릭터 그리기용, 10초 캐시)
 *  - POST {member, cid, look} → 내 꾸미기 저장 (그 멤버로 인증된 화면 또는 관리자만)
 *  - 어깨 위 피규어(pet)는 도감에서 1번 이상 얻은 칸만 고를 수 있다.
 *  - 꾸미기는 무료 (재화 없음). 값은 정해진 목록/색(#rrggbb)만 저장한다.
 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, jsonNoStore } from '@/lib/arcade';
import { winKey } from '../profile/route';

export const dynamic = 'force-dynamic';

const LOOK_OPTIONS: Record<string, readonly string[]> = {
  hairStyle: ['short', 'long', 'spiky', 'bun', 'mohawk', 'twin', 'ponytail', 'afro', 'bald'],
  eyes: ['dot', 'happy', 'wink', 'star', 'sleepy', 'heart'],
  eyewear: ['none', 'glasses', 'sunglasses', 'goggles', 'monocle'],
  face: ['none', 'blush', 'mustache', 'mask', 'bandaid', 'smile'],
  hat: ['none', 'cap', 'beanie', 'crown', 'tophat', 'party', 'cat', 'halo', 'bunny', 'headphones', 'ribbon', 'horns'],
  topStyle: ['tee', 'hoodie', 'suit', 'dress', 'stripe', 'overalls'],
  neck: ['none', 'scarf', 'tie', 'bowtie', 'necklace', 'medal'],
  gloves: ['none', 'gloves', 'mittens', 'boxing'],
  hand: ['none', 'balloon', 'sword', 'wand', 'flag', 'icecream', 'lightstick', 'umbrella'],
  shoes: ['basic', 'sneakers', 'boots', 'heels', 'slippers'],
  back: ['none', 'cape', 'wings', 'backpack', 'tail', 'devilwings', 'guitar'],
};
const COLOR_KEYS = ['skin', 'hair', 'hatColor', 'top', 'neckColor', 'glovesColor', 'pants', 'shoesColor', 'backColor'];
const PET_RE = /^(m\d{1,2}|slot777|medal_(see|ggobu|fire))$/;

function sanitize(raw: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, list] of Object.entries(LOOK_OPTIONS)) if (typeof raw[k] === 'string' && list.includes(raw[k])) out[k] = raw[k];
  for (const k of COLOR_KEYS) if (typeof raw[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw[k])) out[k] = raw[k].toLowerCase();
  if (typeof raw.pet === 'string' && PET_RE.test(raw.pet)) out.pet = raw.pet;
  return out;
}

const g = globalThis as unknown as { __aialLooks?: { at: number; looks: Record<string, Record<string, string>> } };

export async function GET() {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  if (!g.__aialLooks || Date.now() - g.__aialLooks.at > 10_000) {
    const docs = (await db.collection('lobby_looks').find({}).toArray()) as any[];
    const looks: Record<string, Record<string, string>> = {};
    for (const d of docs) looks[String(d._id)] = d.look || {};
    g.__aialLooks = { at: Date.now(), looks };
  }
  return jsonNoStore({ success: true, looks: g.__aialLooks.looks, options: LOOK_OPTIONS });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const look = sanitize(body?.look);
  if (look.pet) {
    const wins = await db.collection('gacha_wins').find({ member: auth.member }, { projection: { boxId: 1, boxLabel: 1 } }).toArray();
    if (!wins.some((w) => winKey(w) === look.pet)) return jsonNoStore({ success: false, message: '도감에서 얻은 피규어만 어깨에 올릴 수 있어요.' }, 403);
  }
  const now = Date.now();
  await db.collection('lobby_looks').updateOne({ _id: auth.member as any }, { $set: { look, updatedAt: now } }, { upsert: true });
  if (g.__aialLooks) g.__aialLooks.looks[auth.member] = look;
  return jsonNoStore({ success: true, look });
}
