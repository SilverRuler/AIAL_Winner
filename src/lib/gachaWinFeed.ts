/**
 * 🏆 "최근 UFO 가챠 당첨 현황" 피드 (12-04)
 *  - /api/gacha/state 가 전체 당첨 기록(수백 건, 380KB+)을 2초마다 모든 접속자에게 내려주던 것을
 *    lite 모드에서는 최근 몇 건만 보내고, 전체 목록은 /api/gacha/wins 에서 페이지 단위로 받는다.
 *  - 지갑 주소·메모는 공개 피드에 넣지 않는다.
 */
export const formatWin = (doc: any) => ({
  id: doc.id || doc._id.toString(),
  member: doc.member,
  boxId: doc.boxId,
  boxLabel: doc.boxLabel,
  colorTheme: doc.colorTheme,
  rewardType: doc.rewardType || 'SOL',
  rewardAmount: typeof doc.rewardAmount === 'number' ? doc.rewardAmount : 0.01,
  ...(doc.rarity === 'gold' || doc.rarity === 'rainbow' ? { rarity: doc.rarity } : {}),
  ...(doc.hasReplay ? { hasReplay: true, replayId: doc.replayId || doc.id } : {}),
  unboxed: Boolean(doc.unboxed),
  claimStatus: doc.claimStatus || 'unclaimed',
  createdAt: doc.createdAt || 0,
  claimedAt: doc.claimedAt,
});

// SOL 이 아닌 보상(가챠권·쇠구슬)으로 끝나는 미니게임 당첨 (gacha_logs 에서 당첨 건만)
export const formatMinigameWin = (doc: any) => {
  const m = doc.meta || {};
  let boxLabel = '';
  let rewardText = '';
  if (doc.type === 'janken') {
    boxLabel = '짱켄맨 승리';
    rewardText = `가챠권 +${Number(m.ticketsAwarded) || 0}장`;
  } else if (doc.type === 'pachinko') {
    boxLabel = `파친코 대당첨 ${Array.isArray(m.reels) ? m.reels.join('') : ''}`.trim();
    rewardText = `보너스 구슬 ${Number(m.bonusBalls) || 0}개`;
  } else {
    boxLabel = m.resultType === 'double' ? '룰렛 전액 2배' : '룰렛 당첨';
    rewardText = `가챠권 +${Number(m.actualDelta) || 0}장`;
  }
  return {
    id: doc.id || String(doc._id),
    member: doc.member,
    boxLabel,
    rewardText,
    source: doc.type,
    createdAt: typeof doc.createdAt === 'number' ? doc.createdAt : 0,
  };
};

/** lite state 에 실어 보내는 최근 건수 (SOL 당첨·미니게임 당첨 각각) */
export const STATE_LITE_WINS = 24;
