/**
 * 🧱 블록 마을 (12-08) — 서버 권위 상태 (설계서 /home/base/gacha/block_village.md §5~§8)
 *  - 월드 96×96×32, 청크 16×16×32 (36개). 청크 내 인덱스 x + z*16 + y*256
 *  - 메모리에 청크를 들고 있고 2초 디바운스로 village_chunks 저장. 편집은 village_edits 에 즉시 기록(부수기 기록 = 사용자 결정 3)
 *  - 재시작 시: 저장된 청크 + (meta.savedSeq 이후 edits) 재적용
 *  - 단일 Next 프로세스 → 편집은 프로세스 내 뮤텍스로 직렬화
 */
import { Binary, type Db } from 'mongodb';
import { MEMBERS } from '@/constants/members';
import { kstDate } from '@/lib/arcade';

export const VW = 96, VH = 32, CS = 16, CN = 6, GROUND = 4, FENCE = 20, MAX_BLOCK = 33;
/** 🪙 SOL 상점 블록 (금 19 + 21~33) — 놓을 때 내 보관함에서 1개씩 차감, 내가 놓은 걸 내가 부수면 1개 돌려받음 */
export const PREMIUM: Record<number, { name: string; sol: number }> = {
  19: { name: '금 블록', sol: 0.0008 },
  21: { name: '다이아 블록', sol: 0.001 },
  22: { name: '석영', sol: 0.0004 },
  23: { name: '랜턴', sol: 0.0006 },
  24: { name: '책장', sol: 0.0005 },
  25: { name: '벚꽃 잎', sol: 0.0004 },
  26: { name: '이끼 돌벽돌', sol: 0.0003 },
  27: { name: '짙은 판자', sol: 0.0003 },
  28: { name: '기와 지붕', sol: 0.0003 },
  29: { name: '하늘 유리', sol: 0.0004 },
  30: { name: '얼음', sol: 0.0004 },
  31: { name: '자수정', sol: 0.0008 },
  32: { name: '대리석 기둥', sol: 0.0005 },
  33: { name: '꽃밭', sol: 0.0003 },
};
export const PACK = 64;                                   // 상점 블록은 64개 묶음
export const EXTRA_PACK = { qty: 200, sol: 0.0003 };      // 기본 블록 추가 200개 (하루 지급량을 다 쓴 뒤 사용, 이월됨)
export const ADMIN_PLOT = 10;                             // 집 터 #11 = 운영자 집 (12-08 사용자 지정)
export const ADMIN_OWNER = '운영자';
export const PLAZA = { x0: 36, z0: 36, x1: 59, z1: 59 };
export const PLOTS: [number, number][] = [
  [14, 14], [30, 14], [54, 14], [70, 14],
  [14, 38], [70, 38], [14, 54], [70, 54],
  [14, 70], [30, 70], [54, 70], [70, 70],
  [42, 14], // #13 (12-08 추가 — #11 을 운영자 집으로 돌려서 멤버 12명 몫 유지)
];
export const PLOT_SIZE = 12;
export const ADMIN_IDX = 13;
const DAILY_BASE = 150, BONUS_ATTEND = 50, BONUS_MEAL = 50, MAX_MEAL_BONUS = 3;
const RING_MAX = 5000;
export const CLAIM_TTL = 35_000;
export const PLAYER_TTL = 10_000;

export const memberIdx = (name: string) => MEMBERS.findIndex((m) => m.name === name) + 1; // 1~12
export const idxMember = (i: number) => (i >= 1 && i <= 12 ? MEMBERS[i - 1].name : i === ADMIN_IDX ? '관리자' : '');

export type VOp = { seq: number; x: number; y: number; z: number; b: number; from: number; member: string; at: number };
type Player = { member: string; x: number; y: number; z: number; yaw: number; at: number };
type State = {
  ready: Promise<void> | null;
  blocks: Uint8Array[]; owners: Uint8Array[];
  seq: number; savedSeq: number;
  ring: VOp[];
  players: Map<string, Player>;
  claims: Map<string, { cid: string; at: number }>;
  plots: (string | null)[];
  dirty: Set<number>; saveTimer: ReturnType<typeof setTimeout> | null;
  lock: Promise<unknown>;
  limitCache: Map<string, { at: number; limit: number; placed: number }>;
};
const g = globalThis as unknown as { __village?: State };
export function vs(): State {
  if (!g.__village) {
    g.__village = { ready: null, blocks: [], owners: [], seq: 0, savedSeq: 0, ring: [], players: new Map(), claims: new Map(), plots: Array(PLOTS.length).fill(null), dirty: new Set(), saveTimer: null, lock: Promise.resolve(), limitCache: new Map() };
  }
  return g.__village;
}

