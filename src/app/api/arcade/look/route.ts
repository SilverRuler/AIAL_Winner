/**
 * 👗 로비 아바타 꾸미기 (치장실) — 2026-12-05
 *  - GET            → 전체 멤버의 꾸미기 { looks: { 멤버: look } } (로비에서 캐릭터 그리기용, 10초 캐시) + 특별 아이템 목록
 *  - GET ?member=X  → 위 + 그 멤버가 산 아이템(owned)·해금한 업적(unlocked)
 *  - POST {member, cid, look}                 → 내 꾸미기 저장 (그 멤버로 인증된 화면 또는 관리자만)
 *  - POST {member, cid, action:'buy', item}   → 🛒 가챠권으로 특별 아이템 구매 (한 번 사면 계속 사용)
 *  - 어깨 위 피규어(pet)는 도감에서 1번 이상 얻은 칸만 고를 수 있다.
 *  - 기본 아이템은 무료. 특별 아이템은 업적 해금(🏆) 또는 가챠권 구매(🎟️)로만 착용 가능.
 *    (SOL 은 실제 지급 보상이라 상점에 쓰지 않는다)
 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, spendTickets } from '@/lib/arcade';
import { recordGachaLog } from '@/lib/gachaServer';
import { ACHIEVEMENTS, unlockedAchievementIds, winKey } from '../profile/route';

export const dynamic = 'force-dynamic';

const LOOK_OPTIONS: Record<string, readonly string[]> = {
  hairStyle: ['short', 'long', 'spiky', 'bun', 'mohawk', 'twin', 'ponytail', 'afro', 'bald'],
  eyes: ['dot', 'happy', 'wink', 'star', 'sleepy', 'heart'],
  eyewear: ['none', 'glasses', 'sunglasses', 'goggles', 'monocle', 'vr', 'heartglasses'],
  face: ['none', 'blush', 'mustache', 'mask', 'bandaid', 'smile'],
  hat: ['none', 'cap', 'beanie', 'crown', 'tophat', 'party', 'cat', 'halo', 'bunny', 'headphones', 'ribbon', 'horns', 'chef', 'goldcrown', 'sprout', 'wizard', 'santa', 'viking'],
  topStyle: ['tee', 'hoodie', 'suit', 'dress', 'stripe', 'overalls'],
  neck: ['none', 'scarf', 'tie', 'bowtie', 'necklace', 'medal', 'silvermedal'],
  gloves: ['none', 'gloves', 'mittens', 'boxing', 'goldgloves'],
  hand: ['none', 'balloon', 'sword', 'wand', 'flag', 'icecream', 'lightstick', 'umbrella', 'trophy', 'net', 'coinbag', 'crystal', 'microphone'],
  shoes: ['basic', 'sneakers', 'boots', 'heels', 'slippers', 'goldshoes', 'rollerskates'],
  back: ['none', 'cape', 'wings', 'backpack', 'tail', 'devilwings', 'guitar', 'rainbowwings', 'pokeball', 'jetpack', 'dragonwings'],
};
/** 특별 아이템 "칸:값" → 업적 해금(ach) 또는 가챠권 가격(price) */
const LOOK_SPECIAL: Record<string, { ach?: string; price?: number }> = {
  'hat:chef': { ach: 'meal_5' },
  'hat:goldcrown': { ach: 'meal_10' },
  'hand:trophy': { ach: 'meal_20' },
  'neck:silvermedal': { ach: 'runner_up' },
  'hat:sprout': { ach: 'regular' },
  'shoes:goldshoes': { ach: 'attend' },
  'hand:net': { ach: 'double' },
  'back:pokeball': { ach: 'milpan' },
  'gloves:goldgloves': { ach: 'gold' },
  'back:rainbowwings': { ach: 'rainbow' },
  'hand:coinbag': { ach: 'medal' },
  'eyewear:vr': { ach: 'collector' },
  'hand:crystal': { ach: 'prophet' },
  'back:jetpack': { ach: 'investor' },
  'hat:santa': { price: 2 },
  'hat:wizard': { price: 3 },
  'hat:viking': { price: 3 },
  'eyewear:heartglasses': { price: 2 },
  'hand:microphone': { price: 2 },
  'shoes:rollerskates': { price: 4 },
  'back:dragonwings': { price: 6 },
};
const COLOR_KEYS = ['skin', 'hair', 'hatColor', 'top', 'neckColor', 'glovesColor', 'pants', 'shoesColor', 'backColor'];
const PET_RE = /^(m\d{1,2}|slot777|bigdoll|bigreze|medal_(see|ggobu|fire))$/;

