/**
 * 🧱 블록 마을 v3 배치 (12-08) — 128×128, 집 터 20×20 × 13 (멤버 12 + #11 운영자 집), 도로망·가로등·나무·크리스마스 트리
 *  - 한 칸 32 의 4×4 격자: 바깥 둘레 12칸 = 멤버 집 터, 가운데 64×64 = 광장 + 운영자 집 + 공원
 *  - 집 터 로컬 좌표 (u: 정면에서 본 가로 0~19, v: 정면 울타리 0 → 안쪽 19). 입구 = u 9·10, v 0
 *  - 장식 블록 주인 = DECOR(14) → 관리자만 부술 수 있음
 */
export const VW = 128, VH = 32, CS = 16, CN = VW / CS, GROUND = 4, FENCE = 20;
export const PLOT_SIZE = 20;
export const DECOR = 14;

export type Dir = 'S' | 'N' | 'E' | 'W'; // 정면(입구)이 바라보는 쪽: S=+z, N=-z, E=+x, W=-x
const C = (c: number) => c * 32 + 6;
/** 집 터 13개 [x0, z0, 정면] — 번호 = 순서 + 1, #11(인덱스 10) = 운영자 집 (가운데 북쪽) */
export const PLOTS: [number, number, Dir][] = [
  [C(0), C(0), 'S'], [C(1), C(0), 'S'], [C(2), C(0), 'S'], [C(3), C(0), 'S'],
  [C(3), C(1), 'W'], [C(3), C(2), 'W'],
  [C(3), C(3), 'N'], [C(2), C(3), 'N'], [C(1), C(3), 'N'], [C(0), C(3), 'N'],
  [54, 36, 'S'], // #11 운영자 집
  [C(0), C(2), 'E'], [C(0), C(1), 'E'],
];
export const ADMIN_PLOT = 10;
export const PLAZA = { x0: 44, z0: 62, x1: 83, z1: 89 };
export const TREE_XZ = { x: 63, z: 76 };

/** 집 터 n 의 로컬 (u, v) → 월드 (x, z) */
export function plotXZ(n: number, u: number, v: number): [number, number] {
  const [x0, z0, d] = PLOTS[n];
  const x1 = x0 + PLOT_SIZE - 1, z1 = z0 + PLOT_SIZE - 1;
  if (d === 'S') return [x0 + u, z1 - v];
  if (d === 'N') return [x1 - u, z0 + v];
  if (d === 'E') return [x1 - v, z0 + u];
  return [x0 + v, z1 - u];
}
const YAW_IN: Record<Dir, number> = { S: 180, N: 0, E: -90, W: 90 }; // 집 터 안쪽을 보는 방향
export function plotSpawn(n: number) {
  const [x, z] = plotXZ(n, 9.5, -3);
  return { x, z, yaw: YAW_IN[PLOTS[n][2]] };
}
export function plotSign(n: number) {
  const [x, z] = plotXZ(n, 7, -1);
  return { x, z, yaw: (YAW_IN[PLOTS[n][2]] + 180 + 540) % 360 - 180 };
}

// ---------------------------------------------------------------------------
// 월드 생성
// ---------------------------------------------------------------------------
type SetFn = (x: number, y: number, z: number, b: number, owner: number) => void;
type GetFn = (x: number, y: number, z: number) => number;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

