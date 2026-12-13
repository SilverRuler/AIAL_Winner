import { randomInt } from "crypto";
import { NextRequest } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { isMemberName, jsonNoStore } from "@/lib/arcade";
import { isAdminAuthorized } from "@/lib/gachaServer";
import { getOrInitYchaProfile } from "@/lib/ychaServer";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  if (!isAdminAuthorized(request, body)) {
    return jsonNoStore({ success: false, message: "관리자 권한이 필요합니다." }, 401);
  }

  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: "DB 연결 실패" }, 500);

  const action = String(body?.action || "");
  const now = Date.now();

  if (action === "add_notice") {
    const title = String(body?.title || "").trim().slice(0, 80);
    const content = String(body?.body || "").trim().slice(0, 800);
    const pinned = Boolean(body?.pinned);
    if (!title || !content) {
      return jsonNoStore({ success: false, message: "제목과 내용을 모두 입력하세요." }, 400);
    }
    const id = `ynotice_${now}_${randomInt(1000, 9999)}`;
    await db.collection("ycha_notices").insertOne({
      _id: id as any,
      id,
      title,
      body: content,
      pinned,
      createdAt: now,
    });
    return jsonNoStore({ success: true, id, message: "Y챠 공지사항이 등록되었습니다." });
  }

  if (action === "delete_notice") {
    const id = String(body?.id || "").trim();
    if (!id) return jsonNoStore({ success: false, message: "공지 ID가 필요합니다." }, 400);
    await db.collection("ycha_notices").deleteOne({ _id: id as any });
    return jsonNoStore({ success: true, message: "공지사항이 삭제되었습니다." });
  }

  if (action === "grant_points") {
    const target = String(body?.targetMember || "");
    const delta = Math.floor(Number(body?.delta) || 0);
    if (!isMemberName(target)) return jsonNoStore({ success: false, message: "유효하지 않은 멤버입니다." }, 400);
    if (!delta || Math.abs(delta) > 100_000) {
      return jsonNoStore({ success: false, message: "포인트 증감량은 ±100,000 이내여야 합니다." }, 400);
    }
    const profile = await getOrInitYchaProfile(db, target);
    const nextPts = Math.max(0, (profile.points || 0) + delta);
    await db.collection("ycha_profiles").updateOne(
      { _id: target as any },
      { $set: { member: target, points: nextPts, updatedAt: now } },
      { upsert: true }
    );
    await db.collection("ycha_logs").insertOne({
      _id: `ylog_${now}_${randomInt(1000, 9999)}` as any,
      member: target,
      text: `🛠️ 관리자가 ${target}님에게 Y포인트 ${delta >= 0 ? "+" : ""}${delta} pt 조정 (현재 ${nextPts} pt)`,
      tier: null,
      createdAt: now,
    });
    return jsonNoStore({ success: true, points: nextPts, message: `${target}님 Y포인트 ${delta >= 0 ? "+" : ""}${delta} pt 적용 (보유 ${nextPts} pt)` });
  }

  return jsonNoStore({ success: false, message: "지원하지 않는 관리자 명령입니다." }, 400);
}
