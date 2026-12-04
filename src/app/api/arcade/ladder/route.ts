/**
 * 🪜 사다리타기 (시즌2 · 시스템 3) — 가챠권을 걸지 않는 "현실 내기" 기록 도구
 *  - 만들 때 서버가 가로줄과 결과를 확정·저장 → 누가 열어도 같은 사다리, 같은 결과 (화면은 재생만)
 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { grantGachaTickets, kstDateString, recordGachaLog, releaseDailyQuota, tryConsumeDailyQuota } from '@/lib/gachaServer';
import { announce, arcadeAuth, arcadeSuspended, isMemberName, jsonNoStore, spendTickets } from '@/lib/arcade';

// 🎟️ 가챠권 사다리 (2026-12-04): 1~3장을 걸고 8개 출발점 중 하나를 고르면, 도착 칸의 배수만큼 돌려받는다.
//  도착 칸 = 꽝 4 · x1 2 · x2 1 · x3 1 (서버가 매번 섞음) → 기대값 0.875배 (하우스 엣지 12.5%)
//  하루 10회. 결과(가로줄·도착 칸 배치)는 고르기 전에 서버가 정하지 않고, 고른 순간 서버가 만들고 저장한다.
const BET_COLS = 8;
const BET_MULTS = [0, 0, 0, 0, 1, 1, 2, 3];
const BET_MAX = 3;
const BET_DAILY_LIMIT = 10;

export const dynamic = 'force-dynamic';

const clean = (v: unknown, max: number) =>
  String(v ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const id = new URL(request.url).searchParams.get('id');
  if (id) {
    const g = await db.collection('ladder_games').findOne({ _id: id as any }, { projection: { _id: 0 } });
    return g ? jsonNoStore({ success: true, game: g }) : jsonNoStore({ success: false, message: '사다리를 찾을 수 없어요.' }, 404);
  }
  if (new URL(request.url).searchParams.get('mode') === 'bet') {
    const member = new URL(request.url).searchParams.get('member') || '';
    const bets = await db
      .collection('ladder_games')
      .find({ mode: 'bet' }, { projection: { _id: 0, id: 1, hostMember: 1, amount: 1, mult: 1, payout: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(12)
      .toArray();
    let usedToday = 0;
    if (isMemberName(member)) {
      const q = (await db.collection('gacha_daily_limits').findOne({ _id: `${member}__ladder_bets__${kstDateString(Date.now())}` as any })) as any;
      usedToday = Number(q?.count) || 0;
    }
    return jsonNoStore({ success: true, bets, usedToday, dailyLimit: BET_DAILY_LIMIT, maxBet: BET_MAX, cols: BET_COLS, mults: BET_MULTS });
  }
  const list = await db
    .collection('ladder_games')
    .find({ mode: { $ne: 'bet' } }, { projection: { _id: 0, id: 1, title: 1, hostMember: 1, participants: 1, results: 1, createdAt: 1 } })
    .sort({ createdAt: -1 })
    .limit(10)
    .toArray();
  return jsonNoStore({ success: true, games: list });
}

/** 가로줄 생성: 행마다 이웃 칸과 겹치지 않게 랜덤 */
function makeRungs(n: number) {
  const rows = Math.max(8, n * 2 + 4);
  const rungs: { col: number; row: number }[] = [];
  for (let row = 0; row < rows; row++) {
    let prev = -2;
    for (let col = 0; col < n - 1; col++) {
      if (col - prev > 1 && Math.random() < 0.42) {
        rungs.push({ col, row });
        prev = col;
      }
    }
  }
  // 모든 칸 사이에 가로줄이 최소 1개는 있게 (안 그러면 그대로 내려감)
  for (let col = 0; col < n - 1; col++) {
    if (!rungs.some((r) => r.col === col)) {
      for (let row = 0; row < rows; row++) {
        if (!rungs.some((r) => r.row === row && Math.abs(r.col - col) <= 1)) {
          rungs.push({ col, row });
          break;
        }
      }
    }
  }
  rungs.sort((a, b) => a.row - b.row || a.col - b.col);
  return { rows, rungs };
}