const ci = (x: number, z: number) => Math.floor(x / CS) + Math.floor(z / CS) * CN;
const li = (x: number, y: number, z: number) => (x % CS) + (z % CS) * CS + y * CS * CS;

export function rleEncode(a: Uint8Array): Buffer {
  const out: number[] = [];
  for (let i = 0; i < a.length; ) {
    const v = a[i]; let n = 1;
    while (i + n < a.length && a[i + n] === v && n < 255) n++;
    out.push(v, n); i += n;
  }
  return Buffer.from(out);
}
export function rleDecode(buf: Uint8Array, size = CS * CS * VH): Uint8Array {
  const a = new Uint8Array(size); let i = 0;
  for (let r = 0; r + 1 < buf.length; r += 2) { a.fill(buf[r], i, Math.min(size, i + buf[r + 1])); i += buf[r + 1]; }
  return a;
}

function flatWorld(st: State) {
  st.blocks = []; st.owners = [];
  for (let c = 0; c < CN * CN; c++) { st.blocks.push(new Uint8Array(CS * CS * VH)); st.owners.push(new Uint8Array(CS * CS * VH)); }
  const set = (x: number, y: number, z: number, b: number) => { st.blocks[ci(x, z)][li(x, y, z)] = b; };
  for (let z = 0; z < VW; z++) for (let x = 0; x < VW; x++) { set(x, 0, z, 3); set(x, 1, z, 2); set(x, 2, z, 2); set(x, 3, z, 1); }
  for (let z = PLAZA.z0; z <= PLAZA.z1; z++) for (let x = PLAZA.x0; x <= PLAZA.x1; x++) set(x, 3, z, 4);
  for (const [x0, z0] of PLOTS) fencePlot(st, x0, z0);
}
function fencePlot(st: State, x0: number, z0: number, log?: (x: number, y: number, z: number, b: number) => void) {
  const set = (x: number, y: number, z: number, b: number) => {
    const c = ci(x, z), i = li(x, y, z);
    if (st.blocks[c][i] === b) return;
    st.blocks[c][i] = b; st.owners[c][i] = 0; st.dirty.add(c);
    log?.(x, y, z, b);
  };
  {
    const x1 = x0 + PLOT_SIZE - 1, z1 = z0 + PLOT_SIZE - 1;
    for (let x = x0; x <= x1; x++) { set(x, GROUND, z0, FENCE); set(x, GROUND, z1, FENCE); }
    for (let z = z0; z <= z1; z++) { set(x0, GROUND, z, FENCE); set(x1, GROUND, z, FENCE); }
    const mx = x0 + 5, mz = z0 + 5;
    if (z1 < PLAZA.z0) { set(mx, GROUND, z1, 0); set(mx + 1, GROUND, z1, 0); }
    else if (z0 > PLAZA.z1) { set(mx, GROUND, z0, 0); set(mx + 1, GROUND, z0, 0); }
    else if (x1 < PLAZA.x0) { set(x1, GROUND, mz, 0); set(x1, GROUND, mz + 1, 0); }
    else { set(x0, GROUND, mz, 0); set(x0, GROUND, mz + 1, 0); }
  }
}

export const getBlock = (x: number, y: number, z: number) => vs().blocks[ci(x, z)][li(x, y, z)];
const getOwner = (x: number, y: number, z: number) => vs().owners[ci(x, z)][li(x, y, z)];
function setBlock(x: number, y: number, z: number, b: number, owner: number) {
  const st = vs(); const c = ci(x, z), i = li(x, y, z);
  st.blocks[c][i] = b; st.owners[c][i] = b === 0 ? 0 : owner; st.dirty.add(c);
}

