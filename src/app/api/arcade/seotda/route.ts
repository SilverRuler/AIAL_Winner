import { NextRequest } from 'next/server';
import { randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate, spendTickets } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';

/**
 * 🎴 섯다 1:1 (컴퓨터) (2026-12-08) — 두 장 섯다, 화투 1~10월 20장
 *  - 판돈 가챠권 1장 (하루 15판). 내 패 2장을 보고: 다이(포기) · 콜(그대로 승부) · 따당(1장 더 걸기 → 컴퓨터가 받거나 죽음)
 *  - 이기면 건 만큼 2배 · 비기면(같은 족보·구사) 돌려받기
 *  - 족보: 38광땡 > 13·18광땡 > 장땡~1땡 > 알리 > 독사 > 구삥 > 장삥 > 장사 > 세륙 > 갑오~망통
 *    특수: 암행어사(4·7 열끗)는 13·18광땡을, 땡잡이(3광·7열끗)는 1~9땡을 잡는다. 구사(4·9)는 상대가 알리 이하면 무승부.
 *  POST {action:'start'} (진행 중이면 이어서) · {action:'die'|'call'|'raise', id}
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

type Game = { id: string; member: string; start: number; me: number[]; cpu: number[]; bet: number; done: boolean; result: string; payout: number; cpuDied: boolean };
const G = globalThis as unknown as { __aialSeotda?: Map<string, Game> };
const games = () => (G.__aialSeotda ??= new Map());

function view(g: Game) {
  const mh = evalHand(g.me[0], g.me[1]);
  const ch = evalHand(g.cpu[0], g.cpu[1]);
  return {
    id: g.id,
    me: g.me,
    myHand: mh.name,
    cpu: g.done && !g.cpuDied && g.result !== 'die' ? g.cpu : null,
    cpuHand: g.done && !g.cpuDied && g.result !== 'die' ? ch.name : null,
    bet: g.bet,
    done: g.done,
    result: g.result,
    payout: g.payout,
  };
}

async function finish(db: any, g: Game, result: 'win' | 'lose' | 'draw' | 'die' | 'cpu_die') {
  g.done = true;
  g.result = result;
  g.payout = result === 'win' || result === 'cpu_die' ? g.bet * 2 : result === 'draw' ? g.bet : 0;
  if (g.payout > 0) await grantGachaTickets(db, g.member, g.payout);
  const mh = evalHand(g.me[0], g.me[1]), ch = evalHand(g.cpu[0], g.cpu[1]);
  const L: Record<string, string> = { win: '승리', lose: '패배', draw: '무승부', die: '다이(포기)', cpu_die: '컴퓨터 다이' };
  await recordGachaLog(db, {
    type: 'seotda' as any,
    member: g.member,
    message: g.payout > g.bet ? `🎴 [섯다] ${g.member}님 ${mh.name}로 ${L[result]} → 가챠권 +${g.payout}장` : `[섯다] ${g.member}님 ${mh.name} · ${L[result]}${result === 'lose' ? ` (컴퓨터 ${ch.name})` : ''}`,
    meta: { id: g.id, result, bet: g.bet, payout: g.payout, myHand: mh.name, myRank: mh.rank, cpuHand: ch.name },
    createdAt: Date.now(),
  });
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
    const g: Game = { id: `sd_${now}_${Math.random().toString(36).slice(2, 7)}`, member: me, start: now, me: [d[0], d[2]], cpu: [d[1], d[3]], bet: 1, done: false, result: '', payout: 0, cpuDied: false };
    games().set(me, g);
    return jsonNoStore({ success: true, used: q.usedAfter, limit: DAILY, game: view(g), ticketsByMember: await getAllMemberTicketBalances(db) });
  }

  if (!cur || cur.id !== String(body?.id || '') || cur.done) return jsonNoStore({ success: false, message: '끝났거나 없는 판이에요.' }, 404);
  const g = cur;
  const showdown = async () => {
    const c = compare(evalHand(g.me[0], g.me[1]), evalHand(g.cpu[0], g.cpu[1]));
    await finish(db, g, c > 0 ? 'win' : c < 0 ? 'lose' : 'draw');
  };
  if (body?.action === 'die') await finish(db, g, 'die');
  else if (body?.action === 'call') await showdown();
  else if (body?.action === 'raise') {
    if ((await spendTickets(db, me, 1)) === null) return jsonNoStore({ success: false, message: '따당할 가챠권이 부족해요.', game: view(g) }, 400);
    g.bet = 2;
    // 컴퓨터: 5끗 이상이거나 특수패면 받고, 약하면 대개 죽는다 (가끔 허세로 받기)
    const ch = evalHand(g.cpu[0], g.cpu[1]);
    const call = ch.rank >= 105 || !!ch.tag || Math.random() < 0.25;
    if (!call) {
      g.cpuDied = true;
      await finish(db, g, 'cpu_die');
    } else await showdown();
  } else return jsonNoStore({ success: false }, 400);
  return jsonNoStore({ success: true, game: view(g), ...(g.done ? { ticketsByMember: await getAllMemberTicketBalances(db) } : {}) });
}
