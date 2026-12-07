import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { LOG_ARCHIVE } from '@/lib/gachaLogArchive';
import { getMachineLabel, getRarityLabel } from '@/constants/gacha';
import { isAdminAuthorized } from '@/lib/gachaServer';

/**
 * 🔔 12-07 알림 — 전체 인원이 알아야 할 가챠권 생성·획득·소멸 소식 + 지금 떠 있는 레어(황금·무지개) 상품
 *  (개인 내역은 로그 보기 → 개인 상황)
 *  GET ?limit=40 → { items: [{id, message, createdAt, kind}], latestAt }
 */
export const dynamic = 'force-dynamic';

const FILTER = {
  $or: [
    { type: 'mock_trade' }, // 모의투자 주간 정산
    { type: { $in: ['treasure', 'treasure_spawn', 'treasure_expire'] } }, // 로비 선물상자 떨어짐·주움·사라짐
    { type: 'quiz' }, // OX 퀴즈 상금
    { type: 'prediction', member: 'SYSTEM' }, // 우승 예측 정산
    { type: { $in: ['admin_ticket', 'admin_grant_all'] } }, // 관리자 지급·회수
    { type: 'minigame_win' }, // 단체 미니게임 우승
    { type: 'hockey', message: /판돈/ }, // 에어하키 내기 결과
    { type: 'lock_expired', message: /환불/ }, // 잠금 만료 자동 환불
  ],
};
const KIND: Record<string, string> = {
  mock_trade: '📈 모의투자', treasure: '🎁 선물상자', treasure_spawn: '🎁 선물상자', treasure_expire: '🎁 선물상자', quiz: '⭕ OX 퀴즈',
  prediction: '🎯 우승 예측', admin_ticket: '🛠️ 관리자', admin_grant_all: '🛠️ 관리자', minigame_win: '🎲 미니게임', hockey: '🏒 에어하키', lock_expired: '↩️ 환불',
};
const MERGE_MS = 5 * 60_000; // 같은 사람에게 연달아 한 관리자 지급은 한 줄로
const tsFromId = (id: string) => Number((String(id).match(/_(\d{12,14})_/) || [])[1]) || 0;

type Row = { id: string; message: string; createdAt: number; kind: string; cat: string };
// 12-07 알림 탭: rare(레어 상품) · treasure(선물상자) · trade(모의투자) · predict(우승 예측) · admin(관리자 — 관리자만) · etc
const CAT: Record<string, string> = {
  mock_trade: 'trade', treasure: 'treasure', treasure_spawn: 'treasure', treasure_expire: 'treasure', prediction: 'predict',
  admin_ticket: 'admin', admin_grant_all: 'admin', quiz: 'etc', minigame_win: 'etc', hockey: 'etc', lock_expired: 'etc',
};

