import { invalidateGachaStateCache } from '@/lib/gachaStateCache';
import { NextRequest } from 'next/server';
import { Db } from 'mongodb';
import {
  GachaBoxItem,
  GachaMachineState,
  GachaTicketBalance,
} from '@/types/gacha';
import {
  applyMachineRarity,
  createBoxForSlot,
  createSingleMachineItems,
  GACHA_ALL_SLOT_INDICES,
  GACHA_PHYSICS,
  GACHA_SLOT_X,
  GACHA_TOTAL_SLOTS,
  getMachineDocId,
  getMachineLabel,
  getRestingBoxPosition,
  isCapsuleSlot,
  normalizeMachineIndex,
  sanitizeBoxForClient,
} from '@/constants/gacha';
import { MEMBERS } from '@/constants/members';

export const ADMIN_ID = process.env.ADMIN_ID || 'aaa';
export const ADMIN_PW = process.env.ADMIN_PW || 'bbb';

export type GachaLogType =
  | 'start'
  | 'move'
  | 'win'
  | 'lock_expired'
  | 'auto_reset'
  | 'admin_reset'
  | 'admin_refill'
  | 'admin_ticket'
  | 'admin_grant_all'
  | 'admin_ops'
  | 'admin_clear_all'
  | 'exchange'
  | 'exchange_sol'
  | 'attendance'
  | 'capsule'
  | 'slot'
  | 'janken'
  | 'darts'
  | 'bigdoll'
  | 'bigreze'
  | 'pachinko'
  | 'roulette'
  | 'medal'
  | 'daily_roulette'
  | 'ladder'
  | 'prediction'
  | 'mock_trade'
  | 'holdem';

export interface GachaLogInput {
  type: GachaLogType;
  member: string;
  message: string;
  meta?: Record<string, unknown>;
  createdAt?: number;
}

/**
 * 모든 가챠 최근 상황 및 주요 이벤트를 MongoDB `gacha_logs` 컬렉션에 영구 누적 저장
 */
export async function recordGachaLog(db: Db, entry: GachaLogInput): Promise<void> {
  try {
    const now = typeof entry.createdAt === 'number' ? entry.createdAt : Date.now();
    const kstTime = new Date(now + 9 * 3600 * 1000)
      .toISOString()
      .replace('T', ' ')
      .substring(0, 19);
    const id = `glog_${now}_${Math.random().toString(36).substring(2, 7)}`;
    await db.collection('gacha_logs').insertOne({
      _id: id as any,
      id,
      type: entry.type,
      member: entry.member || 'SYSTEM',
      message: entry.message,
      meta: entry.meta || {},
      kstTime,
      createdAt: now,
    });
    invalidateGachaStateCache(); // 상태 API 공용 캐시 → 다음 폴링에 바로 반영
  } catch (err) {
    console.warn('Failed to record gacha_logs entry:', err);
  }
}

export function isAdminAuthorized(request: NextRequest, body?: any): boolean {
  const reqId = body?.adminId || request.headers.get('x-admin-id');
  const reqPw = body?.adminPw || request.headers.get('x-admin-pw');
  return reqId === ADMIN_ID && reqPw === ADMIN_PW;
}

export function getTelegramConfig() {
  const token = process.env.TELEGRAM_BOT_TOKEN || '';
  const chatId = process.env.TELEGRAM_CHAT_ID || '';
  return { token, chatId };
}

/**
 * 식사 등록 또는 관리자 지급 시 멤버에게 가챠권 부여
 */
export async function grantGachaTickets(db: Db, member: string, amount = 1): Promise<number> {
  const now = Date.now();
  if (amount < 0) {
    const current = (await db.collection('gacha_tickets').findOne({ _id: member as any })) as any;
    const curTickets = Math.max(0, Number(current?.tickets) || 0);
    const nextTickets = Math.max(0, curTickets + amount);
    await db.collection('gacha_tickets').updateOne(
      { _id: member as any },
      {
        $set: { member, tickets: nextTickets, updatedAt: now },
        $setOnInsert: { totalEarned: 0, totalPlayed: 0, totalWins: 0 },
      },
      { upsert: true }
    );
    return nextTickets;
  }

  const res = await db.collection('gacha_tickets').findOneAndUpdate(
    { _id: member as any },
    {
      $inc: { tickets: amount, totalEarned: amount },
      $set: { member, updatedAt: now },
      $setOnInsert: { totalPlayed: 0, totalWins: 0 },
    },
    { upsert: true, returnDocument: 'after' }
  );
  return typeof res?.tickets === 'number' ? res.tickets : amount;
}