export function generateWorld(set: SetFn, get: GetFn) {
  // 땅
  for (let z = 0; z < VW; z++) for (let x = 0; x < VW; x++) { set(x, 0, z, 3, 0); set(x, 1, z, 2, 0); set(x, 2, z, 2, 0); set(x, 3, z, 1, 0); }
  const used = new Uint8Array(VW * VW); // 1=도로·광장·길, 2=집 터, 3=장식
  const U = (x: number, z: number) => (x < 0 || z < 0 || x >= VW || z >= VW ? 9 : used[x + z * VW]);
  const mark = (x: number, z: number, v: number) => { if (x >= 0 && z >= 0 && x < VW && z < VW) used[x + z * VW] = v; };
  const road = (x: number, z: number, b = 3) => { if (U(x, z) === 2) return; set(x, 3, z, b, DECOR); mark(x, z, 1); };

  // 집 터 영역 표시
  PLOTS.forEach((_, n) => { for (let u = 0; u < PLOT_SIZE; u++) for (let v = 0; v < PLOT_SIZE; v++) { const [x, z] = plotXZ(n, u, v); mark(x, z, 2); } });

  // 도로: 바둑판 (x·z 30~33, 94~97 전체) + 위·아래 띠의 x 62~65, 좌·우 띠의 z 62~65
  for (const a of [30, 94]) for (let k = 0; k < 4; k++) for (let t = 0; t < VW; t++) { road(a + k, t); road(t, a + k); }
  for (let k = 0; k < 4; k++) {
    for (let t = 0; t < 30; t++) { road(62 + k, t); road(t, 62 + k); }
    for (let t = 98; t < VW; t++) { road(62 + k, t); road(t, 62 + k); }
  }
  // 광장 (조약돌) + 광장으로 가는 길
  for (let z = PLAZA.z0; z <= PLAZA.z1; z++) for (let x = PLAZA.x0; x <= PLAZA.x1; x++) road(x, z, 4);
  for (let z = 74; z <= 77; z++) { for (let x = 34; x < PLAZA.x0; x++) road(x, z); for (let x = PLAZA.x1 + 1; x <= 93; x++) road(x, z); }
  for (let x = 62; x <= 65; x++) for (let z = PLAZA.z1 + 1; z <= 93; z++) road(x, z);
  // 집 터 입구 → 도로 길 (조약돌)
  PLOTS.forEach((_, n) => {
    for (let v = -1; v > -12; v--) {
      const [ax, az] = plotXZ(n, 9, v), [bx, bz] = plotXZ(n, 10, v);
      if (U(ax, az) === 1 && U(bx, bz) === 1 && v < -1) break;
      road(ax, az, 4); road(bx, bz, 4);
    }
  });

  // 울타리 (입구 2칸 비움)
  PLOTS.forEach((_, n) => {
    for (let t = 0; t < PLOT_SIZE; t++) {
      for (const [u, v] of [[t, 0], [t, PLOT_SIZE - 1], [0, t], [PLOT_SIZE - 1, t]]) {
        if (v === 0 && (u === 9 || u === 10)) continue;
        const [x, z] = plotXZ(n, u, v);
        set(x, GROUND, z, FENCE, 0);
      }
    }
  });

  const R = rng(1208);
  const free = (x: number, z: number, r: number) => {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) if (U(x + dx, z + dz) !== 0) return false;
    return true;
  };
  const deco = (x: number, y: number, z: number, b: number) => { if (x < 0 || z < 0 || x >= VW || z >= VW || y >= VH) return; if (get(x, y, z) === 0) set(x, y, z, b, DECOR); };

  // 가로등: 도로 가장자리 바로 바깥 잔디, 8칸마다
  const lamp = (x: number, z: number) => {
    if (U(x, z) !== 0) return;
    deco(x, 4, z, 27); deco(x, 5, z, 27); deco(x, 6, z, 23);
    mark(x, z, 3);
  };
  for (const a of [30, 94]) for (let t = 4; t < VW; t += 12) { lamp(a - 1, t); lamp(a + 4, t + 6); lamp(t, a - 1); lamp(t + 6, a + 4); }
  for (let t = 4; t < 30; t += 8) { lamp(61, t); lamp(66, t + 4); lamp(t, 61); lamp(t + 4, 66); }
  for (let t = 100; t < VW; t += 8) { lamp(61, t); lamp(66, t + 4); lamp(t, 61); lamp(t + 4, 66); }
  // 광장 둘레 가로등 + 꽃밭 + 벤치
  for (const [x, z] of [[PLAZA.x0, PLAZA.z0], [PLAZA.x1, PLAZA.z0], [PLAZA.x0, PLAZA.z1], [PLAZA.x1, PLAZA.z1], [PLAZA.x0 + 10, PLAZA.z0], [PLAZA.x1 - 10, PLAZA.z0], [PLAZA.x0 + 10, PLAZA.z1], [PLAZA.x1 - 10, PLAZA.z1]]) {
    deco(x, 4, z, 27); deco(x, 5, z, 27); deco(x, 6, z, 23);
  }
  for (const [cx, cz] of [[PLAZA.x0 + 2, PLAZA.z0 + 2], [PLAZA.x1 - 3, PLAZA.z0 + 2], [PLAZA.x0 + 2, PLAZA.z1 - 3], [PLAZA.x1 - 3, PLAZA.z1 - 3]]) {
    for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) set(cx + dx, 3, cz + dz, 33, DECOR);
  }
  for (const z of [PLAZA.z0 + 6, PLAZA.z1 - 6]) for (const x0 of [PLAZA.x0 + 5, PLAZA.x1 - 8]) for (let dx = 0; dx < 4; dx++) deco(x0 + dx, 4, z, 27);

  // 🎄 크리스마스 트리 (광장 가운데)
  {
    const { x: tx, z: tz } = TREE_XZ;
    for (let dz = -6; dz <= 6; dz++) for (let dx = -6; dx <= 6; dx++) if (Math.max(Math.abs(dx), Math.abs(dz)) === 6) deco(tx + dx, 4, tz + dz, 22); // 석영 테두리
    for (let y = 4; y <= 6; y++) deco(tx, y, tz, 6);
    const tr = rng(1225);
    for (let y = 6; y <= 16; y++) {
      const r = Math.max(0, Math.round(((16 - y) / 10) * 4.6 + (y % 2 === 0 ? 0.6 : 0)));
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dz * dz > r * r + 1) continue;
        if (dx === 0 && dz === 0 && y <= 7) { deco(tx, y, tz, 6); continue; }
        const edge = dx * dx + dz * dz >= (r - 1) * (r - 1);
        const p = tr();
        deco(tx + dx, y, tz + dz, edge && p < 0.1 ? 12 : edge && p < 0.17 ? 14 : edge && p < 0.22 ? 23 : edge && p < 0.25 ? 16 : 10);
      }
    }
    deco(tx, 17, tz, 19); deco(tx, 18, tz, 19); deco(tx - 1, 17, tz, 19); deco(tx + 1, 17, tz, 19); deco(tx, 17, tz - 1, 19); deco(tx, 17, tz + 1, 19);
    // 선물 상자
    for (const [dx, dz, b] of [[-3, 2, 12], [2, -3, 16], [3, 3, 14], [-2, -4, 17]]) deco(tx + dx, 4, tz + dz, b);
  }
  // 광장 쪽 표시
  for (let z = PLAZA.z0; z <= PLAZA.z1; z++) for (let x = PLAZA.x0; x <= PLAZA.x1; x++) mark(x, z, 1);

  for (const L of LANDMARKS) for (let z = L.z0 - 1; z <= L.z1 + 3; z++) for (let x = L.x0 - 1; x <= L.x1 + 1; x++) mark(x, z, 3);
  buildLandmarks(set);

  // 🌳 나무: 빈 잔디에 띄엄띄엄 (참나무 / 벚나무 / 전나무)
  const tree = (x: number, z: number, kind: number) => {
    const h = 3 + Math.floor(R() * 2);
    if (kind === 2) {
      for (let y = 4; y < 4 + h + 1; y++) deco(x, y, z, 6);
      for (let k = 0; k < 4; k++) { const r = k < 2 ? 2 - (k % 2) : 1 - (k % 2); for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) deco(x + dx, 5 + h - 3 + k + 2, z + dz, 10); }
      deco(x, 4 + h + 4, z, 10);
      mark(x, z, 3); return;
    }
    const leaf = kind === 1 ? 25 : 10;
    for (let y = 4; y < 4 + h; y++) deco(x, y, z, 6);
    const top = 4 + h;
    for (let y = top - 1; y <= top + 1; y++) {
      const r = y === top + 1 ? 1 : 2;
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) === 2 && Math.abs(dz) === 2 && R() < 0.7) continue;
        deco(x + dx, y, z + dz, leaf);
      }
    }
    mark(x, z, 3);
  };
  for (let z = 2; z < VW - 2; z += 5) for (let x = 2; x < VW - 2; x += 5) {
    const jx = x + Math.floor(R() * 3), jz = z + Math.floor(R() * 3);
    if (R() < 0.4) continue;
    if (!free(jx, jz, 2)) continue;
    const k = R();
    tree(jx, jz, k < 0.45 ? 0 : k < 0.8 ? 1 : 2);
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) if (U(jx + dx, jz + dz) === 0) mark(jx + dx, jz + dz, 3);
  }
  // 집 터 사이 공터 꽃밭 몇 군데
  for (let i = 0; i < 28; i++) {
    const x = 2 + Math.floor(R() * (VW - 4)), z = 2 + Math.floor(R() * (VW - 4));
    if (U(x, z) === 0) { set(x, 3, z, 33, DECOR); mark(x, z, 3); }
  }
}

