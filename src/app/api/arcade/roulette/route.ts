/**
 * 🎡 데일리 무료 룰렛 (시즌2 · 시스템 3)
 *  - 하루 1회, 무료. 오늘 출석했거나 식사를 1번 이상 올린 멤버만.
 *  - 결과는 서버가 정하고, 화면(휠)은 서버가 준 칸(segmentIndex)에 멈추는 연출만 한다.
 *  - 중복 방지: daily_roulette_logs 의 _id = "<KST날짜>__<멤버>" → 두 번째 insert 는 실패 → 보상은 insert 성공 후에만.
 */
import { scaleGachaSol } from '@/constants/gacha';
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { grantGachaTickets, isAdminAuthorized, recordGachaLog } from '@/lib/gachaServer';
import { announce, arcadeAuth, arcadeSuspended, isMemberName, jsonNoStore, kstDate } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

type Outcome = 'none' | 't1' | 't2' | 'jackpot';
/** 휠 8칸 (화면 순서). 결과를 먼저 뽑고 같은 결과의 칸 중 하나에 멈춘다 */
const SEGMENTS: { outcome: Outcome; label: string; color: string }[] = [
  { outcome: 'none', label: '꽝', color: '#334155' },
  { outcome: 't1', label: '가챠권 +1', color: '#0891b2' },
  { outcome: 'none', label: '꽝', color: '#475569' },
  { outcome: 't2', label: '가챠권 +2', color: '#7c3aed' },
  { outcome: 'none', label: '꽝', color: '#334155' },
  { outcome: 't1', label: '가챠권 +1', color: '#0e7490' },
  { outcome: 'none', label: '꽝', color: '#475569' },
  { outcome: 'jackpot', label: '잭팟 0.0002 SOL', color: '#d97706' },
];
/** 확률(%) — 기대값 ≈ 0.51장/인/일 */
const WEIGHTS: Record<Outcome, number> = { none: 55, t1: 33, t2: 9, jackpot: 3 };
const JACKPOT_SOL = scaleGachaSol(0.002); // 시즌2: 1/10

function pickOutcome(): Outcome {
  let r = Math.random() * 100;
  for (const k of Object.keys(WEIGHTS) as Outcome[]) {
    r -= WEIGHTS[k];
    if (r < 0) return k;
  }
  return 'none';
}

async function isEligible(db: any, member: string, date: string) {
  const [att, meal] = await Promise.all([
    db.collection('gacha_attendance').countDocuments({ date, member }, { limit: 1 }),
    db.collection('meals').countDocuments({ date, member }, { limit: 1 }),
  ]);
  return att > 0 || meal > 0;
}

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const member = new URL(request.url).searchParams.get('member') || '';
  const date = kstDate();
  const [today, recent, suspended] = await Promise.all([
    isMemberName(member) ? db.collection('daily_roulette_logs').findOne({ _id: `${date}__${member}` as any }) : null,
    db.collection('daily_roulette_logs').find({ outcome: { $ne: 'none' } }).sort({ createdAt: -1 }).limit(8).toArray(),
    arcadeSuspended(db, 'daily_roulette'),
  ]);
  const eligible = isMemberName(member) ? await isEligible(db, member, date) : false;
  return jsonNoStore({
    success: true,
    date,
    suspended,
    segments: SEGMENTS.map((s) => ({ label: s.label, color: s.color, outcome: s.outcome })),
    weights: WEIGHTS,
    today: today ? { segmentIndex: (today as any).segmentIndex, outcome: (today as any).outcome, label: (today as any).label } : null,
    eligible,
    recent: recent.map((r: any) => ({ member: r.member, label: r.label, createdAt: r.createdAt })),
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);

  // 관리자: 오늘 기록 지우기 (다시 돌릴 수 있게)
  if (body?.action === 'reset') {
    if (!isAdminAuthorized(request, body)) return jsonNoStore({ success: false, message: '관리자만 가능합니다.' }, 403);
    const member = String(body?.member || '');
    if (!isMemberName(member)) return jsonNoStore({ success: false, message: '멤버를 선택하세요.' }, 400);
    const r = await db.collection('daily_roulette_logs').deleteOne({ _id: `${kstDate()}__${member}` as any });
    return jsonNoStore({ success: true, message: r.deletedCount ? `${member}님의 오늘 룰렛 기록을 지웠어요.` : '오늘 기록이 없어요.' });
  }

  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const { member } = auth;
  if (await arcadeSuspended(db, 'daily_roulette')) return jsonNoStore({ success: false, message: '데일리 룰렛은 점검 중입니다.' }, 423);

  const now = Date.now();
  const date = kstDate(now);
  if (!(await isEligible(db, member, date))) {
    return jsonNoStore({ success: false, message: '오늘 출석하거나 식사를 1번 올리면 돌릴 수 있어요!' }, 403);
  }

  const outcome = pickOutcome();
  const candidates = SEGMENTS.map((s, i) => (s.outcome === outcome ? i : -1)).filter((i) => i >= 0);
  const segmentIndex = candidates[Math.floor(Math.random() * candidates.length)];
  const seg = SEGMENTS[segmentIndex];
  try {
    await db.collection('daily_roulette_logs').insertOne({
      _id: `${date}__${member}` as any,
      id: `${date}__${member}`,
      date,
      member,
      outcome,
      label: seg.label,
      segmentIndex,
      createdAt: now,
    });
  } catch (e: any) {
    if (e?.code === 11000) return jsonNoStore({ success: false, message: '오늘은 이미 돌렸어요. 내일 또 만나요!' }, 409);
    throw e;
  }

  // 보상 (insert 성공 후에만)
  let tickets = 0;
  if (outcome === 't1') tickets = 1;
  if (outcome === 't2') tickets = 2;
  if (tickets) await grantGachaTickets(db, member, tickets);
  if (outcome === 'jackpot') {
    const id = `gwin_${now}_${Math.random().toString(36).substring(2, 7)}`;
    await db.collection('gacha_wins').insertOne({
      _id: id as any,
      id,
      member,
      boxId: `daily_roulette_${date}`,
      boxLabel: '데일리 룰렛 잭팟',
      colorTheme: 'gold',
      rewardType: 'SOL',
      rewardAmount: JACKPOT_SOL,
      unboxed: true,
      claimStatus: 'unclaimed',
      notified: false,
      createdAt: now,
    });
  }
  await recordGachaLog(db, {
    type: 'daily_roulette',
    member,
    message: `🎡 [데일리 룰렛] ${member}님 ${seg.label}${outcome === 'none' ? '' : '!'}`,
    meta: { outcome, segmentIndex, tickets, sol: outcome === 'jackpot' ? JACKPOT_SOL : 0 },
    createdAt: now,
  });
  if (outcome === 'jackpot' || outcome === 't2') {
    // 결과 공지는 휠이 멈춘 뒤(약 5초)에 — 바로 보내면 채팅으로 결과가 먼저 보인다
    setTimeout(() => {
      announce(
        outcome === 'jackpot' ? `🎡 <b>[데일리 룰렛] 잭팟!</b>\n👤 <b>${member}</b>님이 <b>${JACKPOT_SOL} SOL</b> 당첨!` : null,
        `🎡 ${member}님이 데일리 룰렛에서 ${seg.label} 당첨!`
      );
    }, 5500);
  }
  return jsonNoStore({ success: true, segmentIndex, outcome, label: seg.label, tickets, sol: outcome === 'jackpot' ? JACKPOT_SOL : 0 });
}