export async function ensureVillage(db: Db) {
  const st = vs();
  if (!st.ready) {
    st.ready = (async () => {
      const meta = (await db.collection('village_meta').findOne({ _id: 'main' as any })) as any;
      const docs = (await db.collection('village_chunks').find({}).toArray()) as any[];
      if (docs.length === CN * CN) {
        st.blocks = Array(CN * CN); st.owners = Array(CN * CN);
        for (const d of docs) {
          const [, cx, cz] = String(d._id).split('_').map(Number);
          const c = cx + cz * CN;
          st.blocks[c] = rleDecode(new Uint8Array(d.blocks.buffer));
          st.owners[c] = rleDecode(new Uint8Array(d.owners.buffer));
        }
        st.savedSeq = Number(meta?.savedSeq) || 0;
        // 마지막 저장 이후 편집 재적용
        const late = await db.collection('village_edits').find({ seq: { $gt: st.savedSeq } }).sort({ seq: 1 }).toArray();
        for (const e of late as any[]) setBlock(e.x, e.y, e.z, e.to, e.to ? memberIdx(e.member) || ADMIN_IDX : 0);
        st.seq = Math.max(st.savedSeq, Number(meta?.nextSeq) || 0, late.length ? (late[late.length - 1] as any).seq : 0);
      } else {
        flatWorld(st);
        st.seq = 0;
        for (let c = 0; c < CN * CN; c++) st.dirty.add(c);
      }
      st.plots = Array.from({ length: PLOTS.length }, (_, i) => (Array.isArray(meta?.plots) ? meta.plots[i] ?? null : null));
      // 12-08 v2: #11 운영자 집 지정 (원래 주인이 있으면 #13 으로 옮김) + #13 울타리
      if (st.plots[ADMIN_PLOT] !== ADMIN_OWNER) {
        const prev = st.plots[ADMIN_PLOT];
        st.plots[ADMIN_PLOT] = ADMIN_OWNER;
        if (prev && !st.plots.includes(prev) && !st.plots[12]) st.plots[12] = prev;
      }
      if ((Number(meta?.ver) || 0) < 2) {
        const now = Date.now(); const logs: any[] = [];
        fencePlot(st, PLOTS[12][0], PLOTS[12][1], (x, y, z, b) => {
          st.seq++;
          const e: VOp = { seq: st.seq, x, y, z, b, from: 0, member: '관리자', at: now };
          st.ring.push(e);
          logs.push({ seq: e.seq, member: e.member, x, y, z, from: 0, to: b, fromOwner: '', at: now, area: 'plot13', other: false, system: true });
        });
        if (logs.length) await db.collection('village_edits').insertMany(logs);
        await db.collection('village_meta').updateOne({ _id: 'main' as any }, { $set: { ver: 2 } }, { upsert: true });
      }
      if (st.dirty.size) await saveNow(db);
      await db.collection('village_edits').createIndex({ seq: 1 }).catch(() => {});
      await db.collection('village_edits').createIndex({ at: 1 }, { expireAfterSeconds: 30 * 86400 }).catch(() => {});
      await db.collection('village_edits').createIndex({ member: 1, at: -1 }).catch(() => {});
    })().catch((e) => { st.ready = null; throw e; });
  }
  return st.ready;
}

async function saveNow(db: Db) {
  const st = vs();
  const ids = [...st.dirty]; st.dirty.clear();
  const seqAt = st.seq;
  await Promise.all(ids.map((c) => db.collection('village_chunks').updateOne(
    { _id: `c_${c % CN}_${Math.floor(c / CN)}` as any },
    { $set: { blocks: new Binary(rleEncode(st.blocks[c])), owners: new Binary(rleEncode(st.owners[c])), updatedAt: Date.now() } },
    { upsert: true }
  )));
  st.savedSeq = seqAt;
  await db.collection('village_meta').updateOne({ _id: 'main' as any }, { $set: { savedSeq: seqAt, nextSeq: st.seq, plots: st.plots, updatedAt: Date.now() } }, { upsert: true });
}
function scheduleSave(db: Db) {
  const st = vs();
  if (st.saveTimer) return;
  st.saveTimer = setTimeout(() => { st.saveTimer = null; saveNow(db).catch((e) => console.error('[village] save', e)); }, 2000);
}

/** 집 터 번호(0~11) / 광장 -1 / 공용 -2 */
export function areaOf(x: number, z: number): number {
  if (x >= PLAZA.x0 && x <= PLAZA.x1 && z >= PLAZA.z0 && z <= PLAZA.z1) return -1;
  for (let n = 0; n < PLOTS.length; n++) {
    const [x0, z0] = PLOTS[n];
    if (x >= x0 && x < x0 + PLOT_SIZE && z >= z0 && z < z0 + PLOT_SIZE) return n;
  }
  return -2;
}

