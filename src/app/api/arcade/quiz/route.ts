import { NextRequest } from 'next/server';
import { randomInt } from 'crypto';
import { getDatabase } from '@/lib/mongodb';
import { jsonNoStore, kstDate } from '@/lib/arcade';
import { addLobbyChat, getLobbyPositions } from '@/lib/lobbyHub';
import { grantGachaTickets, isAdminAuthorized, recordGachaLog } from '@/lib/gachaServer';

/**
 * ⭕❌ 로비 OX 퀴즈쇼 (2026-12-06) — 프로세스 메모리 (pm2 단일 프로세스)
 *  - 매일 12:30 · 21:00(한국 시간) 자동 시작, 관리자는 언제든 시작.
 *  - 모집 60초: 그때 로비에 있는 사람이 참가자 (2명 이상이어야 진행).
 *  - 문제마다 12초 안에 입구 광장 바닥의 ⭕ / ❌ 원 안으로 걸어 들어가면 됨 → 서버가 받은 위치로 판정.
 *    틀리거나 원 밖이면 탈락. 남은 사람이 모두 틀리면 아무도 탈락하지 않음. 최대 7문제 · 1명 남으면 끝.
 *  - 상금(생존자 각자): 1명 5장 · 2~3명 3장 · 4명 이상 2장
 *  GET → 현재 상태 · POST {action:'start'} (관리자)
 */
export const dynamic = 'force-dynamic';
const LOBBY_S = 1.3; // 12-08 로비 1.3배 확장 (웹 lobbyLayout LOBBY_SCALE 과 같게)
const QUIZ_O = { x: -8.4 * LOBBY_S, z: 1.7 * LOBBY_S, r: 1.35 };
const QUIZ_X = { x: -8.4 * LOBBY_S, z: -1.7 * LOBBY_S, r: 1.35 };
const JOIN_MS = 60_000;
const Q_MS = 12_000;
const REVEAL_MS = 5_000;
const MAX_Q = 7;
const SLOTS = [
  { h: 12, m: 30 },
  { h: 21, m: 0 },
];

const BANK: [string, boolean][] = [
  ['문어의 심장은 3개다', true],
  ['번개는 같은 곳에 두 번 떨어지지 않는다', false],
  ['꿀은 상하지 않고 수천 년 보관할 수 있다', true],
  ['금붕어의 기억력은 3초밖에 안 된다', false],
  ['토마토는 식물학적으로 과일이다', true],
  ['사람의 뼈는 어른보다 아기가 더 많다', true],
  ['에베레스트산은 지구에서 가장 높은 산이다 (해발 기준)', true],
  ['펭귄은 북극에 산다', false],
  ['소리는 공기보다 물속에서 더 빠르게 전달된다', true],
  ['달에서는 소리를 들을 수 없다', true],
  ['카멜레온은 기분에 따라서도 몸 색이 바뀐다', true],
  ['비행기 블랙박스는 검은색이다', false],
  ['딸기의 씨는 열매 겉에 있다', true],
  ['한국의 국보 1호는 숭례문이다 (2021년 지정번호 폐지 전 기준)', true],
  ['물은 섭씨 100도에서 언제나 끓는다', false],
  ['올림픽 오륜기의 고리는 6개다', false],
  ['인간은 뇌의 10%만 사용한다', false],
  ['고래는 포유류다', true],
  ['태양은 노란색 별이 아니라 사실 흰색에 가깝다', true],
  ['코끼리는 점프를 할 수 없다', true],
  ['비트코인을 만든 사람의 실명은 공개되어 있다', false],
  ['피카츄는 원래 전기 타입 포켓몬이다', true],
  ['초콜릿은 개에게 해롭다', true],
  ['소는 위가 4개로 나뉘어 있다', true],
  ['지구에서 가장 큰 사막은 사하라 사막이다', false],
  ['북극곰의 피부는 검은색이다', true],
  ['상어는 뼈가 연골로 되어 있다', true],
  ['감자는 뿌리 채소다', false],
  ['사람은 혀를 이용해 숨을 쉴 수 있다', false],
  ['1년은 정확히 365일이다', false],
  ['빛의 속도는 소리의 속도보다 빠르다', true],
  ['한글은 세종대왕이 창제했다', true],
  ['무지개는 실제로 7가지 색만 있다', false],
  ['나비는 발로 맛을 느낀다', true],
  ['파스타의 원조는 이탈리아다', true],
  ['얼음은 물보다 무겁다 (같은 부피 기준)', false],
  ['체스에서 퀸은 대각선으로도 움직일 수 있다', true],
  ['오징어 피는 파란색이다', true],
  ['일본의 수도는 오사카다', false],
  ['커피는 원래 열매의 씨앗이다', true],
  ['모기는 암컷만 사람의 피를 빤다', true],
  ['마라톤의 공식 거리는 42.195km다', true],
  ['사람의 손톱은 발톱보다 빨리 자란다', true],
  ['기린의 목뼈 개수는 사람과 같다', true],
  ['남극은 지구에서 가장 건조한 대륙이다', true],
];

