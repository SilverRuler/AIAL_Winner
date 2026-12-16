/**
 * 🏆 명예의 전당 · 업적(칭호) · 도감 (시즌2 · 시스템 2)
 *  - GET ?member=X  → 도감(기계별 획득 수), 업적 해금 상태, 장착 칭호
 *  - GET ?titles=1  → 전체 멤버의 장착 칭호 (로비 이름표·채팅 표시용, 30초 캐시)
 *  - POST {action:'equip', member, cid, titleId|null} → 칭호 장착/해제 (해금한 것만)
 *  업적은 화면 표시용 — 재화를 주지 않는다 (업적을 노린 무리한 플레이로 가챠권이 새는 것 방지)
 */
import { NextRequest } from 'next/server';
import type { Db } from 'mongodb';
import { getDatabase } from '@/lib/mongodb';
import { GACHA_SLOT_LABELS, GACHA_TOTAL_SLOTS } from '@/constants/gacha';
import { arcadeAuth, isMemberName, jsonNoStore } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

const MEDAL_TYPES = [
  { key: 'medal_see', name: '이상해씨' },
  { key: 'medal_ggobu', name: '꼬부기' },
  { key: 'medal_fire', name: '파이리' },
];

interface Stats {
  mealWins: number;
  mealCount: number;
  mealSlotWins: Record<string, number>; // 12-06 끼니별 우승 수 (아침/점심/저녁)
  mealSweeps: number; // 12-06 하루 아침·점심·저녁을 모두 우승한 날 수
  secondPlaces: number;
  doubleCatch: number;
  rainbow: number;
  gold: number;
  medalCount: number;
  collectionKinds: number;
  attendStreak: number;
  predictHits: number;
  tradeWins: number;
  byKey: Record<string, number>;
  // 12-07 추가 업적용
  pokemon: number; // 밀판 3종 각 10개까지 합 (최대 30)
  gimmickKinds: number;
  turntableKinds: number;
  tripleCatch: number;
  hoopsBest: number;
  hockeyAiWins: number;
  treasure: number;
  slot777: number;
  slotKinds: number;
  ticketsPeak: number;
  ballsPeak: number;
  nearMiss: number;
  rouletteSpins: number;
  rouletteDouble: number;
  predictBets: number;
  miniKinds: number;
  dartsBest: number;
  // 12-08 새 미니게임 업적용
  poolBest: number;
  bjNaturals: number;
  bjWins: number;
  matgoWins: number;
  matgo3go: number;
  alkWins: number;
  alkSolid: number;
  seotda38: number;
  seotdaWins: number;
  newMiniKinds: number;
  season2Prizes: number; // 12-06 시즌2(2026-12-03~) 뽑기 획득 수 (크레인·밀판·캡슐토이·메달 푸셔·도어락 — 777 잭팟·운영자 지급 제외)
}

