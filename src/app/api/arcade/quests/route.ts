import { NextRequest } from 'next/server';
import { createHash } from 'crypto';
import type { Db } from 'mongodb';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, isMemberName, jsonNoStore, kstDate } from '@/lib/arcade';
import { getAllMemberTicketBalances, grantGachaTickets, recordGachaLog } from '@/lib/gachaServer';

/**
 * 📋 일일 퀘스트 (오늘의 랜덤 3종)
 *  - 멤버별·날짜별 시드로 쉬운 인기 게임/활동 8종 중 3종을 매일 랜덤 배정
 *  - 마작·블랙잭·포켓볼 등 비인기/고난도 종목은 제외
 *  - 각 퀘스트 완료 시 가챠권 +1장, 3종 모두 완료 시 올클리어 보너스 +1장 (하루 최대 +4장)
 */
export const dynamic = 'force-dynamic';

type QuestDef = {
  id: string;
  title: string;
  desc: string;
  icon: string;
  target: number;
  reward: number;
};

const QUEST_POOL: QuestDef[] = [
  { id: 'gacha_1', title: '가챠 한 판!', desc: '아무 가챠판 1회 도전하기', icon: '🕹️', target: 1, reward: 1 },
  { id: 'seotda_1', title: '섯다 한 판', desc: '미니게임 [섯다] 1판 플레이하기', icon: '🎴', target: 1, reward: 1 },
  { id: 'janken_1', title: '짱켄맨 도전', desc: '미니게임 [짱켄맨] 1판 플레이하기', icon: '✊', target: 1, reward: 1 },
  { id: 'hoops_1', title: '농구 슛!', desc: '로비 [농구 슈팅] 1판 플레이하기', icon: '🏀', target: 1, reward: 1 },
  { id: 'darts_1', title: '다트 던지기', desc: '미니게임 [다트] 1판 플레이하기', icon: '🎯', target: 1, reward: 1 },
  { id: 'pachinko_5', title: '파친코 5발', desc: '미니게임 [파친코] 구슬 5발 쏘기', icon: '🪙', target: 5, reward: 1 },
  { id: 'alkkagi_1', title: '알까기 한 판', desc: '미니게임 [알까기] 1판 플레이하기', icon: '⚫', target: 1, reward: 1 },
  { id: 'attend_or_meal', title: '오늘의 출석/식사', desc: '오늘 출석체크 또는 식사배틀 사진 올리기', icon: '📅', target: 1, reward: 1 },
];

function pickDailyQuests(date: string, member: string): QuestDef[] {
  const scored = QUEST_POOL.map((q) => {
    const h = createHash('sha256').update(`${date}__${member}__${q.id}`).digest();
    return { q, key: h.readUInt32BE(0) };
  });
  scored.sort((a, b) => a.key - b.key);
  return scored.slice(0, 3).map((x) => x.q);
}

async function getProgressMap(db: Db, date: string, member: string): Promise<Record<string, number>> {
  const dayStartMs = Date.parse(`${date}T00:00:00+09:00`);
  const limitIds = [
    `${member}__seotda_plays__${date}`,
    `${member}__janken_plays__${date}`,
    `${member}__hoops_plays__${date}`,
    `${member}__darts_plays__${date}`,
    `${member}__pachinko_launches__${date}`,
    `${member}__alkkagi_plays__${date}`,
  ];
  const [gachaStarts, limitDocs, attendCount, mealCount] = await Promise.all([
    db.collection('gacha_logs').countDocuments({ member, type: 'start', createdAt: { $gte: dayStartMs } }),
    db.collection('gacha_daily_limits').find({ _id: { $in: limitIds as any } }).toArray(),
    db.collection('gacha_attendance').countDocuments({ member, date }),
    db.collection('meals').countDocuments({ member, date }),
  ]);
  const lmap = new Map<string, number>();
  for (const d of limitDocs as any[]) lmap.set(String(d._id), Math.max(0, Number(d.count) || 0));

  return {
    gacha_1: gachaStarts,
    seotda_1: lmap.get(`${member}__seotda_plays__${date}`) || 0,
    janken_1: lmap.get(`${member}__janken_plays__${date}`) || 0,
    hoops_1: lmap.get(`${member}__hoops_plays__${date}`) || 0,
    darts_1: lmap.get(`${member}__darts_plays__${date}`) || 0,
    pachinko_5: lmap.get(`${member}__pachinko_launches__${date}`) || 0,
    alkkagi_1: lmap.get(`${member}__alkkagi_plays__${date}`) || 0,
    attend_or_meal: attendCount + mealCount,
  };
}

