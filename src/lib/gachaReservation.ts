import type { Db } from 'mongodb';

/**
 * 가챠판 "다음 순번 예약" 대기열
 *
 * gacha_reservations._id = 'resv_<machineIndex>'
 *   queue: [{ member, reservedAt, lastSeen }]   예약 순서대로
 *   hold:  { member, until } | null             앞 사람이 끝난 뒤 예약자에게 주어지는 우선 시작권
 *
 * - 누군가 플레이 중(락 활성)일 때만 예약할 수 있다.
 * - 락이 풀리면 대기열 맨 앞 사람에게 HOLD_MS 동안 시작권(hold)을 준다.
 *   그 사이 다른 사람은 시작할 수 없다. 시간 안에 시작하지 않으면 다음 사람에게 넘어간다.
 * - 예약자는 /api/gacha/state 폴링·heartbeat 때마다 lastSeen 이 갱신된다.
 *   STALE_MS 동안 접속 흔적이 없으면 대기열에서 자동 제외한다(창을 닫고 떠난 경우).
 * - 다른 가챠판을 플레이 중인 예약자는 건너뛴다(대기열 자리는 유지).
 */
export const RESERVATION_HOLD_MS = 30 * 1000;
const STALE_MS = 45 * 1000;
const COL = 'gacha_reservations';

export interface ReservationEntry {
  member: string;
  reservedAt: number;
  lastSeen: number;
}
export interface ReservationHold {
  member: string;
  until: number;
}
export interface ReservationView {
  queue: string[];
  hold: ReservationHold | null;
}

interface MachineLike {
  machineIndex: number;
  items?: unknown[];
  lock?: { active?: boolean; member?: string | null; expiresAt?: number | null } | null;
}

const docIdOf = (idx: number) => `resv_${idx}`;

function isLockLive(m: MachineLike | undefined, now: number): boolean {
  return Boolean(m?.lock?.active && m.lock.expiresAt && m.lock.expiresAt > now);
}

/** 순수 계산: 현재 머신 상태 기준으로 대기열/시작권을 다음 상태로 진행 */
function advance(
  queueIn: ReservationEntry[],
  holdIn: ReservationHold | null,
  machine: MachineLike | undefined,
  busyMembers: Set<string>,
  blocked: boolean,
  now: number
): { queue: ReservationEntry[]; hold: ReservationHold | null } {
  let queue = queueIn.filter((e) => e && e.member && now - (Number(e.lastSeen) || 0) <= STALE_MS);
  let hold = holdIn && holdIn.member ? { ...holdIn } : null;
  const live = isLockLive(machine, now);

  if (hold) {
    if (live && machine?.lock?.member === hold.member) {
      // 시작권 사용 완료
      queue = queue.filter((e) => e.member !== hold!.member);
      hold = null;
    } else if (hold.until <= now) {
      hold = null; // 시간 초과 → 다음 사람
    }
  }

  if (!hold && !live && !blocked && queue.length > 0) {
    const nextIdx = queue.findIndex((e) => !busyMembers.has(e.member));
    if (nextIdx >= 0) {
      const next = queue[nextIdx];
      queue = queue.filter((_, i) => i !== nextIdx);
      hold = { member: next.member, until: now + RESERVATION_HOLD_MS };
    }
  }
  return { queue, hold };
}

function sameState(
  a: { queue: ReservationEntry[]; hold: ReservationHold | null },
  b: { queue: ReservationEntry[]; hold: ReservationHold | null }
) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 모든(또는 지정한) 가챠판의 예약 상태를 진행시키고 클라이언트용 뷰를 반환.
 * touchMember 가 주어지면 그 멤버의 lastSeen 을 갱신한다.
 */