export const ACHIEVEMENTS: { id: string; label: string; desc: string; goal: (s: Stats) => [number, number] }[] = [
  { id: 'meal_5', label: '미식가', desc: '식사배틀 우승 5회', goal: (s) => [s.mealWins, 5] },
  { id: 'meal_10', label: '미식의 제왕', desc: '식사배틀 우승 10회', goal: (s) => [s.mealWins, 10] },
  { id: 'meal_20', label: '전설의 미식가', desc: '식사배틀 우승 20회', goal: (s) => [s.mealWins, 20] },
  { id: 'runner_up', label: '아슬아슬 전문', desc: '식사배틀 2등 5회', goal: (s) => [s.secondPlaces, 5] },
  { id: 'meal_sweep', label: '오늘의 신', desc: '식사배틀 하루 아침·점심·저녁 모두 우승', goal: (s) => [s.mealSweeps, 1] },
  { id: 'meal_sweep_3', label: "오늘의 신 '3연'", desc: '식사배틀 하루 아침·점심·저녁 모두 우승(오늘의 신)을 3회 달성', goal: (s) => [s.mealSweeps, 3] }, // 12-08
  { id: 'meal_sweep_5', label: "오늘의 신 '5연'", desc: '식사배틀 하루 아침·점심·저녁 모두 우승(오늘의 신)을 5회 달성', goal: (s) => [s.mealSweeps, 5] }, // 12-08
  { id: 'meal_breakfast', label: '아침의 신', desc: '식사배틀 아침 우승 누적 10회', goal: (s) => [s.mealSlotWins['아침'] || 0, 10] },
  { id: 'meal_lunch', label: '점심의 신', desc: '식사배틀 점심 우승 누적 10회', goal: (s) => [s.mealSlotWins['점심'] || 0, 10] },
  { id: 'meal_dinner', label: '저녁의 신', desc: '식사배틀 저녁 우승 누적 10회', goal: (s) => [s.mealSlotWins['저녁'] || 0, 10] },
  { id: 'regular', label: '꾸준한 식객', desc: '식사 30번 올리기', goal: (s) => [s.mealCount, 30] },
  { id: 'attend', label: '개근상', desc: '7일 연속 출석', goal: (s) => [s.attendStreak, 7] },
  { id: 'double', label: '더블 캐치', desc: '한 번에 상품 2개 이상 뽑기', goal: (s) => [s.doubleCatch, 1] },
  { id: 'milpan', label: '밀판 개척자', desc: '#14 포켓몬 밀판 당첨 3회', goal: (s) => [s.byKey.m13 || 0, 3] },
  { id: 'gold', label: '황금손', desc: '황금 등급 상품 당첨', goal: (s) => [s.gold, 1] },
  { id: 'rainbow', label: '무지개 사냥꾼', desc: '무지개 등급 상품 당첨', goal: (s) => [s.rainbow, 1] },
  { id: 'medal', label: '메달 장인', desc: '메달 푸셔 캡슐 10개', goal: (s) => [s.medalCount, 10] },
  { id: 'collector', label: '수집가', desc: '도감 10칸 채우기', goal: (s) => [s.collectionKinds, 10] },
  { id: 'prophet', label: '예언자', desc: '식사배틀 우승 예측 3번 적중', goal: (s) => [s.predictHits, 3] },
  { id: 'investor', label: '투자의 신', desc: '모의투자 주간 1위', goal: (s) => [s.tradeWins, 1] },
  { id: 'gacha_50', label: '가챠 중수', desc: '시즌2 뽑기 50개 획득', goal: (s) => [s.season2Prizes, 50] },
  { id: 'gacha_100', label: '가챠 고수', desc: '시즌2 뽑기 100개 획득', goal: (s) => [s.season2Prizes, 100] },
  { id: 'gacha_150', label: '가챠 삽고수', desc: '시즌2 뽑기 150개 획득', goal: (s) => [s.season2Prizes, 150] },
  { id: 'gacha_200', label: '가챠 초고수', desc: '시즌2 뽑기 200개 획득', goal: (s) => [s.season2Prizes, 200] },
  { id: 'bigdoll', label: '정확히 10.00', desc: '란기쿠 인형(도어락) 획득', goal: (s) => [s.byKey.bigdoll || 0, 1] },
  { id: 'bigreze', label: '한여름의 10.00', desc: '레제 수영복 인형(도어락) 획득', goal: (s) => [s.byKey.bigreze || 0, 1] },
  { id: 'big_hancock', label: '해적 여제', desc: '보아 핸콕(크레인) 획득', goal: (s) => [s.byKey.m17 || 0, 1] },
  { id: 'big_albedo', label: '수호자 총괄', desc: '알베도(크레인) 획득', goal: (s) => [s.byKey.m18 || 0, 1] },
  // ── 12-07 추가 (재쫄 · 강맹 · 엄엉 플레이 성향 기준) ──
  { id: 'pokemon_master', label: '포켓몬 마스터', desc: '밀판 이상해씨·꼬부기·파이리를 각 10개 이상', goal: (s) => [s.pokemon, 30] },
  { id: 'gimmick_solver', label: '기믹 해결사', desc: '기믹 크레인 상품 5종 모두 획득', goal: (s) => [s.gimmickKinds, 5] },
  { id: 'triple_catch', label: '트리플 캐치', desc: '한 번에 상품 3개 이상 뽑기', goal: (s) => [s.tripleCatch, 1] },
  { id: 'slam_dunk', label: '슬램덩크', desc: '농구 슈팅 한 판 100점 이상', goal: (s) => [Math.min(s.hoopsBest, 100), 100] },
  { id: 'hockey_champ', label: '에어하키 챔피언', desc: '에어하키 AI 대전 누적 10승', goal: (s) => [s.hockeyAiWins, 10] },
  { id: 'treasure_hunter', label: '보물 사냥꾼', desc: '로비 보물상자 5개 줍기', goal: (s) => [s.treasure, 5] },
  { id: 'lucky_seven', label: '럭키 세븐', desc: '777 슬롯머신 7⃣7⃣7⃣ 잭팟', goal: (s) => [s.slot777, 1] },
  { id: 'slot_collector', label: '슬롯 컬렉터', desc: '777 슬롯 잭팟 6종(🍒🍋🔔⭐💎7⃣) 모두', goal: (s) => [s.slotKinds, 6] },
  { id: 'ticket_rich', label: '가챠권 부자', desc: '가챠권 100장 보유', goal: (s) => [Math.min(s.ticketsPeak, 100), 100] },
  { id: 'ball_rich', label: '구슬 부자', desc: '파친코 쇠구슬 1000개 보유', goal: (s) => [Math.min(s.ballsPeak, 1000), 1000] },
  { id: 'turntable_master', label: '회전판 마스터', desc: '회전판 크레인 인형 3종 획득', goal: (s) => [s.turntableKinds, 3] },
  { id: 'meal_100', label: '식객 100', desc: '식사 100번 올리기', goal: (s) => [s.mealCount, 100] },
  { id: 'near_miss', label: '간발의 차', desc: '10초 맞추기를 0.06초 이내 차이로 아깝게 실패', goal: (s) => [s.nearMiss, 1] },
  { id: 'roulette_addict', label: '룰렛 중독', desc: '룰렛 20판', goal: (s) => [s.rouletteSpins, 20] },
  { id: 'life_reversal', label: '인생 역전', desc: '룰렛 "전액 2배" 당첨', goal: (s) => [s.rouletteDouble, 1] },
  { id: 'predict_fan', label: '예측왕 지망생', desc: '식사배틀 우승 예측 10번 참여', goal: (s) => [s.predictBets, 10] },
  { id: 'all_rounder', label: '올라운더', desc: '미니게임 7종(777·짱켄맨·파친코·룰렛·홀덤·다트·메달) 모두 해보기', goal: (s) => [s.miniKinds, 7] },
  { id: 'darts_master', label: '다트 마스터', desc: '다트 한 판 110점 이상', goal: (s) => [Math.min(s.dartsBest, 110), 110] },
  // 12-08 새 미니게임 (당구·블랙잭·맞고·알까기·섯다)
  { id: 'pool_shark', label: '포켓볼 샤크', desc: '당구(포켓볼) 한 판에 공 9개 이상 넣기', goal: (s) => [Math.min(s.poolBest, 9), 9] },
  { id: 'bj_natural', label: '블랙잭!', desc: '블랙잭에서 처음 두 장으로 21 (블랙잭) 3번', goal: (s) => [s.bjNaturals, 3] },
  { id: 'bj_hunter', label: '딜러 사냥꾼', desc: '블랙잭 누적 10승', goal: (s) => [s.bjWins, 10] },
  { id: 'matgo_3go', label: '쓰리고', desc: '맞고에서 3고 이상 부르고 승리', goal: (s) => [s.matgo3go, 1] },
  { id: 'matgo_tazza', label: '타짜', desc: '맞고 누적 10승', goal: (s) => [s.matgoWins, 10] },
  { id: 'alk_solid', label: '철벽 알까기', desc: '알까기에서 내 말 6개 이상 남기고 승리', goal: (s) => [s.alkSolid, 1] },
  { id: 'alk_master', label: '알까기 명인', desc: '알까기 누적 5승', goal: (s) => [s.alkWins, 5] },
  { id: 'seotda_38', label: '38광땡', desc: '섯다에서 38광땡 잡기', goal: (s) => [s.seotda38, 1] },
  { id: 'seotda_10', label: '섯다 고수', desc: '섯다 누적 10승 (컴퓨터 다이 포함)', goal: (s) => [s.seotdaWins, 10] },
  { id: 'new_rounder', label: '신작 탐험가', desc: '새 미니게임 5종(당구·블랙잭·맞고·알까기·섯다) 모두 해보기', goal: (s) => [s.newMiniKinds, 5] },
  { id: 'bigdoll_both', label: '대형 컬렉터', desc: '도어락 인형 2종 및 대형(크레인) 2종 모두 획득', goal: (s) => [(s.byKey.bigdoll ? 1 : 0) + (s.byKey.bigreze ? 1 : 0) + (s.byKey.m17 ? 1 : 0) + (s.byKey.m18 ? 1 : 0), 4] }, // 12-07: 크레인 2종 추가
];

