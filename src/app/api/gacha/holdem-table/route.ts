import { NextRequest, NextResponse } from 'next/server';
import { createHash, randomBytes, randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { MEMBERS } from '@/constants/members';
import { getGachaMachineOps, recordGachaLog } from '@/lib/gachaServer';
import { newPlayId, saveGameReplay } from '@/lib/gachaReplay';
import {
  BUYIN_MAX,
  act,
  leave,
  newTable,
  seatOf,
  setSitOut,
  sit,
  tick,
  topUp,
  viewFor,
  voidHand,
  type Credit,
  type TAction,
  type TableState,
} from '@/lib/holdemTable';

export const dynamic = 'force-dynamic';

// 👥 멀티 텍사스 홀덤 (노리밋 · 사람끼리만) — 2026-12-05
//  - 테이블 상태는 프로세스 메모리 + 매 변경마다 Mongo(holdem_tables) 에 저장.
//    서버가 재시작되면 저장된 상태를 읽고, 진행 중이던 판은 무효(낸 칩 반환) 처리.
//  - 칩: 얼티밋 홀덤과 같은 gacha_tickets.holdemChips. 앉을 때 바이인만큼 빠지고, 일어나면 테이블 칩이 돌아온다.
//  - 시간초과·연결 끊김·다음 판 시작은 GET 폴링(1초) 때마다 tick 으로 처리.
const TABLE_ID = 'main';
const g = globalThis as unknown as { __aialHoldemTable?: { state: TableState | null; chain: Promise<unknown> } };
const box = () => (g.__aialHoldemTable ||= { state: null, chain: Promise.resolve() });

/** 테이블 작업은 한 번에 하나씩 */
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const b = box();
  const run = b.chain.then(fn, fn);
  b.chain = run.catch(() => {});
  return run;
}

const hashDeck = (deck: string[], salt: string) => createHash('sha256').update(deck.join(',') + '|' + salt).digest('hex');
const startOpts = () => ({ rand: () => randomInt(0, 2 ** 32) / 2 ** 32, salt: randomBytes(16).toString('hex'), hash: hashDeck });

async function load(db: any): Promise<TableState> {
  const b = box();
  if (b.state) return b.state;
  const doc = (await db.collection('holdem_tables').findOne({ _id: TABLE_ID as any })) as any;
  const s: TableState = doc?.state || newTable(TABLE_ID);
  voidHand(s, Date.now()); // 재시작 전 진행 중이던 판은 무효
  const now = Date.now();
  for (const st of s.seats) if (st) st.lastSeen = now; // 재시작 직후 바로 "연결 끊김" 처리되지 않게
  b.state = s;
  await save(db, s);
  return s;
}
// 🎬 리플레이 (12-05): 판이 진행되는 동안 관전자 화면(남의 패는 가린 상태)을 바뀔 때마다 기록 → 판이 끝나면 저장
const handRec = new Map<string, { t0: number; frames: { t: number; table: unknown }[]; last: string }>();
function recordHandFrame(s: TableState) {
  const h = s.hand;
  if (!h) return;
  let rec = handRec.get(h.id);
  if (!rec) {
    for (const k of handRec.keys()) if (k !== h.id) handRec.delete(k);
    rec = { t0: Date.now(), frames: [], last: '' };
    handRec.set(h.id, rec);
  }
  const v = viewFor(s, '') as any;
  const table = { ...v, log: [], hand: v.hand ? { ...v.hand, deadline: 0, reveal: null, deckHash: undefined } : null, nextHandAt: 0 };
  const key = JSON.stringify(table);
  if (key === rec.last || rec.frames.length >= 300) return;
  rec.last = key;
  rec.frames.push({ t: Date.now() - rec.t0, table });
}
async function save(db: any, s: TableState) {
  recordHandFrame(s);
  await db.collection('holdem_tables').replaceOne({ _id: TABLE_ID as any }, { _id: TABLE_ID, state: s, updatedAt: Date.now() } as any, { upsert: true });
}
async function applyCredits(db: any, credits: Credit[], now: number) {
  for (const c of credits) {
    if (c.amount <= 0) continue;
    await db.collection('gacha_tickets').updateOne({ _id: c.member as any }, { $inc: { holdemChips: c.amount }, $set: { updatedAt: now } }, { upsert: true });
  }
}
async function logHandIfEnded(db: any, s: TableState, prevNo: number, prevEnded: boolean, now: number) {
  const h = s.hand;
  if (!h || !h.ended || !h.result || (h.no === prevNo && prevEnded)) return;
  const net = h.result.winners.map((w) => `${w.member} ${w.amount - (h.players[w.seat]?.total || 0) >= 0 ? '+' : ''}${w.amount - (h.players[w.seat]?.total || 0)}${w.hand ? `(${w.hand})` : ''}`).join(', ');
  await recordGachaLog(db, {
    type: 'holdem',
    member: h.result.winners[0]?.member || '-',
    message: `[멀티 홀덤] #${h.no} 팟 ${h.result.pot} — ${net}`,
    meta: { action: 'table_hand', handId: h.id, pot: h.result.pot, winners: h.result.winners, players: Object.keys(h.players).map((i) => s.seats[Number(i)]?.member) },
    createdAt: now,
  }).catch(() => {});
  const rec = handRec.get(h.id);
  handRec.delete(h.id);
  if (rec && rec.frames.length >= 2) {
    const top = h.result.winners[0];
    const humans = Object.keys(h.players).map((i) => s.seats[Number(i)]).filter((x) => x && !x.bot).map((x) => x!.member);
    saveGameReplay(db, {
      id: newPlayId(now),
      game: 'holdem_table',
      won: false, // 여러 명이 함께한 판 — 목록에는 '판'으로 표시 (30일 보관)
      member: top?.member || humans[0] || '-',
      boxLabel: `멀티 홀덤 #${h.no} · 팟 ${h.result.pot}${top ? ` · ${top.member} 승${top.hand ? `(${top.hand})` : ''}` : ''}`,
      data: { handNo: h.no, pot: h.result.pot, players: humans },
      frames: rec.frames,
      now,
    }).catch((e) => console.warn('holdem_table replay', e?.message));
  }
}
async function chipsOf(db: any, member: string) {
  if (!member) return 0;
  const d = (await db.collection('gacha_tickets').findOne({ _id: member as any })) as any;
  return Math.max(0, Number(d?.holdemChips) || 0);
}

