/**
 * 🎯 식사배틀 우승 예측 (시즌2 · 시스템 1)
 *  - 라운드 = 날짜 + 끼니. 그 끼니 업로드 시간이 시작되기 전까지만 베팅 (사진을 보고 거는 정보 격차 방지)
 *  - 1인 1라운드 1베팅 (여러 명에 나눠 걸어 무조건 이득 보는 것 방지), 가챠권 1~3장
 *  - 정산: 끼니 마감(+10분) 뒤 우승자가 정해져 있으면 적중자에게 풀을 건 비율대로 (내림, 남는 장수는 많이 건 순)
 *          참가자 1명 · 모두 같은 후보 · 적중자 0명 · 그 끼니 식사 0개 → 전원 환불. 6시간 지나도 우승자 없으면 환불
 *          동점 공동 우승이면 공동 우승자 누구에게 걸었든 적중
 *  - 정산은 GET/POST 때 게으르게(lazy) 실행, 라운드 상태 조건부 업데이트로 딱 한 번만
 */
import { NextRequest } from 'next/server';
import type { Db } from 'mongodb';
import { getDatabase } from '@/lib/mongodb';
import { isAdminAuthorized } from '@/lib/gachaServer';
import { isClaimedBy, isValidClientId } from '@/lib/memberClaim';
import { grantGachaTickets, recordGachaLog } from '@/lib/gachaServer';
import { addDays, announce, arcadeAuth, arcadeSuspended, isMemberName, jsonNoStore, kstDate, kstToEpoch, spendTickets, getTicketBalance } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

const SLOTS = ['아침', '점심', '저녁'] as const;
type Slot = (typeof SLOTS)[number];
/** 업로드 가능 시간 (분, KST) — src/lib/exif.ts isWithinMealSlot 과 동일 */
const SLOT_WINDOW: Record<Slot, [number, number]> = { 아침: [270, 630], 점심: [630, 840], 저녁: [990, 1350] };
const MAX_BET = 3;

const roundId = (date: string, slot: string) => `pred_${date}_${slot}`;
const opensUntil = (date: string, slot: Slot) => kstToEpoch(date, SLOT_WINDOW[slot][0]);
const settleAfter = (date: string, slot: Slot) => kstToEpoch(date, SLOT_WINDOW[slot][1]) + 10 * 60_000;

async function settleDue(db: Db, now: number) {
  const due = (await db.collection('prediction_rounds').find({ status: 'open' }).toArray()) as any[];
  for (const r of due) {
    if (now < settleAfter(r.date, r.slot)) continue;
    const meals = (await db.collection('meals').find({ date: r.date, slot: r.slot }, { projection: { member: 1, isWinner: 1 } }).toArray()) as any[];
    const winnerSet = new Set<string>(meals.filter((m) => m.isWinner).map((m) => String(m.member)));
    const winner = winnerSet.size ? [...winnerSet].join(', ') : undefined;
    if (!winner && meals.length && now < settleAfter(r.date, r.slot) + 6 * 3600_000) continue; // 평가 대기
    // 이 라운드 정산 권한 획득 (한 번만)
    const claimed = await db.collection('prediction_rounds').findOneAndUpdate({ _id: r._id, status: 'open' }, { $set: { status: 'settling', settlingAt: now } });
    if (!claimed) continue;
    const bets = (await db.collection('prediction_bets').find({ roundId: r.id }).toArray()) as any[];
    const pool = bets.reduce((a, b) => a + b.amount, 0);
    const winners = bets.filter((b) => winnerSet.has(b.choice));
    const distinctChoices = new Set(bets.map((b) => b.choice)).size;
    let refund = !winner || bets.length < 2 || distinctChoices < 2 || winners.length === 0;
    const payouts = new Map<string, number>();
    if (!refund) {
      const W = winners.reduce((a, b) => a + b.amount, 0);
      let given = 0;
      for (const b of winners) {
        const p = Math.floor((pool * b.amount) / W);
        payouts.set(b.member, p);
        given += p;
      }
      const order = [...winners].sort((a, b) => b.amount - a.amount || a.createdAt - b.createdAt);
      for (let i = 0; given < pool; i++, given++) {
        const m = order[i % order.length].member;
        payouts.set(m, (payouts.get(m) || 0) + 1);
      }
    }
    for (const b of bets) {
      const pay = refund ? b.amount : payouts.get(b.member) || 0;
      if (pay > 0) await grantGachaTickets(db, b.member, pay);
      await db.collection('prediction_bets').updateOne(
        { _id: b._id },
        { $set: { settled: true, payout: pay, hit: !refund && winnerSet.has(b.choice), refunded: refund } }
      );
    }
    await db.collection('prediction_rounds').updateOne(
      { _id: r._id },
      { $set: { status: refund ? 'refunded' : 'settled', winningChoice: winner || null, settledAt: Date.now() } }
    );
    if (bets.length) {
      const hitters = refund ? [] : winners.map((b) => `${b.member}(+${payouts.get(b.member)})`);
      const msg = refund
        ? `🎯 [예측] ${r.date} ${r.slot} — ${winner ? `우승 ${winner}, ` : ''}전원 환불 (풀 ${pool}장)`
        : `🎯 [예측] ${r.date} ${r.slot} 우승 ${winner}! 적중: ${hitters.join(', ')} (풀 ${pool}장)`;
      await recordGachaLog(db, { type: 'prediction', member: 'SYSTEM', message: msg, meta: { roundId: r.id, winner: winner || null, pool, refund }, createdAt: Date.now() });
      if (!refund) announce(`🎯 <b>[식사배틀 예측] ${r.date} ${r.slot}</b>\n🏆 우승: <b>${winner}</b>\n🎉 적중: ${hitters.join(', ')}\n💰 풀 ${pool}장`, msg.replace('🎯 [예측] ', '🎯 예측 결과 · '));
    }
  }
}

