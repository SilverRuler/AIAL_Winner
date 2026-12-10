import { NextRequest } from 'next/server';
import { randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate, spendTickets } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';

/**
 * 🎴 섯다 1:1 (컴퓨터) (2026-12-08) — 두 장 섯다, 화투 1~10월 20장
 *  - 판돈 가챠권 1장 (하루 15판). 한 장씩 받고 그때마다 베팅: 다이(포기) · 체크(그대로) · 따당(1장 더)
 *    내가 따당 → 컴퓨터가 받거나(콜) 죽음(다이) · 내가 체크 → 컴퓨터가 따당을 걸 수도 (그러면 콜하거나 다이)
 *  - 이기면 건 만큼 2배 · 비기면(같은 족보·구사) 돌려받기
 *  - 족보: 38광땡 > 13·18광땡 > 장땡~1땡 > 알리 > 독사 > 구삥 > 장삥 > 장사 > 세륙 > 갑오~망통
 *    특수: 암행어사(4·7 열끗)는 13·18광땡을, 땡잡이(3광·7열끗)는 1~9땡을 잡는다. 구사(4·9)는 상대가 알리 이하면 무승부.
 *  POST {action:'start'} (진행 중이면 이어서) · {action:'die'|'check'|'raise'|'call', id}
 */
export const dynamic = 'force-dynamic';
const DAILY = 15;
// 카드 id 0~19: 월 = floor(id/2)+1, 짝수 id = 그 달의 광/열끗
const monthOf = (id: number) => Math.floor(id / 2) + 1;
const special = (id: number) => id % 2 === 0;
const isGwang = (id: number) => special(id) && [1, 3, 8].includes(monthOf(id));
export function cardLabel(id: number) {
  const m = monthOf(id);
  return `${m}${isGwang(id) ? '광' : special(id) ? '열끗' : '띠'}`;
}
type Hand = { rank: number; name: string; tag?: 'amhaeng' | 'ttaengjabi' | 'gusa' };
export function evalHand(a: number, b: number): Hand {
  const ma = monthOf(a), mb = monthOf(b);
  const lo = Math.min(ma, mb), hi = Math.max(ma, mb);
  if (isGwang(a) && isGwang(b)) {
    if (lo === 3 && hi === 8) return { rank: 1000, name: '38광땡' };
    return { rank: 900, name: `${lo}${hi}광땡` };
  }
  if (ma === mb) return { rank: 800 + ma, name: ma === 10 ? '장땡' : `${ma}땡` };
  const both = special(a) && special(b);
  if (lo === 4 && hi === 7 && both) return { rank: 101, name: '암행어사', tag: 'amhaeng' };
  if (lo === 3 && hi === 7 && both) return { rank: 100, name: '땡잡이', tag: 'ttaengjabi' };
  const pairs: [number, number, number, string][] = [
    [1, 2, 700, '알리'],
    [1, 4, 690, '독사'],
    [1, 9, 680, '구삥'],
    [1, 10, 670, '장삥'],
    [4, 10, 660, '장사'],
    [4, 6, 650, '세륙'],
  ];
  const p = pairs.find(([x, y]) => x === lo && y === hi);
  if (p) return { rank: p[2], name: p[3] };
  const k = (ma + mb) % 10;
  if (lo === 4 && hi === 9) return { rank: 100 + k, name: '구사', tag: 'gusa' };
  return { rank: 100 + k, name: k === 9 ? '갑오' : k === 0 ? '망통' : `${k}끗` };
}
/** 1 = a 승, -1 = b 승, 0 = 무승부 */
export function compare(a: Hand, b: Hand): number {
  const sp = (x: Hand, y: Hand) => {
    if (x.tag === 'amhaeng' && y.rank === 900) return 1;
    if (x.tag === 'ttaengjabi' && y.rank >= 801 && y.rank <= 809) return 1;
    return 0;
  };
  if (sp(a, b)) return 1;
  if (sp(b, a)) return -1;
  if (a.tag === 'gusa' && b.rank <= 700) return 0;
  if (b.tag === 'gusa' && a.rank <= 700) return 0;
  return a.rank > b.rank ? 1 : a.rank < b.rank ? -1 : 0;
}