type Phase = 'idle' | 'join' | 'question' | 'reveal' | 'done';
interface Quiz {
  phase: Phase;
  id: string;
  endsAt: number;
  qs: number[];
  n: number; // 지금 문제 번호 (0부터)
  players: string[];
  alive: string[];
  out: { member: string; n: number }[];
  picks: Record<string, 'O' | 'X' | '-'>;
  answer: boolean | null;
  winners: string[];
  prize: number;
  lastSlot: string;
  doneAt: number;
}
const g = globalThis as unknown as { __aialQuiz?: Quiz };
const Q = (): Quiz =>
  (g.__aialQuiz ??= { phase: 'idle', id: '', endsAt: 0, qs: [], n: 0, players: [], alive: [], out: [], picks: {}, answer: null, winners: [], prize: 0, lastSlot: '', doneAt: 0 });

function shuffle<T>(a: T[]) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const inCircle = (p: { x: number; z: number }, c: { x: number; z: number; r: number }) => Math.hypot(p.x - c.x, p.z - c.z) <= c.r;

function start(now: number, by: string) {
  const q = Q();
  Object.assign(q, {
    phase: 'join',
    id: `quiz_${now}`,
    endsAt: now + JOIN_MS,
    qs: shuffle([...BANK.keys()]).slice(0, MAX_Q),
    n: 0,
    players: [],
    alive: [],
    out: [],
    picks: {},
    answer: null,
    winners: [],
    prize: 0,
  } as Partial<Quiz>);
  addLobbyChat('⭕❌', `OX 퀴즈쇼가 1분 뒤 시작해요! 로비에 들어와 있으면 자동 참가 · 입구 광장 ⭕/❌ 원으로 걸어가 답하세요 (${by})`, now, true);
}

async function finish(now: number) {
  const q = Q();
  q.phase = 'done';
  q.doneAt = now;
  q.endsAt = now + 20_000;
  q.winners = [...q.alive];
  const n = q.winners.length;
  q.prize = n === 0 ? 0 : n === 1 ? 5 : n <= 3 ? 3 : 2;
  try {
    const db = await getDatabase();
    if (db && q.prize > 0) {
      for (const w of q.winners) await grantGachaTickets(db, w, q.prize);
      await recordGachaLog(db, {
        type: 'quiz' as any,
        member: q.winners[0],
        message: `⭕❌ [OX 퀴즈쇼] 우승 ${q.winners.join(', ')} — 각자 가챠권 +${q.prize}장 (참가 ${q.players.length}명)`,
        meta: { id: q.id, winners: q.winners, prize: q.prize, players: q.players },
        createdAt: now,
      });
    }
  } catch (e) {
    console.error('quiz prize', e);
  }
  addLobbyChat('⭕❌', q.prize > 0 ? `OX 퀴즈 끝! 🏆 ${q.winners.join(', ')}님 우승 — 가챠권 +${q.prize}장씩!` : 'OX 퀴즈가 끝났어요.', now, true);
}