// ---------------------------------------------------------------------------
// 🏠 완성 집 (상점) — 로컬 (u 가로, v 정면→안쪽, y 0 = 지면 위 첫 칸, -1 = 바닥 교체)
// ---------------------------------------------------------------------------
type Cells = Map<string, number>;
class HB {
  c: Cells = new Map();
  set(u: number, v: number, y: number, b: number) { this.c.set(`${u},${v},${y}`, b); }
  box(u0: number, u1: number, v0: number, v1: number, y0: number, y1: number, b: number) {
    for (let y = y0; y <= y1; y++) for (let v = v0; v <= v1; v++) for (let u = u0; u <= u1; u++) this.set(u, v, y, b);
  }
  walls(u0: number, u1: number, v0: number, v1: number, y0: number, y1: number, b: number, corner?: number) {
    for (let y = y0; y <= y1; y++) {
      for (let u = u0; u <= u1; u++) { this.set(u, v0, y, b); this.set(u, v1, y, b); }
      for (let v = v0; v <= v1; v++) { this.set(u0, v, y, b); this.set(u1, v, y, b); }
      if (corner) for (const [u, v] of [[u0, v0], [u1, v0], [u0, v1], [u1, v1]]) this.set(u, v, y, corner);
    }
  }
  /** 박공 지붕 (용마루가 앞뒤 방향) */
  gable(u0: number, u1: number, v0: number, v1: number, yb: number, roof: number, end: number) {
    for (let k = 0; ; k++) {
      const l = u0 - 1 + k, r = u1 + 1 - k;
      if (l > r) break;
      for (let v = v0 - 1; v <= v1 + 1; v++) {
        this.set(l, v, yb + k, roof); this.set(r, v, yb + k, roof);
        if (l + 1 <= r - 1) { this.set(l + 1, v, yb + k, roof); this.set(r - 1, v, yb + k, roof); }
      }
      for (const v of [v0, v1]) for (let u = l + 2; u <= r - 2; u++) this.set(u, v, yb + k, end);
    }
  }
  tree(u: number, v: number, leaf: number, h = 3) {
    for (let y = 0; y < h; y++) this.set(u, v, y, 6);
    for (let y = h - 1; y <= h; y++) for (let dv = -1; dv <= 1; dv++) for (let du = -1; du <= 1; du++) if (!(du === 0 && dv === 0 && y === h - 1)) this.set(u + du, v + dv, y, leaf);
    this.set(u, v, h + 1, leaf);
  }
}

