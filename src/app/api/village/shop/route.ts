/**
 * 🧱 블록 마을 🛒 SOL 블록 상점 (12-08)
 *  - GET ?member=          → 목록 + 내 보관함·추가 블록·신청 가능 SOL
 *  - POST {member, cid, item:'b21'|'extra'|'h_cabin', packs}  (집 h_* 는 1채씩 → /api/village/house 로 짓기)  → 이번 시즌 '신청 가능 SOL' 에서 차감 (꾸미기 상점과 같은 방식:
 *    gacha_sol_exchanges 에 가챠권 0장짜리 교환 기록 → 신청 가능·교환 가능 SOL 계산에서 자동으로 빠짐)
 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { isMemberName, jsonNoStore } from '@/lib/arcade';
import { recordGachaLog } from '@/lib/gachaServer';
import { availableSol } from '../../arcade/look/route';
import { EXTRA_PACK, HOUSES, PACK, PREMIUM, claimVillage, getInv } from '@/lib/village';

export const dynamic = 'force-dynamic';
const roundSol = (v: number) => Math.round(v * 1e6) / 1e6;
const catalog = () => [
  { item: 'extra', name: `기본 블록 +${EXTRA_PACK.qty}개`, qty: EXTRA_PACK.qty, sol: EXTRA_PACK.sol, desc: '하루 지급량을 다 쓴 뒤 사용 · 다음 날로 이월' },
  ...Object.entries(HOUSES).map(([k, h]) => ({ item: `h_${k}`, house: k, name: h.name, qty: 1, sol: h.sol, desc: `${h.desc} · ${h.w}×${h.d}칸` })),
  ...Object.entries(PREMIUM).map(([id, v]) => ({ item: `b${id}`, block: Number(id), name: v.name, qty: PACK, sol: v.sol })),
];

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const member = new URL(request.url).searchParams.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, items: catalog() });
  const [mine, av] = await Promise.all([getInv(db, member), availableSol(db, member)]);
  return jsonNoStore({ success: true, items: catalog(), ...mine, sol: av.sol });
}

export async function POST(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const body = await request.json().catch(() => null);
  const member = String(body?.member || '');
  if (!isMemberName(member)) return jsonNoStore({ success: false, message: '멤버를 먼저 선택해 주세요.' }, 400);
  if (!claimVillage(member, String(body?.cid || ''))) return jsonNoStore({ success: false, message: `${member}님은 다른 기기에서 마을에 접속 중이에요.` }, 409);
  const item = String(body?.item || '');
  const packs0 = Math.max(1, Math.min(20, Math.floor(Number(body?.packs) || 1)));
  const it = catalog().find((c) => c.item === item);
  if (!it) return jsonNoStore({ success: false, message: '없는 상품이에요.' }, 400);
  const packs = item.startsWith('h_') ? 1 : packs0;
  const cost = roundSol(it.sol * packs);
  const qty = it.qty * packs;
  const av = await availableSol(db, member);
  if (av.sol + 1e-9 < cost) return jsonNoStore({ success: false, message: `SOL 이 부족해요. (필요 ${cost} SOL · 신청 가능 ${av.sol} SOL)` }, 402);
  const now = Date.now();
  const n = await db.collection('gacha_sol_exchanges').countDocuments({ member });
  try {
    await db.collection('gacha_sol_exchanges').insertOne({
      _id: `${member}_solex_${n + 1}` as any,
      id: `gsolvillage_${now}_${Math.random().toString(36).slice(2, 7)}`,
      member, solUsed: cost, ticketsGranted: 0, kind: 'village', item, qty,
      totalEarnedSolAtExchange: av.earned, availableSolAfter: roundSol(av.sol - cost), createdAt: now,
      date: new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19),
    } as any);
  } catch (e: any) {
    if (e?.code === 11000) return jsonNoStore({ success: false, message: '처리 중인 결제가 있어요. 잠시 후 다시 시도해 주세요.' }, 409);
    throw e;
  }
  const inc = item === 'extra' ? { extra: qty } : item.startsWith('h_') ? { [`inv.${item}`]: qty } : { [`inv.${item.slice(1)}`]: qty };
  await db.collection('village_inv').updateOne({ _id: member as any }, { $inc: inc, $set: { updatedAt: now } }, { upsert: true });
  await recordGachaLog(db, { type: 'village_shop', member, message: `🧱 [마을 상점] ${member} — ${it.name} ${qty}개 구매 (SOL -${cost})`, meta: { item, qty, sol: cost }, createdAt: now } as any).catch(() => {});
  const mine = await getInv(db, member);
  return jsonNoStore({ success: true, ...mine, sol: roundSol(av.sol - cost), message: `${it.name} ${qty}개를 샀어요!` });
}