function sanitize(raw: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, list] of Object.entries(LOOK_OPTIONS)) if (typeof raw[k] === 'string' && list.includes(raw[k])) out[k] = raw[k];
  for (const k of COLOR_KEYS) if (typeof raw[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw[k])) out[k] = raw[k].toLowerCase();
  if (typeof raw.pet === 'string' && PET_RE.test(raw.pet)) out.pet = raw.pet;
  return out;
}

const specialCatalog = () =>
  Object.entries(LOOK_SPECIAL).map(([item, v]) => ({
    item,
    ...(v.price ? { price: v.price } : {}),
    ...(v.ach ? { ach: v.ach, achLabel: ACHIEVEMENTS.find((a) => a.id === v.ach)?.label || '', achDesc: ACHIEVEMENTS.find((a) => a.id === v.ach)?.desc || '' } : {}),
  }));

const g = globalThis as unknown as { __aialLooks?: { at: number; looks: Record<string, Record<string, string>> } };

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  if (!g.__aialLooks || Date.now() - g.__aialLooks.at > 10_000) {
    const docs = (await db.collection('lobby_looks').find({}).toArray()) as any[];
    const looks: Record<string, Record<string, string>> = {};
    for (const d of docs) looks[String(d._id)] = d.look || {};
    g.__aialLooks = { at: Date.now(), looks };
  }
  const member = new URL(request.url).searchParams.get('member') || '';
  let mine: { owned: string[]; unlocked: string[] } | undefined;
  if (isMemberName(member)) {
    const [doc, unlocked] = await Promise.all([db.collection('lobby_looks').findOne({ _id: member as any }), unlockedAchievementIds(db, member)]);
    mine = { owned: Array.isArray((doc as any)?.owned) ? (doc as any).owned : [], unlocked: [...unlocked] };
  }
  return jsonNoStore({ success: true, looks: g.__aialLooks.looks, options: LOOK_OPTIONS, special: specialCatalog(), ...(mine || {}) });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  const doc = (await db.collection('lobby_looks').findOne({ _id: auth.member as any })) as any;
  const owned: string[] = Array.isArray(doc?.owned) ? doc.owned : [];

  // 🛒 구매
  if (body?.action === 'buy') {
    const item = String(body.item || '');
    const sp = LOOK_SPECIAL[item];
    if (!sp?.price) return jsonNoStore({ success: false, message: '살 수 없는 아이템이에요.' }, 400);
    if (owned.includes(item)) return jsonNoStore({ success: true, owned, message: '이미 가지고 있어요.' });
    const left = await spendTickets(db, auth.member, sp.price);
    if (left === null) return jsonNoStore({ success: false, message: `가챠권이 부족해요. (${sp.price}장 필요)` }, 402);
    await db.collection('lobby_looks').updateOne({ _id: auth.member as any }, { $addToSet: { owned: item }, $set: { updatedAt: now } }, { upsert: true });
    await recordGachaLog(db, { type: 'look_shop', member: auth.member, message: `👗 [치장실] ${auth.member} — ${item} 구매 (가챠권 -${sp.price}장)`, meta: { item, price: sp.price, left }, createdAt: now } as any).catch(() => {});
    return jsonNoStore({ success: true, owned: [...owned, item], tickets: left });
  }

  const look = sanitize(body?.look);
  if (look.pet) {
    const wins = await db.collection('gacha_wins').find({ member: auth.member }, { projection: { boxId: 1, boxLabel: 1 } }).toArray();
    if (!wins.some((w) => winKey(w) === look.pet)) return jsonNoStore({ success: false, message: '도감에서 얻은 피규어만 어깨에 올릴 수 있어요.' }, 403);
  }
  // 특별 아이템: 해금/구매 확인
  const specials = Object.entries(look).map(([k, v]) => `${k}:${v}`).filter((it) => LOOK_SPECIAL[it]);
  if (specials.length) {
    const needAch = specials.some((it) => LOOK_SPECIAL[it].ach);
    const unlocked = needAch ? await unlockedAchievementIds(db, auth.member) : new Set<string>();
    for (const it of specials) {
      const sp = LOOK_SPECIAL[it];
      if (sp.ach && !unlocked.has(sp.ach)) {
        const a = ACHIEVEMENTS.find((x) => x.id === sp.ach);
        return jsonNoStore({ success: false, message: `🔒 업적 「${a?.label || sp.ach}」(${a?.desc || ''})을 달성하면 쓸 수 있어요.` }, 403);
      }
      if (sp.price && !owned.includes(it)) return jsonNoStore({ success: false, message: `🛒 먼저 구매해야 쓸 수 있어요. (가챠권 ${sp.price}장)` }, 403);
    }
  }
  await db.collection('lobby_looks').updateOne({ _id: auth.member as any }, { $set: { look, updatedAt: now } }, { upsert: true });
  if (g.__aialLooks) g.__aialLooks.looks[auth.member] = look;
  return jsonNoStore({ success: true, look });
}