function upcoming(now: number) {
  const today = kstDate(now);
  const list: { date: string; slot: Slot; closesAt: number }[] = [];
  for (const date of [today, addDays(today, 1)]) for (const slot of SLOTS) {
    const closesAt = opensUntil(date, slot);
    if (closesAt > now) list.push({ date, slot, closesAt });
  }
  return list.slice(0, 3);
}

/** 지난 라운드 (마감된 것 전부, 최신순) — ?history=1&page=0&size=3&mine=1 (2026-12-05) */
const HISTORY_PAGE = 8;
// 12-05: 누가 누구를 골랐는지는 비공개 ('??'). 관리자만 전부, 본인은 이 기기가 잡고 있는 멤버일 때만 자기 것
async function history(db: Db, now: number, member: string, page: number, mine: boolean, size = HISTORY_PAGE, admin = false, self = '') {
  const upcomingIds = new Set(upcoming(now).map((o) => roundId(o.date, o.slot)));
  let rounds = ((await db.collection('prediction_rounds').find({}, { projection: { _id: 0 } }).toArray()) as any[]).filter((r) => !upcomingIds.has(r.id));
  if (mine) {
    const myIds = new Set(((await db.collection('prediction_bets').find({ member }, { projection: { roundId: 1 } }).toArray()) as any[]).map((b) => b.roundId));
    rounds = rounds.filter((r) => myIds.has(r.id));
  }
  const key = (r: any) => `${r.date}_${SLOTS.indexOf(r.slot)}`;
  rounds.sort((a, b) => (key(a) < key(b) ? 1 : -1));
  const total = rounds.length;
  const slice = rounds.slice(page * size, page * size + size);
  const bets = (await db.collection('prediction_bets').find({ roundId: { $in: slice.map((r) => r.id) } }).sort({ createdAt: 1 }).toArray()) as any[];
  const items = slice.map((r) => {
    const rb = bets.filter((b) => b.roundId === r.id);
    const pool = rb.reduce((a, b) => a + b.amount, 0);
    const byChoice: Record<string, number> = {};
    const byChoiceCount: Record<string, number> = {};
    for (const b of rb) {
      byChoice[b.choice] = (byChoice[b.choice] || 0) + b.amount;
      byChoiceCount[b.choice] = (byChoiceCount[b.choice] || 0) + 1;
    }
    const winners = String(r.winningChoice || '').split(', ').filter(Boolean);
    let reason = '';
    if (r.status === 'refunded') {
      if (!winners.length) reason = '우승자 없음';
      else if (rb.length < 2) reason = '참가자 1명';
      else if (new Set(rb.map((b) => b.choice)).size < 2) reason = '모두 같은 후보';
      else if (!rb.some((b) => winners.includes(b.choice))) reason = '적중자 없음';
    }
    return {
      id: r.id,
      date: r.date,
      slot: r.slot,
      status: r.status === 'open' || r.status === 'settling' ? 'waiting' : r.status,
      closesAt: SLOTS.includes(r.slot) ? opensUntil(r.date, r.slot) : null,
      settledAt: r.settledAt || null,
      winningChoice: r.winningChoice || null,
      reason,
      pool,
      bettors: rb.length,
      byChoice,
      byChoiceCount,
      bets: rb.map((b) => ({ member: b.member, choice: admin || (self && b.member === self) ? b.choice : '??', amount: b.amount, settled: !!b.settled, payout: b.payout || 0, hit: !!b.hit, refunded: !!b.refunded })),
    };
  });
  return { total, page, pageSize: size, items };
}

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  await settleDue(db, now).catch((e) => console.warn('prediction settle failed', e));
  const member = new URL(request.url).searchParams.get('member') || '';
  const cid = new URL(request.url).searchParams.get('cid') || '';
  const admin = isAdminAuthorized(request);
  // 내 예측(고른 후보)은 이 기기가 그 멤버를 잡고 있을 때만 (?member= 만으로 남의 예측을 못 보게)
  const self = isMemberName(member) && (admin || (isValidClientId(cid) && isClaimedBy(member, cid))) ? member : '';
  const sp = new URL(request.url).searchParams;
  if (sp.get('history')) {
    const h = await history(db, now, member, Math.max(0, Math.floor(Number(sp.get('page')) || 0)), sp.get('mine') === '1' && isMemberName(member), Math.min(20, Math.max(1, Math.floor(Number(sp.get('size')) || HISTORY_PAGE))), admin, self);
    return jsonNoStore({ success: true, serverNow: now, admin, ...h });
  }
  const open = upcoming(now);
  const ids = open.map((o) => roundId(o.date, o.slot));
  const [bets, recentRounds, myBets, suspended, tickets] = await Promise.all([
    db.collection('prediction_bets').find({ roundId: { $in: ids } }, { projection: { _id: 0, roundId: 1, member: 1, choice: 1, amount: 1 } }).toArray(),
    db.collection('prediction_rounds').find({ status: { $in: ['settled', 'refunded'] } }).sort({ settledAt: -1 }).limit(6).toArray(),
    self ? db.collection('prediction_bets').find({ member: self }).sort({ createdAt: -1 }).limit(10).toArray() : [],
    arcadeSuspended(db, 'predict'),
    isMemberName(member) ? getTicketBalance(db, member) : 0,
  ]);
  const rounds = open.map((o) => {
    const id = roundId(o.date, o.slot);
    const rb = bets.filter((b: any) => b.roundId === id) as any[];
    const pool = rb.reduce((a, b) => a + b.amount, 0);
    const byChoice: Record<string, number> = {};
    const byChoiceCount: Record<string, number> = {};
    for (const b of rb) {
      byChoice[b.choice] = (byChoice[b.choice] || 0) + b.amount;
      byChoiceCount[b.choice] = (byChoiceCount[b.choice] || 0) + 1;
    }
    return { id, date: o.date, slot: o.slot, closesAt: o.closesAt, pool, bettors: rb.length, byChoice, byChoiceCount, myBet: (self && rb.find((b) => b.member === self)) || null, iBet: !!member && rb.some((b) => b.member === member) };
  });
  return jsonNoStore({
    success: true,
    serverNow: now,
    suspended,
    tickets,
    maxBet: MAX_BET,
    rounds,
    recent: recentRounds.map((r: any) => ({ id: r.id, date: r.date, slot: r.slot, status: r.status, winningChoice: r.winningChoice, pool: r.poolTickets || 0 })),
    myBets: (myBets as any[]).map((b) => ({ roundId: b.roundId, choice: b.choice, amount: b.amount, settled: !!b.settled, payout: b.payout || 0, hit: !!b.hit, refunded: !!b.refunded })),
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  if (await arcadeSuspended(db, 'predict')) return jsonNoStore({ success: false, message: '예측은 점검 중입니다.' }, 423);
  const { member } = auth;
  const now = Date.now();
  const date = String(body?.date || '');
  const slot = String(body?.slot || '') as Slot;
  const choice = String(body?.choice || '');
  const amount = Math.floor(Number(body?.amount));
  if (!SLOTS.includes(slot) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return jsonNoStore({ success: false, message: '라운드를 다시 골라주세요.' }, 400);
  if (!isMemberName(choice)) return jsonNoStore({ success: false, message: '우승 후보를 골라주세요.' }, 400);
  if (!(amount >= 1 && amount <= MAX_BET)) return jsonNoStore({ success: false, message: `1~${MAX_BET}장까지 걸 수 있어요.` }, 400);
  if (!upcoming(now).some((o) => o.date === date && o.slot === slot)) return jsonNoStore({ success: false, message: '이미 마감된 라운드예요.' }, 409);
  const id = roundId(date, slot);

  const left = await spendTickets(db, member, amount);
  if (left === null) return jsonNoStore({ success: false, message: '가챠권이 부족해요.' }, 402);
  try {
    await db.collection('prediction_bets').insertOne({ _id: `${id}__${member}` as any, roundId: id, member, choice, amount, createdAt: now });
  } catch (e: any) {
    await grantGachaTickets(db, member, amount); // 이미 건 라운드 → 바로 돌려줌
    if (e?.code === 11000) return jsonNoStore({ success: false, message: '이 라운드에는 이미 걸었어요.' }, 409);
    throw e;
  }
  await db.collection('prediction_rounds').updateOne(
    { _id: id as any },
    { $setOnInsert: { id, type: 'meal_winner', date, slot, status: 'open', createdAt: now }, $inc: { poolTickets: amount } },
    { upsert: true }
  );
  await recordGachaLog(db, { type: 'prediction', member, message: `🎯 [예측] ${member}님이 ${date} ${slot} 우승 예측에 ${amount}장`, meta: { roundId: id, amount }, createdAt: now });
  return jsonNoStore({ success: true, tickets: left });
}