function walk(start: number, rows: number, rungs: { col: number; row: number }[]) {
  let c = start;
  for (let row = 0; row < rows; row++) {
    if (rungs.some((r) => r.row === row && r.col === c)) c += 1;
    else if (rungs.some((r) => r.row === row && r.col === c - 1)) c -= 1;
  }
  return c;
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  if (await arcadeSuspended(db, 'ladder', false)) return jsonNoStore({ success: false, message: '사다리는 점검 중입니다.' }, 423);
  if (body?.mode === 'bet') return betLadder(db, auth.member, body);

  const participants: string[] = Array.isArray(body?.participants) ? [...new Set<string>(body.participants.map((p: unknown) => clean(p, 12)).filter(Boolean))] : [];
  if (participants.length < 2 || participants.length > 12) return jsonNoStore({ success: false, message: '참가자는 2~12명이에요.' }, 400);
  if (!participants.every(isMemberName)) return jsonNoStore({ success: false, message: '참가자는 멤버 중에서 골라주세요.' }, 400);
  const rawPrizes: string[] = Array.isArray(body?.prizes) ? body.prizes.map((p: unknown) => clean(p, 16)) : [];
  const prizes = participants.map((_, i) => rawPrizes[i] || '통과');
  if (!prizes.some((p) => p !== '통과')) return jsonNoStore({ success: false, message: '당첨/벌칙 항목을 1개 이상 적어주세요.' }, 400);
  const title = clean(body?.title, 30) || '사다리타기';

  const { rows, rungs } = makeRungs(participants.length);
  const results = participants.map((member, i) => ({ member, prize: prizes[walk(i, rows, rungs)] }));
  const now = Date.now();
  const id = `lad_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const game = { id, title, hostMember: auth.member, participants, prizes, rows, rungs, results, createdAt: now };
  await db.collection('ladder_games').insertOne({ _id: id as any, ...game });
  await recordGachaLog(db, {
    type: 'ladder',
    member: auth.member,
    message: `🪜 [사다리] ${auth.member}님이 "${title}" 사다리를 만들었습니다 (${participants.length}명)`,
    meta: { ladderId: id },
    createdAt: now,
  });
  if (body?.announce) {
    const lines = results.filter((r) => r.prize !== '통과').map((r) => `${r.member} → ${r.prize}`);
    // 결과는 애니메이션이 끝날 즈음 공지
    setTimeout(() => {
      announce(
        `🪜 <b>[사다리] ${title}</b>\n` + results.map((r) => `• ${r.member} → <b>${r.prize}</b>`).join('\n'),
        `🪜 "${title}" 결과: ${lines.join(', ') || '전원 통과'}`
      );
    }, 9000);
  }
  return jsonNoStore({ success: true, game });
}

async function betLadder(db: any, member: string, body: any) {
  if (await arcadeSuspended(db, 'ladder', true)) return jsonNoStore({ success: false, message: '사다리는 점검 중입니다.' }, 423);
  const amount = Math.floor(Number(body?.amount));
  const pick = Math.floor(Number(body?.pick));
  if (!(amount >= 1 && amount <= BET_MAX)) return jsonNoStore({ success: false, message: `1~${BET_MAX}장까지 걸 수 있어요.` }, 400);
  if (!(pick >= 0 && pick < BET_COLS)) return jsonNoStore({ success: false, message: '출발점을 골라주세요.' }, 400);
  const now = Date.now();
  const quota = await tryConsumeDailyQuota(db, member, 'ladder_bets', 1, BET_DAILY_LIMIT, now);
  if (!quota.allowed) return jsonNoStore({ success: false, message: `오늘 가챠권 사다리 ${BET_DAILY_LIMIT}회를 모두 했어요. 내일 다시 도전해주세요!` }, 429);
  const left = await spendTickets(db, member, amount);
  if (left === null) {
    await releaseDailyQuota(db, member, 'ladder_bets', 1, now);
    return jsonNoStore({ success: false, message: '가챠권이 부족해요.' }, 402);
  }
  const mults = [...BET_MULTS];
  for (let i = mults.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [mults[i], mults[j]] = [mults[j], mults[i]];
  }
  const { rows, rungs } = makeRungs(BET_COLS);
  const end = walk(pick, rows, rungs);
  const mult = mults[end];
  const payout = amount * mult;
  const tickets = payout > 0 ? await grantGachaTickets(db, member, payout) : left;
  const id = `ladb_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const prizes = mults.map((m) => (m === 0 ? '꽝' : `x${m}`));
  const game = { id, mode: 'bet', title: `🎟️ ${member}의 가챠권 사다리`, hostMember: member, amount, pick, end, mult, payout, cols: BET_COLS, prizes, rows, rungs, createdAt: now };
  await db.collection('ladder_games').insertOne({ _id: id as any, ...game });
  const resultText = mult === 0 ? `꽝 (-${amount}장)` : mult === 1 ? `x1 본전 (${amount}장 돌려받음)` : `x${mult} 당첨! (+${payout}장)`;
  await recordGachaLog(db, {
    type: 'ladder',
    member,
    message: `🪜 [가챠권 사다리] ${member}님이 ${amount}장 걸고 ${pick + 1}번 출발 → ${resultText}`,
    meta: { ladderId: id, amount, pick, end, mult, payout },
    createdAt: now,
  });
  if (mult >= 3) announce(null, `🪜 ${member}님이 가챠권 사다리에서 x${mult} 대박! (+${payout}장)`);
  return jsonNoStore({ success: true, game, tickets, usedToday: quota.usedAfter, dailyLimit: BET_DAILY_LIMIT });
}