export function kstDateString(nowMs: number): string {
  const d = new Date(nowMs + 9 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 멤버별·종류별 하루(KST 기준) 한도를 원자적으로 체크+소모한다.
 * (문서 id에 날짜가 들어가므로 별도 리셋 로직 없이 자정이 지나면 자동으로 새 문서로 갱신됨)
 * 한도를 넘기면 방금 더한 amount를 롤백하고 allowed:false를 반환 — 호출 측은 이 경우
 * 실제 플레이(가챠권 차감 등)를 진행하면 안 된다.
 */
export async function tryConsumeDailyQuota(
  db: Db,
  member: string,
  type: string,
  amount: number,
  limit: number,
  now: number
): Promise<{ allowed: boolean; usedBefore: number; usedAfter: number; limit: number }> {
  const dateStr = kstDateString(now);
  const docId = `${member}__${type}__${dateStr}`;
  const res = (await db.collection('gacha_daily_limits').findOneAndUpdate(
    { _id: docId as any },
    {
      $inc: { count: amount },
      $setOnInsert: { member, type, date: dateStr, createdAt: now },
      $set: { updatedAt: now },
    },
    { upsert: true, returnDocument: 'after' }
  )) as any;
  const usedAfter = Number(res?.count) || amount;
  if (usedAfter > limit) {
    await db.collection('gacha_daily_limits').updateOne({ _id: docId as any }, { $inc: { count: -amount } });
    const reverted = usedAfter - amount;
    return { allowed: false, usedBefore: reverted, usedAfter: reverted, limit };
  }
  return { allowed: true, usedBefore: usedAfter - amount, usedAfter, limit };
}

/**
 * tryConsumeDailyQuota로 소모한 양을 되돌린다 — 쿼터는 통과했지만 그 뒤 단계(가챠권 부족 등)에서
 * 실제 플레이가 성립하지 않았을 때, "시도"가 하루 한도를 갉아먹지 않도록 되돌리는 용도.
 */
export async function releaseDailyQuota(db: Db, member: string, type: string, amount: number, now: number): Promise<void> {
  const dateStr = kstDateString(now);
  const docId = `${member}__${type}__${dateStr}`;
  await db.collection('gacha_daily_limits').updateOne({ _id: docId as any }, { $inc: { count: -amount }, $set: { updatedAt: now } });
}

/**
 * 전체 12인 멤버의 가챠권 보유 현황 조회
 */
export async function getAllMemberTicketBalances(db: Db): Promise<Record<string, GachaTicketBalance>> {
  const docs = await db.collection('gacha_tickets').find({}).toArray();
  const map: Record<string, GachaTicketBalance> = {};

  for (const m of MEMBERS) {
    map[m.name] = {
      member: m.name,
      tickets: 0,
      totalEarned: 0,
      totalPlayed: 0,
      totalWins: 0,
      pachinkoBalls: 0,
      updatedAt: 0,
    };
  }

  for (const doc of docs as any[]) {
    const name = doc.member || String(doc._id);
    map[name] = {
      member: name,
      tickets: Math.max(0, Number(doc.tickets) || 0),
      totalEarned: Math.max(0, Number(doc.totalEarned) || 0),
      totalPlayed: Math.max(0, Number(doc.totalPlayed) || 0),
      totalWins: Math.max(0, Number(doc.totalWins) || 0),
      pachinkoBalls: Math.max(0, Number(doc.pachinkoBalls) || 0),
      updatedAt: Number(doc.updatedAt) || 0,
    };
  }

  return map;
}

/**
 * 전 기기 운영 중단(점검중) 상태 조회 및 변경 (gacha_settings._id = 'machine_ops')
 */
export interface GachaMachineOps {
  suspended: boolean;
  suspendedMachines: number[];
  /**
   * 머신 인덱스가 없는 별도 미니게임(777 슬롯머신/짱켄맨/파친코)의 개별 운영 중단 목록.
   * 가챠판(0..14)과 달리 인덱스로 표현할 수 없어 키 문자열로 관리한다.
   */
  suspendedMinigames: GachaMinigameKey[];
  updatedAt: number;
  updatedBy?: string;
}

export type GachaMinigameKey = 'slot' | 'janken' | 'pachinko' | 'roulette' | 'medal' | 'daily_roulette' | 'ladder' | 'predict' | 'trade' | 'holdem' | 'darts' | 'bigdoll' | 'bigreze';
export const GACHA_MINIGAME_KEYS: GachaMinigameKey[] = ['slot', 'janken', 'pachinko', 'roulette', 'medal', 'daily_roulette', 'ladder', 'predict', 'trade', 'holdem', 'darts', 'bigdoll', 'bigreze'];
export const GACHA_MINIGAME_LABELS: Record<GachaMinigameKey, string> = {
  slot: '777 슬롯머신',
  janken: '짱켄맨',
  pachinko: '파친코',
  roulette: '룰렛',
  medal: '메달 푸셔',
  daily_roulette: '데일리 룰렛',
  ladder: '사다리타기',
  predict: '식사배틀 예측',
  trade: '모의투자',
  holdem: '얼티밋 홀덤',
  darts: '다트',
  bigdoll: '란기쿠 인형(도어락)',
  bigreze: '레제 수영복 인형(도어락)',
};

const gOpsCache = globalThis as unknown as {
  __aialMachineOpsCache?: { value: GachaMachineOps; fetchedAt: number };
};

function normalizeSuspendedMachines(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set<number>();
  for (const v of raw) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0 && n < GACHA_TOTAL_SLOTS) set.add(n);
  }
  return Array.from(set).sort((a, b) => a - b);
}

