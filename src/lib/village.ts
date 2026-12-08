/**
 * 🧱 블록 마을 (12-08) — 서버 권위 상태 (설계서 /home/base/gacha/block_village.md §5~§8)
 *  - v3: 월드 128×128×32, 청크 16×16×32 (64개), 집 터 20×20 × 13 — 배치·장식·집 템플릿은 villageLayout.ts
 *  - 메모리에 청크를 들고 있고 2초 디바운스로 village_chunks 저장. 편집은 village_edits 에 즉시 기록(부수기 기록 = 사용자 결정 3)
 *  - 재시작 시: 저장된 청크 + (meta.savedSeq 이후 edits) 재적용
 *  - 단일 Next 프로세스 → 편집은 프로세스 내 뮤텍스로 직렬화
 */
import { Binary, type Db } from 'mongodb';
import { MEMBERS } from '@/constants/members';
import { kstDate } from '@/lib/arcade';
import { ADMIN_PLOT, BOARD, CN, CS, DECOR, FENCE, GROUND, HOUSES, LANDMARKS, PLAZA, PLOTS, PLOT_SIZE, VH, VW, generateWorld, houseCells, landmarkCells, plotXZ } from '@/lib/villageLayout';

export { ADMIN_PLOT, BOARD, CN, CS, DECOR, FENCE, GROUND, HOUSES, LANDMARKS, PLAZA, PLOTS, PLOT_SIZE, VH, VW };
export const MAX_BLOCK = 33;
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
export const ADMIN_OWNER = '운영자';
export const ADMIN_IDX = 13;
const DAILY_BASE = 150, BONUS_ATTEND = 50, BONUS_MEAL = 50, MAX_MEAL_BONUS = 3;
const RING_MAX = 8000;
export const CLAIM_TTL = 35_000;
export const PLAYER_TTL = 10_000;
const WORLD_VER = 4;
export const RESTORE_MS = 60 * 60 * 1000; // 부서진 마을 장식·도로는 1시간 뒤 원래대로

