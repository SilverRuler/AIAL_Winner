import { scaleGachaSol } from '@/constants/gacha';
import { NextRequest, NextResponse } from 'next/server';
import { saveGameReplay } from '@/lib/gachaReplay';
import { getDatabase } from '@/lib/mongodb';
import {
  isAdminAuthorized,
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getLatestScheduledCheckpoint,
  getNextScheduledResetInfo,
  getTelegramConfig,
  recordGachaLog,
  releaseDailyQuota,
  tryConsumeDailyQuota,
} from '@/lib/gachaServer';
import { getRarityLabel, getRarityMultiplier, rollMachineRarity } from '@/constants/gacha';
import type { GachaRarity, GachaWinRecord } from '@/types/gacha';

// 🪙 메달 푸셔 (미니게임) — Unity 물리 미니게임
//  - 가챠권 1장 → 메달 MEDALS_PER_TICKET 개 (gacha_tickets.medals 에 영구 적립, 메달은 SOL/가챠권으로 환전 불가)
//  - 메달을 떨어뜨려 왕복 밀판으로 밀어내고, 앞으로 떨어진 메달은 다시 내 메달로 돌아온다(옆 홈으로 빠지면 소멸)
//  - 필드 위 상품 캡슐(포켓몬)을 앞으로 밀어 떨어뜨리면 SOL 당첨 (레어 황금 ×2 / 무지개 ×5)
//  - 기기는 1대 · 1인 독점(락). 필드(메달 더미·상품 위치)는 서버에 저장되어 다음 사람에게 그대로 이어진다.
// 물리는 클라이언트(Unity)에서 돌기 때문에, 보고값은 서버가 상한으로 잘라서만 반영한다.
const MACHINE_ID = 'medal_pusher';
const COLL = 'gacha_medal_machine';
export const MEDALS_PER_TICKET = 30;
const MEDAL_DAILY_TICKET_LIMIT = 3; // 하루 메달 구매: 가챠권 3장(90개)까지
const MEDAL_DAILY_PRIZE_LIMIT = 8; // 하루 상품 당첨 최대 8회
const MEDAL_MIN_INSERT_PER_PRIZE = 8; // 상품 1개 당첨마다 최소 8개는 투입해야 인정
const MEDAL_PRIZE_REWARD = scaleGachaSol(0.001); // SOL (레어 배수 별도, 시즌2: 1/10)
const PRIZE_COUNT = 3;
const LOCK_TTL_MS = 40 * 1000;
const MAX_FIELD_MEDALS = 360;
const PRIZE_TYPES = [
  { key: 'see', name: '이상해씨' },
  { key: 'ggobu', name: '꼬부기' },
  { key: 'fire', name: '파이리' },
] as const;

type MedalPrize = { id: string; type: string; rarity?: GachaRarity; p?: number[]; q?: number[] };
type MedalLock = {
  member: string;
  turnId: string;
  startedAt: number;
  expiresAt: number;
  sessionInserted: number;
  sessionReturned: number;
  insertedSincePrize: number;
};
type MedalDoc = {
  _id: string;
  lock?: MedalLock | null;
  medals?: number[][];
  pusherPhase?: number; // 스냅샷 당시 밀판 위상
  prizes?: MedalPrize[];
  refillKey?: string; // 마지막으로 리필을 적용한 정기 체크포인트 (KST 10:30/14:00/23:00)
  updatedAt?: number;
};

function newPrize(now: number, i = 0): MedalPrize {
  const t = PRIZE_TYPES[Math.floor(Math.random() * PRIZE_TYPES.length)];
  const rarity = rollMachineRarity();
  return {
    id: `mp_${now}_${i}_${Math.random().toString(36).substring(2, 7)}`,
    type: t.key,
    ...(rarity ? { rarity } : {}),
    // 위치 없음 → 클라이언트가 밀판 바로 앞 위쪽에서 떨어뜨려 배치
  };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
function validPose(arr: unknown, len: number, bounds: [number, number][], digits = 3): number[] | null {
  const k = 10 ** digits;
  if (!Array.isArray(arr) || arr.length !== len) return null;
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    const v = num(arr[i]);
    if (Number.isNaN(v)) return null;
    const b = bounds[i];
    if (v < b[0] || v > b[1]) return null;
    out.push(Math.round(v * k) / k);
  }
  return out;
}
const POS_B: [number, number][] = [[-1.4, 1.4], [-0.3, 2.6], [-1.3, 2.2]];
const Q_B: [number, number][] = [[-1.01, 1.01], [-1.01, 1.01], [-1.01, 1.01], [-1.01, 1.01]];

