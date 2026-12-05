import { NextRequest, NextResponse } from 'next/server';
import { createHash, randomBytes, randomInt } from 'crypto';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import { getDatabase } from '@/lib/mongodb';
import {
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getTelegramConfig,
  kstDateString,
  recordGachaLog,
  releaseDailyQuota,
  tryConsumeDailyQuota,
} from '@/lib/gachaServer';
import {
  ANTE_CHOICES,
  CHIPS_PER_TICKET,
  HAND_NAMES,
  applyAction,
  boardCards,
  dealerCards,
  initialStake,
  newDeck,
  playerCards,
  requiredChips,
  settle,
  visibleBoard,
  type HoldemAction,
  type HoldemRound,
  type Settlement,
} from '@/lib/holdemEngine';

export const dynamic = 'force-dynamic';

// 🃏 얼티밋 텍사스 홀덤 (딜러와 1:1) — 2026-12-05
//  - 칩: 가챠권 1장 ↔ 칩 10개 (구매 하루 가챠권 5장까지 · 환전은 언제든 10칩 → 1장)
//  - 한 판: 앤티(2/4/6) = 블라인드 + 선택 트립스(=앤티). 하루 20판.
//  - 덱은 서버(holdem_rounds)에만 있고, 응답에는 지금 공개된 카드만 담는다.
//    판 시작 때 sha256(덱+salt) 를 먼저 보여주고, 판이 끝나면 덱 전체와 salt 를 공개 → 조작 여부 검증 가능.
const BUY_DAILY_TICKET_LIMIT = 5;
const HAND_DAILY_LIMIT = 20;

interface RoundDoc extends HoldemRound {
  _id: string; // member
  handId: string;
  salt: string;
  deckHash: string;
  startedAt: number;
  endedAt?: number;
  result?: Settlement;
}

// 같은 멤버의 요청이 겹치면(더블클릭) 칩이 이중 차감될 수 있어, 단일 pm2 프로세스 안에서 멤버별로 직렬화
const busy = new Set<string>();

const hashDeck = (deck: string[], salt: string) => createHash('sha256').update(deck.join(',') + '|' + salt).digest('hex');

function publicView(r: RoundDoc | null) {
  if (!r) return null;
  const done = r.stage === 'done';
  return {
    handId: r.handId,
    ante: r.ante,
    trips: r.trips,
    play: r.play,
    stage: r.stage,
    folded: r.folded,
    player: playerCards(r),
    board: done ? boardCards(r) : boardCards(r).slice(0, visibleBoard(r)),
    dealer: done ? dealerCards(r) : null,
    result: done && r.result
      ? {
          ...r.result,
          player: { cat: r.result.player.cat, name: r.result.player.name, best: r.result.player.best },
          dealer: { cat: r.result.dealer.cat, name: r.result.dealer.name, best: r.result.dealer.best },
        }
      : null,
    deckHash: r.deckHash,
    reveal: done ? { deck: r.deck, salt: r.salt } : null,
    startedAt: r.startedAt,
  };
}

async function chipsOf(db: any, member: string): Promise<{ chips: number; tickets: number }> {
  const d = (await db.collection('gacha_tickets').findOne({ _id: member as any })) as any;
  return { chips: Math.max(0, Number(d?.holdemChips) || 0), tickets: Math.max(0, Number(d?.tickets) || 0) };
}

async function quotaUsed(db: any, member: string, type: string, now: number) {
  const d = (await db.collection('gacha_daily_limits').findOne({ _id: `${member}__${type}__${kstDateString(now)}` as any })) as any;
  return Math.max(0, Number(d?.count) || 0);
}

async function snapshot(db: any, member: string, now: number) {
  const [{ chips, tickets }, round, hands, buys] = await Promise.all([
    chipsOf(db, member),
    db.collection('holdem_rounds').findOne({ _id: member as any }) as Promise<RoundDoc | null>,
    quotaUsed(db, member, 'holdem_hands', now),
    quotaUsed(db, member, 'holdem_buy', now),
  ]);
  return {
    chips,
    tickets,
    round: publicView(round),
    daily: { hands: { used: hands, limit: HAND_DAILY_LIMIT }, buyTickets: { used: buys, limit: BUY_DAILY_TICKET_LIMIT } },
    rules: { anteChoices: ANTE_CHOICES, chipsPerTicket: CHIPS_PER_TICKET },
  };
}

async function suspendedReason(db: any): Promise<string | null> {
  const ops = await getGachaMachineOps(db);
  if (ops.suspended) return '현재 가챠 전체가 운영 중단(점검중) 상태입니다.';
  if (((ops.suspendedMinigames || []) as string[]).includes('holdem')) return '얼티밋 홀덤은 현재 운영 중단(점검중) 상태입니다.';
  return null;
}