function normalizeSuspendedMinigames(raw: unknown): GachaMinigameKey[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set<GachaMinigameKey>();
  for (const v of raw) {
    const k = String(v) as GachaMinigameKey;
    if (GACHA_MINIGAME_KEYS.includes(k)) set.add(k);
  }
  return Array.from(set);
}

export async function getGachaMachineOps(db: Db): Promise<GachaMachineOps> {
  try {
    const doc = (await db
      .collection('gacha_settings')
      .findOne({ _id: 'machine_ops' as any })) as any;
    const ops: GachaMachineOps = {
      suspended: Boolean(doc?.suspended),
      suspendedMachines: normalizeSuspendedMachines(doc?.suspendedMachines),
      suspendedMinigames: normalizeSuspendedMinigames(doc?.suspendedMinigames),
      updatedAt: typeof doc?.updatedAt === 'number' ? doc.updatedAt : 0,
      updatedBy: typeof doc?.updatedBy === 'string' ? doc.updatedBy : undefined,
    };
    gOpsCache.__aialMachineOpsCache = { value: ops, fetchedAt: Date.now() };
    return ops;
  } catch {
    return { suspended: false, suspendedMachines: [], suspendedMinigames: [], updatedAt: 0 };
  }
}

/**
 * 개별 미니게임(777/짱켄맨/파친코) 운영 중단 / 재개 설정
 */
export async function setMinigameSuspended(
  db: Db,
  key: GachaMinigameKey,
  suspended: boolean,
  updatedBy = 'admin'
): Promise<GachaMachineOps> {
  const now = Date.now();
  const prev = await getGachaMachineOps(db);
  const set = new Set(prev.suspendedMinigames);
  if (suspended) set.add(key);
  else set.delete(key);
  const nextSuspendedMinigames = Array.from(set);

  await db.collection('gacha_settings').updateOne(
    { _id: 'machine_ops' as any },
    {
      $set: {
        suspended: prev.suspended,
        suspendedMachines: prev.suspendedMachines,
        suspendedMinigames: nextSuspendedMinigames,
        updatedAt: now,
        updatedBy,
      },
    },
    { upsert: true }
  );

  const ops: GachaMachineOps = {
    suspended: prev.suspended,
    suspendedMachines: prev.suspendedMachines,
    suspendedMinigames: nextSuspendedMinigames,
    updatedAt: now,
    updatedBy,
  };
  gOpsCache.__aialMachineOpsCache = { value: ops, fetchedAt: now };

  // 파친코 운영 중단 전환 시 진행 중이던 공유 턴 락도 즉시 강제 해제
  if (suspended && key === 'pachinko') {
    await releasePachinkoLock(db);
  }
  return ops;
}

/**
 * 파친코 기기 전체 공유 턴 락 (피규어/인형 크레인과 동일하게 "성공할 때까지 1인 독점, 성공 시 초기화")
 * gacha_settings._id = 'pachinko_lock' 단일 문서로 관리 (가챠판별 아님 — 파친코는 기기가 1개뿐)
 */
export interface PachinkoLock {
  active: boolean;
  member: string | null;
  turnId: string | null;
  startedAt: number | null;
  expiresAt: number | null;
}

export const PACHINKO_LOCK_TTL_MS = 25 * 1000;

function emptyPachinkoLock(): PachinkoLock {
  return { active: false, member: null, turnId: null, startedAt: null, expiresAt: null };
}