export async function resolveReservations(
  db: Db,
  machines: MachineLike[],
  opts: { now?: number; touchMember?: string; suspendedMachines?: number[]; allSuspended?: boolean } = {}
): Promise<Record<number, ReservationView>> {
  const now = opts.now ?? Date.now();
  const col = db.collection(COL);
  const ids = machines.map((m) => docIdOf(m.machineIndex));
  const docs = (await col.find({ _id: { $in: ids as any[] } }).toArray()) as any[];
  const byId = new Map(docs.map((d) => [String(d._id), d]));

  // 다른 기기를 플레이 중인 멤버는 시작권을 받을 수 없으므로 건너뛴다.
  const activeLocks = (await db
    .collection('gacha_machine')
    .find({ 'lock.active': true, 'lock.expiresAt': { $gt: now } }, { projection: { 'lock.member': 1 } })
    .toArray()) as any[];
  const busy = new Set<string>(activeLocks.map((d) => d?.lock?.member).filter(Boolean));
  const suspended = new Set(opts.suspendedMachines || []);

  const out: Record<number, ReservationView> = {};
  const writes: Promise<unknown>[] = [];
  for (const m of machines) {
    const d = byId.get(docIdOf(m.machineIndex));
    if (!d) {
      out[m.machineIndex] = { queue: [], hold: null };
      continue;
    }
    const prev = {
      queue: (Array.isArray(d.queue) ? d.queue : []) as ReservationEntry[],
      hold: (d.hold || null) as ReservationHold | null,
    };
    let queue = prev.queue;
    if (opts.touchMember) {
      queue = queue.map((e) => (e.member === opts.touchMember ? { ...e, lastSeen: now } : e));
    }
    const blocked =
      Boolean(opts.allSuspended) ||
      suspended.has(m.machineIndex) ||
      (Array.isArray(m.items) && m.items.length === 0);
    const next = advance(queue, prev.hold, m, busy, blocked, now);
    if (!sameState(prev, next)) {
      // rev 비교로 동시 갱신 충돌 시 이번 갱신은 버림(다음 폴링에서 다시 진행)
      writes.push(
        col.updateOne(
          { _id: d._id, rev: d.rev ?? 0 },
          { $set: { queue: next.queue, hold: next.hold, updatedAt: now }, $inc: { rev: 1 } }
        )
      );
    }
    out[m.machineIndex] = { queue: next.queue.map((e) => e.member), hold: next.hold };
  }
  if (writes.length) await Promise.all(writes);
  return out;
}

/** 단일 가챠판 예약 상태 (start / reserve 라우트용) */
export async function resolveReservationFor(
  db: Db,
  machine: MachineLike,
  opts: { now?: number; touchMember?: string } = {}
): Promise<ReservationView> {
  const r = await resolveReservations(db, [machine], opts);
  return r[machine.machineIndex] || { queue: [], hold: null };
}

/** 시작 성공 후: 시작권/대기열에서 해당 멤버 제거 */
export async function consumeReservation(db: Db, machineIndex: number, member: string): Promise<void> {
  const col = db.collection(COL);
  await col.updateOne(
    { _id: docIdOf(machineIndex) as any },
    { $pull: { queue: { member } } as any, $inc: { rev: 1 }, $set: { updatedAt: Date.now() } }
  );
  await col.updateOne(
    { _id: docIdOf(machineIndex) as any, 'hold.member': member },
    { $set: { hold: null, updatedAt: Date.now() }, $inc: { rev: 1 } }
  );
}

/** 예약 추가 (한 사람당 한 가챠판만 — 다른 판의 예약은 자동 취소) */
export async function joinReservation(db: Db, machineIndex: number, member: string): Promise<void> {
  const col = db.collection(COL);
  const now = Date.now();
  await col.updateMany(
    { _id: { $ne: docIdOf(machineIndex) as any }, 'queue.member': member },
    { $pull: { queue: { member } } as any, $inc: { rev: 1 }, $set: { updatedAt: now } }
  );
  await col.updateOne(
    { _id: docIdOf(machineIndex) as any },
    { $setOnInsert: { queue: [], hold: null, rev: 0 } },
    { upsert: true }
  );
  await col.updateOne(
    { _id: docIdOf(machineIndex) as any, 'queue.member': { $ne: member }, 'hold.member': { $ne: member } },
    { $push: { queue: { member, reservedAt: now, lastSeen: now } } as any, $inc: { rev: 1 }, $set: { updatedAt: now } }
  );
}

/** 예약 취소 (시작권을 갖고 있었다면 그것도 포기) */
export async function leaveReservation(db: Db, machineIndex: number, member: string): Promise<void> {
  const col = db.collection(COL);
  const now = Date.now();
  await col.updateOne(
    { _id: docIdOf(machineIndex) as any },
    { $pull: { queue: { member } } as any, $inc: { rev: 1 }, $set: { updatedAt: now } }
  );
  await col.updateOne(
    { _id: docIdOf(machineIndex) as any, 'hold.member': member },
    { $set: { hold: null, updatedAt: now }, $inc: { rev: 1 } }
  );
}

/** heartbeat 등에서 예약자의 접속 흔적만 갱신 */
export async function touchReservationMember(db: Db, member: string): Promise<void> {
  if (!member) return;
  await db
    .collection(COL)
    .updateMany({ 'queue.member': member }, { $set: { 'queue.$[e].lastSeen': Date.now() } }, {
      arrayFilters: [{ 'e.member': member }],
    } as any);
}