/** tick + 저장 + 칩 반환 + 기록 */
async function step(db: any, s: TableState, now: number) {
  const prevNo = s.hand?.no || 0;
  const prevEnded = !!s.hand?.ended;
  const r = tick(s, now, startOpts());
  if (r.changed) await save(db, s);
  await applyCredits(db, r.credits, now);
  await logHandIfEnded(db, s, prevNo, prevEnded, now);
}

const validMember = (m: string) => MEMBERS.some((x) => x.name === m);

export async function GET(request: NextRequest) {
  const member = (request.nextUrl.searchParams.get('member') || '').trim();
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
  return locked(async () => {
    const now = Date.now();
    const s = await load(db);
    const i = member ? seatOf(s, member) : -1;
    if (i >= 0) s.seats[i]!.lastSeen = now; // 보고 있으면 연결 유지
    await step(db, s, now);
    return NextResponse.json(
      { success: true, serverNow: now, table: viewFor(s, member), chips: await chipsOf(db, member) },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const action = String(body?.action || '');
  const member: string = typeof body?.member === 'string' ? body.member.trim() : '';
  if (!validMember(member)) return NextResponse.json({ success: false, message: '멤버를 먼저 선택하세요.' }, { status: 400 });
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
  return locked(async () => {
    const now = Date.now();
    const s = await load(db);
    const fail = (message: string, status = 400) => NextResponse.json({ success: false, message }, { status });
    const prevNo = s.hand?.no || 0;
    const prevEnded = !!s.hand?.ended;
    const mine = seatOf(s, member);
    if (mine >= 0) s.seats[mine]!.lastSeen = now;

    if (action === 'sit') {
      const ops = await getGachaMachineOps(db);
      if (ops.suspended || ((ops.suspendedMinigames || []) as string[]).includes('holdem')) return fail('홀덤은 현재 운영 중단(점검중) 상태입니다.', 503);
      const seat = Math.floor(Number(body?.seat));
      const buyIn = Math.floor(Number(body?.buyIn));
      // 자리·금액 검사 먼저 (칩을 빼기 전에)
      const probe = JSON.parse(JSON.stringify(s)) as TableState;
      const err = sit(probe, member, seat, buyIn, now);
      if (err) return fail(err);
      const res = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, holdemChips: { $gte: buyIn } },
        { $inc: { holdemChips: -buyIn }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!res) return fail(`칩이 부족합니다. (바이인 ${buyIn}개 필요 — 얼티밋 홀덤 탭에서 가챠권으로 칩을 살 수 있어요)`);
      sit(s, member, seat, buyIn, now);
      await save(db, s);
    } else if (action === 'leave') {
      const r = leave(s, member, now);
      if (r.error) return fail(r.error);
      await save(db, s);
      await applyCredits(db, r.credits, now);
    } else if (action === 'act') {
      if (mine < 0) return fail('테이블에 앉아 있지 않습니다.');
      if (body?.handId !== s.hand?.id) return fail('판이 바뀌었습니다. 다시 확인해주세요.', 409);
      const kind = String(body?.kind || '');
      const a: TAction | null =
        kind === 'fold' ? { kind } : kind === 'check' ? { kind } : kind === 'call' ? { kind } : kind === 'raise' ? { kind, to: Number(body?.to) } : null;
      if (!a) return fail('알 수 없는 행동입니다.');
      const r = act(s, mine, a, now);
      if (r.error) return fail(r.error);
      s.version += 1;
      await save(db, s);
      await applyCredits(db, r.credits, now);
    } else if (action === 'sitout' || action === 'back') {
      const err = setSitOut(s, member, action === 'sitout', now);
      if (err) return fail(err);
      await save(db, s);
    } else if (action === 'topup') {
      const amount = Math.floor(Number(body?.amount));
      const probe = JSON.parse(JSON.stringify(s)) as TableState;
      const err = topUp(probe, member, amount, now);
      if (err) return fail(err);
      const res = await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, holdemChips: { $gte: amount } },
        { $inc: { holdemChips: -amount }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      );
      if (!res) return fail('칩이 부족합니다.');
      topUp(s, member, amount, now);
      await save(db, s);
    } else {
      return fail('알 수 없는 요청입니다.');
    }
    await logHandIfEnded(db, s, prevNo, prevEnded, now);
    await step(db, s, now);
    return NextResponse.json({ success: true, serverNow: now, table: viewFor(s, member), chips: await chipsOf(db, member), maxBuyIn: BUYIN_MAX });
  });
}