function cabin(): HB {
  const h = new HB(); // 9 × 9 (앞마당 2 포함)
  const V = 2;
  h.box(1, 7, V + 1, V + 5, -1, -1, 7);
  h.walls(0, 8, V, V + 6, 0, 3, 7, 6);
  for (const y of [1, 2]) { h.set(2, V, y, 9); h.set(6, V, y, 9); h.set(0, V + 3, y, 9); h.set(8, V + 3, y, 9); h.set(4, V + 6, y, 9); }
  h.set(4, V, 0, 0); h.set(4, V, 1, 0);
  h.gable(0, 8, V, V + 6, 4, 27, 7);
  for (let y = 4; y <= 8; y++) h.set(7, V + 5, y, 8);
  h.set(6, V + 4, 0, 12); h.set(7, V + 4, 0, 12); h.set(6, V + 5, 0, 11); h.set(7, V + 5, 0, 11);
  h.set(1, V + 5, 0, 24); h.set(1, V + 5, 1, 24); h.set(1, V + 1, 0, 23);
  h.set(4, 0, -1, 4); h.set(4, 1, -1, 4);
  h.set(2, 1, 0, 23); h.set(6, 1, 0, 23);
  for (const u of [1, 2, 6, 7]) h.set(u, 0, -1, 33);
  return h;
}
function brick(): HB {
  const h = new HB(); // 11 × 12
  const V = 2, V1 = V + 8;
  h.box(1, 9, V + 1, V1 - 1, -1, -1, 7);
  h.walls(0, 10, V, V1, 0, 3, 8, 22);
  h.box(0, 10, V, V1, 4, 4, 27);
  h.box(1, 9, V + 1, V1 - 1, 4, 4, 7);
  h.walls(0, 10, V, V1, 5, 8, 8, 22);
  const win = (u: number, v: number, ys: number[]) => ys.forEach((y) => h.set(u, v, y, 9));
  for (const u of [2, 8]) win(u, V, [1, 2]);
  for (const u of [2, 5, 8]) win(u, V, [6, 7]);
  for (const v of [V + 3, V + 5]) { win(0, v, [1, 2, 6, 7]); win(10, v, [1, 2, 6, 7]); }
  win(5, V1, [1, 2, 6, 7]);
  h.set(5, V, 0, 0); h.set(5, V, 1, 0);
  // 계단 (안쪽 오른편) + 2층 구멍
  [[9, V + 2, 0], [9, V + 3, 1], [9, V + 4, 2], [9, V + 5, 3]].forEach(([u, v, y]) => h.set(u, v, y, 7));
  for (const v of [V + 4, V + 5, V + 6]) h.set(9, v, 4, 0);
  h.gable(0, 10, V, V1, 9, 28, 8);
  for (let y = 9; y <= 14; y++) h.set(2, V1 - 2, y, 8);
  h.set(1, V1 - 1, 0, 24); h.set(2, V1 - 1, 0, 24); h.set(1, V1 - 1, 1, 24); h.set(2, V1 - 1, 1, 24);
  h.set(1, V + 1, 0, 23); h.set(1, V + 2, 5, 23);
  h.set(2, V1 - 1, 5, 12); h.set(3, V1 - 1, 5, 12); h.set(2, V1 - 2, 5, 11); h.set(3, V1 - 2, 5, 11);
  h.set(4, 1, 0, 23); h.set(6, 1, 0, 23);
  h.set(5, 0, -1, 4); h.set(5, 1, -1, 4);
  for (const u of [1, 2, 3, 7, 8, 9]) h.set(u, 1, -1, 33);
  return h;
}
function cherry(): HB {
  const h = new HB(); // 14 × 15 정원 + 집
  const V = 7, V1 = V + 6;
  // 정원
  for (let v = 0; v < V; v++) { h.set(6, v, -1, 4); h.set(7, v, -1, 4); }
  for (const [u0, u1] of [[1, 4], [9, 12]]) for (let u = u0; u <= u1; u++) for (const v of [2, 3]) h.set(u, v, -1, 33);
  for (const [u, v] of [[5, 1], [8, 1], [5, 5], [8, 5]]) h.set(u, v, 0, 23);
  for (let u = 0; u <= 2; u++) for (let v = 8; v <= 10; v++) h.set(u, v, -1, 29);
  h.tree(1, 1, 25, 3); h.tree(12, 1, 25, 3); h.tree(12, 12, 25, 4);
  // 집
  h.box(4, 9, V + 1, V1 - 1, -1, -1, 27);
  h.walls(3, 10, V, V1, 0, 3, 7, 32);
  for (const y of [1, 2]) { h.set(4, V, y, 9); h.set(9, V, y, 9); h.set(3, V + 3, y, 9); h.set(10, V + 3, y, 9); h.set(6, V1, y, 9); h.set(7, V1, y, 9); }
  for (const y of [0, 1]) { h.set(6, V, y, 0); h.set(7, V, y, 0); }
  h.gable(3, 10, V, V1, 4, 28, 27);
  for (let y = 4; y <= 9; y++) h.set(9, V1 - 2, y, 8);
  h.set(4, V1 - 1, 0, 24); h.set(5, V1 - 1, 0, 24); h.set(4, V1 - 1, 1, 24); h.set(5, V1 - 1, 1, 24);
  h.set(8, V1 - 1, 0, 12); h.set(9, V1 - 1, 0, 12); h.set(8, V1 - 2, 0, 11); h.set(9, V1 - 2, 0, 11);
  h.set(9, V + 1, 0, 23);
  return h;
}
function mansion(): HB {
  const h = new HB(); // 16 × 15
  const V = 2, V1 = V + 12;
  h.box(1, 14, V + 1, V1 - 1, -1, -1, 22);
  for (let v = V + 1; v < V1; v++) { h.set(7, v, -1, 31); h.set(8, v, -1, 31); }
  h.walls(0, 15, V, V1, 0, 5, 22, 32);
  for (const u of [2, 3, 12, 13]) for (const y of [1, 2, 3]) h.set(u, V, y, 29);
  for (const v of [V + 3, V + 4, V + 8, V + 9]) for (const y of [1, 2, 3]) { h.set(0, v, y, 29); h.set(15, v, y, 29); }
  for (const u of [3, 4, 11, 12]) for (const y of [1, 2, 3]) h.set(u, V1, y, 29);
  for (const y of [0, 1, 2]) { h.set(7, V, y, 0); h.set(8, V, y, 0); }
  // 현관 기둥 + 처마
  for (const u of [1, 4, 11, 14]) for (let y = 0; y <= 4; y++) h.set(u, 0, y, 32);
  h.box(0, 15, 0, V - 1, 5, 5, 22);
  for (let u = 0; u <= 15; u++) h.set(u, 0, 5, 19);
  // 지붕
  h.box(0, 15, 0, V1, 6, 6, 22);
  for (let u = 0; u <= 15; u++) { h.set(u, 0, 6, 19); h.set(u, V1, 6, 19); }
  for (let v = 0; v <= V1; v++) { h.set(0, v, 6, 19); h.set(15, v, 6, 19); }
  h.box(3, 12, V + 2, V1 - 2, 7, 7, 22);
  h.box(5, 10, V + 4, V1 - 4, 8, 8, 22);
  h.set(7, V + 6, 9, 21); h.set(8, V + 6, 9, 21); h.set(7, V + 7, 9, 21); h.set(8, V + 7, 9, 21);
  for (const [u, v] of [[3, V + 2], [12, V + 2], [3, V1 - 2], [12, V1 - 2]]) h.set(u, v, 8, 23);
  // 실내
  for (let u = 1; u <= 4; u++) for (const y of [0, 1, 2]) h.set(u, V1 - 1, y, 24);
  for (const [u, v] of [[1, V + 1], [14, V + 1], [1, V1 - 3], [14, V1 - 1]]) h.set(u, v, 0, 23);
  h.set(12, V1 - 1, 0, 12); h.set(13, V1 - 1, 0, 12); h.set(12, V1 - 2, 0, 11); h.set(13, V1 - 2, 0, 11);
  // 앞뜰
  for (const u of [0, 2, 3, 12, 13, 15]) h.set(u, 1, -1, 33);
  h.set(7, 0, -1, 22); h.set(8, 0, -1, 22); h.set(7, 1, -1, 22); h.set(8, 1, -1, 22);
  return h;
}