export async function GET(request: NextRequest) {
  const member = new URL(request.url).searchParams.get('member') || '';
  const date = kstDate();
  if (!isMemberName(member)) {
    return jsonNoStore({ success: true, date, quests: [], bonusClaimed: false, allClaimed: false });
  }
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);

  const picked = pickDailyQuests(date, member);
  const [prog, claimDoc] = await Promise.all([
    getProgressMap(db, date, member),
    db.collection('arcade_daily_quests').findOne({ _id: `${date}__${member}` as any }) as Promise<any>,
  ]);
  const claimedSet = new Set<string>(Array.isArray(claimDoc?.claimedIds) ? claimDoc.claimedIds : []);
  const quests = picked.map((q) => {
    const progress = Math.min(q.target, prog[q.id] || 0);
    return {
      ...q,
      progress,
      completed: progress >= q.target,
      claimed: claimedSet.has(q.id),
    };
  });
  const allClaimed = quests.every((q) => q.claimed);
  return jsonNoStore({
    success: true,
    date,
    quests,
    allClaimed,
    bonusClaimed: Boolean(claimDoc?.bonusClaimed),
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);

  const { member } = auth;
  const date = kstDate();
  const docId = `${date}__${member}`;
  const picked = pickDailyQuests(date, member);
  const action = String(body?.action || '');

  if (action === 'claim') {
    const qid = String(body?.questId || '');
    const q = picked.find((x) => x.id === qid);
    if (!q) return jsonNoStore({ success: false, message: '오늘 배정된 퀘스트가 아닙니다.' }, 400);
    const prog = await getProgressMap(db, date, member);
    if ((prog[qid] || 0) < q.target) {
      return jsonNoStore({ success: false, message: '아직 퀘스트 조건을 달성하지 못했어요.' }, 400);
    }
    await db.collection('arcade_daily_quests').updateOne(
      { _id: docId as any },
      { $setOnInsert: { date, member, claimedIds: [], bonusClaimed: false } },
      { upsert: true }
    );
    const r = await db.collection('arcade_daily_quests').updateOne(
      { _id: docId as any, claimedIds: { $ne: qid } },
      { $addToSet: { claimedIds: qid }, $set: { updatedAt: Date.now() } }
    );
    if (!r.modifiedCount) return jsonNoStore({ success: false, message: '이미 수령한 보상입니다.' }, 409);

    await grantGachaTickets(db, member, q.reward);
    await recordGachaLog(db, {
      type: 'quest' as any,
      member,
      message: `📋 [일일퀘스트] ${member} '${q.title}' 완료 → 가챠권 +${q.reward}장`,
      createdAt: Date.now(),
    });
    const balances = await getAllMemberTicketBalances(db);
    return jsonNoStore({ success: true, reward: q.reward, ticketBalance: balances[member] ?? 0 });
  }

  if (action === 'claim_bonus') {
    const doc = (await db.collection('arcade_daily_quests').findOne({ _id: docId as any })) as any;
    const claimedSet = new Set<string>(Array.isArray(doc?.claimedIds) ? doc.claimedIds : []);
    if (!picked.every((q) => claimedSet.has(q.id))) {
      return jsonNoStore({ success: false, message: '3종 퀘스트 보상을 모두 수령한 뒤 받을 수 있어요.' }, 400);
    }
    const r = await db.collection('arcade_daily_quests').updateOne(
      { _id: docId as any, bonusClaimed: { $ne: true } },
      { $set: { bonusClaimed: true, updatedAt: Date.now() } }
    );
    if (!r.modifiedCount) return jsonNoStore({ success: false, message: '이미 올클리어 보너스를 받았습니다.' }, 409);

    await grantGachaTickets(db, member, 1);
    await recordGachaLog(db, {
      type: 'quest' as any,
      member,
      message: `🏆 [일일퀘스트] ${member} 3종 올클리어 보너스 → 가챠권 +1장`,
      createdAt: Date.now(),
    });
    const balances = await getAllMemberTicketBalances(db);
    return jsonNoStore({ success: true, reward: 1, ticketBalance: balances[member] ?? 0 });
  }

  return jsonNoStore({ success: false, message: '잘못된 요청입니다.' }, 400);
}
