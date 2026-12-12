/**
 * 🔔 12-07 가챠권 내역 (어디서 들어오고 어디서 쓰였는지)
 *  - getDatabase() 가 돌려주는 db 의 gacha_tickets 컬렉션을 감싸, tickets 값이 바뀌는 쓰기마다
 *    바뀐 양(전·후 잔액 차이)과 출처(호출한 API 경로 → 한글 이름)를 ticket_ledger 에 남긴다.
 *  - 게임 코드를 하나하나 고치지 않아도 새 게임까지 자동으로 기록된다.
 *  - 출처는 호출 스택의 app/api/<경로>/route 로 정한다 (Next 빌드 결과에도 경로가 남음).
 */
import type { Collection, Db } from 'mongodb';
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';

export const LEDGER = 'ticket_ledger';

const SOURCES: [string, string][] = [
  ['gacha/start', '🕹️ 가챠 플레이(크레인)'],
  ['gacha/finish', '🕹️ 가챠 결과'],
  ['gacha/slot', '🎰 777 슬롯'],
  ['gacha/janken', '✊ 짱켄맨'],
  ['gacha/pachinko', '🪙 파친코'],
  ['gacha/roulette', '🎡 룰렛(미니게임)'],
  ['gacha/medal', '🪙 메달 푸셔'],
  ['gacha/holdem', '🃏 얼티밋 홀덤'],
  ['gacha/darts', '🎯 다트'],
  ['gacha/bigdoll', '🧸 10초 맞추기'],
  ['gacha/capsule', '💊 캡슐토이'],
  ['gacha/exchange-sol', '💱 SOL → 가챠권 교환'],
  ['gacha/exchange', '💱 승점 → 가챠권 교환'],
  ['gacha/tickets', '🛠️ 관리자 지급·조정'],
  ['gacha/quota-reset', '🛠️ 관리자'],
  ['arcade/roulette', '🎡 데일리 룰렛'],
  ['arcade/ladder', '🪜 사다리'],
  ['arcade/predictions', '🎯 우승 예측'],
  ['arcade/trade', '📈 모의투자'],
  ['arcade/hockey', '🏒 에어하키'],
  ['arcade/hoops', '🏀 농구 슈팅'],
  ['arcade/pool', '🎱 당구'],
  ['arcade/blackjack', '🃏 블랙잭'],
  ['arcade/matgo', '🎴 맞고'],
  ['arcade/alkkagi', '⚫ 알까기'],
  ['arcade/seotda', '🎴 섯다'],
  ['arcade/mahjong', '🀄 마작'],
  ['arcade/treasure', '🎁 보물상자'],
  ['arcade/quiz', '⭕ OX 퀴즈'],
  ['arcade/look', '👗 치장실'],
  ['arcade/room', '🏠 마이룸'],
  ['attendance', '📅 출석'],
  ['meals', '🍱 식사 업로드'],
  ['telegram/webhook', '🤖 텔레그램(관리자)'],
  ['admin', '🛠️ 관리자'],
];

export function routeFromRequest(): string {
  // Next 가 요청마다 들고 있는 작업 저장소의 route (예: /api/gacha/medal). Turbopack 빌드는 스택에 경로가 안 남아서 이게 1순위
  try {
    const r = (workAsyncStorage.getStore() as any)?.route;
    return typeof r === 'string' ? r.replace(/^\/?api\//, '').replace(/\/route$/, '') : '';
  } catch {
    return '';
  }
}

function sourceFromStack(): { label: string; path: string; raw?: string } {
  const fromReq = routeFromRequest();
  if (fromReq) {
    const hit = SOURCES.find(([p]) => fromReq === p || fromReq.startsWith(p + '/'));
    return { label: hit ? hit[1] : fromReq, path: fromReq };
  }
  const lim = Error.stackTraceLimit;
  Error.stackTraceLimit = 60; // 깊은 호출에서도 route 프레임까지 보이게
  const st = new Error().stack || '';
  Error.stackTraceLimit = lim;
  const m = st.match(/app[\\/]api[\\/]([\w\-\\/\[\]]+?)[\\/]route/);
  const path = m ? m[1].replace(/\\/g, '/') : '';
  if (!path) return { label: '기타', path: '', raw: st.split('\n').slice(1, 30).map((l) => l.trim()).join(' | ').slice(0, 2500) };
  const hit = SOURCES.find(([p]) => path === p || path.startsWith(p + '/'));
  return { label: hit ? hit[1] : path, path };
}

function touchesTickets(update: any): boolean {
  if (!update || typeof update !== 'object') return false;
  if (Array.isArray(update)) return true; // 파이프라인 업데이트는 확인
  for (const op of ['$inc', '$set', '$setOnInsert', '$min', '$max', '$mul', '$unset']) {
    const v = update[op];
    if (v && typeof v === 'object' && 'tickets' in v) return true;
  }
  return false;
}

async function balance(c: Collection, member: string): Promise<number | null> {
  const d = (await c.findOne({ _id: member as any }, { projection: { tickets: 1 } })) as any;
  return d ? Math.floor(Number(d.tickets) || 0) : null;
}

function wrapTickets(c: Collection, db: Db): Collection {
  const ledger = () => db.collection(LEDGER);
  const record = (member: string, before: number | null, after: number | null, src: { label: string; path: string; raw?: string }) => {
    const b = before ?? 0, a = after ?? 0;
    if (a === b) return;
    ledger()
      .insertOne({ member, delta: a - b, after: a, source: src.label, path: src.path, at: Date.now(), ...(src.raw ? { raw: src.raw } : {}) } as any)
      .catch((e) => console.warn('ticket ledger', e));
  };
  return new Proxy(c, {
    get(t: any, p: string | symbol) {
      if (p === 'updateOne' || p === 'findOneAndUpdate' || p === 'replaceOne') {
        return async (filter: any, update: any, ...rest: any[]) => {
          const member = typeof filter?._id === 'string' ? filter._id : null;
          const touches = p === 'replaceOne' ? update && 'tickets' in update : touchesTickets(update);
          if (!member || !touches) return t[p](filter, update, ...rest);
          const src = sourceFromStack();
          const before = await balance(t, member).catch(() => null);
          const res = await t[p](filter, update, ...rest);
          const after = await balance(t, member).catch(() => null);
          record(member, before, after, src);
          return res;
        };
      }
      if (p === 'insertOne') {
        return async (doc: any, ...rest: any[]) => {
          const res = await t.insertOne(doc, ...rest);
          if (typeof doc?._id === 'string' && Number(doc?.tickets)) record(doc._id, 0, Math.floor(Number(doc.tickets)), sourceFromStack());
          return res;
        };
      }
      const v = t[p];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

/** getDatabase() 에서 한 번 감싼다 */
export function withTicketLedger(db: Db): Db {
  const anyDb = db as any;
  if (anyDb.__ticketLedger) return db;
  const orig = db.collection.bind(db);
  anyDb.collection = (name: string, opts?: any) => {
    const c = orig(name, opts);
    return name === 'gacha_tickets' ? wrapTickets(c, db) : c;
  };
  anyDb.__ticketLedger = true;
  const g = globalThis as any;
  if (!g.__aialLedgerIdx) {
    g.__aialLedgerIdx = true;
    orig(LEDGER).createIndex({ member: 1, at: -1 }).catch(() => {});
  }
  return db;
}