export async function assignPlot(db: Db, member: string): Promise<number> {
  const st = vs();
  let n = st.plots.indexOf(member);
  if (n >= 0) return n;
  n = st.plots.indexOf(null);
  if (n < 0) return -1;
  st.plots[n] = member;
  await db.collection('village_meta').updateOne({ _id: 'main' as any }, { $set: { plots: st.plots } }, { upsert: true });
  return n;
}

/** 오늘 놓기 한도·사용량 (설계서 §7) */
export async function dailyInfo(db: Db, member: string, now = Date.now()) {
  const st = vs(); const date = kstDate(now);
  const key = `${member}__${date}`;
  const c = st.limitCache.get(key);
  if (c && now - c.at < 60_000) return { date, limit: c.limit, placed: c.placed };
  const [att, meals, doc] = await Promise.all([
    db.collection('gacha_attendance').countDocuments({ member, date }),
    db.collection('meals').countDocuments({ member, date }),
    db.collection('village_daily').findOne({ _id: key as any }),
  ]);
  const limit = DAILY_BASE + (att > 0 ? BONUS_ATTEND : 0) + Math.min(meals, MAX_MEAL_BONUS) * BONUS_MEAL;
  const placed = Number((doc as any)?.placed) || 0;
  st.limitCache.set(key, { at: now, limit, placed });
  return { date, limit, placed };
}

export function claimVillage(member: string, cid: string, now = Date.now()): boolean {
  const st = vs();
  const c = st.claims.get(member);
  if (c && c.cid !== cid && now - c.at < CLAIM_TTL) return false;
  st.claims.set(member, { cid, at: now });
  return true;
}

export function chunksB64(): Record<string, string> {
  const st = vs(); const out: Record<string, string> = {};
  for (let c = 0; c < CN * CN; c++) out[`c_${c % CN}_${Math.floor(c / CN)}`] = rleEncode(st.blocks[c]).toString('base64');
  return out;
}

const REASON = {
  range: '마을 밖이에요', floor: '바닥은 부술 수 없어요', fence: '울타리는 바꿀 수 없어요', plaza: '광장은 관리자만 꾸밀 수 있어요',
  plot: '남의 집 터예요', empty: '빈 집 터예요 (주인 배정 전)', occupied: '이미 블록이 있어요', nothing: '부술 블록이 없어요',
  limit: '오늘 놓을 수 있는 블록을 다 썼어요 (상점에서 추가 블록을 살 수 있어요)', premium: '보관함에 이 블록이 없어요 (🛒 상점)', block: '없는 블록이에요',
} as const;