export const memberIdx = (name: string) => MEMBERS.findIndex((m) => m.name === name) + 1; // 1~12
export const idxMember = (i: number) => (i >= 1 && i <= 12 ? MEMBERS[i - 1].name : i === ADMIN_IDX ? '관리자' : i === DECOR ? '마을' : '');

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
  posSavedAt: Map<string, number>;
  chats: { id: number; m: string; t: string; at: number }[];
  chatSeq: number;
  chatAt: Map<string, number>;
  restoreTimer: ReturnType<typeof setInterval> | null;
  base: { b: Uint8Array[]; o: Uint8Array[] } | null; // 기본 지형 기준 (공용·광장만, b=0 은 관리 안 함)
  houseCell: Map<string, string>; // 산 집의 칸 → 집 id (집 블록은 부숴도 특별 블록 환급 없음)
};
const g = globalThis as unknown as { __village?: State };
export function vs(): State {
  if (!g.__village) {
    g.__village = { ready: null, blocks: [], owners: [], seq: 0, savedSeq: 0, ring: [], players: new Map(), claims: new Map(), plots: Array(PLOTS.length).fill(null), dirty: new Set(), saveTimer: null, lock: Promise.resolve(), limitCache: new Map(), posSavedAt: new Map(), chats: [], chatSeq: 0, chatAt: new Map(), restoreTimer: null, houseCell: new Map(), base: null };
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

function newWorld(st: State) {
  st.blocks = []; st.owners = [];
  for (let c = 0; c < CN * CN; c++) { st.blocks.push(new Uint8Array(CS * CS * VH)); st.owners.push(new Uint8Array(CS * CS * VH)); }
  generateWorld(
    (x, y, z, b, owner) => { const c = ci(x, z), i = li(x, y, z); st.blocks[c][i] = b; st.owners[c][i] = b ? owner : 0; },
    (x, y, z) => st.blocks[ci(x, z)][li(x, y, z)]
  );
  for (let c = 0; c < CN * CN; c++) st.dirty.add(c);
}
/** 멤버 집 터 미리 배정: 멤버 순서대로, #11 은 운영자 */
function defaultPlots(): (string | null)[] {
  const out: (string | null)[] = Array(PLOTS.length).fill(null);
  out[ADMIN_PLOT] = ADMIN_OWNER;
  let m = 0;
  for (let i = 0; i < PLOTS.length && m < MEMBERS.length; i++) if (i !== ADMIN_PLOT) out[i] = MEMBERS[m++].name;
  return out;
}

/** v2(96×96, 집 터 12×12) → v3 이전: 옛 집 터 안 + 입구 앞 7칸에 멤버가 지은 것을 새 집 터로 옮긴다 */
const OLD_PLOTS: [number, number][] = [[14, 14], [30, 14], [54, 14], [70, 14], [14, 38], [70, 38], [14, 54], [70, 54], [14, 70], [30, 70], [54, 70], [70, 70], [42, 14]];
function migrateOld(st: State, docs: any[], oldPlots: (string | null)[]) {
  const OCN = 6, OS = CS * CS * VH;
  const ob: Uint8Array[] = [], oo: Uint8Array[] = [];
  for (const d of docs) {
    const [, cx, cz] = String(d._id).split('_').map(Number);
    if (!(cx < OCN && cz < OCN)) continue;
    ob[cx + cz * OCN] = rleDecode(new Uint8Array(d.blocks.buffer), OS);
    oo[cx + cz * OCN] = rleDecode(new Uint8Array(d.owners.buffer), OS);
  }
  const og = (a: Uint8Array[], x: number, y: number, z: number) => a[Math.floor(x / CS) + Math.floor(z / CS) * OCN]?.[li(x, y, z)] ?? 0;
  let moved = 0;
  oldPlots.forEach((member, on) => {
    if (!member || member === ADMIN_OWNER) return;
    const nn = st.plots.indexOf(member);
    if (nn < 0 || !OLD_PLOTS[on]) return;
    const [x0, z0] = OLD_PLOTS[on], x1 = x0 + 11, z1 = z0 + 11;
    const dir = z1 < 36 ? 'S' : z0 > 59 ? 'N' : x1 < 36 ? 'E' : 'W';
    const oxz = (u: number, v: number): [number, number] => dir === 'S' ? [x0 + u, z1 - v] : dir === 'N' ? [x1 - u, z0 + v] : dir === 'E' ? [x1 - v, z0 + u] : [x0 + v, z1 - u];
    for (let v = -7; v <= 10; v++) for (let u = 1; u <= 10; u++) {
      const [ox, oz] = oxz(u, v);
      if (ox < 0 || oz < 0 || ox >= 96 || oz >= 96) continue;
      const [nx, nz] = plotXZ(nn, u + 4, v + 8);
      for (let y = 3; y < VH; y++) {
        const b = og(ob, ox, y, oz);
        if (b === FENCE) continue;
        if (y === 3 ? b === 1 : b === 0) continue;
        const c = ci(nx, nz), i = li(nx, y, nz);
        if (st.blocks[c][i] === FENCE) continue;
        st.blocks[c][i] = b; st.owners[c][i] = b ? og(oo, ox, y, oz) || memberIdx(member) : 0;
        moved++;
      }
    }
  });
  return moved;
}

export const getBlock = (x: number, y: number, z: number) => vs().blocks[ci(x, z)][li(x, y, z)];
const getOwner = (x: number, y: number, z: number) => vs().owners[ci(x, z)][li(x, y, z)];
function setBlock(x: number, y: number, z: number, b: number, owner: number) {
  const st = vs(); const c = ci(x, z), i = li(x, y, z);
  st.blocks[c][i] = b; st.owners[c][i] = b === 0 ? 0 : owner; st.dirty.add(c);
}

/** v3 → v4 (12-08): 광장 밖 장식(나무·가로등 덩어리, 꽃밭) 30% 덜어내기 + 학교·편의점·당구장 짓기 */
function upgradeV4(st: State) {
  const own = (x: number, y: number, z: number) => st.owners[ci(x, z)][li(x, y, z)];
  const put = (x: number, y: number, z: number, b: number, o: number) => { const c = ci(x, z), i = li(x, y, z); st.blocks[c][i] = b; st.owners[c][i] = b ? o : 0; st.dirty.add(c); };
  const inPlaza = (x: number, z: number) => x >= PLAZA.x0 && x <= PLAZA.x1 && z >= PLAZA.z0 && z <= PLAZA.z1;
  const inLand = (x: number, z: number) => LANDMARKS.some((L) => x >= L.x0 - 1 && x <= L.x1 + 1 && z >= L.z0 - 1 && z <= L.z1 + 3);
  // 1) 건물 자리: 장식은 치우고 건물 짓기 (멤버가 지은 블록은 남김)
  for (const L of LANDMARKS) for (let z = L.z0 - 1; z <= L.z1 + 3; z++) for (let x = L.x0 - 1; x <= L.x1 + 1; x++) for (let y = GROUND; y < VH; y++) if (own(x, y, z) === DECOR) put(x, y, z, 0, 0);
  for (const c of landmarkCells()) { const o = own(c.x, c.y, c.z); if (o && o !== DECOR && st.blocks[ci(c.x, c.z)][li(c.x, c.y, c.z)]) continue; put(c.x, c.y, c.z, c.b, DECOR); }
  // 2) 장식 덩어리(붙어 있는 DECOR 블록 묶음) 30% 제거
  const seen = new Uint8Array(VW * VW * VH);
  const K = (x: number, y: number, z: number) => x + z * VW + y * VW * VW;
  const comps: [number, number, number][][] = [];
  for (let z = 0; z < VW; z++) for (let x = 0; x < VW; x++) for (let y = GROUND; y < VH; y++) {
    if (seen[K(x, y, z)] || !st.blocks[ci(x, z)][li(x, y, z)] || own(x, y, z) !== DECOR || inPlaza(x, z) || inLand(x, z)) continue;
    const comp: [number, number, number][] = []; const q: [number, number, number][] = [[x, y, z]]; seen[K(x, y, z)] = 1;
    while (q.length) {
      const [a, b, c] = q.pop()!; comp.push([a, b, c]);
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const nx = a + dx, ny = b + dy, nz = c + dz;
        if (nx < 0 || nz < 0 || nx >= VW || nz >= VW || ny < GROUND || ny >= VH || seen[K(nx, ny, nz)]) continue;
        if (!st.blocks[ci(nx, nz)][li(nx, ny, nz)] || own(nx, ny, nz) !== DECOR || inPlaza(nx, nz)) continue;
        seen[K(nx, ny, nz)] = 1; q.push([nx, ny, nz]);
      }
    }
    comps.push(comp);
  }
  let removed = 0;
  comps.forEach((comp, i) => { if (i % 10 === 0 || i % 10 === 3 || i % 10 === 6) { for (const [a, b, c] of comp) put(a, b, c, 0, 0); removed++; } });
  // 3) 길가 꽃밭 30% → 잔디
  let fi = 0, flowers = 0;
  for (let z = 0; z < VW; z++) for (let x = 0; x < VW; x++) {
    if (inPlaza(x, z) || inLand(x, z)) continue;
    if (st.blocks[ci(x, z)][li(x, 3, z)] === 33 && own(x, 3, z) === DECOR) { if (fi++ % 10 < 3) { put(x, 3, z, 1, 0); flowers++; } }
  }
  console.log(`[village] v4: 장식 덩어리 ${comps.length}개 중 ${removed}개, 꽃밭 ${flowers}칸 정리 + 학교·편의점·당구장`);
}

export async function ensureVillage(db: Db) {
  const st = vs();
  if (!st.ready) {
    st.ready = (async () => {
      const meta = (await db.collection('village_meta').findOne({ _id: 'main' as any })) as any;
      const docs = (await db.collection('village_chunks').find({}).toArray()) as any[];
      const ver = Number(meta?.ver) || 0;
      if (ver >= 3 && docs.length >= CN * CN) {
        st.blocks = Array(CN * CN); st.owners = Array(CN * CN);
        for (const d of docs) {
          const [, cx, cz] = String(d._id).split('_').map(Number);
          if (!(cx < CN && cz < CN)) continue;
          const c = cx + cz * CN;
          st.blocks[c] = rleDecode(new Uint8Array(d.blocks.buffer));
          st.owners[c] = rleDecode(new Uint8Array(d.owners.buffer));
        }
        st.savedSeq = Number(meta?.savedSeq) || 0;
        // 마지막 저장 이후 편집 재적용
        const late = await db.collection('village_edits').find({ seq: { $gt: st.savedSeq }, to: { $gte: 0 } }).sort({ seq: 1 }).toArray();
        for (const e of late as any[]) if (e.x < VW && e.z < VW) setBlock(e.x, e.y, e.z, e.to, e.to ? memberIdx(e.member) || ADMIN_IDX : 0);
        st.seq = Math.max(st.savedSeq, Number(meta?.nextSeq) || 0, late.length ? (late[late.length - 1] as any).seq : 0);
        st.plots = Array.from({ length: PLOTS.length }, (_, i) => (Array.isArray(meta?.plots) ? meta.plots[i] ?? null : null));
        if (ver < WORLD_VER) {
          upgradeV4(st);
          st.seq += 1; st.ring = [];
          await db.collection('village_meta').updateOne({ _id: 'main' as any }, { $set: { ver: WORLD_VER } }, { upsert: true });
        }
      } else {
        // 새 월드 (v3 배치) — 옛 월드가 있으면 멤버가 지은 것을 새 집 터로 옮김
        st.plots = defaultPlots();
        newWorld(st);
        const moved = ver > 0 && docs.length ? migrateOld(st, docs, Array.isArray(meta?.plots) ? meta.plots : []) : 0;
        if (moved) console.log(`[village] v3 이전: ${moved}칸 옮김`);
        st.seq = (Number(meta?.nextSeq) || 0) + 1;
        st.ring = [];
        await db.collection('village_meta').updateOne({ _id: 'main' as any }, { $set: { ver: WORLD_VER } }, { upsert: true });
        await db.collection('village_chunks').deleteMany({ _id: { $regex: /^c_\d+_\d+$/ } as any });
        await db.collection('village_pos').deleteMany({});
        for (let c = 0; c < CN * CN; c++) st.dirty.add(c);
      }
      if (st.dirty.size) await saveNow(db);
      await db.collection('village_edits').createIndex({ seq: 1 }).catch(() => {});
      await db.collection('village_edits').createIndex({ at: 1 }, { expireAfterSeconds: 30 * 86400 }).catch(() => {});
      await db.collection('village_edits').createIndex({ member: 1, at: -1 }).catch(() => {});
      await db.collection('village_chat').createIndex({ at: 1 }, { expireAfterSeconds: 7 * 86400 }).catch(() => {});
      await loadOrBuildBase(db);
      const recent = (await db.collection('village_chat').find({}).sort({ id: -1 }).limit(60).toArray()) as any[];
      st.chats = recent.reverse().map((c) => ({ id: c.id, m: c.m, t: c.t, at: c.at }));
      st.chatSeq = st.chats.length ? st.chats[st.chats.length - 1].id : 0;
      st.houseCell = new Map();
      for (const h of (await db.collection('village_houses').find({}).toArray()) as any[]) for (const c of h.cells || []) st.houseCell.set(`${c.x},${c.y},${c.z}`, String(h._id));
      if (!st.restoreTimer) st.restoreTimer = setInterval(() => { restoreDue(db).catch((e) => console.error('[village] restore', e)); }, 30_000);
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

/** 집 터 번호(0~12) / 광장 -1 / 공용 -2 */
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
  range: '마을 밖이에요', board: '칠판은 부술 수 없어요 · 눌러서 낙서해 보세요', floor: '바닥은 부술 수 없어요', fence: '울타리는 바꿀 수 없어요', plaza: '광장은 관리자만 꾸밀 수 있어요',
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
    const restoreQ: { x: number; y: number; z: number; b: number }[] = [];
    ops.slice(0, 32).forEach((op, i) => {
      const x = Math.floor(op.x), y = Math.floor(op.y), z = Math.floor(op.z), b = Math.floor(op.b);
      const rej = (r: keyof typeof REASON) => { const cur = x >= 0 && x < VW && z >= 0 && z < VW && y >= 0 && y < VH ? getBlock(x, y, z) : 0; rejected.push({ i, reason: REASON[r], x, y, z, b: cur }); };
      if (!(x >= 0 && x < VW && z >= 0 && z < VW && y >= 0 && y < VH)) return rej('range');
      if (!(b >= 0 && b <= MAX_BLOCK)) return rej('block');
      const cur = getBlock(x, y, z);
      if (y === 0) return rej('floor');
      if (cur === FENCE || b === FENCE) return rej('fence');
      if (!admin && z === BOARD.z && y >= BOARD.y0 && y <= BOARD.y1 && x >= BOARD.x0 && x <= BOARD.x1) return rej('board');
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
      if (!admin && b === 0 && getOwner(x, y, z) === DECOR) restoreQ.push({ x, y, z, b: cur });
      setBlock(x, y, z, b, midx);
      if (b !== 0) st.houseCell.delete(`${x},${y},${z}`); // 내가 새로 놓은 블록은 집 블록이 아님
      if (!admin) {
        if (b !== 0 && prem) { inv[b] = (inv[b] || 0) - 1; invInc[b] = (invInc[b] || 0) - 1; }
        else if (b !== 0) { if (left > 0) { left--; placedNow++; } else { extra--; extraInc--; } }
        // 내가 놓은 상점 블록을 내가 부수면 1개 돌려받기
        if (b === 0 && PREMIUM[cur] && fromOwner === member && !st.houseCell.has(`${x},${y},${z}`)) { inv[cur] = (inv[cur] || 0) + 1; invInc[cur] = (invInc[cur] || 0) + 1; }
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
      if (restoreQ.length) await db.collection('village_restore').bulkWrite(restoreQ.map((r) => ({ updateOne: { filter: { _id: `${r.x},${r.y},${r.z}` as any }, update: { $setOnInsert: { ...r, due: now + RESTORE_MS } }, upsert: true } })));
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

// ---------------------------------------------------------------------------
// 마지막 위치 (다시 들어오면 그 자리에서 시작)
// ---------------------------------------------------------------------------
export async function savePos(db: Db, member: string, now = Date.now()) {
  const st = vs(); const p = st.players.get(member);
  if (!p) return;
  if (now - (st.posSavedAt.get(member) || 0) < 8000) return;
  st.posSavedAt.set(member, now);
  await db.collection('village_pos').updateOne({ _id: member as any }, { $set: { x: p.x, y: p.y, z: p.z, yaw: p.yaw, at: now } }, { upsert: true });
}
export async function getPos(db: Db, member: string) {
  const d = (await db.collection('village_pos').findOne({ _id: member as any })) as any;
  return d && Number.isFinite(d.x) ? { x: d.x, y: d.y, z: d.z, yaw: d.yaw || 0 } : null;
}

// ---------------------------------------------------------------------------
// 🏠 완성 집 짓기 — 내 집 터에, 보관함의 집 1채 사용 (관리자는 아무 집 터에 무료)
// ---------------------------------------------------------------------------
const GROUNDISH = new Set([1, 2, 3, 4, 5, 33]);
export async function buildHouse(db: Db, member: string, admin: boolean, plotN: number, key: string) {
  const st = vs();
  const run = async () => {
    const H = HOUSES[key];
    if (!H) return { success: false, message: '없는 집이에요.' };
    if (!(plotN >= 0 && plotN < PLOTS.length)) return { success: false, message: '집 터가 없어요.' };
    if (!admin && st.plots[plotN] !== member) return { success: false, message: '내 집 터에만 지을 수 있어요.' };
    const midx = admin ? (memberIdx(st.plots[plotN] || '') || ADMIN_IDX) : memberIdx(member);
    const cells = houseCells(plotN, key);
    if (!admin) {
      let blocked = 0;
      for (const c of cells) {
        if (c.b === 0) continue;
        const cur = getBlock(c.x, c.y, c.z);
        if (c.y < GROUND) { if (!GROUNDISH.has(cur) && getOwner(c.x, c.y, c.z) !== midx) blocked++; }
        else if (cur !== 0) blocked++;
      }
      if (blocked) return { success: false, message: `집 자리에 블록이 ${blocked}개 있어요. 집 터 가운데를 비우고 다시 눌러 주세요.` };
      const r = await db.collection('village_inv').findOneAndUpdate({ _id: member as any, [`inv.h_${key}`]: { $gte: 1 } }, { $inc: { [`inv.h_${key}`]: -1 }, $set: { updatedAt: Date.now() } }, { returnDocument: 'after' });
      if (!r) return { success: false, message: '보관함에 이 집이 없어요. 상점에서 먼저 사 주세요.' };
    }
    const now = Date.now(); const applied: VOp[] = [];
    for (const c of cells) {
      const cur = getBlock(c.x, c.y, c.z);
      if (cur === FENCE) continue;
      if (c.b === 0) {
        if (!admin || cur === 0) continue;
      }
      if (cur === c.b) continue;
      setBlock(c.x, c.y, c.z, c.b, midx);
      st.seq++;
      applied.push({ seq: st.seq, x: c.x, y: c.y, z: c.z, b: c.b, from: cur, member: admin ? '관리자' : member, at: now });
    }
    st.ring.push(...applied);
    if (st.ring.length > RING_MAX) st.ring.splice(0, st.ring.length - RING_MAX);
    const owner = st.plots[plotN] || '관리자';
    if (applied.length && owner !== ADMIN_OWNER) {
      const hid = `h_${owner}_${now}`;
      await db.collection('village_houses').insertOne({ _id: hid as any, member: owner, plot: plotN, key, name: H.name, at: now, cells: applied.map((a) => ({ x: a.x, y: a.y, z: a.z, b: a.b })) });
      for (const a of applied) st.houseCell.set(`${a.x},${a.y},${a.z}`, hid);
    }
    const [hx, hz] = plotXZ(plotN, 9, 5);
    await db.collection('village_edits').insertOne({ seq: st.seq, member: admin ? '관리자' : member, x: hx, y: GROUND, z: hz, from: 0, to: -1, house: H.name, count: applied.length, at: now, area: `plot${plotN + 1}`, other: false });
    await saveNow(db);
    return { success: true, message: `🏠 ${H.name}을(를) 지었어요! (${applied.length}칸)`, seq: st.seq };
  };
  const p = st.lock.then(run, run);
  st.lock = p.catch(() => {});
  return p;
}

// ---------------------------------------------------------------------------
// 🔧 마을 장식·도로 자동 복구 (부서진 지 1시간 뒤, 그 칸에 다른 블록이 있어도 원래대로)
// ---------------------------------------------------------------------------
async function restoreDue(db: Db) {
  const st = vs();
  if (!st.blocks.length) return;
  const now = Date.now();
  const due = (await db.collection('village_restore').find({ due: { $lte: now } }).limit(500).toArray()) as any[];
  if (!due.length) return;
  const run = async () => {
    const applied: VOp[] = [];
    for (const r of due) {
      const cur = getBlock(r.x, r.y, r.z);
      if (cur === FENCE) continue;
      setBlock(r.x, r.y, r.z, r.b, DECOR);
      if (cur === r.b) continue;
      st.seq++;
      applied.push({ seq: st.seq, x: r.x, y: r.y, z: r.z, b: r.b, from: cur, member: '마을', at: now });
    }
    if (applied.length) {
      st.ring.push(...applied);
      if (st.ring.length > RING_MAX) st.ring.splice(0, st.ring.length - RING_MAX);
      await db.collection('village_edits').insertMany(applied.map((e) => ({ seq: e.seq, member: '마을', x: e.x, y: e.y, z: e.z, from: e.from, to: e.b, fromOwner: '', at: now, area: 'common', other: false, system: true })));
    }
    await db.collection('village_restore').deleteMany({ _id: { $in: due.map((d) => d._id) } });
    scheduleSave(db);
  };
  const p = st.lock.then(run, run);
  st.lock = p.catch(() => {});
  return p;
}

// ---------------------------------------------------------------------------
// 💬 마을 채팅 (최근 60개 메모리 + village_chat 7일)
// ---------------------------------------------------------------------------
export async function postChat(db: Db, member: string, text: string): Promise<{ ok: boolean; message?: string }> {
  const st = vs(); const now = Date.now();
  const t = String(text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
  if (!t) return { ok: false, message: '내용을 입력해 주세요.' };
  if (now - (st.chatAt.get(member) || 0) < 1000) return { ok: false, message: '조금 천천히 보내 주세요.' };
  st.chatAt.set(member, now);
  const c = { id: ++st.chatSeq, m: member, t, at: now };
  st.chats.push(c);
  if (st.chats.length > 60) st.chats.splice(0, st.chats.length - 60);
  await db.collection('village_chat').insertOne({ ...c } as any);
  return { ok: true };
}
export function chatsSince(id: number) {
  const st = vs();
  return id <= 0 ? st.chats.slice(-20) : st.chats.filter((c) => c.id > id);
}

// ---------------------------------------------------------------------------
// 🏠 산 집 통째로 회수 (멀리서 꾹/우클릭) — 남아 있는 집 블록만 치우고 보관함에 1채 돌려줌 → 언제든 다시 짓기
// ---------------------------------------------------------------------------
export async function houseAt(db: Db, x: number, y: number, z: number) {
  const id = vs().houseCell.get(`${x},${y},${z}`);
  if (!id) return null;
  return (await db.collection('village_houses').findOne({ _id: id as any })) as any;
}
export async function removeHouse(db: Db, member: string, admin: boolean, x: number, y: number, z: number) {
  const st = vs();
  const run = async () => {
    const h = await houseAt(db, x, y, z);
    if (!h) return { success: false, message: '여기는 산 집이 아니에요. 가까이 가면 블록을 하나씩 부술 수 있어요.' };
    if (!admin && h.member !== member) return { success: false, message: `${h.member}님의 집이에요.` };
    const midx = memberIdx(h.member);
    const now = Date.now(); const applied: VOp[] = [];
    for (const c of h.cells as { x: number; y: number; z: number; b: number }[]) {
      const k = `${c.x},${c.y},${c.z}`;
      if (st.houseCell.get(k) !== h._id) continue;
      st.houseCell.delete(k);
      const cur = getBlock(c.x, c.y, c.z);
      if (cur !== c.b || getOwner(c.x, c.y, c.z) !== midx) continue;
      const to = c.y < GROUND ? 1 : 0; // 바닥으로 깔았던 칸은 잔디로
      setBlock(c.x, c.y, c.z, to, 0);
      st.seq++;
      applied.push({ seq: st.seq, x: c.x, y: c.y, z: c.z, b: to, from: cur, member: h.member, at: now });
    }
    st.ring.push(...applied);
    if (st.ring.length > RING_MAX) st.ring.splice(0, st.ring.length - RING_MAX);
    await db.collection('village_houses').deleteOne({ _id: h._id });
    await db.collection('village_inv').updateOne({ _id: h.member as any }, { $inc: { [`inv.h_${h.key}`]: 1 }, $set: { updatedAt: now } }, { upsert: true });
    await db.collection('village_edits').insertOne({ seq: st.seq, member: admin ? '관리자' : member, x, y, z, from: 0, to: -1, house: `${h.name} 회수`, count: applied.length, at: now, area: `plot${(h.plot ?? 0) + 1}`, other: false });
    await saveNow(db);
    return { success: true, message: `🏠 ${h.name}을(를) 회수했어요 (보관함 +1채 · 상점에서 다시 지을 수 있어요)` };
  };
  const p = st.lock.then(run, run);
  st.lock = p.catch(() => {});
  return p;
}

// ---------------------------------------------------------------------------
// 🗺️ 전체 맵: 칸마다 가장 위 블록 id·높이 (128×128 바이트 둘, base64)
// ---------------------------------------------------------------------------
export function topMap() {
  const top = Buffer.alloc(VW * VW), h = Buffer.alloc(VW * VW);
  for (let z = 0; z < VW; z++) for (let x = 0; x < VW; x++) {
    for (let y = VH - 1; y >= 0; y--) { const b = getBlock(x, y, z); if (b) { top[z * VW + x] = b; h[z * VW + x] = y; break; } }
  }
  return { w: VW, top: top.toString('base64'), h: h.toString('base64') };
}

// ---------------------------------------------------------------------------
// 🖍️ 학교 칠판 낙서 — 획(stroke) 목록, 직접 지우기 전엔 계속 남음 (village_board)
// ---------------------------------------------------------------------------
export type Stroke = { c: string; w: number; p: number[]; m?: string };
const BOARD_COLORS = new Set(['#f8fafc', '#fde047', '#f9a8d4', '#7dd3fc', '#86efac', '#fca5a5', 'e']);
const BOARD_MAX_POINTS = 120_000;
const bs = () => { const g = globalThis as any; return (g.__villageBoard ??= { loaded: false, ver: 0, strokes: [] as Stroke[], points: 0 }); };
async function loadBoard(db: Db) {
  const b = bs(); if (b.loaded) return b;
  const d = (await db.collection('village_board').findOne({ _id: 'school' as any })) as any;
  b.ver = d?.ver || 0; b.strokes = d?.strokes || []; b.points = b.strokes.reduce((n: number, s: Stroke) => n + s.p.length / 2, 0); b.loaded = true;
  return b;
}
export async function getBoard(db: Db) { const b = await loadBoard(db); return { ver: b.ver, strokes: b.strokes }; }
export const boardVer = () => bs().ver;
export async function addStrokes(db: Db, member: string, raw: any[]): Promise<{ ok: boolean; message?: string; ver: number }> {
  const b = await loadBoard(db);
  const add: Stroke[] = [];
  for (const r of (Array.isArray(raw) ? raw : []).slice(0, 30)) {
    const c = String(r?.c || ''); if (!BOARD_COLORS.has(c)) continue;
    const w = Math.max(1, Math.min(40, Math.round(Number(r?.w) || 4)));
    const p = (Array.isArray(r?.p) ? r.p : []).slice(0, 1200).map((v: any, i: number) => Math.max(0, Math.min(i % 2 ? 255 : 1023, Math.round(Number(v) || 0))));
    if (p.length < 2) continue;
    add.push({ c, w, p: p.length % 2 ? p.slice(0, -1) : p, m: member });
  }
  if (!add.length) return { ok: false, message: '그린 내용이 없어요', ver: b.ver };
  const pts = add.reduce((n, s) => n + s.p.length / 2, 0);
  if (b.points + pts > BOARD_MAX_POINTS) return { ok: false, message: '칠판이 꽉 찼어요 · 🧽 전체 지우기 후 다시 그려 주세요', ver: b.ver };
  b.strokes.push(...add); b.points += pts; b.ver++;
  await db.collection('village_board').updateOne({ _id: 'school' as any }, { $push: { strokes: { $each: add } } as any, $set: { ver: b.ver, updatedAt: Date.now(), lastBy: member } }, { upsert: true });
  return { ok: true, ver: b.ver };
}
export async function clearBoard(db: Db, member: string) {
  const b = await loadBoard(db);
  if (b.strokes.length) await db.collection('village_board_bak').insertOne({ at: Date.now(), by: member, strokes: b.strokes } as any);
  b.strokes = []; b.points = 0; b.ver++;
  await db.collection('village_board').updateOne({ _id: 'school' as any }, { $set: { ver: b.ver, strokes: [], updatedAt: Date.now(), clearedBy: member } }, { upsert: true });
  return { ok: true, ver: b.ver };
}

// ---------------------------------------------------------------------------
// 🛠️ 관리자: 기본 지형 복구 — 공용·광장 칸의 "원래 지형"(장식·도로·건물·땅) 기준과 비교해 부서진 칸을 되돌림
//   기준(village_base)은 처음 한 번: 지금 마을 + 1시간 복구 대기 + v4 이후 관리자가 부순 장식 기록 + 파인 땅은 새 생성값
// ---------------------------------------------------------------------------
async function loadOrBuildBase(db: Db) {
  const st = vs();
  const docs = (await db.collection('village_base').find({}).toArray()) as any[];
  if (docs.length >= CN * CN) {
    const b = Array(CN * CN), o = Array(CN * CN);
    for (const d of docs) { const c = Number(String(d._id).slice(2)); b[c] = rleDecode(new Uint8Array(d.b.buffer)); o[c] = rleDecode(new Uint8Array(d.o.buffer)); }
    st.base = { b, o };
    return;
  }
  const b: Uint8Array[] = [], o: Uint8Array[] = [];
  for (let c = 0; c < CN * CN; c++) { b.push(new Uint8Array(CS * CS * VH)); o.push(new Uint8Array(CS * CS * VH)); }
  const fb: Uint8Array[] = [], fo: Uint8Array[] = [];
  for (let c = 0; c < CN * CN; c++) { fb.push(new Uint8Array(CS * CS * VH)); fo.push(new Uint8Array(CS * CS * VH)); }
  generateWorld((x, y, z, bb, ow) => { if (x < 0 || z < 0 || x >= VW || z >= VW || y < 0 || y >= VH) return; fb[ci(x, z)][li(x, y, z)] = bb; fo[ci(x, z)][li(x, y, z)] = bb ? ow : 0; }, (x, y, z) => (x < 0 || z < 0 || x >= VW || z >= VW || y < 0 || y >= VH ? 0 : fb[ci(x, z)][li(x, y, z)]));
  const put = (x: number, y: number, z: number, bb: number, decor: boolean) => { const c = ci(x, z), i = li(x, y, z); b[c][i] = bb; o[c][i] = decor ? 1 : 0; };
  for (let z = 0; z < VW; z++) for (let x = 0; x < VW; x++) {
    if (areaOf(x, z) >= 0) continue; // 집 터는 멤버 것
    for (let y = 0; y < VH; y++) {
      const c = ci(x, z), i = li(x, y, z), cur = st.blocks[c][i], own = st.owners[c][i];
      if (cur && own === DECOR) put(x, y, z, cur, true);
      else if (y < GROUND && cur && own === 0) put(x, y, z, cur, false);
      else if (y < GROUND && !cur && fb[c][i]) put(x, y, z, fb[c][i], fo[c][i] === DECOR);
    }
  }
  let extra = 0;
  for (const r of (await db.collection('village_restore').find({}).toArray()) as any[]) { if (areaOf(r.x, r.z) < 0) { put(r.x, r.y, r.z, r.b, true); extra++; } }
  const edits = (await db.collection('village_edits').find({ seq: { $gte: 1806 }, fromOwner: '마을' }).sort({ seq: 1 }).toArray()) as any[];
  const seen = new Set<string>();
  for (const e of edits) {
    const k = `${e.x},${e.y},${e.z}`; if (seen.has(k)) continue; seen.add(k);
    if (areaOf(e.x, e.z) >= 0 || !e.from || e.from === FENCE) continue;
    if (st.owners[ci(e.x, e.z)][li(e.x, e.y, e.z)] === DECOR) continue;
    put(e.x, e.y, e.z, e.from, true); extra++;
  }
  await db.collection('village_base').deleteMany({});
  await db.collection('village_base').insertMany(b.map((bb, c) => ({ _id: `c_${c}` as any, b: new Binary(rleEncode(bb)), o: new Binary(rleEncode(o[c])) })));
  st.base = { b, o };
  console.log(`[village] 기본 지형 기준 저장 (부서진 칸 기록 ${extra}개 포함)`);
}

function baseDiff() {
  const st = vs(); const out: { x: number; y: number; z: number; b: number; o: number; cur: number }[] = [];
  if (!st.base) return out;
  for (let c = 0; c < CN * CN; c++) {
    const bb = st.base.b[c], oo = st.base.o[c];
    for (let i = 0; i < bb.length; i++) {
      if (!bb[i] || st.blocks[c][i] === bb[i]) continue;
      out.push({ x: c, y: i, z: 0, b: bb[i], o: oo[i] ? DECOR : 0, cur: st.blocks[c][i] });
    }
  }
  return out;
}

export async function baseStatus(db: Db) {
  const pending = await db.collection('village_restore').countDocuments();
  return { damaged: baseDiff().length, pending };
}

export async function restoreBase(db: Db) {
  const st = vs();
  const run = async () => {
    const now = Date.now(); const applied: VOp[] = [];
    if (!st.base) return { count: 0 };
    for (let z = 0; z < VW; z++) for (let x = 0; x < VW; x++) {
      if (areaOf(x, z) >= 0) continue;
      const c = ci(x, z);
      for (let y = 0; y < VH; y++) {
        const i = li(x, y, z), want = st.base.b[c][i];
        if (!want) continue;
        const cur = st.blocks[c][i];
        if (cur === want) { if (st.base.o[c][i] && st.owners[c][i] !== DECOR) st.owners[c][i] = DECOR; continue; }
        setBlock(x, y, z, want, st.base.o[c][i] ? DECOR : 0);
        st.seq++;
        applied.push({ seq: st.seq, x, y, z, b: want, from: cur, member: '관리자', at: now });
      }
    }
    if (applied.length > 3000) { st.ring = []; st.seq++; } // 너무 많으면 모두 다시 받기
    else { st.ring.push(...applied); if (st.ring.length > RING_MAX) st.ring.splice(0, st.ring.length - RING_MAX); }
    await db.collection('village_restore').deleteMany({});
    await db.collection('village_edits').insertOne({ seq: st.seq, member: '관리자', x: 64, y: GROUND, z: 76, from: 0, to: -1, house: '기본 지형 복구', count: applied.length, at: now, area: 'common', other: false });
    await saveNow(db);
    return { count: applied.length };
  };
  const p = st.lock.then(run, run);
  st.lock = p.catch(() => {});
  return p;
}