export async function getPachinkoLock(db: Db): Promise<PachinkoLock> {
  let doc = (await db.collection('gacha_settings').findOne({ _id: 'pachinko_lock' as any })) as any;
  if (!doc) {
    await db.collection('gacha_settings').updateOne(
      { _id: 'pachinko_lock' as any },
      { $setOnInsert: { lock: emptyPachinkoLock(), updatedAt: Date.now() } },
      { upsert: true }
    );
    doc = (await db.collection('gacha_settings').findOne({ _id: 'pachinko_lock' as any })) as any;
  }

  const lock: PachinkoLock = doc?.lock
    ? {
        active: Boolean(doc.lock.active),
        member: doc.lock.member ?? null,
        turnId: doc.lock.turnId ?? null,
        startedAt: doc.lock.startedAt ?? null,
        expiresAt: doc.lock.expiresAt ?? null,
      }
    : emptyPachinkoLock();

  // 만료된 락(비정상 종료/탭 종료 등으로 하트비트가 끊긴 경우) 자동 해제
  if (lock.active && lock.expiresAt && lock.expiresAt < Date.now()) {
    await releasePachinkoLock(db);
    return emptyPachinkoLock();
  }
  return lock;
}

export async function releasePachinkoLock(db: Db): Promise<void> {
  await db.collection('gacha_settings').updateOne(
    { _id: 'pachinko_lock' as any },
    { $set: { lock: emptyPachinkoLock(), updatedAt: Date.now() } },
    { upsert: true }
  );
}

/**
 * 파친코 턴 점유를 시도(최초 구입)하거나, 이미 보유 중인 멤버의 TTL을 연장(재구입/하트비트)한다.
 * 다른 멤버가 보유 중이면 null 반환 — 호출측에서 409로 응답해야 함.
 */
export async function claimOrRefreshPachinkoLock(
  db: Db,
  member: string,
  turnId: string
): Promise<PachinkoLock | null> {
  await getPachinkoLock(db); // 문서 존재 보장 + 만료 락 자동 해제
  const now = Date.now();
  const expiresAt = now + PACHINKO_LOCK_TTL_MS;
  const res = await db.collection('gacha_settings').findOneAndUpdate(
    {
      _id: 'pachinko_lock' as any,
      $or: [
        { 'lock.active': false },
        { 'lock.expiresAt': { $lt: now } },
        { 'lock.member': member },
      ],
    },
    {
      $set: {
        lock: { active: true, member, turnId, startedAt: now, expiresAt },
        updatedAt: now,
      },
    },
    { returnDocument: 'after' }
  );
  if (!res) return null;
  return (res as any).lock as PachinkoLock;
}

/**
 * 초고빈도 엔드포인트(/api/gacha/live 등)용 짧은 인메모리 캐시 기반 운영 중단 확인 (최대 1.5초 TTL)
 */
export async function isGachaMachineSuspendedFast(
  db: Db,
  machineIndex?: number
): Promise<boolean> {
  const cached = gOpsCache.__aialMachineOpsCache;
  let ops: GachaMachineOps;
  if (cached && Date.now() - cached.fetchedAt < 1500) {
    ops = cached.value;
  } else {
    ops = await getGachaMachineOps(db);
  }
  if (ops.suspended) return true;
  if (typeof machineIndex === 'number' && ops.suspendedMachines.includes(machineIndex)) {
    return true;
  }
  return false;
}

export async function setGachaMachineOps(
  db: Db,
  suspended: boolean,
  updatedBy = 'telegram'
): Promise<GachaMachineOps> {
  const now = Date.now();
  const prev = await getGachaMachineOps(db);
  // 전 기기 운영 재개 시 개별 중단 목록도 함께 해제
  const nextSuspendedMachines = suspended ? prev.suspendedMachines : [];
  // 전 기기 운영 재개 시 개별 미니게임 중단도 기기와 동일하게 함께 해제
  const nextSuspendedMinigames = suspended ? prev.suspendedMinigames : [];
  await db.collection('gacha_settings').updateOne(
    { _id: 'machine_ops' as any },
    {
      $set: {
        suspended,
        suspendedMachines: nextSuspendedMachines,
        suspendedMinigames: nextSuspendedMinigames,
        updatedAt: now,
        updatedBy,
      },
    },
    { upsert: true }
  );
  const ops: GachaMachineOps = {
    suspended,
    suspendedMachines: nextSuspendedMachines,
    suspendedMinigames: nextSuspendedMinigames,
    updatedAt: now,
    updatedBy,
  };
  gOpsCache.__aialMachineOpsCache = { value: ops, fetchedAt: now };

  // 운영 중단 전환 시 진행 중인 모든 가챠판의 턴 락을 즉시 강제 해제 (중도 F12/API 우회 차단)
  if (suspended) {
    await db.collection('gacha_machine').updateMany(
      {},
      {
        $set: {
          lock: {
            active: false,
            member: null,
            turnId: null,
            startedAt: null,
            expiresAt: null,
          },
          updatedAt: now,
        },
      }
    );
  }
  return ops;
}

