import { NextRequest, NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { MEMBERS } from "@/constants/members";
import { isAdminAuthorized, kstDateString } from "@/lib/gachaServer";

export const dynamic = "force-dynamic";

/**
 * 관리자 전용: 멤버별 미니게임 "하루 이용 제한" 조회/초기화
 *  - 제한은 gacha_daily_limits 에 `${member}__${type}__${KST날짜}` 문서로 쌓이므로, 오늘 문서를 지우면 즉시 초기화된다.
 *  - 777(slot)·룰렛은 하루 제한이 없다.
 */
const GAME_QUOTAS: Record<string, { type: string; label: string; limit: number }[]> = {
  janken: [{ type: "janken_plays", label: "참여", limit: 5 }],
  pachinko: [
    { type: "pachinko_balls", label: "구슬 구매", limit: 30 },
    { type: "pachinko_launches", label: "발사", limit: 20 },
  ],
  holdem: [
    { type: "holdem_hands", label: "판수", limit: 20 },
    { type: "holdem_buy", label: "칩 구매(가챠권)", limit: 5 },
  ],
  darts: [{ type: "darts_plays", label: "판수", limit: 5 }],
  hockey: [{ type: "hockey_ai", label: "AI 대전", limit: 5 }],
  hoops: [{ type: "hoops_plays", label: "판수", limit: 5 }],
  pool: [{ type: "pool_plays", label: "판수", limit: 5 }],
  blackjack: [{ type: "blackjack_hands", label: "판수", limit: 15 }],
  matgo: [{ type: "matgo_plays", label: "판수", limit: 5 }],
  alkkagi: [{ type: "alkkagi_plays", label: "판수", limit: 5 }],
  seotda: [{ type: "seotda_plays", label: "판수", limit: 15 }],
  mahjong: [{ type: "mahjong_plays", label: "판수", limit: 15 }],
  medal: [
    { type: "medal_buy", label: "메달 구매(가챠권)", limit: 3 },
    { type: "medal_prize", label: "상품 당첨", limit: 8 },
  ],
  ladder: [{ type: "ladder_bets", label: "가챠권 사다리", limit: 10 }],
};

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  if (!isAdminAuthorized(request, body)) {
    return NextResponse.json({ success: false, message: "관리자만 사용할 수 있습니다." }, { status: 401 });
  }
  const member = String(body?.member || "");
  const game = String(body?.game || "");
  const action = body?.action === "reset" ? "reset" : "status";
  if (!MEMBERS.some((m) => m.name === member)) {
    return NextResponse.json({ success: false, message: "멤버를 먼저 선택하세요." }, { status: 400 });
  }
  const quotas = GAME_QUOTAS[game];
  if (!quotas) {
    return NextResponse.json({ success: true, member, game, quotas: [], message: "이 게임은 하루 이용 제한이 없습니다." });
  }
  const db = await getDatabase();
  if (!db) return NextResponse.json({ success: false, message: "DB 연결 실패" }, { status: 500 });
  const coll = db.collection("gacha_daily_limits");
  const date = kstDateString(Date.now());
  const ids = quotas.map((q) => `${member}__${q.type}__${date}`);
  const docs = (await coll.find({ _id: { $in: ids as any[] } }).toArray()) as any[];
  const usedOf = (id: string) => Math.max(0, Number(docs.find((d) => d._id === id)?.count) || 0);
  const before = quotas.map((q, i) => ({ type: q.type, label: q.label, limit: q.limit, used: usedOf(ids[i]) }));
  if (action === "status") return NextResponse.json({ success: true, member, game, date, quotas: before });

  await coll.deleteMany({ _id: { $in: ids as any[] } });
  console.log(`[quota-reset] ${date} ${member} ${game}:`, before.map((q) => `${q.type}=${q.used}`).join(", "));
  return NextResponse.json({
    success: true,
    member,
    game,
    date,
    before,
    quotas: quotas.map((q) => ({ type: q.type, label: q.label, limit: q.limit, used: 0 })),
    message: `${member}님의 오늘 이용 제한을 초기화했습니다.`,
  });
}
