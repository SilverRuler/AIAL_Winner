import { loadCutRopes } from '@/lib/cutRope';
import { archiveOldGachaLogsSoon, LOG_MACHINE_VIEW_MAX } from '@/lib/gachaLogArchive';
import { NextRequest, NextResponse } from 'next/server';
import { getClaimedMembers } from '@/lib/memberClaim';
import { getDatabase } from '@/lib/mongodb';
import { MEMBERS } from '@/constants/members';
import {
  getAllMachineStates,
  getAllMemberTicketBalances,
  getGachaMachineOps,
  getNextScheduledResetInfo,
  getPachinkoLock,
  isAdminAuthorized,
  kstDateString,
  sanitizeMachineForClient,
} from '@/lib/gachaServer';
import { PACHINKO_DAILY_LAUNCH_LIMIT } from '@/app/api/gacha/pachinko/route';
import { resolveReservations } from '@/lib/gachaReservation';
import { getGachaSharedRaw } from '@/lib/gachaStateCache';
import { formatMinigameWin, formatWin, STATE_LITE_WINS } from '@/lib/gachaWinFeed';
import {
  buildGachaPageLabel,
  getActivePresenceCount,
  recordPresence,
  getGachaViewers,
} from '@/lib/presence';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const t0 = Date.now();
  const tm: Record<string, number> = {};
  const timed = <T,>(k: string, p: Promise<T>) => p.then((v) => ((tm[k] = Date.now() - t0), v));
  try {
    const db = await getDatabase();
    if (!db) {
      return NextResponse.json(
        { success: false, message: '데이터베이스 연결 실패' },
        { status: 500 }
      );
    }

    const { searchParams } = new URL(request.url);
    const qMember = (searchParams.get('member') || '').trim();
    const qMachineRaw = searchParams.get('machine');
    const qMachineIdx =
      qMachineRaw !== null && /^\d+$/.test(qMachineRaw) ? Number(qMachineRaw) : undefined;
    const qEngine = (searchParams.get('engine') || '').trim() || 'Gacha';
    const logFilter =
      qMachineIdx !== undefined ? { 'meta.machineIndex': qMachineIdx } : {};

    // 무거운 공용 데이터(전체 당첨·신청·교환·식사배틀 승점·미니게임 당첨·전체 로그)는 3초 공유 캐시 (src/lib/gachaStateCache.ts)
    const [
      machines,
      ticketsByMember,
      shared,
      machineOps,
      recentLogsRaw,
      totalLogCount,
      pachinkoLock,
    ] = await Promise.all([
      timed('machines', getAllMachineStates(db)),
      timed('tickets', getAllMemberTicketBalances(db)),
      timed('shared', getGachaSharedRaw(db)),
      timed('ops', getGachaMachineOps(db)),
      db
        .collection('gacha_logs')
        .find(
          logFilter,
          {
            projection: {
              id: 1,
              type: 1,
              member: 1,
              message: 1,
              createdAt: 1,
              'meta.machineIndex': 1,
            },
          }
        )
        .sort({ createdAt: -1, _id: -1 })
        .limit(10)
        .toArray(),
      qMachineIdx !== undefined ? db.collection('gacha_logs').countDocuments(logFilter) : Promise.resolve(-1),
      timed('plock', getPachinkoLock(db)),
    ]);
    const tQueries = Date.now();
    const {
      allWinsRaw,
      validAppsRaw,
      solExchangesRaw,
      mealWinDocs,
      mealRewardApps,
      winExchanges,
      minigameWinLogs,
      allRecentLogsRaw,
      allTotalLogCount: allTotalLogCountShared,
      seasonDoc,
    } = shared;
    const allTotalLogCount = allTotalLogCountShared;

    const now = Date.now();
    // 파친코 하루 발사(이용) 한도 — 새로고침/다른 게임판 이동 후 재진입 시에도 클라이언트가
    // "오늘 이미 한도를 다 썼는지"를 즉시 알 수 있어야, 매 재진입마다 1회씩 더 쏘는 것을
    // 허용해버리는 문제(발사 실패 응답을 받기 전까지는 버튼이 활성 상태로 남아있던 버그)를 막을 수 있다.
    let pachinkoDailyLaunch: { used: number; limit: number } | null = null;
    if (qMember) {
      const docId = `${qMember}__pachinko_launches__${kstDateString(now)}`;
      const quotaDoc = (await db
        .collection('gacha_daily_limits')
        .findOne({ _id: docId as any })) as any;
      pachinkoDailyLaunch = {
        used: Math.max(0, Number(quotaDoc?.count) || 0),
        limit: PACHINKO_DAILY_LAUNCH_LIMIT,
      };
    }


    // 멤버별 총 가챠 성공 수 / 기신청 수 / 남은 신청 가능 수 집계
    const actualWinsByMember: Record<string, number> = {};
    const lastWinDateByMember: Record<string, string> = {};
    for (const doc of allWinsRaw as any[]) {
      const m = doc.member;
      if (!m) continue;
      actualWinsByMember[m] = (actualWinsByMember[m] || 0) + 1;
      if (!lastWinDateByMember[m] && doc.createdAt) {
        lastWinDateByMember[m] = new Date(doc.createdAt + 9 * 3600 * 1000)
          .toISOString()
          .replace('T', ' ')
          .substring(0, 16);
      }
    }

    const roundSol = (v: number) => Math.round(v * 1e6) / 1e6;
    // 가챠 시즌2 (2026-12-03): 이전 시즌 SOL 은 시즌1 기록으로만 보관(지급·교환 대상 아님) → 신청 가능 SOL 은 현재 시즌 당첨·신청·교환만 집계
    const solSeasonStartAt = Number(seasonDoc?.startAt) || 0;
    const inSolSeason = (d: any) => (Number(d?.createdAt) || 0) >= solSeasonStartAt;
    const usedWinsByMember: Record<string, number> = {};
    const usedGachaSolByMember: Record<string, number> = {};
    for (const app of validAppsRaw as any[]) {
      if (app.member && inSolSeason(app)) {
        usedWinsByMember[app.member] =
          (usedWinsByMember[app.member] || 0) + (Number(app.requestedWins) || 0);
        const appSol =
          typeof app.rewardAmount === 'number'
            ? app.rewardAmount
            : roundSol((Number(app.requestedWins) || 0) * 0.01);
        usedGachaSolByMember[app.member] = roundSol(
          (usedGachaSolByMember[app.member] || 0) + appSol
        );
      }
    }
    for (const ex of solExchangesRaw as any[]) {
      if (ex.member && inSolSeason(ex)) {
        usedGachaSolByMember[ex.member] = roundSol(
          (usedGachaSolByMember[ex.member] || 0) + (Number(ex.solUsed) || 0)
        );
      }
    }

    // 멤버별 총 획득 SOL 및 남은 신청 가능 SOL 집계
    const totalGachaSolByMember: Record<string, number> = {};
    for (const doc of allWinsRaw as any[]) {
      if (!doc?.member || !inSolSeason(doc)) continue;
      const amt = typeof doc.rewardAmount === 'number' ? doc.rewardAmount : 0.01;
      totalGachaSolByMember[doc.member] = roundSol(
        (totalGachaSolByMember[doc.member] || 0) + amt
      );
    }
    const availableGachaSolByMember: Record<string, number> = {};
    for (const m of MEMBERS) {
      const earned = totalGachaSolByMember[m.name] || 0;
      const used = usedGachaSolByMember[m.name] || 0;
      availableGachaSolByMember[m.name] = Math.max(0, roundSol(earned - used));
    }

    // 🏆 시즌 구분 (2026-12-03 가챠 시즌2): 시즌 시작 이후 당첨/도전만 현재 시즌 기록. 이전 기록은 시즌1 탭
    const seasonStartAt = Number(seasonDoc?.startAt) || 0;
    const seasonNo = Number(seasonDoc?.season) || 1;
    const baselinePlayed: Record<string, number> = seasonDoc?.baselinePlayed || {};
    const seasonWinsByMember: Record<string, number> = {};
    const prevWinsByMember: Record<string, number> = {};
    const seasonLastWin: Record<string, string> = {};
    // 12-07: 명예의 전당에 🌈 무지개 · ✨ 황금 상품 수 함께 표시 (시즌별)
    const rareBy: Record<'cur' | 'prev', Record<string, { rainbow: number; gold: number }>> = { cur: {}, prev: {} };
    for (const doc of allWinsRaw as any[]) {
      if (!doc?.member) continue;
      if (doc.rarity === 'rainbow' || doc.rarity === 'gold') {
        const bucket = rareBy[(doc.createdAt || 0) >= seasonStartAt ? 'cur' : 'prev'];
        const e = (bucket[doc.member] ||= { rainbow: 0, gold: 0 });
        e[doc.rarity as 'rainbow' | 'gold']++;
      }
      if ((doc.createdAt || 0) >= seasonStartAt) {
        seasonWinsByMember[doc.member] = (seasonWinsByMember[doc.member] || 0) + 1;
        if (!seasonLastWin[doc.member] && doc.createdAt) seasonLastWin[doc.member] = new Date(doc.createdAt + 9 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 16);
      } else prevWinsByMember[doc.member] = (prevWinsByMember[doc.member] || 0) + 1;
    }
    const sortStats = (a: { totalWins: number; totalSubmissions: number }, b: { totalWins: number; totalSubmissions: number }) =>
      b.totalWins !== a.totalWins ? b.totalWins - a.totalWins : b.totalSubmissions - a.totalSubmissions;
    const prevSeasonWinStats = seasonStartAt
      ? MEMBERS.map((m) => {
          const totalWins = prevWinsByMember[m.name] || 0;
          const totalSubmissions = Number(baselinePlayed[m.name]) || 0;
          return { member: m.name, totalSubmissions, totalWins, usedWins: 0, availableWins: 0, winRate: totalSubmissions > 0 ? Math.min(100, Math.round((totalWins / totalSubmissions) * 100)) : 0, rainbow: rareBy.prev[m.name]?.rainbow || 0, gold: rareBy.prev[m.name]?.gold || 0 };
        }).sort(sortStats)
      : [];

    const gachaWinStats = MEMBERS.map((m) => {
      const totalWins = seasonStartAt ? seasonWinsByMember[m.name] || 0 : actualWinsByMember[m.name] || 0;
      const totalSubmissions = Math.max(0, (ticketsByMember[m.name]?.totalPlayed || 0) - (seasonStartAt ? Number(baselinePlayed[m.name]) || 0 : 0));
      const usedWins = usedWinsByMember[m.name] || 0;
      const availableWins = Math.max(0, totalWins - usedWins);
      const winRate =
        totalSubmissions > 0 ? Math.min(100, Math.round((totalWins / totalSubmissions) * 100)) : 0;
      return {
        member: m.name,
        totalSubmissions,
        totalWins,
        usedWins,
        availableWins,
        winRate,
        lastWinDate: seasonStartAt ? seasonLastWin[m.name] : lastWinDateByMember[m.name],
        rainbow: (seasonStartAt ? rareBy.cur : { ...rareBy.prev })[m.name]?.rainbow || 0,
        gold: (seasonStartAt ? rareBy.cur : { ...rareBy.prev })[m.name]?.gold || 0,
      };
    }).sort(sortStats);

    // 식사배틀 승점 ↔ 가챠권 교환 현황 집계
    const mealWinsByMember: Record<string, number> = {};
    for (const d of mealWinDocs as any[]) {
      if (d.member) mealWinsByMember[d.member] = (mealWinsByMember[d.member] || 0) + 1;
    }
    const mealRewardUsedByMember: Record<string, number> = {};
    for (const a of mealRewardApps as any[]) {
      if (a.member) {
        mealRewardUsedByMember[a.member] =
          (mealRewardUsedByMember[a.member] || 0) + (Number(a.requestedWins) || 0);
      }
    }
    const exchangedWinsByMember: Record<string, number> = {};
    for (const ex of winExchanges as any[]) {
      if (ex.member) {
        exchangedWinsByMember[ex.member] =
          (exchangedWinsByMember[ex.member] || 0) + (Number(ex.winsUsed) || 1);
      }
    }
    const mealWinSummaryByMember: Record<
      string,
      { actualWins: number; rewardUsedWins: number; exchangedWins: number; availableMealWins: number }
    > = {};
    for (const m of MEMBERS) {
      const actualWins = mealWinsByMember[m.name] || 0;
      const rewardUsedWins = mealRewardUsedByMember[m.name] || 0;
      const exchangedWins = exchangedWinsByMember[m.name] || 0;
      mealWinSummaryByMember[m.name] = {
        actualWins,
        rewardUsedWins,
        exchangedWins,
        availableMealWins: actualWins - rewardUsedWins - exchangedWins,
      };
    }

    // lite=1 (gacha2 웹): 최근 몇 건만 + 전체 건수. 전체 목록은 /api/gacha/wins 에서 페이지 단위로.
    // lite 가 아니면(옛 위너 /gacha 페이지) 예전처럼 전체를 보낸다.
    const lite = searchParams.get('lite') === '1';
    const recentWins = (lite ? allWinsRaw.slice(0, STATE_LITE_WINS) : allWinsRaw).map(formatWin);
    const minigameWins = (lite ? (minigameWinLogs as any[]).slice(0, STATE_LITE_WINS) : (minigameWinLogs as any[])).map(formatMinigameWin);
    const winsFeedTotal = allWinsRaw.length + (minigameWinLogs as any[]).length;
    const unclaimedWins = lite
      ? undefined
      : allWinsRaw.filter((d: any) => (d.claimStatus || 'unclaimed') === 'unclaimed').map(formatWin);

    // 다음 순번 예약 대기열 진행 (락 해제 시 예약자에게 시작권 부여) + 요청자 접속 흔적 갱신
    const tBeforeResv = Date.now();
    const reservations = await resolveReservations(db, machines as any, {
      now,
      touchMember: qMember && MEMBERS.some((m) => m.name === qMember) ? qMember : undefined,
      suspendedMachines: machineOps.suspendedMachines || [],
      allSuspended: machineOps.suspended,
    }).catch((e) => {
      console.warn('resolveReservations failed:', e);
      return {} as Record<number, unknown>;
    });

    const tResv = Date.now() - tBeforeResv;
    const isAdminReq = isAdminAuthorized(request);
    const suspendedSet = new Set(machineOps.suspendedMachines || []);
    const sanitizedMachines = machines.map((m) => {
      const sanitized = sanitizeMachineForClient(m);
      if ((machineOps.suspended || suspendedSet.has(m.machineIndex)) && !isAdminReq) {
        return {
          ...sanitized,
          items: [],
          lock: {
            active: false,
            member: null,
            turnId: null,
            startedAt: null,
            expiresAt: null,
          },
        };
      }
      return sanitized;
    });

    const qPlaying =
      searchParams.get('playing') === '1' &&
      !machineOps.suspended &&
      !(qMachineIdx !== undefined && suspendedSet.has(qMachineIdx));
    recordPresence(request, {
      area: 'gacha',
      engine: qEngine,
      machineIndex: qMachineIdx,
      member: qMember || undefined,
      isPlaying: qPlaying,
      view: (searchParams.get('view') || '').trim() || undefined,
      page: buildGachaPageLabel(qEngine, qMachineIdx, machineOps.suspended),
      clientId: searchParams.get('cid') || undefined,
    });
    const activeUsersCount = getActivePresenceCount();

    const nowMs = Date.now();
    const nextReset = getNextScheduledResetInfo(nowMs);
    const formatLogDoc = (doc: any) => ({
      id: doc.id || String(doc._id),
      type: doc.type || 'info',
      member: doc.member || 'SYSTEM',
      message: doc.message || '',
      createdAt: typeof doc.createdAt === 'number' ? doc.createdAt : 0,
      machineIndex:
        typeof doc.meta?.machineIndex === 'number' ? doc.meta.machineIndex : undefined,
    });
    const recentLogs = (recentLogsRaw as any[]).map(formatLogDoc);
    const totalLogCountOut = totalLogCount >= 0 ? Math.min(LOG_MACHINE_VIEW_MAX, totalLogCount) : allTotalLogCount;
    // 🗂️ 12-07: 3일 지난 로그는 보관함으로 (10분에 한 번, 응답은 기다리지 않음)
    archiveOldGachaLogsSoon(db, nowMs);
    const allRecentLogs = (allRecentLogsRaw as any[]).map(formatLogDoc);

    // 🧵 12-07 대형 뽑기 줄 끊기: 줄 체력 (기계 위 게이지 — 구경만 해도 항상 보임)
    let cutRopes: Record<number, any> = {};
    try {
      if (db) cutRopes = await loadCutRopes(db, nowMs);
    } catch {}

    return NextResponse.json(
      {
        success: true,
        serverNow: nowMs,
        cutRopes,
        activeUsersCount,
        viewers: getGachaViewers(),
        claimedMembers: getClaimedMembers(searchParams.get('cid')),
        nextResetAt: nextReset.nextResetAt,
        nextResetLabel: nextReset.nextResetLabel,
        machineOps,
        pachinkoLock,
        pachinkoDailyLaunch,
        machine: sanitizedMachines[0],
        machines: sanitizedMachines,
        reservations,
        ticketsByMember,
        unclaimedWins,
        recentWins,
        minigameWins,
        winsFeedTotal,
        recentLogs,
        recentLogsMachineIndex: qMachineIdx ?? null,
        totalLogCount: totalLogCountOut,
        allRecentLogs,
        allTotalLogCount,
        gachaWinStats,
        gachaSeason: { season: seasonNo, startAt: seasonStartAt, prevSeasonWinStats },
        usedWinsByMember,
        availableGachaSolByMember,
        mealWinSummaryByMember,
      },
      {
        headers: {
          'Cache-Control': 'private, no-cache, no-store, must-revalidate',
          // 느려질 때 원인 확인용 (브라우저 개발자도구 Network → Timing 에 표시)
          'Server-Timing': [
            ...Object.entries(tm).map(([k, v]) => `${k};dur=${v}`),
            `queries;dur=${tQueries - t0}`,
            `resv;dur=${tResv}`,
            `total;dur=${Date.now() - t0}`,
          ].join(', '),
        },
      }
    );
  } catch (error: any) {
    console.error('Failed to get gacha state:', error);
    return NextResponse.json(
      { success: false, message: '가챠 상태 조회 실패', error: error.message },
      { status: 500 }
    );
  }
}