/**
 * 개별 가챠판(machineIndex: 0..12) 운영 중단 / 재개 설정
 */
export async function setSingleMachineSuspended(
  db: Db,
  machineIndex: number,
  suspended: boolean,
  updatedBy = 'telegram'
): Promise<GachaMachineOps> {
  return setMachinesSuspendedBatch(db, [machineIndex], suspended, updatedBy);
}

/**
 * 다수 가챠판(예: 3D 기기 전체, 일반 기기 전체 등) 일괄 운영 중단 / 재개 설정
 */
export async function setMachinesSuspendedBatch(
  db: Db,
  machineIndices: number[],
  suspended: boolean,
  updatedBy = 'telegram'
): Promise<GachaMachineOps> {
  const safeIndices = Array.from(
    new Set(machineIndices.map((idx) => normalizeMachineIndex(idx, 0)))
  ).sort((a, b) => a - b);
  const now = Date.now();
  const prev = await getGachaMachineOps(db);
  const set = new Set(prev.suspendedMachines);
  for (const idx of safeIndices) {
    if (suspended) set.add(idx);
    else set.delete(idx);
  }
  const nextSuspendedMachines = Array.from(set).sort((a, b) => a - b);

  await db.collection('gacha_settings').updateOne(
    { _id: 'machine_ops' as any },
    {
      $set: {
        suspended: prev.suspended,
        suspendedMachines: nextSuspendedMachines,
        updatedAt: now,
        updatedBy,
      },
    },
    { upsert: true }
  );

  const ops: GachaMachineOps = {
    suspended: prev.suspended,
    suspendedMachines: nextSuspendedMachines,
    suspendedMinigames: prev.suspendedMinigames,
    updatedAt: now,
    updatedBy,
  };
  gOpsCache.__aialMachineOpsCache = { value: ops, fetchedAt: now };

  if (suspended && safeIndices.length > 0) {
    const docIds = safeIndices.map((idx) => getMachineDocId(idx));
    await db.collection('gacha_machine').updateMany(
      { _id: { $in: docIds as any } },
      {
        $set: {
          lock: {
            active: false,
            member: null,
            turnId: null,
            startedAt: null,
            expiresAt: null,
          },
          updatedAt: now,
        },
      }
    );
  }
  return ops;
}

/**
 * KST 기준 정기 자동 재정렬·리필 스케줄(10:30, 14:00, 23:00) 중 가장 최근에 도래한 체크포인트 계산
 */
export function getLatestScheduledCheckpoint(nowMs: number): {
  key: string;
  label: string;
  timestampMs: number;
} {
  const KST_OFFSET_MS = 9 * 3600 * 1000;
  const kstDate = new Date(nowMs + KST_OFFSET_MS);
  const y = kstDate.getUTCFullYear();
  const m = kstDate.getUTCMonth();
  const d = kstDate.getUTCDate();

  const makeKstMs = (year: number, month: number, day: number, hour: number, minute: number) =>
    Date.UTC(year, month, day, hour, minute, 0, 0) - KST_OFFSET_MS;

  const fmtDate = (ms: number) => {
    const dt = new Date(ms + KST_OFFSET_MS);
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  };

  const candidates = [
    { label: '23:00', ts: makeKstMs(y, m, d - 1, 23, 0) },
    { label: '10:30', ts: makeKstMs(y, m, d, 10, 30) },
    { label: '14:00', ts: makeKstMs(y, m, d, 14, 0) },
    { label: '23:00', ts: makeKstMs(y, m, d, 23, 0) },
  ];

  let latest = candidates[0];
  for (const c of candidates) {
    if (c.ts <= nowMs) {
      latest = c;
    }
  }
  return {
    key: `${fmtDate(latest.ts)}_${latest.label}`,
    label: latest.label,
    timestampMs: latest.ts,
  };
}

/**
 * 다음 정기 자동 재정렬·리필 예정 시각(KST 10:30, 14:00, 23:00) 계산
 */
