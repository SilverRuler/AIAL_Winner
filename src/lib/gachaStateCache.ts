import type { Db } from 'mongodb';

/**
 * 🚀 /api/gacha/state 공용 데이터 캐시 (12-03)
 *  - 모든 클라이언트가 1~2초마다 폴링하는데, 매번 전체 당첨 기록·신청·교환·로그를 다시 읽어 응답이 2~7초까지 느려졌다.
 *  - 멤버와 무관한 무거운 조회만 짧게(3초) 캐시하고, 동시에 들어온 요청은 진행 중인 조회 하나를 함께 기다린다.
 *  - 가챠 로그가 기록될 때(recordGachaLog) 바로 무효화 → 당첨·교환 등은 다음 폴링에 즉시 반영된다.
 *  - 기계 상태·티켓·락·예약·접속자·멤버별 한도는 캐시하지 않는다 (state route 에서 매번 조회).
 */
const TTL_MS = 3000;

export interface GachaSharedRaw {
  allWinsRaw: any[];
  validAppsRaw: any[];
  solExchangesRaw: any[];
  mealWinDocs: any[];
  mealRewardApps: any[];
  winExchanges: any[];
  minigameWinLogs: any[];
  allRecentLogsRaw: any[];
  allTotalLogCount: number;
  /** 가챠 시즌 정보 { season, startAt, baselinePlayed } (gacha_seasons.current) */
  seasonDoc: any;
}

const g = globalThis as unknown as {
  __aialGachaStateCache?: { value: GachaSharedRaw | null; at: number; version: number; pending: Promise<GachaSharedRaw> | null; pendingVersion: number };
};
function slot() {
  if (!g.__aialGachaStateCache) g.__aialGachaStateCache = { value: null, at: 0, version: 0, pending: null, pendingVersion: -1 };
  return g.__aialGachaStateCache;
}

/** 당첨·로그·교환 등이 바뀌었을 때 호출 → 다음 요청은 새로 읽는다 */
export function invalidateGachaStateCache() {
  const s = slot();
  s.version += 1;
  s.value = null;
}

async function loadShared(db: Db): Promise<GachaSharedRaw> {
  const logProjection = { id: 1, type: 1, member: 1, message: 1, createdAt: 1, 'meta.machineIndex': 1 };
  const [
    allWinsRaw,
    validAppsRaw,
    solExchangesRaw,
    mealWinDocs,
    mealRewardApps,
    winExchanges,
    minigameWinLogs,
    allRecentLogsRaw,
    allTotalLogCount,
    seasonDoc,
  ] = await Promise.all([
    db.collection('gacha_wins').find({}).sort({ createdAt: -1 }).toArray(),
    db.collection('gacha_reward_applications').find({ status: { $ne: 'rejected' } }).toArray(),
    db.collection('gacha_sol_exchanges').find({}, { projection: { member: 1, solUsed: 1, createdAt: 1 } }).toArray(),
    db.collection('meals').find({ isWinner: true }, { projection: { member: 1 } }).toArray(),
    db.collection('reward_applications').find({ status: { $ne: 'rejected' } }, { projection: { member: 1, requestedWins: 1 } }).toArray(),
    db.collection('gacha_win_exchanges').find({}, { projection: { member: 1, winsUsed: 1 } }).toArray(),
    // 12-07: 3일 지난 로그는 gacha_logs_archive 로 옮겨지므로 미니게임 당첨은 두 곳에서 모아 최근 300건
    Promise.all((['gacha_logs', 'gacha_logs_archive'] as const).map((COL) =>
db
      .collection(COL)
      .find(
        {
          $or: [
            { type: 'janken', 'meta.outcome': 'win' },
            { type: 'pachinko', 'meta.won': true },
            { type: 'roulette', 'meta.actualDelta': { $gt: 0 } },
          ],
        },
        { projection: { id: 1, type: 1, member: 1, meta: 1, createdAt: 1 } }
      )
      .sort({ createdAt: -1 })
      .limit(300)
      .toArray()
    )).then(([a, b]) => [...a, ...b].sort((x: any, y: any) => (y.createdAt || 0) - (x.createdAt || 0)).slice(0, 300)),
    db.collection('gacha_logs').find({}, { projection: logProjection }).sort({ createdAt: -1, _id: -1 }).limit(10).toArray(),
    db.collection('gacha_logs').estimatedDocumentCount(),
    db.collection('gacha_seasons').findOne({ _id: 'current' as any }),
  ]);
  return { allWinsRaw, validAppsRaw, solExchangesRaw, mealWinDocs, mealRewardApps, winExchanges, minigameWinLogs, allRecentLogsRaw, allTotalLogCount, seasonDoc: seasonDoc as any };
}

export async function getGachaSharedRaw(db: Db, now = Date.now()): Promise<GachaSharedRaw> {
  const s = slot();
  if (s.value && now - s.at < TTL_MS) return s.value;
  if (s.pending && s.pendingVersion === s.version) return s.pending;
  const version = s.version;
  const p = loadShared(db)
    .then((v) => {
      // 조회 도중 무효화됐으면 결과는 이 요청에만 쓰고 캐시에는 넣지 않는다
      if (s.version === version) {
        s.value = v;
        s.at = Date.now();
      }
      return v;
    })
    .finally(() => {
      if (s.pending === p) s.pending = null;
    });
  s.pending = p;
  s.pendingVersion = version;
  return p;
}