// 당첨된 상품은 즉시 채우지 않고, 정기 리필 시각(KST 10:30 / 14:00 / 23:00)이 지나면 빈 자리를 채운다
async function loadDoc(db: any, now: number): Promise<MedalDoc> {
  const coll = db.collection(COLL);
  const refillKey = getLatestScheduledCheckpoint(now).key;
  let doc = (await coll.findOne({ _id: MACHINE_ID })) as MedalDoc | null;
  if (!doc) {
    const fresh: MedalDoc = {
      _id: MACHINE_ID,
      lock: null,
      medals: [],
      prizes: Array.from({ length: PRIZE_COUNT }, (_, i) => newPrize(now, i)),
      refillKey,
      updatedAt: now,
    };
    await coll.updateOne({ _id: MACHINE_ID }, { $setOnInsert: fresh }, { upsert: true });
    doc = (await coll.findOne({ _id: MACHINE_ID })) as MedalDoc;
  }
  if (doc.refillKey !== refillKey) {
    const prizes = [...(doc.prizes || [])].slice(0, PRIZE_COUNT);
    let i = 0;
    while (prizes.length < PRIZE_COUNT) prizes.push(newPrize(now, 10 + i++));
    // 동시 요청 중 한 번만 적용 (refillKey 조건)
    await coll.updateOne({ _id: MACHINE_ID, refillKey: doc.refillKey ?? { $exists: false } }, { $set: { prizes, refillKey } });
    doc = (await coll.findOne({ _id: MACHINE_ID })) as MedalDoc;
  }
  return doc;
}

const refillView = (prizes: MedalPrize[] | undefined, now: number) => {
  const n = getNextScheduledResetInfo(now);
  return { count: (prizes || []).length, max: PRIZE_COUNT, nextAt: n.nextResetAt, nextLabel: n.nextResetLabel };
};

const lockView = (lock: MedalLock | null | undefined, now: number) =>
  lock && lock.expiresAt > now ? { active: true, member: lock.member, expiresAt: lock.expiresAt } : { active: false, member: null, expiresAt: 0 };

async function memberMedals(db: any, member: string): Promise<number> {
  const d = (await db.collection('gacha_tickets').findOne({ _id: member as any }, { projection: { medals: 1 } })) as any;
  return Math.max(0, Math.floor(Number(d?.medals) || 0));
}

async function opsBlocked(db: any) {
  const ops = await getGachaMachineOps(db);
  if (ops.suspended) return '현재 가챠 전체가 운영 중단(점검중) 상태입니다.';
  if ((ops.suspendedMinigames || []).includes('medal')) return '메달 푸셔는 현재 운영 중단(점검중) 상태입니다.';
  return '';
}