export async function GET(req: NextRequest) {
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false }, { status: 500 });
  // 관리자 지급·회수 알림은 관리자 인증된 요청에만
  const admin = isAdminAuthorized(req as any, {});
  const limit = Math.min(100, Math.max(1, Math.floor(Number(req.nextUrl.searchParams.get('limit')) || 40)));
  const proj = { projection: { _id: 1, id: 1, type: 1, member: 1, message: 1, createdAt: 1, meta: 1 } };
  const fetchN = limit * 8; // 관리자 지급 묶기 전 여유분
  const [a, b, machines, medal] = await Promise.all([
    db.collection('gacha_logs').find(FILTER, proj).sort({ createdAt: -1 }).limit(fetchN).toArray(),
    db.collection(LOG_ARCHIVE).find(FILTER, proj).sort({ createdAt: -1 }).limit(fetchN).toArray(),
    db.collection('gacha_machine').find({ 'items.rarity': { $exists: true } }, { projection: { machineIndex: 1, items: 1 } }).toArray(),
    db.collection('gacha_medal_machine').findOne({ _id: 'medal_pusher' as any }, { projection: { prizes: 1 } }),
  ]);
  const logs = [...a, ...b].sort((x: any, y: any) => (y.createdAt || 0) - (x.createdAt || 0)) as any[];

  const rows: (Row & { _merge?: { member: string; amount: number; count: number } })[] = [];
  for (const d of logs) {
    if (!admin && CAT[d.type] === 'admin') continue;
    if (d.type === 'admin_ticket') {
      const amount = Number(d.meta?.amount ?? d.meta?.delta) || Number((String(d.message).match(/([+-]\d+)장/) || [])[1]) || 0; // 텔레그램 지급은 meta.delta
      const prev = rows[rows.length - 1];
      if (prev?._merge && prev._merge.member === d.member && prev.createdAt - d.createdAt < MERGE_MS) {
        prev._merge.amount += amount;
        prev._merge.count += 1;
        continue;
      }
      rows.push({ id: d.id || String(d._id), message: '', createdAt: d.createdAt || 0, kind: KIND.admin_ticket, cat: 'admin', _merge: { member: d.member, amount, count: 1 } });
      continue;
    }
    rows.push({ id: d.id || String(d._id), message: d.message || '', createdAt: d.createdAt || 0, kind: KIND[d.type] || '🔔', cat: CAT[d.type] || 'etc' });
  }
  for (const r of rows) {
    if (!r._merge) continue;
    const { member, amount, count } = r._merge;
    r.message = `관리자가 ${member}님에게 가챠권 ${amount >= 0 ? '+' : ''}${amount}장 ${amount >= 0 ? '지급' : '회수'}${count > 1 ? ` (${count}번에 나눠서)` : ''}`;
    delete r._merge;
  }

  // ✨ 지금 기계에 떠 있는 레어 상품 (뽑히면 목록에서 빠짐)
  for (const m of machines as any[]) {
    for (const it of m.items || []) {
      if (it.rarity !== 'gold' && it.rarity !== 'rainbow') continue;
      const at = tsFromId(it.id);
      rows.push({
        id: `rare_${it.id}`,
        cat: 'rare',
        kind: it.rarity === 'rainbow' ? '🌈 레어 등장' : '✨ 레어 등장',
        createdAt: at,
        message: `${getRarityLabel(it.rarity)} ${String(it.label || '상품').replace(/\s*#\d+$/, '')}이(가) [${m.machineIndex + 1}번] ${getMachineLabel(m.machineIndex).replace(/\s*#\d+$/, '')}에 떠 있어요! (보상 ${it.rarity === 'rainbow' ? '×5' : '×2'})`,
      });
    }
  }
  for (const p of ((medal as any)?.prizes || []) as any[]) {
    if (p.rarity !== 'gold' && p.rarity !== 'rainbow') continue;
    rows.push({
      id: `rare_${p.id}`,
      cat: 'rare',
      kind: p.rarity === 'rainbow' ? '🌈 레어 등장' : '✨ 레어 등장',
      createdAt: tsFromId(p.id),
      message: `${getRarityLabel(p.rarity)} 캡슐이 🪙 메달 푸셔에 떠 있어요! (보상 ${p.rarity === 'rainbow' ? '×5' : '×2'})`,
    });
  }

  // 탭마다 최근 limit 개씩 (관리자 지급이 많아도 다른 탭이 밀려나지 않게)
  const perCat: Record<string, number> = {};
  const items = rows
    .sort((x, y) => y.createdAt - x.createdAt)
    .filter((r) => (perCat[r.cat] = (perCat[r.cat] || 0) + 1) <= limit);
  const rares = rows.filter((r) => r.id.startsWith('rare_')).sort((x, y) => y.createdAt - x.createdAt);
  return NextResponse.json({ success: true, admin, items, rares, latestAt: items[0]?.createdAt || 0 }, { headers: { 'Cache-Control': 'no-store' } });
}