/** 편집 묶음 적용 — 뮤텍스로 직렬화. 반환: 칸별 결과 */
export async function applyEdits(db: Db, member: string, admin: boolean, ops: { x: number; y: number; z: number; b: number }[]) {
  const st = vs();
  const run = async () => {
    const now = Date.now();
    const midx = admin ? ADMIN_IDX : memberIdx(member);
    const di = admin ? null : await dailyInfo(db, member, now);
    let left = di ? di.limit - di.placed : 9999;
    const invDoc = admin ? null : ((await db.collection('village_inv').findOne({ _id: member as any })) as any);
    const inv: Record<string, number> = { ...(invDoc?.inv || {}) };
    let extra = Number(invDoc?.extra) || 0;
    const invInc: Record<string, number> = {}; let extraInc = 0;
    const ok: number[] = []; const rejected: { i: number; reason: string; x: number; y: number; z: number; b: number }[] = [];
    const applied: VOp[] = []; const logs: any[] = [];
    let placedNow = 0;
    ops.slice(0, 32).forEach((op, i) => {
      const x = Math.floor(op.x), y = Math.floor(op.y), z = Math.floor(op.z), b = Math.floor(op.b);
      const rej = (r: keyof typeof REASON) => { const cur = x >= 0 && x < VW && z >= 0 && z < VW && y >= 0 && y < VH ? getBlock(x, y, z) : 0; rejected.push({ i, reason: REASON[r], x, y, z, b: cur }); };
      if (!(x >= 0 && x < VW && z >= 0 && z < VW && y >= 0 && y < VH)) return rej('range');
      if (!(b >= 0 && b <= MAX_BLOCK)) return rej('block');
      const cur = getBlock(x, y, z);
      if (y === 0) return rej('floor');
      if (cur === FENCE || b === FENCE) return rej('fence');
      const area = areaOf(x, z);
      if (!admin) {
        if (area === -1) return rej('plaza');
        if (area >= 0) { const owner = st.plots[area]; if (!owner) return rej('empty'); if (owner !== member) return rej('plot'); }
      }
      if (b === 0 && cur === 0) return rej('nothing');
      if (b !== 0 && cur !== 0) return rej('occupied');
      const prem = !!PREMIUM[b];
      if (!admin && b !== 0) {
        if (prem) { if (!((inv[b] || 0) > 0)) return rej('premium'); }
        else if (left <= 0 && extra <= 0) return rej('limit');
      }
      const fromOwner = idxMember(getOwner(x, y, z));
      setBlock(x, y, z, b, midx);
      if (!admin) {
        if (b !== 0 && prem) { inv[b] = (inv[b] || 0) - 1; invInc[b] = (invInc[b] || 0) - 1; }
        else if (b !== 0) { if (left > 0) { left--; placedNow++; } else { extra--; extraInc--; } }
        // 내가 놓은 상점 블록을 내가 부수면 1개 돌려받기
        if (b === 0 && PREMIUM[cur] && fromOwner === member) { inv[cur] = (inv[cur] || 0) + 1; invInc[cur] = (invInc[cur] || 0) + 1; }
      }
      st.seq++;
      const e: VOp = { seq: st.seq, x, y, z, b, from: cur, member: admin ? member || '관리자' : member, at: now };
      applied.push(e); ok.push(i);
      logs.push({ seq: e.seq, member: e.member, x, y, z, from: cur, to: b, fromOwner, at: now, area: area === -1 ? 'plaza' : area >= 0 ? `plot${area + 1}` : 'common', other: b === 0 && !!fromOwner && fromOwner !== e.member });
    });
    if (applied.length) {
      st.ring.push(...applied);
      if (st.ring.length > RING_MAX) st.ring.splice(0, st.ring.length - RING_MAX);
      await db.collection('village_edits').insertMany(logs);
      if (placedNow && di) {
        await db.collection('village_daily').updateOne({ _id: `${member}__${di.date}` as any }, { $inc: { placed: placedNow }, $set: { member, date: di.date } }, { upsert: true });
        const c = st.limitCache.get(`${member}__${di.date}`); if (c) c.placed += placedNow;
      }
      const inc: Record<string, number> = {};
      for (const [k, v] of Object.entries(invInc)) if (v) inc[`inv.${k}`] = v;
      if (extraInc) inc.extra = extraInc;
      if (Object.keys(inc).length) await db.collection('village_inv').updateOne({ _id: member as any }, { $inc: inc, $set: { updatedAt: now } }, { upsert: true });
      scheduleSave(db);
    }
    return { ok, rejected, seq: st.seq, left: di ? Math.max(0, left) : null, limit: di?.limit ?? null, inv: admin ? null : inv, extra: admin ? null : extra };
  };
  const p = st.lock.then(run, run);
  st.lock = p.catch(() => {});
  return p;
}

export function opsSince(since: number): { ops: VOp[]; resync: boolean } {
  const st = vs();
  if (since >= st.seq) return { ops: [], resync: false };
  if (!st.ring.length || st.ring[0].seq > since + 1) return { ops: [], resync: since < st.seq };
  return { ops: st.ring.filter((o) => o.seq > since), resync: false };
}

export function setPlayer(member: string, p: { x: number; y: number; z: number; yaw: number }, now = Date.now()) {
  const n = (v: number, a: number, b: number) => Math.round(Math.min(b, Math.max(a, Number(v) || 0)) * 100) / 100;
  vs().players.set(member, { member, x: n(p.x, 0, VW), y: n(p.y, -5, VH + 5), z: n(p.z, 0, VW), yaw: Math.round(Number(p.yaw) || 0), at: now });
}
export function activePlayers(now = Date.now()) {
  const out: Player[] = [];
  for (const [m, p] of vs().players) { if (now - p.at > PLAYER_TTL) vs().players.delete(m); else out.push(p); }
  return out;
}

export async function getInv(db: Db, member: string): Promise<{ inv: Record<string, number>; extra: number }> {
  const d = (await db.collection('village_inv').findOne({ _id: member as any })) as any;
  return { inv: d?.inv || {}, extra: Number(d?.extra) || 0 };
}
