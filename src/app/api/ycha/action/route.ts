import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { arcadeAuth, jsonNoStore } from '@/lib/arcade';
import { YCHA_CARDS, YCHA_PACKS, YCHA_SETS, type YchaPackKey } from '@/lib/ychaCatalog';
import { computeUnlockedAchIds, getOrInitYchaProfile } from '@/lib/ychaServer';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;

  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);

  const member = auth.member;
  const action = String(body?.action || '');
  const now = Date.now();
  const profile = await getOrInitYchaProfile(db, member);

  if (action === 'unlock_pack') {
    const packId = String(body?.packId || '') as YchaPackKey;
    const pack = YCHA_PACKS.find((p) => p.key === packId);
    if (!pack || pack.unlockCost <= 0) return jsonNoStore({ success: false, message: '해금 대상 팩이 아닙니다.' }, 400);
    if (profile.unlockedPacks.includes(packId)) return jsonNoStore({ success: true, unlockedPacks: profile.unlockedPacks, points: profile.points });
    if ((profile.points || 0) < pack.unlockCost) {
      return jsonNoStore({ success: false, message: `Y포인트가 부족합니다. (${pack.unlockCost} pt 필요)` }, 402);
    }
    const res = await db.collection('ycha_profiles').findOneAndUpdate(
      { _id: member as any, points: { $gte: pack.unlockCost } },
      { $inc: { points: -pack.unlockCost }, $addToSet: { unlockedPacks: packId }, $set: { updatedAt: now } },
      { returnDocument: 'after' }
    ) as any;
    if (!res) return jsonNoStore({ success: false, message: 'Y포인트가 부족합니다.' }, 402);
    return jsonNoStore({ success: true, unlockedPacks: res.unlockedPacks, points: res.points, message: `🔓 [${pack.title}] 해금 완료!` });
  }

  if (action === 'save_shelf') {
    const rawIds: string[] = Array.isArray(body?.shelfIds) ? body.shelfIds.map((x: unknown) => String(x)) : [];
    const valid = Array.from(new Set<string>(rawIds)).filter((id: string) => (profile.cards?.[id]?.count || 0) > 0).slice(0, 9);
    await db.collection('ycha_profiles').updateOne(
      { _id: member as any },
      { $set: { favoriteShelf: valid, updatedAt: now } }
    );
    return jsonNoStore({ success: true, favoriteShelf: valid });
  }

  if (action === 'equip_title') {
    const titleId = body?.titleId ? String(body.titleId) : null;
    if (titleId) {
      const unlockedAchs = computeUnlockedAchIds(profile);
      const completedSetTitles = YCHA_SETS.filter((s) => profile.claimedSets.includes(s.id)).map((s) => `set:${s.id}`);
      if (!unlockedAchs.includes(titleId) && !completedSetTitles.includes(titleId)) {
        return jsonNoStore({ success: false, message: '아직 해금하지 않은 칭호입니다.' }, 403);
      }
    }
    await db.collection('ycha_profiles').updateOne(
      { _id: member as any },
      { $set: { equippedTitleId: titleId, updatedAt: now } }
    );
    return jsonNoStore({ success: true, equippedTitleId: titleId });
  }

  if (action === 'challenge_score') {
    const score = Math.max(0, Math.min(1_000_000, Math.floor(Number(body?.score) || 0)));
    const nextBest = Math.max(profile.challengeBestScore || 0, score);
    await db.collection('ycha_profiles').updateOne(
      { _id: member as any },
      { $set: { challengeBestScore: nextBest, updatedAt: now }, $inc: { challengeTotalRuns: 1 } }
    );
    return jsonNoStore({ success: true, challengeBestScore: nextBest, challengeTotalRuns: (profile.challengeTotalRuns || 0) + 1 });
  }

  return jsonNoStore({ success: false, message: '알 수 없는 요청입니다.' }, 400);
}
