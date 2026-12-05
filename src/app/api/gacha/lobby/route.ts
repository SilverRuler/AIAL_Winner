import { NextRequest, NextResponse } from "next/server";
import { MEMBERS } from "@/constants/members";
import { claimMember, isValidClientId } from "@/lib/memberClaim";
import { isAdminAuthorized } from "@/lib/gachaServer";
import { addLobbyChat, addLobbyEmote, cleanChatText, getLobbyChat, getLobbyEmotes, getLobbyPositions, setLobbyPos } from "@/lib/lobbyHub";

export const dynamic = "force-dynamic";

/** GET ?since=<ts>[&lite=1] → 로비 위치 + since 이후 채팅 (lite: 게임 화면용 — 위치 생략) */
export async function GET(request: NextRequest) {
  const sp = new URL(request.url).searchParams;
  const since = Number(sp.get("since")) || 0;
  const lite = sp.get("lite") === "1";
  const now = Date.now();
  return NextResponse.json(
    { success: true, serverNow: now, positions: lite ? [] : getLobbyPositions(now), chat: getLobbyChat(since, now), emotes: lite ? [] : getLobbyEmotes(now) },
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
  if (body?.action === "emote") {
    const e = addLobbyEmote(member, String(body.emote || ""), now);
    if (!e) return NextResponse.json({ success: false, message: "잠시 후 다시 해주세요." }, { status: 429 });
    return NextResponse.json({ success: true, emote: e });
  }
  if (body?.action === "chat") {
    let text = cleanChatText(body.text);
    // 12-05: 관리자 전체 공지 "/전체 내용" — 로비·게임 화면 모두 왼쪽 위에 뜬다
    let broadcast = false;
    const bc = /^\/전체(?:\s+|$)(.*)$/.exec(text);
    if (bc) {
      if (!admin) return NextResponse.json({ success: false, message: "전체 채팅(/전체)은 관리자만 쓸 수 있어요." }, { status: 403 });
      text = bc[1].trim();
      broadcast = true;
    }
    if (!text) return NextResponse.json({ success: false, message: "내용을 입력하세요." }, { status: 400 });
    // 12-05: 게임 중인 사람에게 말 걸기 — 그 사람 게임 화면에도 표시
    const to = !broadcast && typeof body?.to === "string" && body.to !== member && MEMBERS.some((m) => m.name === body.to) ? body.to : undefined;
    const msg = addLobbyChat(member, text, now, false, { to, broadcast });
    if (!msg) return NextResponse.json({ success: false, message: "너무 빨라요. 잠시 후 다시 보내주세요." }, { status: 429 });
    return NextResponse.json({ success: true, message: msg });
  }
  return NextResponse.json({ success: false }, { status: 400 });
}