export async function GET(request: NextRequest) {
  const member = (request.nextUrl.searchParams.get('member') || '').trim();
  if (!member) return NextResponse.json({ success: false, message: '멤버 정보가 필요합니다.' }, { status: 400 });
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
  return NextResponse.json({ success: true, ...(await snapshot(db, member, Date.now())) });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const action = String(body?.action || '');
  const member: string = typeof body?.member === 'string' ? body.member.trim() : '';
  if (!member) return NextResponse.json({ success: false, message: '멤버 정보가 필요합니다.' }, { status: 400 });
  if (busy.has(member)) return NextResponse.json({ success: false, message: '이전 요청을 처리 중입니다. 잠시 후 다시 시도해주세요.' }, { status: 429 });
  busy.add(member);
  try {
    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    const now = Date.now();
    const fail = (message: string, status = 400) => NextResponse.json({ success: false, message }, { status });
    const ok = async (extra: Record<string, unknown> = {}) =>
      NextResponse.json({ success: true, ...extra, ...(await snapshot(db, member, now)), ticketsByMember: await getAllMemberTicketBalances(db) });

    // ── 칩 구매: 가챠권 n장 → 칩 10n개 ──
    if (action === 'buy') {
      const why = await suspendedReason(db);
      if (why) return fail(why, 503);
      const n = Math.floor(Number(body?.tickets));
      if (!(n >= 1 && n <= BUY_DAILY_TICKET_LIMIT)) return fail('구매 수량이 올바르지 않습니다.');
      const quota = await tryConsumeDailyQuota(db, member, 'holdem_buy', n, BUY_DAILY_TICKET_LIMIT, now);
      if (!quota.allowed) return fail(`오늘 칩 구매 한도(가챠권 ${BUY_DAILY_TICKET_LIMIT}장)를 넘습니다. (오늘 ${quota.usedAfter}장 사용)`, 429);
      const res = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, tickets: { $gte: n } },
        { $inc: { tickets: -n, holdemChips: n * CHIPS_PER_TICKET }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!res) {
        await releaseDailyQuota(db, member, 'holdem_buy', n, now);
        return fail(`${member}님의 보유 가챠권이 부족합니다.`);
      }
      await recordGachaLog(db, { type: 'holdem', member, message: `[얼티밋 홀덤] ${member}님 칩 구매 (가챠권 ${n}장 → 칩 ${n * CHIPS_PER_TICKET}개)`, meta: { action: 'buy', tickets: n }, createdAt: now });
      return ok({ message: `칩 ${n * CHIPS_PER_TICKET}개를 샀습니다.` });
    }

    // ── 환전: 칩 10개 → 가챠권 1장 (10개 단위, 남는 칩은 그대로) ──
    if (action === 'cashout') {
      const { chips } = await chipsOf(db, member);
      const t = Math.floor(chips / CHIPS_PER_TICKET);
      if (t < 1) return fail(`칩 ${CHIPS_PER_TICKET}개부터 가챠권으로 바꿀 수 있습니다.`);
      const res = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, holdemChips: { $gte: t * CHIPS_PER_TICKET } },
        { $inc: { holdemChips: -t * CHIPS_PER_TICKET, tickets: t }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!res) return fail('칩이 부족합니다.');
      await recordGachaLog(db, { type: 'holdem', member, message: `[얼티밋 홀덤] ${member}님 환전 (칩 ${t * CHIPS_PER_TICKET}개 → 가챠권 ${t}장)`, meta: { action: 'cashout', tickets: t }, createdAt: now });
      return ok({ message: `가챠권 ${t}장으로 바꿨습니다.` });
    }

    // ── 새 판 ──
    if (action === 'deal') {
      const why = await suspendedReason(db);
      if (why) return fail(why, 503);
      const ante = Number(body?.ante);
      const trips = !!body?.trips;
      if (!(ANTE_CHOICES as readonly number[]).includes(ante)) return fail('앤티 금액이 올바르지 않습니다.');
      const cur = (await db.collection('holdem_rounds').findOne({ _id: member as any })) as RoundDoc | null;
      if (cur && cur.stage !== 'done') return fail('진행 중인 판이 있습니다. 먼저 마무리해주세요.');
      const need = requiredChips(ante, trips);
      const { chips } = await chipsOf(db, member);
      if (chips < need) return fail(`이 판을 시작하려면 칩 ${need}개가 필요합니다. (최대 4배 레이즈까지 포함)`);
      const quota = await tryConsumeDailyQuota(db, member, 'holdem_hands', 1, HAND_DAILY_LIMIT, now);
      if (!quota.allowed) return fail(`오늘 얼티밋 홀덤 ${HAND_DAILY_LIMIT}판을 모두 했습니다. 내일 다시 도전해주세요!`, 429);
      const stake = initialStake(ante, trips);
      const res = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, holdemChips: { $gte: need } },
        { $inc: { holdemChips: -stake }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!res) {
        await releaseDailyQuota(db, member, 'holdem_hands', 1, now);
        return fail('칩이 부족합니다.');
      }
      const deck = newDeck(() => randomInt(0, 2 ** 32) / 2 ** 32);
      const salt = randomBytes(16).toString('hex');
      const doc: RoundDoc = {
        _id: member,
        handId: `uth_${now}_${randomBytes(3).toString('hex')}`,
        deck,
        salt,
        deckHash: hashDeck(deck, salt),
        ante,
        trips: trips ? ante : 0,
        play: 0,
        stage: 'preflop',
        folded: false,
        startedAt: now,
      };
      await db.collection('holdem_rounds').replaceOne({ _id: member as any }, doc as any, { upsert: true });
      return ok();
    }

    // ── 행동: check / raise(mult) / fold ──
    if (action === 'act') {
      const r = (await db.collection('holdem_rounds').findOne({ _id: member as any })) as RoundDoc | null;
      if (!r || r.stage === 'done' || r.handId !== body?.handId) return fail('진행 중인 판이 없습니다. 새로 시작해주세요.');
      const kind = String(body?.kind || '');
      const a: HoldemAction | null =
        kind === 'check' ? { kind: 'check' } : kind === 'fold' ? { kind: 'fold' } : kind === 'raise' ? { kind: 'raise', mult: Number(body?.mult) } : null;
      if (!a) return fail('알 수 없는 행동입니다.');
      const o = applyAction(r, a);
      if ('error' in o) return fail(o.error);
      if (o.extraStake > 0) {
        const res = await db.collection('gacha_tickets').findOneAndUpdate(
          { _id: member as any, holdemChips: { $gte: o.extraStake } },
          { $inc: { holdemChips: -o.extraStake }, $set: { updatedAt: now } },
          { returnDocument: 'after' }
        );
        if (!res) return fail('레이즈할 칩이 부족합니다.');
      }
      const next: RoundDoc = { ...r, ...o.next };
      if (next.stage === 'done') {
        next.result = settle(next);
        next.endedAt = now;
      }
      const { _id: _omit, ...nextFields } = next;
      const upd = await db.collection('holdem_rounds').updateOne({ _id: member as any, handId: r.handId, stage: r.stage }, { $set: nextFields as any });
      if (upd.modifiedCount !== 1) {
        if (o.extraStake > 0) await db.collection('gacha_tickets').updateOne({ _id: member as any }, { $inc: { holdemChips: o.extraStake } });
        return fail('판 상태가 바뀌었습니다. 새로고침 후 다시 시도해주세요.', 409);
      }
      if (next.result) {
        const s = next.result;
        if (s.totalReturn > 0) await db.collection('gacha_tickets').updateOne({ _id: member as any }, { $inc: { holdemChips: s.totalReturn }, $set: { updatedAt: now } });
        const outcomeTxt = s.outcome === 'win' ? '승리' : s.outcome === 'lose' ? '패배' : s.outcome === 'push' ? '무승부' : '폴드';
        await recordGachaLog(db, {
          type: 'holdem',
          member,
          message: `[얼티밋 홀덤] ${member}님 ${outcomeTxt} (${s.player.name} vs 딜러 ${s.dealer.name}) 칩 ${s.net >= 0 ? '+' : ''}${s.net}`,
          meta: { action: 'settle', handId: r.handId, outcome: s.outcome, net: s.net, stake: s.totalStake, playerCat: s.player.cat, dealerCat: s.dealer.cat },
          createdAt: now,
        });
        // 🎬 리플레이 (12-05): 덱 9장 + 앤티·트립스·레이즈·폴드로 같은 판을 다시 진행
        saveGameReplay(db, {
          id: newPlayId(now),
          game: 'holdem',
          won: s.net > 0,
          member,
          boxLabel: `얼티밋 홀덤 ${outcomeTxt} · ${s.player.name} · 칩 ${s.net >= 0 ? '+' : ''}${s.net}`,
          data: { deck: next.deck.slice(0, 9), ante: next.ante, trips: next.trips, play: next.play, folded: next.folded, net: s.net, outcome: s.outcome },
          now,
        }).catch((e) => console.warn('holdem replay', e?.message));
        if (s.player.cat >= 8 && s.outcome !== 'fold') {
          try {
            const { token, chatId } = getTelegramConfig();
            if (token && chatId) {
              const kst = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
              await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  chat_id: chatId,
                  parse_mode: 'HTML',
                  text: `🃏 <b>[AIAL Winner] 얼티밋 홀덤 ${HAND_NAMES[s.player.cat]}!</b>\n━━━━━━━━━━━━━━━━━━\n👤 <b>멤버:</b> <b>${member}</b>\n💰 <b>칩:</b> ${s.net >= 0 ? '+' : ''}${s.net}\n⏰ <b>일시:</b> ${kst} (KST)\n━━━━━━━━━━━━━━━━━━`,
                }),
                signal: AbortSignal.timeout(5000),
              });
            }
          } catch (e) {
            console.error('Telegram holdem alert error:', e);
          }
        }
      }
      return ok();
    }

    return fail('알 수 없는 요청입니다.');
  } catch (error: any) {
    console.error('Failed to process holdem:', error);
    return NextResponse.json({ success: false, message: '얼티밋 홀덤 처리 중 오류가 발생했습니다.', error: error.message }, { status: 500 });
  } finally {
    busy.delete(member);
  }
}