/** gacha_wins 한 건 → 도감 칸 키 */
export function winKey(w: any): string | null {
  const b = String(w.boxId || '');
  const m = b.match(/^box_s(\d+)_/);
  if (m) return `m${Number(m[1])}`;
  if (b.startsWith('capsule_')) return 'm14';
  if (b.startsWith('slot_')) return 'slot777';
  if (b.startsWith('bigdoll_')) return 'bigdoll'; // 12-06 란기쿠 인형(대형)
  if (b.startsWith('bigreze_')) return 'bigreze'; // 12-06 레제 수영복 피규어(대형)
  if (b.startsWith('medal_')) {
    const t = MEDAL_TYPES.find((x) => String(w.boxLabel || '').includes(x.name));
    return t ? t.key : 'medal_see';
  }
  return null;
}

const SEASON2_FROM = Date.parse('2026-12-03T00:00:00+09:00'); // 12-06: 가챠 중수~초고수 집계 시작 (가챠 시즌2)
const MEAL_TITLE_FROM = '2026-12-04'; // 12-06: 식사 칭호 4종 집계 시작일

async function computeStats(db: Db, member: string) {
  // 12-07: 추가 업적용 게임 로그 (3일 지난 건 보관함에 있으니 둘 다)
  const LOG_TYPES = ['hoops', 'hockey', 'treasure', 'bigdoll', 'bigreze', 'roulette', 'darts', 'holdem', 'slot', 'janken', 'pachinko', 'medal', 'pool', 'blackjack', 'matgo', 'alkkagi', 'seotda'];
  const logQ = { member, type: { $in: LOG_TYPES } };
  const logProj = { projection: { _id: 0, type: 1, meta: 1 } };
  const [gameLogs, archLogs, ticketDoc, betCount, ledgerPeak] = await Promise.all([
    db.collection('gacha_logs').find(logQ, logProj).toArray(),
    db.collection('gacha_logs_archive').find(logQ, logProj).toArray(),
    db.collection('gacha_tickets').findOne({ _id: member as any }, { projection: { tickets: 1, pachinkoBalls: 1 } }),
    db.collection('prediction_bets').countDocuments({ member }),
    db.collection('ticket_ledger').find({ member }).sort({ after: -1 }).limit(1).toArray(),
  ]);
  const logs = [...gameLogs, ...archLogs] as any[];
  const [wins, myMeals, attend, hits, tradeWins] = await Promise.all([
    db.collection('gacha_wins').find({ member }, { projection: { boxId: 1, boxLabel: 1, rarity: 1, createdAt: 1, adminGrant: 1 } }).toArray(),
    db.collection('meals').find({ member }, { projection: { date: 1, slot: 1, isWinner: 1 } }).toArray(),
    db.collection('gacha_attendance').find({ member }, { projection: { date: 1 } }).toArray(),
    db.collection('prediction_bets').countDocuments({ member, hit: true }),
    db.collection('mock_seasons').countDocuments({ 'ranking.0.member': member }),
  ]);
  // 2등: 내가 올린 끼니들만 점수 순으로 확인
  const slots = [...new Set(myMeals.map((m: any) => `${m.date}|${m.slot}`))];
  let secondPlaces = 0;
  if (slots.length) {
    const others = await db
      .collection('meals')
      .find({ $or: slots.map((k) => ({ date: k.split('|')[0], slot: k.split('|')[1] })) }, { projection: { date: 1, slot: 1, member: 1, score: 1 } })
      .toArray();
    const groups = new Map<string, any[]>();
    for (const o of others as any[]) {
      if (typeof o.score !== 'number') continue;
      const k = `${o.date}|${o.slot}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(o);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      g.sort((a, b) => b.score - a.score);
      if (g[1].member === member) secondPlaces++;
    }
  }
  const byKey: Record<string, number> = {};
  const firstAt: Record<string, number> = {};
  const rarityBy: Record<string, { gold: number; rainbow: number }> = {};
  let gold = 0, rainbow = 0, medalCount = 0;
  for (const w of wins as any[]) {
    const k = winKey(w);
    if (w.rarity === 'gold') gold++;
    if (w.rarity === 'rainbow') rainbow++;
    if (String(w.boxId || '').startsWith('medal_')) medalCount++;
    if (!k) continue;
    byKey[k] = (byKey[k] || 0) + 1;
    if (!firstAt[k] || w.createdAt < firstAt[k]) firstAt[k] = w.createdAt;
    rarityBy[k] = rarityBy[k] || { gold: 0, rainbow: 0 };
    if (w.rarity === 'gold') rarityBy[k].gold++;
    if (w.rarity === 'rainbow') rarityBy[k].rainbow++;
  }
  // 더블 캐치: 같은 기계에서 2초 안에 2개 이상 (한 번 집기에서 여러 개)
  let doubleCatch = 0;
  const sorted = (wins as any[]).filter((w) => /^box_s\d+_/.test(String(w.boxId || ''))).sort((a, b) => a.createdAt - b.createdAt);
  for (let i = 1, counted = -1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    if (winKey(a) === winKey(b) && b.createdAt - a.createdAt < 2000) {
      if (counted !== i - 1) doubleCatch++;
      counted = i;
    }
  }
  // 12-07 트리플 캐치: 같은 기계에서 2초 안에 3개 이상
  let tripleCatch = 0;
  for (let i = 2; i < sorted.length; i++) {
    const a = sorted[i - 2], c = sorted[i];
    if (winKey(a) === winKey(c) && winKey(sorted[i - 1]) === winKey(c) && c.createdAt - a.createdAt < 2000) {
      tripleCatch++;
      i += 2;
    }
  }
  const labelOf = (w: any) => String(w.boxLabel || '');
  const s2wins = wins as any[];
  const pokeCount = (name: string) => s2wins.filter((w) => /^box_s13_/.test(String(w.boxId || '')) && labelOf(w).includes(name)).length;
  const pokemon = ['이상해씨', '꼬부기', '파이리'].reduce((a, n) => a + Math.min(10, pokeCount(n)), 0);
  const GIMMICK_KW: [RegExp, string][] = [[/강철/, 'heavy'], [/얼음/, 'slippery'], [/공/, 'ball'], [/주사위/, 'dice'], [/오뚝이/, 'roly']];
  const gimmickKinds = new Set(
    s2wins.filter((w) => /^box_s16_/.test(String(w.boxId || ''))).map((w) => GIMMICK_KW.find(([re]) => re.test(labelOf(w)))?.[1]).filter(Boolean)
  ).size;
  const turntableKinds = new Set(s2wins.filter((w) => /^box_s15_/.test(String(w.boxId || ''))).map((w) => labelOf(w).split(' ')[0])).size;
  const slotWins = s2wins.filter((w) => String(w.boxId || '').startsWith('slot_'));
  const slot777 = slotWins.filter((w) => labelOf(w).includes('7⃣')).length;
  const slotKinds = ['🍒', '🍋', '🔔', '⭐', '💎', '7⃣'].filter((sym) => slotWins.some((w) => labelOf(w).includes(sym))).length;
  const metaOf = (t: string) => logs.filter((l) => l.type === t).map((l) => l.meta || {});
  const hoopsBest = Math.max(0, ...metaOf('hoops').map((m) => Number(m.score) || 0));
  const hockeyAiWins = metaOf('hockey').filter((m) => m.aiId && m.won).length;
  const treasure = metaOf('treasure').filter((m) => Number(m.reward) > 0).length;
  const nearMiss = [...metaOf('bigdoll'), ...metaOf('bigreze')].filter((m) => !m.won && Number.isFinite(Number(m.cents)) && Number(m.cents) >= 0 && Math.abs(Number(m.cents) - 1000) <= 6).length;
  const rouletteMeta = metaOf('roulette').filter((m) => m.resultType);
  const dartsBest = Math.max(0, ...metaOf('darts').map((m) => (Array.isArray(m.throws) && m.throws.length >= 3 ? m.throws.reduce((a: number, t: any) => a + (Number(t.score) || 0), 0) : 0)));
  const ballsPeak = Math.max(Number((ticketDoc as any)?.pachinkoBalls) || 0, ...metaOf('pachinko').map((m) => Number(m.pachinkoBalls) || 0));
  const ticketsPeak = Math.max(Number((ticketDoc as any)?.tickets) || 0, Number((ledgerPeak[0] as any)?.after) || 0);
  const miniKinds = ['slot', 'janken', 'pachinko', 'roulette', 'holdem', 'darts', 'medal'].filter((t) => logs.some((l) => l.type === t)).length;
  // 최장 연속 출석
  const days = [...new Set(attend.map((a: any) => String(a.date)))].sort();
  let attendStreak = 0, run = 0, prev = 0;
  for (const d of days) {
    const t = Date.parse(`${d}T00:00:00Z`);
    run = prev && t - prev === 86_400_000 ? run + 1 : 1;
    prev = t;
    attendStreak = Math.max(attendStreak, run);
  }
  // 12-08 당구·블랙잭·맞고·알까기·섯다
  const bj = metaOf('blackjack');
  const mg = metaOf('matgo');
  const alk = metaOf('alkkagi');
  const sd = metaOf('seotda');
  const newGames = {
    poolBest: Math.max(0, ...metaOf('pool').map((m) => Number(m.pocketed) || 0)),
    bjNaturals: bj.filter((m) => m.result === 'blackjack').length,
    bjWins: bj.filter((m) => ['win', 'blackjack', 'dealer_bust'].includes(m.result)).length,
    matgoWins: mg.filter((m) => m.winner === 0).length,
    matgo3go: mg.filter((m) => m.winner === 0 && (m.mult || []).some((x: string) => /^\d+고$/.test(x) && parseInt(x) >= 3)).length,
    alkWins: alk.filter((m) => m.result === 'win').length,
    alkSolid: alk.filter((m) => m.result === 'win' && Number(m.myLeft) >= 6).length,
    seotda38: sd.filter((m) => m.myHand === '38광땡').length,
    seotdaWins: sd.filter((m) => m.result === 'win' || m.result === 'cpu_die').length,
    newMiniKinds: ['pool', 'blackjack', 'matgo', 'alkkagi', 'seotda'].filter((t) => logs.some((l) => l.type === t)).length,
  };
  const stats: Stats = {
    ...newGames,
    season2Prizes: wins.filter((w: any) => !w.adminGrant && Number(w.createdAt) >= SEASON2_FROM && (() => { const k = winKey(w); return !!k && k !== 'slot777'; })()).length,
    mealWins: myMeals.filter((m: any) => m.isWinner).length,
    ...(() => {
      // 12-06 끼니별 우승 · 하루 세 끼 모두 우승한 날 (같은 끼니에 여러 장이 우승이어도 1번으로)
      //  오늘의 신 · 아침/점심/저녁의 신 칭호는 2026-12-04 아침부터 센다
      const won = [...new Set(myMeals.filter((m: any) => m.isWinner && String(m.date) >= MEAL_TITLE_FROM).map((m: any) => `${m.date}|${m.slot}`))];
      const mealSlotWins: Record<string, number> = {};
      const byDay: Record<string, Set<string>> = {};
      for (const k of won) {
        const [d, sl] = k.split('|');
        mealSlotWins[sl] = (mealSlotWins[sl] || 0) + 1;
        (byDay[d] ||= new Set()).add(sl);
      }
      const mealSweeps = Object.values(byDay).filter((st) => st.has('아침') && st.has('점심') && st.has('저녁')).length;
      return { mealSlotWins, mealSweeps };
    })(),
    mealCount: myMeals.length,
    secondPlaces,
    doubleCatch,
    rainbow,
    gold,
    medalCount,
    collectionKinds: Object.keys(byKey).length,
    attendStreak,
    predictHits: hits,
    tradeWins,
    byKey,
    pokemon,
    gimmickKinds,
    turntableKinds,
    tripleCatch,
    hoopsBest,
    hockeyAiWins,
    treasure,
    slot777,
    slotKinds,
    ticketsPeak,
    ballsPeak,
    nearMiss,
    rouletteSpins: rouletteMeta.length,
    rouletteDouble: rouletteMeta.filter((m) => m.resultType === 'double').length,
    predictBets: betCount,
    miniKinds,
    dartsBest,
  };
  return { stats, firstAt, rarityBy };
}

/** 12-05 치장실 해금 아이템용 — 해금한 업적 id 목록 */
export async function unlockedAchievementIds(db: Db, member: string): Promise<Set<string>> {
  const { stats } = await computeStats(db, member);
  return new Set(ACHIEVEMENTS.filter((a) => { const [c, gl] = a.goal(stats); return c >= gl; }).map((a) => a.id));
}

type CollectionRankRow = {
  member: string;
  count: number;
  goldKinds: number;
  rainbowKinds: number;
  score: number;
  total: number;
  pct: number;
  rank: number;
  tied: boolean;
};

const g = globalThis as unknown as {
  __aialTitleCache?: { at: number; titles: Record<string, string> };
  __aialCollectionRankCache?: { at: number; ranking: CollectionRankRow[] };
};

async function getCollectionRanking(db: Db, totalKinds: number) {
  if (g.__aialCollectionRankCache && Date.now() - g.__aialCollectionRankCache.at < 15_000) {
    return g.__aialCollectionRankCache.ranking;
  }
  const allWins = await db
    .collection('gacha_wins')
    .find({}, { projection: { _id: 0, member: 1, boxId: 1, boxLabel: 1, rarity: 1 } })
    .toArray();
  const byMem = new Map<string, { kinds: Set<string>; gold: Set<string>; rainbow: Set<string> }>();
  for (const w of allWins as any[]) {
    const m = String(w.member || '');
    if (!m) continue;
    const k = winKey(w);
    if (!k) continue;
    let rec = byMem.get(m);
    if (!rec) {
      rec = { kinds: new Set<string>(), gold: new Set<string>(), rainbow: new Set<string>() };
      byMem.set(m, rec);
    }
    rec.kinds.add(k);
    if (w.rarity === 'gold') rec.gold.add(k);
    if (w.rarity === 'rainbow') rec.rainbow.add(k);
  }
  const sorted = [...byMem.entries()]
    .map(([member, rec]) => {
      const count = rec.kinds.size;
      const goldKinds = rec.gold.size;
      const rainbowKinds = rec.rainbow.size;
      // 기본 칸 1점 + 황금작 +1점 + 무지개작 +2점 가중치
      const score = count + goldKinds + rainbowKinds * 2;
      return {
        member,
        count,
        goldKinds,
        rainbowKinds,
        score,
        total: totalKinds,
        pct: Math.round((count / Math.max(1, totalKinds)) * 100),
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.count - a.count ||
        b.rainbowKinds - a.rainbowKinds ||
        b.goldKinds - a.goldKinds ||
        a.member.localeCompare(b.member, 'ko')
    );

  // 동일 점수 공동 순위 계산 (1, 1, 3...)
  const ranking: CollectionRankRow[] = sorted.map((row) => ({ ...row, rank: 1, tied: false }));
  for (let i = 0; i < ranking.length; i++) {
    if (i > 0 && ranking[i].score === ranking[i - 1].score) {
      ranking[i].rank = ranking[i - 1].rank;
    } else {
      ranking[i].rank = i + 1;
    }
  }
  const rankCounts = new Map<number, number>();
  for (const row of ranking) rankCounts.set(row.rank, (rankCounts.get(row.rank) || 0) + 1);
  for (const row of ranking) row.tied = (rankCounts.get(row.rank) || 0) > 1;

  g.__aialCollectionRankCache = { at: Date.now(), ranking };
  return ranking;
}

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const sp = new URL(request.url).searchParams;
  if (sp.get('titles')) {
    if (!g.__aialTitleCache || Date.now() - g.__aialTitleCache.at > 30_000) {
      const docs = await db.collection('member_profiles').find({ equippedTitleId: { $ne: null } }).toArray();
      const titles: Record<string, string> = {};
      for (const d of docs as any[]) {
        const a = ACHIEVEMENTS.find((x) => x.id === d.equippedTitleId);
        if (a) titles[String(d._id)] = a.label;
      }
      g.__aialTitleCache = { at: Date.now(), titles };
    }
    return jsonNoStore({ success: true, titles: g.__aialTitleCache.titles });
  }
  const member = sp.get('member') || '';
  if (!isMemberName(member)) return jsonNoStore({ success: false, message: '멤버를 선택하세요.' }, 400);
  const [{ stats, firstAt, rarityBy }, prof, collectionRanking] = await Promise.all([
    computeStats(db, member),
    db.collection('member_profiles').findOne({ _id: member as any }),
    getCollectionRanking(db, GACHA_TOTAL_SLOTS + 3 + MEDAL_TYPES.length),
  ]);
  const collection = [
    ...Array.from({ length: GACHA_TOTAL_SLOTS }, (_, i) => ({ key: `m${i}`, label: String(GACHA_SLOT_LABELS[i] || `#${i + 1}`) })),
    { key: 'slot777', label: '777 슬롯머신 잭팟' },
    { key: 'bigdoll', label: '란기쿠 인형(도어락)' },
    { key: 'bigreze', label: '레제 수영복 인형(도어락)' },
    ...MEDAL_TYPES.map((t) => ({ key: t.key, label: `${t.name} 캡슐 · 메달 푸셔` })),
  ].map((c) => ({ ...c, count: stats.byKey[c.key] || 0, firstAt: firstAt[c.key] || null, gold: rarityBy[c.key]?.gold || 0, rainbow: rarityBy[c.key]?.rainbow || 0 }));
  const achievements = ACHIEVEMENTS.map((a) => {
    const [cur, goal] = a.goal(stats);
    return { id: a.id, label: a.label, desc: a.desc, progress: Math.min(cur, goal), goal, unlocked: cur >= goal };
  });
  const { byKey: _omit, ...publicStats } = stats;
  return jsonNoStore({ success: true, member, collection, collectionRanking, achievements, equippedTitleId: (prof as any)?.equippedTitleId || null, stats: publicStats });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  if (body?.action !== 'equip') return jsonNoStore({ success: false }, 400);
  const titleId = body.titleId ? String(body.titleId) : null;
  if (titleId) {
    const a = ACHIEVEMENTS.find((x) => x.id === titleId);
    if (!a) return jsonNoStore({ success: false, message: '없는 칭호예요.' }, 400);
    const { stats } = await computeStats(db, auth.member);
    const [cur, goal] = a.goal(stats);
    if (cur < goal) return jsonNoStore({ success: false, message: '아직 해금하지 않은 칭호예요.' }, 403);
  }
  await db.collection('member_profiles').updateOne(
    { _id: auth.member as any },
    { $set: { member: auth.member, equippedTitleId: titleId, updatedAt: Date.now() } },
    { upsert: true }
  );
  g.__aialTitleCache = undefined;
  return jsonNoStore({ success: true, equippedTitleId: titleId });
}
