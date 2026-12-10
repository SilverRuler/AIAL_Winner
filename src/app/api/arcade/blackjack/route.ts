import { NextRequest } from 'next/server';
import { randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate, spendTickets } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';

/**
 * 🃏 블랙잭 1:1 (딜러=컴퓨터) (2026-12-08)
 *  - 한 판 = 가챠권 1장 걸기 (하루 15판). 카드는 서버가 섞고 쥔다 (매 판 새 52장).
 *  - 이기면 2장(건 것 포함) · 블랙잭(처음 2장 21) 3장 · 비기면 1장 돌려받기 · 더블다운: 1장 더 걸고 1장만 받기
 *  - 딜러는 17 이상이면 멈춤 (소프트 17 포함). 스플릿·보험 없음.
 *  POST {action:'start'} (진행 중이면 이어서) · {action:'hit'|'stand'|'double', id}
 */
export const dynamic = 'force-dynamic';
const DAILY = 15;
type Card = { r: string; s: string };
type Hand = { id: string; member: string; start: number; deck: Card[]; player: Card[]; dealer: Card[]; bet: number; done: boolean; result: string; payout: number; doubled: boolean };
const G = globalThis as unknown as { __aialBj?: Map<string, Hand> };
const hands = () => (G.__aialBj ??= new Map()); // member → hand

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
function deck(): Card[] {
  const d: Card[] = [];
  for (const s of ['♠', '♥', '♦', '♣']) for (const r of RANKS) d.push({ r, s });
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}
export function total(cs: Card[]) {
  let t = 0, aces = 0;
  for (const c of cs) {
    if (c.r === 'A') (t += 11), aces++;
    else t += ['J', 'Q', 'K'].includes(c.r) ? 10 : Number(c.r);
  }
  while (t > 21 && aces) (t -= 10), aces--;
  return { t, soft: aces > 0 };
}
const natural = (cs: Card[]) => cs.length === 2 && total(cs).t === 21;

function view(h: Hand) {
  return {
    id: h.id,
    player: h.player,
    dealer: h.done ? h.dealer : h.dealer.length === 1 ? [h.dealer[0]] : [h.dealer[0], null],
    playerTotal: total(h.player).t,
    dealerTotal: h.done ? total(h.dealer).t : total([h.dealer[0]]).t,
    bet: h.bet,
    done: h.done,
    result: h.result,
    payout: h.payout,
    canDouble: !h.done && h.player.length <= 2,
  };
}

async function finish(db: any, h: Hand, result: string, payout: number) {
  h.done = true;
  h.result = result;
  h.payout = payout;
  if (payout > 0) await grantGachaTickets(db, h.member, payout);
  const pt = total(h.player).t, dt = total(h.dealer).t;
  const label: Record<string, string> = { blackjack: '블랙잭!', win: '승리', dealer_bust: '딜러 버스트 승리', push: '무승부', lose: '패배', bust: '버스트 패배', dealer_bj: '딜러 블랙잭 패배' };
  await recordGachaLog(db, {
    type: 'blackjack' as any,
    member: h.member,
    message: payout > h.bet ? `🃏 [블랙잭] ${h.member}님 ${label[result]} (${pt} vs ${dt}) → 가챠권 +${payout}장` : `[블랙잭] ${h.member}님 ${label[result]} (${pt} vs ${dt})`,
    meta: { id: h.id, result, bet: h.bet, payout, player: pt, dealer: dt },
    createdAt: Date.now(),
  });
}
async function dealerPlay(db: any, h: Hand) {
  while (total(h.dealer).t < 17) h.dealer.push(h.deck.pop()!);
  const p = total(h.player).t, d = total(h.dealer).t;
  if (d > 21) return finish(db, h, 'dealer_bust', h.bet * 2);
  if (p > d) return finish(db, h, 'win', h.bet * 2);
  if (p === d) return finish(db, h, 'push', h.bet);
  return finish(db, h, 'lose', 0);
}

export async function GET(request: NextRequest) {
  const member = request.nextUrl.searchParams.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, used: 0, limit: DAILY });
  const db = await getDatabase();
  const d = (await db?.collection('gacha_daily_limits').findOne({ _id: `${member}__blackjack_hands__${kstDate()}` as any })) as any;
  return jsonNoStore({ success: true, used: Math.max(0, Number(d?.count) || 0), limit: DAILY, active: !!(hands().get(member) && !hands().get(member)!.done) });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const me = auth.member;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  for (const [k, h] of hands()) if (now - h.start > 3 * 3600_000) hands().delete(k);
  const cur = hands().get(me);

  if (body?.action === 'start') {
    if (cur && !cur.done) return jsonNoStore({ success: true, resumed: true, hand: view(cur) });
    const q = await tryConsumeDailyQuota(db, me, 'blackjack_hands', 1, DAILY, now);
    if (!q.allowed) return jsonNoStore({ success: false, message: `오늘 블랙잭(하루 ${DAILY}판)을 모두 했어요. 내일 다시 도전해 주세요!` }, 429);
    if ((await spendTickets(db, me, 1)) === null) {
      await releaseDailyQuota(db, me, 'blackjack_hands', 1, now);
      return jsonNoStore({ success: false, message: `${me}님의 가챠권이 부족해요.` }, 400);
    }
    const dk = deck();
    const h: Hand = { id: `bj_${now}_${Math.random().toString(36).slice(2, 7)}`, member: me, start: now, deck: dk, player: [], dealer: [], bet: 1, done: false, result: '', payout: 0, doubled: false };
    // 한 장씩 받아서 플레이: 시작 시 각 1장씩만 오픈
    h.player.push(dk.pop()!);
    h.dealer.push(dk.pop()!);
    hands().set(me, h);
    return jsonNoStore({ success: true, used: q.usedAfter, limit: DAILY, hand: view(h), ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (!cur || cur.id !== String(body?.id || '') || cur.done) return jsonNoStore({ success: false, message: '끝났거나 없는 판이에요.' }, 404);
  const h = cur;
  if (body?.action === 'hit') {
    h.player.push(h.deck.pop()!);
    const t = total(h.player).t;
    if (t > 21) await finish(db, h, 'bust', 0);
    else if (natural(h.player)) {
      if (h.dealer.length < 2) h.dealer.push(h.deck.pop()!);
      if (natural(h.dealer)) await finish(db, h, 'push', h.bet);
      else await finish(db, h, 'blackjack', h.bet * 3);
    } else if (t === 21) await dealerPlay(db, h);
  } else if (body?.action === 'stand') {
    await dealerPlay(db, h);
  } else if (body?.action === 'double') {
    if (h.player.length > 2) return jsonNoStore({ success: false, message: '더블다운은 처음 2장 이내일 때만 돼요.', hand: view(h) }, 400);
    if ((await spendTickets(db, me, 1)) === null) return jsonNoStore({ success: false, message: '더블다운할 가챠권이 부족해요.', hand: view(h) }, 400);
    h.bet = 2;
    h.doubled = true;
    h.player.push(h.deck.pop()!);
    if (total(h.player).t > 21) await finish(db, h, 'bust', 0);
    else await dealerPlay(db, h);
  } else return jsonNoStore({ success: false }, 400);
  return jsonNoStore({ success: true, hand: view(h), ...(h.done ? { ticketsByMember: await getAllMemberTicketBalances(db) } : {}) });
}