type Stage = 'r1' | 'r1_resp' | 'r2' | 'r2_resp';
type Game = { id: string; member: string; start: number; me: number[]; cpu: number[]; deck: number[]; stage: Stage; bet: number; done: boolean; result: string; payout: number; cpuDied: boolean; cpuSay: string };
const G = globalThis as unknown as { __aialSeotda2?: Map<string, Game> };
const games = () => (G.__aialSeotda2 ??= new Map());
const MAX_BET = 5;

function cardName(id: number) {
  const m = monthOf(id);
  return `${m}월${isGwang(id) ? ' 광' : ''}`;
}
function view(g: Game) {
  const two = g.me.length === 2;
  const mh = two ? evalHand(g.me[0], g.me[1]) : null;
  const ch = g.cpu.length === 2 ? evalHand(g.cpu[0], g.cpu[1]) : null;
  const show = g.done && !g.cpuDied && g.result !== 'die';
  return {
    id: g.id,
    me: g.me,
    myHand: mh ? mh.name : cardName(g.me[0]),
    cpuCount: g.cpu.length,
    cpu: show ? g.cpu : null,
    cpuHand: show && ch ? ch.name : null,
    stage: g.stage,
    bet: g.bet,
    canRaise: g.bet < MAX_BET,
    cpuSay: g.cpuSay,
    done: g.done,
    result: g.result,
    payout: g.payout,
  };
}
/** 컴퓨터 패 세기 0~1 */
function cpuStrength(g: Game) {
  if (g.cpu.length === 1) {
    const c = g.cpu[0], m = monthOf(c);
    return isGwang(c) ? 0.8 : m === 10 ? 0.72 : m === 9 ? 0.6 : m === 1 ? 0.62 : 0.25 + m * 0.03;
  }
  const h = evalHand(g.cpu[0], g.cpu[1]);
  if (h.rank >= 800) return 0.95;
  if (h.rank >= 650) return 0.8;
  if (h.tag) return 0.5;
  if (h.rank >= 107) return 0.62;
  if (h.rank >= 105) return 0.45;
  return 0.18;
}
const jitter = () => (Math.random() - 0.5) * 0.3;

async function finish(db: any, g: Game, result: 'win' | 'lose' | 'draw' | 'die' | 'cpu_die') {
  g.done = true;
  g.result = result;
  // 컴퓨터가 내 따당에 죽으면: 내가 건 것 + 컴퓨터가 받아 둔 만큼 (마지막 1장은 받지 않았으니 2×판돈-1)
  g.payout = result === 'win' ? g.bet * 2 : result === 'cpu_die' ? g.bet * 2 - 1 : result === 'draw' ? g.bet : 0;
  if (g.payout > 0) await grantGachaTickets(db, g.member, g.payout);
  const mh = g.me.length === 2 ? evalHand(g.me[0], g.me[1]) : { name: cardName(g.me[0]), rank: 0 };
  const ch = g.cpu.length === 2 ? evalHand(g.cpu[0], g.cpu[1]) : { name: '?', rank: 0 };
  const L: Record<string, string> = { win: '승리', lose: '패배', draw: '무승부', die: '다이(포기)', cpu_die: '컴퓨터 다이' };
  await recordGachaLog(db, {
    type: 'seotda' as any,
    member: g.member,
    message: g.payout > g.bet ? `🎴 [섯다] ${g.member}님 ${mh.name}로 ${L[result]} → 가챠권 +${g.payout}장` : `[섯다] ${g.member}님 ${mh.name} · ${L[result]}${result === 'lose' ? ` (컴퓨터 ${ch.name})` : ''} · 판돈 ${g.bet}장`,
    meta: { id: g.id, result, bet: g.bet, payout: g.payout, myHand: mh.name, myRank: mh.rank, cpuHand: ch.name },
    createdAt: Date.now(),
  });
}
/** 이번 베팅이 끝남 → 둘째 장을 돌리거나 승부 */
async function advance(db: any, g: Game) {
  if (g.stage === 'r1' || g.stage === 'r1_resp') {
    g.me.push(g.deck.pop()!);
    g.cpu.push(g.deck.pop()!);
    g.stage = 'r2';
    return;
  }
  const c = compare(evalHand(g.me[0], g.me[1]), evalHand(g.cpu[0], g.cpu[1]));
  await finish(db, g, c > 0 ? 'win' : c < 0 ? 'lose' : 'draw');
}

