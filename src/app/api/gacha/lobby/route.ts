import { NextRequest, NextResponse } from "next/server";
import { MEMBERS } from "@/constants/members";
import { claimMember, isValidClientId } from "@/lib/memberClaim";
import { isAdminAuthorized } from "@/lib/gachaServer";
import { addLobbyChat, cleanChatText, getLobbyChat, getLobbyPositions, setLobbyPos } from "@/lib/lobbyHub";

export const dynamic = "force-dynamic";

/** GET ?since=<ts> → 로비 위치 + since 이후 채팅 */
export async function GET(request: NextRequest) {
  const since = Number(new URL(request.url).searchParams.get("since")) || 0;
  const now = Date.now();
  return NextResponse.json(
    { success: true, serverNow: now, positions: getLobbyPositions(now), chat: getLobbyChat(since, now) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** POST {action: move|chat, member, cid, ...} — 이 기기가 잡고 있는 멤버로만 움직이고 말할 수 있다 (관리자 예외) */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const member = String(body?.member || "");
  if (!MEMBERS.some((m) => m.name === member)) {
    return NextResponse.json({ success: false, message: "멤버를 먼저 선택하세요." }, { status: 400 });
  }
  const admin = isAdminAuthorized(request, body);
  if (!admin && (!isValidClientId(body?.cid) || !claimMember(member, body.cid).ok)) {
    return NextResponse.json({ success: false, message: `${member}님은 다른 기기에서 접속 중이에요.` }, { status: 409 });
  }
  const now = Date.now();
  if (body?.action === "move") {
    const x = Number(body.x), z = Number(body.z), yaw = Number(body.yaw) || 0;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return NextResponse.json({ success: false }, { status: 400 });
    setLobbyPos(member, x, z, yaw, now);
    return NextResponse.json({ success: true });
  }
  if (body?.action === "chat") {
    const text = cleanChatText(body.text);
    if (!text) return NextResponse.json({ success: false, message: "내용을 입력하세요." }, { status: 400 });
    const msg = addLobbyChat(member, text, now);
    if (!msg) return NextResponse.json({ success: false, message: "너무 빨라요. 잠시 후 다시 보내주세요." }, { status: 429 });
    return NextResponse.json({ success: true, message: msg });
  }
  return NextResponse.json({ success: false }, { status: 400 });
}