export function getNextScheduledResetInfo(nowMs: number): {
  nextResetAt: number;
  nextResetLabel: string;
  secondsUntilReset: number;
} {
  const KST_OFFSET_MS = 9 * 3600 * 1000;
  const kstDate = new Date(nowMs + KST_OFFSET_MS);
  const y = kstDate.getUTCFullYear();
  const m = kstDate.getUTCMonth();
  const d = kstDate.getUTCDate();

  const makeKstMs = (year: number, month: number, day: number, hour: number, minute: number) =>
    Date.UTC(year, month, day, hour, minute, 0, 0) - KST_OFFSET_MS;

  const upcoming = [
    { label: '10:30', ts: makeKstMs(y, m, d, 10, 30) },
    { label: '14:00', ts: makeKstMs(y, m, d, 14, 0) },
    { label: '23:00', ts: makeKstMs(y, m, d, 23, 0) },
    { label: '10:30', ts: makeKstMs(y, m, d + 1, 10, 30) },
  ];

  const next = upcoming.find((c) => c.ts > nowMs) || upcoming[upcoming.length - 1];
  return {
    nextResetAt: next.ts,
    nextResetLabel: next.label,
    secondsUntilReset: Math.max(0, (next.ts - nowMs) / 1000),
  };
}

/**
 * 개별 UFO 크레인 머신(machineIndex: 0..5, 1판 1상품) 상태 조회
 * (미생성 시 초기화, 만료된 락 자동 해제, 10:30/14:00/23:00 정기 자동 재정렬+리필)
 */