export async function GET(request: NextRequest) {
  const member = request.nextUrl.searchParams.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: true, used: 0, limit: DAILY });
  const db = await getDatabase();
  const d = (await db?.collection('gacha_daily_limits').findOne({ _id: `${member}__seotda_plays__${kstDate()}` as any })) as any;
  const cur = games().get(member);
  return jsonNoStore({ success: true, used: Math.max(0, Number(d?.count) || 0), limit: DAILY, active: !!(cur && !cur.done) });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const me = auth.member;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const now = Date.now();
  for (const [k, x] of games()) if (now - x.start > 3 * 3600_000) games().delete(k);
  const cur = games().get(me);

  if (body?.action === 'start') {
    if (cur && !cur.done) return jsonNoStore({ success: true, resumed: true, game: view(cur) });
    const q = await tryConsumeDailyQuota(db, me, 'seotda_plays', 1, DAILY, now);
    if (!q.allowed) return jsonNoStore({ success: false, message: `오늘 섯다(하루 ${DAILY}판)를 모두 했어요. 내일 다시 도전해 주세요!` }, 429);
    if ((await spendTickets(db, me, 1)) === null) {
      await releaseDailyQuota(db, me, 'seotda_plays', 1, now);
      return jsonNoStore({ success: false, message: `${me}님의 가챠권이 부족해요.` }, 400);
    }
    const d = Array.from({ length: 20 }, (_, i) => i);
    for (let i = d.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [d[i], d[j]] = [d[j], d[i]];
    }
    const g: Game = { id: `sd_${now}_${Math.random().toString(36).slice(2, 7)}`, member: me, start: now, me: [d.pop()!], cpu: [d.pop()!], deck: d, stage: 'r1', bet: 1, done: false, result: '', payout: 0, cpuDied: false, cpuSay: '' };
    games().set(me, g);
    return jsonNoStore({ success: true, used: q.usedAfter, limit: DAILY, game: view(g), ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (!cur || cur.id !== String(body?.id || '') || cur.done) return jsonNoStore({ success: false, message: '끝났거나 없는 판이에요.' }, 404);
  const g = cur;
  const a = String(body?.action || '');
  g.cpuSay = '';
  const resp = g.stage === 'r1_resp' || g.stage === 'r2_resp';
  const pay = async () => {
    if ((await spendTickets(db, me, 1)) === null) return false;
    g.bet++;
    return true;
  };
  let diedUsed: number | undefined;
  if (a === 'die') {
    await releaseDailyQuota(db, me, 'seotda_plays', 1, now);
    const qDoc = (await db.collection('gacha_daily_limits').findOne({ _id: `${me}__seotda_plays__${kstDate(now)}` as any })) as any;
    diedUsed = Math.max(0, Number(qDoc?.count) || 0);
    await finish(db, g, 'die');
  }
  else if (resp) {
    // 컴퓨터가 따당을 걸어 온 상태 → 콜(1장 더) 또는 다이
    if (a !== 'call') return jsonNoStore({ success: false, message: '콜 또는 다이를 골라 주세요.', game: view(g) }, 400);
    if (!(await pay())) return jsonNoStore({ success: false, message: '콜할 가챠권이 부족해요.', game: view(g) }, 400);
    await advance(db, g);
  } else if (a === 'raise') {
    if (g.bet >= MAX_BET) return jsonNoStore({ success: false, message: `판돈은 ${MAX_BET}장까지예요.`, game: view(g) }, 400);
    if (!(await pay())) return jsonNoStore({ success: false, message: '따당할 가챠권이 부족해요.', game: view(g) }, 400);
    if (cpuStrength(g) + jitter() < 0.4) {
      g.cpuDied = true;
      g.cpuSay = '다이';
      await finish(db, g, 'cpu_die');
    } else {
      g.cpuSay = '콜';
      await advance(db, g);
    }
  } else if (a === 'check') {
    // 컴퓨터가 세면 따당을 걸어 온다 (가끔 허세)
    const s = cpuStrength(g);
    if (g.bet < MAX_BET && (s + jitter() >= 0.74 || Math.random() < 0.08)) {
      g.cpuSay = '따당';
      g.stage = g.stage === 'r1' ? 'r1_resp' : 'r2_resp';
    } else {
      g.cpuSay = '체크';
      await advance(db, g);
    }
  } else return jsonNoStore({ success: false }, 400);
  return jsonNoStore({ success: true, ...(diedUsed !== undefined ? { used: diedUsed, limit: DAILY } : {}), game: view(g), ...(g.done ? { ticketsByMember: await getAllMemberTicketBalances(db) } : {}) });
}