export const HOUSES: Record<string, { name: string; sol: number; w: number; d: number; desc: string; build: () => HB }> = {
  cabin: { name: '아늑한 통나무집', sol: 0.02, w: 9, d: 9, desc: '판자·통나무 오두막 · 굴뚝 · 침대·책장', build: cabin },
  brick: { name: '벽돌 2층집', sol: 0.03, w: 11, d: 11, desc: '2층 · 계단 · 기와 지붕 · 창문 가득', build: brick },
  cherry: { name: '벚꽃 정원집', sol: 0.04, w: 14, d: 14, desc: '벚나무 3그루 · 연못 · 꽃밭 · 랜턴 길', build: cherry },
  mansion: { name: '대리석 저택', sol: 0.05, w: 16, d: 15, desc: '대리석 기둥 현관 · 금 장식 · 다이아 지붕 장식', build: mansion },
};

/** 집 터 n 에 집을 놓을 칸 목록 (월드 좌표). 정면 입구(u 9·10)에 문이 오게 가운데 정렬, 정면 울타리에서 1칸 띄움 */
export function houseCells(n: number, key: string): { x: number; y: number; z: number; b: number }[] {
  const H = HOUSES[key];
  if (!H) return [];
  const hb = H.build();
  const u0 = 1 + Math.floor((PLOT_SIZE - 2 - H.w) / 2), v0 = 2;
  const out: { x: number; y: number; z: number; b: number }[] = [];
  for (const [k, b] of hb.c) {
    const [u, v, y] = k.split(',').map(Number);
    const pu = u0 + u, pv = v0 + v;
    if (pu < 1 || pu > PLOT_SIZE - 2 || pv < 1 || pv > PLOT_SIZE - 2) continue;
    const [x, z] = plotXZ(n, pu, pv);
    out.push({ x, y: GROUND + y, z, b });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 🏫🏪🎱 공용 건물 (12-08) — 가운데 공원, 광장(남쪽 +z)을 바라봄. 주인 = DECOR (부서지면 1시간 뒤 복구)
// ---------------------------------------------------------------------------
/** 학교 칠판 (검정 블록 8×2, 앞면 +z) — 눌러서 낙서 */
export const BOARD = { x0: 40, x1: 47, y0: 5, y1: 6, z: 38 };
/** 화면에 보이는 집 터 번호: 운영자 터(index 10)는 #13 마을 회관, 뒤 두 집은 하나씩 당김 */
export const plotNo = (i: number) => (i === 10 ? 13 : i > 10 ? i : i + 1);

export const LANDMARKS = [
  { key: 'school', name: '학교', icon: '🏫', x0: 35, x1: 52, z0: 37, z1: 58, spawn: { x: 43.5, z: 62, yaw: 180 }, sign: { x: 39, z: 60, yaw: 0 } },
  { key: 'store', name: '편의점', icon: '🏪', x0: 75, x1: 83, z0: 48, z1: 58, spawn: { x: 79.5, z: 62, yaw: 180 }, sign: { x: 76, z: 60, yaw: 0 } },
  { key: 'billiard', name: '당구장', icon: '🎱', x0: 85, x1: 93, z0: 44, z1: 58, spawn: { x: 89.5, z: 62, yaw: 180 }, sign: { x: 86, z: 60, yaw: 0 } },
];

/** 건물 칸 목록 (월드 좌표, b=0 은 비움) */
export function landmarkCells(): { x: number; y: number; z: number; b: number }[] {
  const out = new Map<string, { x: number; y: number; z: number; b: number }>();
  const mk = (x0: number, zf: number) => (u: number, v: number, y: number, b: number) => { const x = x0 + u, z = zf - v, yy = GROUND + y; out.set(`${x},${yy},${z}`, { x, y: yy, z, b }); };
  const box = (P: ReturnType<typeof mk>, u0: number, u1: number, v0: number, v1: number, y0: number, y1: number, b: number) => { for (let y = y0; y <= y1; y++) for (let v = v0; v <= v1; v++) for (let u = u0; u <= u1; u++) P(u, v, y, b); };
  const ring = (P: ReturnType<typeof mk>, u0: number, u1: number, v0: number, v1: number, y: number, b: number) => { for (let u = u0; u <= u1; u++) { P(u, v0, y, b); P(u, v1, y, b); } for (let v = v0; v <= v1; v++) { P(u0, v, y, b); P(u1, v, y, b); } };

  // 🏫 학교 — 18 × 22, 2층 벽돌 + 시계탑 + 운동장 국기
  {
    const P = mk(35, 58), U = 17, D = 21;
    box(P, 0, U, -3, -1, -1, -1, 4);                       // 앞마당 조약돌
    box(P, 1, U - 1, 1, D - 1, -1, -1, 7);                  // 1층 바닥
    box(P, 0, U, 0, D, 0, 9, 0);                            // 비우기
    for (let y = 0; y <= 8; y++) ring(P, 0, U, 0, D, y, y === 0 ? 3 : y === 4 ? 22 : 8);
    box(P, 1, U - 1, 1, D - 1, 4, 4, 7);                    // 2층 바닥
    box(P, 0, U, 0, D, 9, 9, 3); ring(P, 0, U, 0, D, 9, 22); // 지붕
    for (const y of [1, 2, 6, 7]) {
      for (let u = 2; u <= U - 2; u += 3) { if (u >= 7 && u <= 10) continue; P(u, 0, y, 9); P(u, D, y, 9); }
      for (let v = 3; v <= D - 2; v += 3) { P(0, v, y, 9); P(U, v, y, 9); }
    }
    for (const u of [8, 9]) for (let y = 0; y <= 2; y++) P(u, 0, y, 0);   // 정문
    for (const u of [7, 10]) for (let y = 0; y <= 2; y++) P(u, -2, y, 32); // 현관 기둥
    box(P, 7, 10, -2, -1, 3, 3, 22);
    // 계단 + 2층 구멍
    [[U - 1, 2, 0], [U - 1, 3, 1], [U - 1, 4, 2], [U - 1, 5, 3]].forEach(([u, v, y]) => P(u, v, y, 7));
    for (const v of [4, 5, 6]) P(U - 1, v, 4, 0);
    // 교실: 책상 줄 + 칠판, 2층 도서실
    for (let v = 7; v <= 16; v += 3) for (let u = 3; u <= 13; u += 2) P(u, v, 0, 7);
    box(P, 5, 12, D - 1, D - 1, 1, 2, 18);
    for (let u = 2; u <= U - 3; u++) { P(u, D - 1, 5, 24); P(u, D - 1, 6, 24); }
    for (let v = 8; v <= 16; v += 4) { P(5, v, 5, 24); P(12, v, 5, 24); }
    for (const [u, v, y] of [[3, 3, 3], [14, 3, 3], [3, 18, 3], [14, 18, 3], [4, 10, 8], [13, 10, 8]]) P(u, v, y, 23);
    // 시계탑
    for (let y = 10; y <= 15; y++) ring(P, 7, 10, 0, 3, y, 8);
    box(P, 8, 9, 0, 0, 12, 13, 19); P(8, 0, 13, 18); P(9, 0, 12, 18);
    box(P, 7, 10, 0, 3, 16, 16, 28); box(P, 8, 9, 1, 2, 17, 17, 28); P(8, 1, 18, 19);
    // 국기
    for (let y = 0; y <= 7; y++) P(2, -3, y, 6);
    box(P, 3, 4, -3, -3, 6, 6, 11); P(3, -3, 7, 12); P(4, -3, 7, 11);
  }
  // 🏪 편의점 — 9 × 11, 통유리 앞면 + 초록·주황 띠
  {
    const P = mk(75, 58), U = 8, D = 10;
    box(P, 0, U, 0, D, -1, -1, 22);
    box(P, 0, U, 0, D, 0, 5, 0);
    for (let y = 0; y <= 3; y++) ring(P, 0, U, 0, D, y, 11);
    for (let u = 1; u <= U - 1; u++) for (let y = 0; y <= 2; y++) P(u, 0, y, 29);
    P(4, 0, 0, 0); P(4, 0, 1, 0);
    for (let u = 0; u <= U; u++) { P(u, 0, 3, 15); P(u, 0, 4, 13); }
    box(P, 0, U, 0, D, 4, 4, 11); for (let u = 0; u <= U; u++) P(u, 0, 4, 13);
    for (let v = 4; v <= 8; v++) for (const u of [2, 6]) { P(u, v, 0, 24); P(u, v, 1, 24); }
    box(P, 1, 3, 2, 2, 0, 0, 22); P(2, 2, 1, 18);
    for (const [u, v] of [[1, 1], [7, 1], [1, 9], [7, 9], [4, 6]]) P(u, v, 3, 23);
    P(-1, -1, 0, 23); P(U + 1, -1, 0, 23); P(U, -1, 0, 16); P(U, -1, 1, 16);
  }
  // 🎱 당구장 — 9 × 15, 짙은 나무 + 보라 간판, 당구대 2개
  {
    const P = mk(85, 58), U = 8, D = 14;
    box(P, 0, U, 0, D, -1, -1, 27);
    box(P, 0, U, 0, D, 0, 6, 0);
    for (let y = 0; y <= 4; y++) { ring(P, 0, U, 0, D, y, 27); for (const [u, v] of [[0, 0], [U, 0], [0, D], [U, D]]) P(u, v, y, 6); }
    box(P, 0, U, 0, D, 5, 5, 18);
    for (let u = 0; u <= U; u++) { P(u, 0, 4, 17); P(u, 0, 5, 17); }
    for (const u of [2, 6]) P(u, 0, 4, 23);
    for (const u of [1, 2, 6, 7]) for (const y of [1, 2]) P(u, 0, y, 9);
    P(4, 0, 0, 0); P(4, 0, 1, 0);
    for (const v0 of [3, 9]) {
      box(P, 2, 6, v0, v0 + 4, 0, 0, 27);
      ring(P, 2, 6, v0, v0 + 4, 1, 7);
      box(P, 3, 5, v0 + 1, v0 + 3, 1, 1, 15);
      P(4, v0 + 1, 1, 11); P(3, v0 + 3, 1, 12);
      P(4, v0 + 2, 3, 23);
    }
    for (let v = 3; v <= 11; v += 4) { P(U - 1, v, 1, 6); P(U - 1, v, 2, 6); }
    P(-1, -1, 0, 23); P(U + 1, -1, 0, 23);
  }
  return [...out.values()];
}
export function buildLandmarks(set: (x: number, y: number, z: number, b: number, owner: number) => void) {
  for (const c of landmarkCells()) set(c.x, c.y, c.z, c.b, DECOR);
}