export async function getOrInitMachineState(
  db: Db,
  rawMachineIndex = 0,
  /** getAllMachineStates 가 한 번에 읽어 둔 문서 (undefined = 여기서 직접 조회, null = 문서 없음) */
  prefetched?: any | null
): Promise<GachaMachineState> {
  const machineIndex = normalizeMachineIndex(rawMachineIndex, 0);
  const docId = getMachineDocId(machineIndex);
  const machineLabel = getMachineLabel(machineIndex);
  const col = db.collection('gacha_machine');
  const existing = (prefetched !== undefined ? prefetched : await col.findOne({ _id: docId as any })) as any;
  const now = Date.now();
  const latestCp = getLatestScheduledCheckpoint(now);

  const isLegacyCapsulePlaceholder =
    isCapsuleSlot(machineIndex) &&
    Array.isArray(existing?.items) &&
    existing.items.length === 1 &&
    !/제로투|나미|요르|꽝/.test(String(existing.items[0]?.label || ""));
  if (!existing || !Array.isArray(existing.items) || isLegacyCapsulePlaceholder) {
    const initial: GachaMachineState = {
      id: docId,
      machineIndex,
      slotIndex: machineIndex,
      machineLabel,
      items: createSingleMachineItems(machineIndex, now),
      lock: {
        active: false,
        member: null,
        turnId: null,
        startedAt: null,
        expiresAt: null,
      },
      lastPlayedBy: null,
      lastPlayedAt: null,
      lastActionSummary: `[${machineIndex + 1}번 가챠판] ${machineLabel} 준비 완료!`,
      resetCount: existing?.resetCount || 0,
      updatedAt: now,
    };

    await col.updateOne(
      { _id: docId as any },
      {
        $set: {
          ...initial,
          lastAutoResetSlot: latestCp.key,
          lastAutoResetAt: now,
        },
      },
      { upsert: true }
    );
    return initial;
  }

  // 만료된 턴 락 자동 해제
  if (existing.lock?.active && existing.lock?.expiresAt && existing.lock.expiresAt < now) {
    const expiredMember = existing.lock.member;
    const clearedLock = {
      active: false,
      member: null,
      turnId: null,
      startedAt: null,
      expiresAt: null,
    };
    // 12-07: 연속 가챠 도중 만료되면 아직 시작도 안 한 유료 회차를 환불
    //  (밀판 끼임으로 화면이 멈춰 하트비트가 끊겼을 때 남은 기회가 그냥 날아가던 문제)
    //  진행 중이던 회차는 환불하지 않는다 — 결과가 나쁠 것 같을 때 창을 닫아 공짜로 다시 하는 걸 막기 위해
    const L: any = existing.lock;
    const totalPlays = Math.max(1, Number(L.totalPlays) || 1);
    const remaining = Math.max(0, Number(L.remainingPlays) || 0);
    const paid = Math.max(0, Number(L.paidTickets) || 0);
    const refund = expiredMember && paid > 0 ? Math.max(0, paid - (totalPlays - remaining) - 1) : 0;
    const expiredSummary = expiredMember
      ? `[${machineIndex + 1}번 가챠판] ${expiredMember}님의 조작 시간이 만료되어 잠금이 해제되었습니다.${refund > 0 ? ` (남은 가챠권 ${refund}장 자동 환불)` : ''}`
      : existing.lastActionSummary;
    // 같은 턴에 대해 한 번만 (동시에 여러 요청이 와도 환불 중복 없음)
    const swept = await col.updateOne(
      { _id: docId as any, 'lock.active': true, 'lock.turnId': L.turnId ?? null, 'lock.expiresAt': L.expiresAt },
      {
        $set: {
          lock: clearedLock,
          lastActionSummary: expiredSummary,
          updatedAt: now,
        },
      }
    );
    if (swept.modifiedCount === 1 && refund > 0 && expiredMember) {
      await grantGachaTickets(db, expiredMember, refund);
    }
    if (expiredMember && swept.modifiedCount === 1) {
      await recordGachaLog(db, {
        type: 'lock_expired',
        member: expiredMember,
        message: expiredSummary,
        meta: { turnId: existing.lock?.turnId || null, machineIndex, machineLabel },
        createdAt: now,
      });
    }
    existing.lock = clearedLock;
  }

  // 정기 자동 재정렬 및 리필 체크 (매일 KST 10:30, 14:00, 23:00 — 전 기기 운영 중단 시 건너뜀)
  const ops = await getGachaMachineOps(db);
  const isActivelyLocked = Boolean(
    existing.lock?.active && existing.lock?.expiresAt && existing.lock.expiresAt > now
  );
  const lastHandledMs = Number(existing.lastAutoResetAt) || Number(existing.updatedAt) || 0;
  if (
    !ops.suspended &&
    !ops.suspendedMachines.includes(machineIndex) &&
    !isActivelyLocked &&
    existing.lastAutoResetSlot !== latestCp.key &&
    latestCp.timestampMs > lastHandledMs
  ) {
    const freshBoxes = createSingleMachineItems(machineIndex, now);
    const autoSummary = `⏰ 정기 스케줄(${latestCp.label})로 [${machineIndex + 1}번 가챠판] ${machineLabel}이(가) 자동 재정렬 및 리필되었습니다!`;

    const clearedLock = {
      active: false,
      member: null,
      turnId: null,
      startedAt: null,
      expiresAt: null,
    };
    const autoUpdated = (await col.findOneAndUpdate(
      {
        _id: docId as any,
        lastAutoResetSlot: { $ne: latestCp.key },
        $or: [
          { 'lock.active': false },
          { 'lock.expiresAt': { $lt: now } },
          { 'lock.active': { $exists: false } },
        ],
      },
      {
        $set: {
          id: docId,
          machineIndex,
          slotIndex: machineIndex,
          machineLabel,
          items: freshBoxes,
          seesawUsedWeights: [],
          clearedMagnetBalls: [],
          lock: clearedLock,
          lastActionSummary: autoSummary,
          lastAutoResetSlot: latestCp.key,
          lastAutoResetAt: now,
          updatedAt: now,
        },
        $inc: { resetCount: 1 },
      },
      { returnDocument: 'after' }
    )) as any;

    if (autoUpdated) {
      await recordGachaLog(db, {
        type: 'auto_reset',
        member: 'SYSTEM',
        message: autoSummary,
        meta: {
          machineIndex,
          machineLabel,
          scheduleSlot: latestCp.key,
          scheduleLabel: latestCp.label,
          remainingStock: freshBoxes.length,
        },
        createdAt: now,
      });
      return {
        id: docId,
        machineIndex,
        slotIndex: machineIndex,
        machineLabel,
        items: autoUpdated.items,
        lock: autoUpdated.lock || clearedLock,
        lastPlayedBy: autoUpdated.lastPlayedBy || null,
        lastPlayedAt: autoUpdated.lastPlayedAt || null,
        lastActionSummary: autoUpdated.lastActionSummary || autoSummary,
        seesawUsedWeights: Array.isArray(autoUpdated.seesawUsedWeights) ? autoUpdated.seesawUsedWeights : [],
        clearedMagnetBalls: Array.isArray(autoUpdated.clearedMagnetBalls) ? autoUpdated.clearedMagnetBalls : [],
        resetCount: autoUpdated.resetCount || 0,
        updatedAt: autoUpdated.updatedAt || now,
      };
    }
  }

  return {
    id: docId,
    machineIndex,
    slotIndex: machineIndex,
    machineLabel,
    items: existing.items,
    lock: existing.lock || {
      active: false,
      member: null,
      turnId: null,
      startedAt: null,
      expiresAt: null,
    },
    lastPlayedBy: existing.lastPlayedBy || null,
    lastPlayedAt: existing.lastPlayedAt || null,
    lastActionSummary: existing.lastActionSummary || null,
    seesawUsedWeights: Array.isArray(existing.seesawUsedWeights) ? existing.seesawUsedWeights : [],
    clearedMagnetBalls: Array.isArray(existing.clearedMagnetBalls) ? existing.clearedMagnetBalls : [],
    resetCount: existing.resetCount || 0,
    updatedAt: existing.updatedAt || now,
  };
}

