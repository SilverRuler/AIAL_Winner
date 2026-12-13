import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { MealEntry } from '@/types/meal';
import { evaluateSingleMeal, isNoPhotoMeal, SingleEvalResult } from '@/lib/mealEvaluator';

export const maxDuration = 900; // 2026-12-04: Mistral 재시도(최대 3회 × 300초) 대기

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { date, slot } = body;

    if (!date || !slot) {
      return NextResponse.json(
        { success: false, message: '평가할 날짜(date)와 식사 타임(slot)을 지정해주세요.' },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    let entries: MealEntry[] = [];

    if (db) {
      const rawEntries = await db
        .collection<MealEntry>('meals')
        .find({ date, slot })
        .toArray();

      entries = rawEntries.map((m: any) => ({
        ...m,
        id: m.id || m._id.toString(),
        _id: undefined,
      }));
    } else {
      if (Array.isArray(body.clientEntries)) {
        entries = body.clientEntries;
      }
    }

    if (!entries || entries.length === 0) {
      return NextResponse.json(
        { success: false, message: `${date} ${slot} 타임에 등록된 식사 사진이 없습니다.` },
        { status: 404 }
      );
    }

    // 1개만 등록된 경우: 단독 출품 우승
    if (entries.length === 1) {
      const soleEntry = entries[0];
      const { score, review } = await evaluateSingleMeal(slot, soleEntry);
      const updateData = {
        isWinner: true,
        score,
        aiReview: `[단독 출품 WIN!] ${review}`,
        evaluatedAt: Date.now(),
        updatedAt: Date.now(),
      };

      if (db) {
        await db.collection('meals').updateOne(
          { $or: [{ id: soleEntry.id }, { _id: soleEntry.id as any }] },
          { $set: updateData }
        );
      }

      return NextResponse.json({
        success: true,
        message: '단독 출품으로 우승이 결정되었습니다.',
        winnerId: soleEntry.id,
        winnerMember: soleEntry.member,
        score,
        aiReview: updateData.aiReview,
        evaluatedEntries: [{ ...soleEntry, ...updateData }],
      });
    }

    // 이미 우승자가 선정된 경우: 기존 우승자는 보존하고 미채점 게시물만 개별 평가
    const existingWinner = entries.find((e) => e.isWinner);
    const unscoredEntries = entries.filter((e) => e.score === undefined || e.score === null);

    if (existingWinner && !body.force) {
      if (unscoredEntries.length === 0) {
        return NextResponse.json({
          success: true,
          message: `이미 우승자(${existingWinner.member})가 확정되었고 모든 식사의 평가가 완료되었습니다.`,
          winnerId: existingWinner.id,
          winnerMember: existingWinner.member,
          score: existingWinner.score,
          aiReview: existingWinner.aiReview,
          evaluatedEntries: entries,
        });
      }

      const updatedEntries = [...entries];
      const now = Date.now();
      const winnerScore = existingWinner.score || 95;

      for (const un of unscoredEntries) {
        const { score: rawScore, review } = await evaluateSingleMeal(slot, un);
        const isNoPhoto = isNoPhotoMeal(un);
        const score = isNoPhoto
          ? Math.min(winnerScore - 1, Math.min(50, Math.max(1, rawScore)))
          : Math.min(winnerScore - 1, Math.max(0, rawScore));

        if (db) {
          await db.collection('meals').updateOne(
            { $or: [{ id: un.id }, { _id: un.id as any }] },
            {
              $set: {
                isWinner: false,
                score,
                aiReview: review,
                evaluatedAt: now,
                updatedAt: now,
              },
            }
          );
        }
        const idx = updatedEntries.findIndex((e) => e.id === un.id);
        if (idx !== -1) {
          updatedEntries[idx] = {
            ...updatedEntries[idx],
            isWinner: false,
            score,
            aiReview: review,
            evaluatedAt: now,
            updatedAt: now,
          };
        }
      }

      return NextResponse.json({
        success: true,
        message: `기존 우승자(${existingWinner.member})를 유지하며 미채점 ${unscoredEntries.length}개 식사의 평가를 완료했습니다.`,
        winnerId: existingWinner.id,
        winnerMember: existingWinner.member,
        score: existingWinner.score,
        aiReview: existingWinner.aiReview,
        evaluatedEntries: updatedEntries,
      });
    }

    // 2개 이상인 경우: 점심·저녁은 공정성을 위해 전원 Kimi 3.1(3회) 시도 후 1명이라도 실패 시 전원 2순위(Nemotron) 통일 평가
    // 동점자 발생 시 업로드 시간(createdAt)이 빠른 사람 WIN
    const getCreated = (entry: MealEntry) =>
      typeof entry.createdAt === 'number' ? entry.createdAt : new Date(entry.createdAt || 0).getTime() || 0;

    let evaluatedItems: Array<{ entry: MealEntry; score: number; review: string; createdAt: number }>;
    if (slot === '점심' || slot === '저녁') {
      try {
        evaluatedItems = await Promise.all(
          entries.map(async (entry) => {
            const { score, review } = await evaluateSingleMeal(slot, entry, { kimiOnly: true, kimiAttempts: 3 });
            return { entry, score, review, createdAt: getCreated(entry) };
          })
        );
      } catch (kimiErr) {
        console.warn(`[Evaluate API] Kimi 3.1 unified pass failed for ${date} ${slot}; switching ALL ${entries.length} meals to Nemotron:`, kimiErr);
        evaluatedItems = await Promise.all(
          entries.map(async (entry) => {
            const { score, review } = await evaluateSingleMeal(slot, entry, { forceNemotron: true });
            return { entry, score, review, createdAt: getCreated(entry) };
          })
        );
      }
    } else {
      evaluatedItems = await Promise.all(
        entries.map(async (entry) => {
          const { score, review } = await evaluateSingleMeal(slot, entry);
          return { entry, score, review, createdAt: getCreated(entry) };
        })
      );
    }

    // 정렬: 1차 점수(내림차순, 최고점), 2차 업로드시간(오름차순, 빠른시간)
    evaluatedItems.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.createdAt - b.createdAt;
    });

    const maxScore = evaluatedItems[0]?.score ?? 0;
    const now = Date.now();
    const updatedEntries = evaluatedItems.map((item) => {
      // 동일 최고 점수인 경우 공동 우승(Joint Winner) 처리
      const isWinner = item.score === maxScore;
      return {
        ...item.entry,
        isWinner,
        score: item.score,
        aiReview: item.review,
        evaluatedAt: now,
        updatedAt: now,
      };
    });

    if (db) {
      for (const entry of updatedEntries) {
        await db.collection('meals').updateOne(
          { $or: [{ id: entry.id }, { _id: entry.id as any }] },
          {
            $set: {
              isWinner: entry.isWinner,
              score: entry.score,
              aiReview: entry.aiReview,
              evaluatedAt: entry.evaluatedAt,
              updatedAt: entry.updatedAt,
            },
          }
        );
      }
    }

    const winners = updatedEntries.filter((e) => e.isWinner);
    const winnerNames = winners.map((w) => w.member).join(', ');
    const isTie = winners.length > 1;

    return NextResponse.json({
      success: true,
      message: isTie
        ? `${slot} 타임 동점 발생! [공동 우승: ${winnerNames}] (각 ${maxScore}점)`
        : `${slot} 타임 식사 평가가 완료되었습니다! [우승: ${winnerNames}] (${maxScore}점)`,
      winnerId: winners[0]?.id,
      winnerMember: winnerNames,
      score: maxScore,
      aiReview: winners[0]?.aiReview,
      evaluatedEntries: updatedEntries,
    });
  } catch (error: any) {
    console.error('Failed to run meal evaluation:', error);
    return NextResponse.json(
      { success: false, message: '식사 평가 중 오류가 발생했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
