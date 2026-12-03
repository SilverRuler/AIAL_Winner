import { NextRequest, NextResponse } from "next/server";
import { MEMBERS } from "@/constants/members";
import { claimMember, getClaimedMembers, isValidClientId, releaseMember } from "@/lib/memberClaim";

export const dynamic = "force-dynamic";

/** POST {action: claim|release, member, cid} — release 는 sendBeacon(text/plain) 으로도 온다 */
export async function POST(request: NextRequest) {
  let body: any = {};
  try {
    body = JSON.parse(await request.text());
  } catch {
    /* 빈 본문 */
  }
  const cid = body?.cid;
  const member = String(body?.member || "");
  if (!isValidClientId(cid) || !MEMBERS.some((m) => m.name === member)) {
    return NextResponse.json({ success: false, message: "잘못된 요청" }, { status: 400 });
  }
  if (body?.action === "release") {
    releaseMember(member, cid);
    return NextResponse.json({ success: true, ok: true });
  }
  const r = claimMember(member, cid);
  return NextResponse.json({
    success: true,
    ok: r.ok,
    claimedMembers: getClaimedMembers(cid),
    ...(r.ok ? {} : { message: `${member}님은 지금 다른 기기에서 접속 중이라 선택할 수 없어요.` }),
  });
}