/**
 * 전체 6개 개별 UFO 가챠판 상태 일괄 조회 (0..5)
 */
export async function getAllMachineStates(db: Db): Promise<GachaMachineState[]> {
  // 12-03: 기계마다 findOne(17번) → 한 번에 조회 후 기계별 처리(락 만료·정기 리필)는 그대로
  const ids = GACHA_ALL_SLOT_INDICES.map((idx) => getMachineDocId(normalizeMachineIndex(idx, 0)));
  const docs = (await db.collection('gacha_machine').find({ _id: { $in: ids as any[] } }).toArray()) as any[];
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  return Promise.all(
    GACHA_ALL_SLOT_INDICES.map((idx) => getOrInitMachineState(db, idx, byId.get(getMachineDocId(normalizeMachineIndex(idx, 0))) ?? null))
  );
}

/**
 * 클라이언트 노출용 머신 상태 정제 (박스별 내부 보상 정보 숨김)
 */
export function sanitizeMachineForClient(machine: GachaMachineState): GachaMachineState {
  // lock.cid(턴을 시작한 기기 id)는 비공개 — 남의 턴을 대신 끝내지 못하게
  const lock = (machine as any).lock ? { ...(machine as any).lock } : (machine as any).lock;
  if (lock) delete lock.cid;
  return {
    ...machine,
    lock,
    items: machine.items.map((b) => sanitizeBoxForClient(b) as GachaBoxItem),
  };
}

/**
 * 뽑힌 슬롯을 자동으로 안전하게 리필 (기존 박스와 겹침 방지)
 */
export function refillWonSlot(remainingItems: GachaBoxItem[], wonSlotIndex: number, nowTs: number): GachaBoxItem {
  const isSlotClear = (idx: number) => {
    const targetX = GACHA_SLOT_X[idx];
    return !remainingItems.some(
      (item) => Math.abs(item.position[0] - targetX) < 0.92 && item.position[1] > 0.35
    );
  };

  let chosenSlot = wonSlotIndex;
  if (!isSlotClear(chosenSlot)) {
    const freeIdx = GACHA_ALL_SLOT_INDICES.find((idx) => isSlotClear(idx));
    if (freeIdx !== undefined) {
      chosenSlot = freeIdx;
    }
  }

  const newBox = createBoxForSlot(chosenSlot, nowTs);
  applyMachineRarity([newBox]);
  if (!isSlotClear(chosenSlot)) {
    // 모든 자리에 인접 박스가 걸쳐있다면 약간 위에서 떨어뜨려 겹침 방지
    const [rx, ry, rz] = getRestingBoxPosition(chosenSlot);
    newBox.position = [rx, ry + GACHA_PHYSICS.BOX_H + 0.25, rz];
  }
  return newBox;
}


/** 현재 가챠 시즌 시작 시각 (gacha_seasons.current.startAt, 없으면 0) — 이전 시즌 SOL 은 시즌1 기록으로만 보관 (지급·교환 대상 아님) */
export async function getGachaSeasonStartAt(db: Db): Promise<number> {
  const doc = (await db.collection('gacha_seasons').findOne({ _id: 'current' as any })) as any;
  return Number(doc?.startAt) || 0;
}

/** 멤버별 SOL 잔고 작업(리워드 신청·가챠권 교환) 직렬화 락. 이미 처리 중이면 null */
export async function acquireMemberSolLock(db: Db, member: string): Promise<string | null> {
  const now = Date.now();
  const token = Math.random().toString(36).slice(2) + now.toString(36);
  try {
    const r = (await db.collection('gacha_member_locks').findOneAndUpdate(
      { _id: `sol_${member}` as any, $or: [{ until: { $lt: now } }, { until: { $exists: false } }] },
      { $set: { until: now + 15000, token } },
      { upsert: true, returnDocument: 'after' }
    )) as any;
    return r?.token === token ? token : null;
  } catch (e: any) {
    if (e?.code === 11000) return null;
    throw e;
  }
}
export async function releaseMemberSolLock(db: Db, member: string, token: string) {
  await db.collection('gacha_member_locks').deleteOne({ _id: `sol_${member}` as any, token });
}