/** 락 점유(비어있거나 만료됐거나 내 것이면) — 원자적 */
async function claimLock(db: any, member: string, now: number): Promise<MedalLock | null> {
  const coll = db.collection(COLL);
  const cur = (await coll.findOne({ _id: MACHINE_ID }, { projection: { lock: 1 } })) as MedalDoc | null;
  const mine = cur?.lock && cur.lock.member === member && cur.lock.expiresAt > now;
  const lock: MedalLock = mine
    ? { ...(cur!.lock as MedalLock), expiresAt: now + LOCK_TTL_MS }
    : {
        member,
        turnId: `mdl_${now}_${Math.random().toString(36).substring(2, 8)}`,
        startedAt: now,
        expiresAt: now + LOCK_TTL_MS,
        sessionInserted: 0,
        sessionReturned: 0,
        insertedSincePrize: 0,
      };
  const res = await coll.findOneAndUpdate(
    {
      _id: MACHINE_ID,
      $or: [{ lock: null }, { lock: { $exists: false } }, { 'lock.expiresAt': { $lte: now } }, { 'lock.member': member }],
    },
    { $set: { lock, updatedAt: now } },
    { returnDocument: 'after' }
  );
  return res ? lock : null;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = body?.action;
    const member: string = typeof body?.member === 'string' ? body.member.trim() : '';
    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, message: '데이터베이스 연결 실패' }, { status: 500 });
    const now = Date.now();
    const coll = db.collection<any>(COLL);

    // 🎬 리플레이 업로드 (12-05): 당첨 직후 화면(Unity)이 녹화한 최근 12초를 올린다 — 본인 당첨 기록에만, 당첨 3분 이내 1회
    if (action === 'replay') {
      const winIds: string[] = Array.isArray(body?.winIds) ? body.winIds.filter((x: unknown) => typeof x === 'string' && /^gwin_\w+$/.test(x)).slice(0, 5) : [];
      const rec = body?.replay;
      if (!winIds.length || !rec || !Array.isArray(rec.frames)) return NextResponse.json({ success: false, message: '잘못된 요청' }, { status: 400 });
      if (JSON.stringify(rec).length > 950_000 || rec.frames.length > 200) return NextResponse.json({ success: false, message: '리플레이가 너무 큽니다.' }, { status: 413 });
      const now = Date.now();
      const wins = (await db
        .collection('gacha_wins')
        .find({ _id: { $in: winIds as any[] }, member, boxId: /^medal_/, createdAt: { $gte: now - 3 * 60_000 }, hasReplay: { $ne: true } })
        .toArray()) as any[];
      if (!wins.length) return NextResponse.json({ success: false, message: '대상 당첨 기록이 없습니다.' }, { status: 404 });
      const first = wins[0];
      const ok = await saveGameReplay(db, {
        id: String(first._id),
        game: 'medal',
        won: true,
        member,
        boxLabel: String(first.boxLabel || '메달 푸셔 당첨'),
        rarity: first.rarity || undefined,
        data: { v: 1, pp: Number(rec.pp) || 0, m: Array.isArray(rec.m) ? rec.m : [], p: Array.isArray(rec.p) ? rec.p : [], info: rec.info && typeof rec.info === 'object' ? rec.info : {} },
        frames: rec.frames,
        now,
        winIds: wins.map((w) => String(w._id)),
      });
      return NextResponse.json({ success: ok });
    }

    if (action === 'state') {
      const doc = await loadDoc(db, now);
      const dateKey = new Date(now + 9 * 3600 * 1000).toISOString().slice(0, 10);
      const quotaDoc = member
        ? ((await db.collection('gacha_daily_limits').findOne({ _id: `${member}__medal_buy__${dateKey}` as any })) as any)
        : null;
      return NextResponse.json({
        success: true,
        medals: member ? await memberMedals(db, member) : 0,
        lock: lockView(doc.lock, now),
        turnId: doc.lock && doc.lock.member === member && doc.lock.expiresAt > now ? doc.lock.turnId : null,
        field: { medals: doc.medals || [], prizes: doc.prizes || [], pp: typeof doc.pusherPhase === "number" ? doc.pusherPhase : 0 },
        refill: refillView(doc.prizes, now),
        dailyBuy: { used: Number(quotaDoc?.count) || 0, limit: MEDAL_DAILY_TICKET_LIMIT },
        config: { medalsPerTicket: MEDALS_PER_TICKET, prizeReward: MEDAL_PRIZE_REWARD, prizeDailyLimit: MEDAL_DAILY_PRIZE_LIMIT },
      });
    }

    // 📦 12-07 관리자: 상품 캡슐 리필 + 원위치 (3개를 새로 놓는다 · 메달 더미는 그대로). 누가 이용 중이면 거절
    if (action === 'admin_refill') {
      if (!isAdminAuthorized(request, body)) return NextResponse.json({ success: false, message: '관리자 권한이 필요합니다.' }, { status: 401 });
      const doc = await loadDoc(db, now);
      if (doc.lock && doc.lock.expiresAt > now) return NextResponse.json({ success: false, message: `지금 ${doc.lock.member}님이 이용 중이라 리필할 수 없어요.` }, { status: 409 });
      const prizes = Array.from({ length: PRIZE_COUNT }, (_, i) => newPrize(now, i));
      await db.collection(COLL).updateOne({ _id: MACHINE_ID as any }, { $set: { prizes, updatedAt: now } });
      await recordGachaLog(db, { type: 'admin_refill' as any, member: '관리자', message: '📦 운영자(관리자)가 메달 푸셔 상품 캡슐을 리필·원위치했습니다!', meta: { game: 'medal' }, createdAt: now });
      return NextResponse.json({ success: true, message: '📦 메달 푸셔 상품 캡슐 3개를 리필·원위치했습니다.' });
    }

    if (!member) return NextResponse.json({ success: false, message: '멤버 정보가 필요합니다.' }, { status: 400 });

    if (action === 'buy' || action === 'start') {
      const blocked = await opsBlocked(db);
      if (blocked) return NextResponse.json({ success: false, suspended: true, message: blocked }, { status: 503 });
      await loadDoc(db, now);

      if (action === 'start' && (await memberMedals(db, member)) < 1) {
        return NextResponse.json({ success: false, message: '보유 메달이 없습니다. 가챠권으로 메달을 구매하세요!' }, { status: 400 });
      }
      const lock = await claimLock(db, member, now);
      if (!lock) {
        const d = await loadDoc(db, now);
        return NextResponse.json(
          { success: false, lockedBy: d.lock?.member, message: `현재 ${d.lock?.member}님이 메달 푸셔를 이용 중입니다. 잠시만 기다려주세요!` },
          { status: 409 }
        );
      }
      if (action === 'start') {
        return NextResponse.json({ success: true, turnId: lock.turnId, medals: await memberMedals(db, member), lock: lockView(lock, now) });
      }

      const quota = await tryConsumeDailyQuota(db, member, 'medal_buy', 1, MEDAL_DAILY_TICKET_LIMIT, now);
      if (!quota.allowed) {
        return NextResponse.json(
          { success: false, turnId: lock.turnId, message: `오늘 메달 구매 한도(가챠권 ${MEDAL_DAILY_TICKET_LIMIT}장)를 모두 사용했습니다. 내일 다시 도전해주세요!` },
          { status: 429 }
        );
      }
      const ticketRes = (await db.collection('gacha_tickets').findOneAndUpdate(
        { _id: member as any, tickets: { $gte: 1 } },
        { $inc: { tickets: -1, totalPlayed: 1, medals: MEDALS_PER_TICKET }, $set: { updatedAt: now } },
        { returnDocument: 'after' }
      )) as any;
      if (!ticketRes) {
        await releaseDailyQuota(db, member, 'medal_buy', 1, now);
        return NextResponse.json({ success: false, turnId: lock.turnId, message: `${member}님의 보유 가챠권이 부족합니다.` }, { status: 400 });
      }
      const medals = Math.max(0, Math.floor(Number(ticketRes.medals) || 0));
      await recordGachaLog(db, {
        type: 'medal',
        member,
        message: `[메달 푸셔] ${member}님이 가챠권 1장으로 메달 ${MEDALS_PER_TICKET}개 구매 (보유 ${medals}개)`,
        meta: { action: 'buy', medals },
        createdAt: now,
      });
      return NextResponse.json({
        success: true,
        turnId: lock.turnId,
        medals,
        bought: MEDALS_PER_TICKET,
        lock: lockView(lock, now),
        ticketsByMember: await getAllMemberTicketBalances(db),
        dailyBuy: { used: quota.usedAfter, limit: MEDAL_DAILY_TICKET_LIMIT },
      });
    }

    if (action === 'sync' || action === 'leave') {
      const turnId = String(body?.turnId || '');
      const doc = await loadDoc(db, now);
      const lock = doc.lock;
      // 내 세션이 아니면(만료 후 다른 사람이 가져갔거나 turnId 불일치) 보고값을 버린다
      const otherHolds = lock && lock.member !== member && lock.expiresAt > now;
      if (!lock || lock.member !== member || lock.turnId !== turnId || otherHolds) {
        return NextResponse.json(
          { success: false, lost: true, medals: await memberMedals(db, member), lock: lockView(lock, now), message: '메달 푸셔 세션이 만료되었습니다.' },
          { status: 409 }
        );
      }

      // ── 메달 투입/회수 반영 (상한 적용) ──
      let inserted = Math.max(0, Math.min(80, Math.floor(Number(body?.inserted) || 0)));
      let returned = Math.max(0, Math.min(200, Math.floor(Number(body?.returned) || 0)));
      const sessionInserted = lock.sessionInserted + inserted;
      returned = Math.min(returned, inserted * 3 + 6, Math.max(0, Math.floor(sessionInserted * 1.6 + 30) - lock.sessionReturned));
      let ticketDoc: any = null;
      if (inserted > 0 || returned > 0) {
        ticketDoc = await db.collection('gacha_tickets').findOneAndUpdate(
          { _id: member as any, medals: { $gte: inserted } },
          { $inc: { medals: returned - inserted }, $set: { updatedAt: now } },
          { returnDocument: 'after' }
        );
        if (!ticketDoc) {
          // 보유량보다 많이 투입했다고 보고 → 보유량만큼만 인정
          const have = await memberMedals(db, member);
          inserted = Math.min(inserted, have);
          returned = Math.min(returned, inserted * 3 + 6);
          ticketDoc = await db.collection('gacha_tickets').findOneAndUpdate(
            { _id: member as any, medals: { $gte: inserted } },
            { $inc: { medals: returned - inserted }, $set: { updatedAt: now } },
            { returnDocument: 'after' }
          );
        }
      }
      const nextLock: MedalLock = {
        ...lock,
        expiresAt: now + LOCK_TTL_MS,
        sessionInserted: lock.sessionInserted + inserted,
        sessionReturned: lock.sessionReturned + returned,
        insertedSincePrize: lock.insertedSincePrize + inserted,
      };

      // ── 상품 당첨 ──
      let prizes: MedalPrize[] = [...(doc.prizes || [])];
      const wins: GachaWinRecord[] = [];
      const rejected: string[] = [];
      const wonAccepted = new Set<string>();
      const wonIds: string[] = Array.isArray(body?.wonPrizeIds) ? body.wonPrizeIds.map(String).slice(0, PRIZE_COUNT) : [];
      for (const pid of wonIds) {
        const idx = prizes.findIndex((p) => p.id === pid);
        if (idx < 0) continue;
        // 인정 안 되는 낙하는 상품을 위치 없이 되돌려 → 클라이언트가 투입기 아래에서 다시 떨어뜨림 (가장자리 무한 낙하 방지)
        const resetPrize = () => {
          const { p: _p, q: _q, ...rest } = prizes[idx];
          prizes[idx] = rest;
          rejected.push(pid);
        };
        if (nextLock.insertedSincePrize < MEDAL_MIN_INSERT_PER_PRIZE) {
          resetPrize();
          continue;
        }
        const q = await tryConsumeDailyQuota(db, member, 'medal_prize', 1, MEDAL_DAILY_PRIZE_LIMIT, now);
        if (!q.allowed) {
          resetPrize();
          continue;
        }
        nextLock.insertedSincePrize = 0;
        const prize = prizes[idx];
        const rarity = prize.rarity;
        const pname = PRIZE_TYPES.find((t) => t.key === prize.type)?.name || '포켓몬';
        const rewardAmount = Number((MEDAL_PRIZE_REWARD * getRarityMultiplier(rarity)).toFixed(6));
        const rarityLabel = rarity ? `${getRarityLabel(rarity)} ` : '';
        const win: GachaWinRecord = {
          id: `gwin_${now}_${Math.random().toString(36).substring(2, 7)}`,
          member,
          boxId: `medal_${prize.id}`,
          boxLabel: `${rarityLabel}${pname} 캡슐 · 메달 푸셔`,
          colorTheme: rarity === 'rainbow' ? 'purple' : rarity === 'gold' ? 'gold' : 'cyan',
          rewardType: 'SOL',
          rewardAmount,
          unboxed: true,
          claimStatus: 'unclaimed',
          notified: false,
          createdAt: now,
          ...(rarity ? { rarity } : {}),
        } as GachaWinRecord;
        await db.collection('gacha_wins').insertOne({ ...win, _id: win.id as any });
        await db.collection('gacha_tickets').updateOne({ _id: member as any }, { $inc: { totalWins: 1 }, $set: { updatedAt: now } });
        await recordGachaLog(db, {
          type: 'medal',
          member,
          message: `🪙 [메달 푸셔] ${member}님이 ${rarityLabel}${pname} 캡슐 당첨! (+${rewardAmount} SOL)`,
          meta: { action: 'prize', prizeId: prize.id, rarity: rarity || null, rewardAmount },
          createdAt: now,
        });
        try {
          const { token, chatId } = getTelegramConfig();
          if (token && chatId) {
            const kstDate = new Date(now + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19);
            const text =
              `🪙 <b>[AIAL Winner] 메달 푸셔 당첨!</b>\n` +
              `━━━━━━━━━━━━━━━━━━\n` +
              `👤 <b>당첨 멤버:</b> <b>${member}</b>\n` +
              `🎁 <b>획득 상품:</b> ${rarityLabel}${pname} 캡슐 (${rewardAmount} SOL)\n` +
              `⏰ <b>당첨 일시:</b> ${kstDate} (KST)\n` +
              `━━━━━━━━━━━━━━━━━━`;
            await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
              signal: AbortSignal.timeout(5000),
            }).catch(() => {});
          }
        } catch {}
        wins.push(win);
        wonAccepted.add(prize.id);
      }
      // 당첨된 상품은 자리에서 빠지고, 다음 정기 리필(10:30/14:00/23:00)에 채워진다
      if (wonAccepted.size) prizes = prizes.filter((p) => !wonAccepted.has(p.id));

      // ── 필드 스냅샷 저장 ──
      const set: Record<string, unknown> = { updatedAt: now };
      const field = body?.field;
      if (field && Array.isArray(field.medals)) {
        const medals: number[][] = [];
        for (const m of field.medals.slice(0, MAX_FIELD_MEDALS)) {
          const pose = validPose(m, 7, [...POS_B, ...Q_B], 4); // 4자리: 복원 시 겹침으로 튀는 것 방지
          if (pose) medals.push(pose);
        }
        set.medals = medals;
        // 밀판 위상 (스냅샷과 같은 위치에서 복원해야 메달이 밀판과 겹쳐 튀지 않는다)
        const pp = Number(field.pp);
        set.pusherPhase = Number.isFinite(pp) && pp >= 0 && pp < 7 ? Math.round(pp * 10000) / 10000 : 0;
        if (Array.isArray(field.prizes)) {
          const posById = new Map<string, any>();
          for (const fp of field.prizes) if (fp && typeof fp.id === 'string') posById.set(fp.id, fp);
          prizes = prizes.map((p) => {
            const fp = posById.get(p.id);
            if (!fp || wonIds.includes(p.id)) return p;
            const pp = validPose(fp.p, 3, POS_B, 4);
            const qq = validPose(fp.q, 4, Q_B, 4);
            return pp && qq ? { ...p, p: pp, q: qq } : p;
          });
        }
      }
      set.prizes = prizes;
      if (action === 'leave') {
        set.lock = null;
      } else {
        set.lock = nextLock;
      }
      await coll.updateOne({ _id: MACHINE_ID as any, "lock.turnId": turnId }, { $set: set });

      if (action === 'leave' && nextLock.sessionInserted > 0) {
        await recordGachaLog(db, {
          type: 'medal',
          member,
          message: `[메달 푸셔] ${member}님 종료 — 투입 ${nextLock.sessionInserted}개 · 회수 ${nextLock.sessionReturned}개`,
          meta: { action: 'leave', inserted: nextLock.sessionInserted, returned: nextLock.sessionReturned },
          createdAt: now,
        });
      }

      return NextResponse.json({
        success: true,
        medals: ticketDoc ? Math.max(0, Math.floor(Number(ticketDoc.medals) || 0)) : await memberMedals(db, member),
        accepted: { inserted, returned },
        prizes,
        refill: refillView(prizes, now),
        wins,
        rejected,
        lock: action === 'leave' ? lockView(null, now) : lockView(nextLock, now),
        ticketsByMember: wins.length ? await getAllMemberTicketBalances(db) : undefined,
      });
    }

    return NextResponse.json({ success: false, message: '알 수 없는 요청입니다.' }, { status: 400 });
  } catch (error: any) {
    console.error('medal pusher error:', error);
    return NextResponse.json({ success: false, message: '메달 푸셔 처리 중 오류가 발생했습니다.', error: error.message }, { status: 500 });
  }
}