/** 시간이 지난 단계를 차례로 넘김 (요청이 올 때마다) */
async function advance(now: number) {
  const q = Q();
  // 자동 시작
  const kst = new Date(now + 9 * 3600_000);
  const h = kst.getUTCHours(), m = kst.getUTCMinutes();
  for (const s of SLOTS) {
    const key = `${kstDate(now)}_${s.h}${s.m}`;
    if (h === s.h && m >= s.m && m < s.m + 3 && q.lastSlot !== key && (q.phase === 'idle' || q.phase === 'done')) {
      q.lastSlot = key;
      start(now, '정기 퀴즈');
    }
  }
  for (let guard = 0; guard < 4 && q.phase !== 'idle' && now >= q.endsAt; guard++) {
    if (q.phase === 'join') {
      const here = getLobbyPositions(now).filter((p) => now - p.at < 30_000).map((p) => p.member);
      q.players = [...new Set(here)];
      q.alive = [...q.players];
      if (q.players.length < 2) {
        q.phase = 'done';
        q.doneAt = now;
        q.endsAt = now + 10_000;
        q.winners = [];
        q.prize = 0;
        addLobbyChat('⭕❌', '참가자가 2명보다 적어서 OX 퀴즈를 취소했어요.', now, true);
        continue;
      }
      q.phase = 'question';
      q.n = 0;
      q.picks = {};
      q.answer = null;
      q.endsAt = now + Q_MS;
    } else if (q.phase === 'question') {
      const ans = BANK[q.qs[q.n]][1];
      const pos = new Map(getLobbyPositions(now).map((p) => [p.member, p]));
      const picks: Record<string, 'O' | 'X' | '-'> = {};
      for (const a of q.alive) {
        const p = pos.get(a);
        picks[a] = p && now - p.at < 8000 ? (inCircle(p, QUIZ_O) ? 'O' : inCircle(p, QUIZ_X) ? 'X' : '-') : '-';
      }
      const right = q.alive.filter((a) => picks[a] === (ans ? 'O' : 'X'));
      if (right.length > 0) {
        for (const a of q.alive) if (!right.includes(a)) q.out.push({ member: a, n: q.n });
        q.alive = right;
      }
      q.picks = picks;
      q.answer = ans;
      q.phase = 'reveal';
      q.endsAt = now + REVEAL_MS;
    } else if (q.phase === 'reveal') {
      if (q.alive.length <= 1 || q.n + 1 >= q.qs.length) await finish(now);
      else {
        q.n++;
        q.phase = 'question';
        q.picks = {};
        q.answer = null;
        q.endsAt = now + Q_MS;
      }
    } else if (q.phase === 'done') {
      q.phase = 'idle';
    }
  }
}

function view(now: number) {
  const q = Q();
  const cur = q.phase === 'question' || q.phase === 'reveal' ? BANK[q.qs[q.n]] : null;
  return {
    phase: q.phase,
    id: q.id,
    endsAt: q.endsAt,
    left: Math.max(0, q.endsAt - now),
    n: q.n + 1,
    total: q.qs.length,
    question: cur ? cur[0] : null,
    answer: q.phase === 'reveal' ? q.answer : null,
    picks: q.phase === 'reveal' ? q.picks : {},
    players: q.players,
    alive: q.alive,
    out: q.out,
    winners: q.phase === 'done' ? q.winners : [],
    prize: q.phase === 'done' ? q.prize : 0,
    zones: { o: QUIZ_O, x: QUIZ_X },
    now,
  };
}

export async function GET() {
  const now = Date.now();
  await advance(now);
  return jsonNoStore({ success: true, ...view(now) });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const now = Date.now();
  await advance(now);
  if (body?.action === 'start') {
    if (!isAdminAuthorized(request, body)) return jsonNoStore({ success: false, message: '관리자만 시작할 수 있어요.' }, 401);
    const q = Q();
    if (q.phase !== 'idle' && q.phase !== 'done') return jsonNoStore({ success: false, message: '이미 퀴즈가 진행 중이에요.' }, 409);
    start(now, '관리자');
    return jsonNoStore({ success: true, ...view(now) });
  }
  if (body?.action === 'stop') {
    if (!isAdminAuthorized(request, body)) return jsonNoStore({ success: false }, 401);
    Object.assign(Q(), { phase: 'idle', endsAt: 0 });
    return jsonNoStore({ success: true, ...view(now) });
  }
  return jsonNoStore({ success: false }, 400);
}
