import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { MealEntry } from '@/types/meal';

export const maxDuration = 900; // 2026-12-04: Mistral 재시도(최대 3회 × 300초) 대기

// NVIDIA NIM Vision Model (1순위 ~ 4순위)
const NIM_API_URL = process.env.NIM_API_URL || 'https://integrate.api.nvidia.com/v1/chat/completions';
const NIM_MODEL_1 = process.env.NIM_MODEL || 'mistralai/mistral-large-4-1t-a52b';
const NIM_MODEL_2 = process.env.NIM_MODEL_2 || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const NIM_MODEL_3 = process.env.NIM_MODEL_3 || 'nvidia/nemotron-3.5-bolt-e4b';
const NIM_MODEL_4 = process.env.NIM_MODEL_4 || 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || '';

// 5순위: LLM evaluation service (sr-combo on oci2 - fallback)
const LLM_API_URL = process.env.LLM_API_URL || 'http://oci2.silverruler.cloud:20129/v1/chat/completions';
const LLM_MODEL = process.env.LLM_MODEL || 'sr-combo';
const LLM_API_KEY = process.env.LLM_API_KEY || '';

interface SingleEvalResult {
  score: number;
  review: string;
}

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

    // 2개 이상인 경우: 각 사진을 개별 평가 후 최고 점수자 WIN 선정 (병렬 처리로 타임아웃 방지)
    // 동점자 발생 시 업로드 시간(createdAt)이 빠른 사람 WIN
    const evaluatedItems = await Promise.all(
      entries.map(async (entry) => {
        const { score, review } = await evaluateSingleMeal(slot, entry);
        const createdAt =
          typeof entry.createdAt === 'number'
            ? entry.createdAt
            : new Date(entry.createdAt || 0).getTime() || 0;
        return { entry, score, review, createdAt };
      })
    );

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

/**
 * 평가 총평 끝에 사용된 평가 모델명을 '(평가모델 : <모델명>)' 형태로 추가
 */
// 총평에서 "화면 속/방송 화면/인쇄물 속 음식"으로 판정한 표현
const FAKE_FOOD_RE = /(TV|티비|텔레비전|모니터|노트북|태블릿|방송|디스플레이|스크린)\s*(화면)?\s*(속|에\s*나오|을\s*촬영|를\s*촬영)|화면\s*(속|을\s*촬영|를\s*찍)|(포스터|메뉴판|광고|전단|잡지|인쇄물)\s*(속|사진)|음식\s*모형/;

function appendModelTag(review: string, modelName: string): string {
  if (!review) return `(평가모델 : ${modelName})`;
  // 기존에 중복 부착 방지 (모델이 임의로 평가모델 괄호를 출력했거나 이전 태그가 남아있는 경우 제거)
  const cleaned = review.replace(/\s*\((?:구\s*)?평가모델\s*:[^)]*\)\s*$/gi, '').trim();
  return `${cleaned} (평가모델 : ${modelName})`;
}

/**
 * NVIDIA NIM Vision API 단일 호출 헬퍼
 */
async function callNimVision(
  model: string,
  systemPrompt: string,
  contentList: any[],
  member: string
): Promise<SingleEvalResult | null> {
  if (!NVIDIA_API_KEY) return null;
  const controller = new AbortController();
  // 2026-12-04: Mistral(1순위)은 느리지만 가장 정확 → 최대 300초까지 기다림, 나머지 모델은 기존 55초
  const timeoutId = setTimeout(() => controller.abort(), model === NIM_MODEL_1 ? 300000 : 55000);
  try {
    const requestPayload: Record<string, any> = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: contentList },
      ],
      max_tokens: 4096,
      stream: true,
      temperature: 0.5,
      top_p: 0.95,
    };

    const resp = await fetch(NIM_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${NVIDIA_API_KEY}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(requestPayload),
      signal: controller.signal,
    });

    if (resp.ok && resp.body) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let done = false;
      let buffer = '';
      const contentParts: string[] = [];

      while (!done) {
        const { value, done: streamDone } = await reader.read();
        done = streamDone;
        if (value) {
          buffer += decoder.decode(value, { stream: !done });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith('data: ') && trimmed !== 'data: [DONE]') {
              try {
                const chunk = JSON.parse(trimmed.slice(6));
                const delta = chunk.choices?.[0]?.delta;
                if (delta?.content) {
                  contentParts.push(delta.content);
                }
              } catch {}
            }
          }
        }
      }

      const fullContent = contentParts.join('').trim();
      const start = fullContent.indexOf('{');
      const end = fullContent.lastIndexOf('}');
      if (start !== -1 && end !== -1) {
        const parsed = JSON.parse(fullContent.substring(start, end + 1));
        if (typeof parsed.score === 'number' && typeof parsed.review === 'string') {
          let score = Math.max(0, Math.min(100, Math.round(parsed.score)));
          // 화면·인쇄물 속 음식(페이크)이라고 스스로 판정하고도 저점을 준 경우 → 규정대로 0점 (12-04)
          if (score <= 30 && FAKE_FOOD_RE.test(parsed.review)) score = 0;
          return {
            score,
            review: parsed.review.trim(),
          };
        }
      }
    } else {
      console.warn(`[Single Meal Eval] NIM (${model}) response status: ${resp.status}`);
    }
  } catch (nimErr) {
    console.warn(`[Single Meal Eval] NIM (${model}) call failed for ${member}:`, nimErr);
  } finally {
    clearTimeout(timeoutId);
  }
  return null;
}

function isNoPhotoMeal(entry: MealEntry): boolean {
  const img = (entry.imageUrl || '').trim().toLowerCase();
  return Boolean(entry.isNoPhoto || !img || img === '/mdm.jpg' || img.endsWith('/mdm.jpg'));
}

/**
 * 참가자 1명의 식사를 개별 평가
 * - 사내 보안(MDM)으로 사진 없이 텍스트만 등록된 경우: 최대 50점(1~50점) 한도 내 텍스트 설명 충실도 평가
 * - 일반 사진 등록 건: NIM Vision 1~3순위 -> sr-combo -> 휴리스틱 순으로 평가
 */
async function evaluateSingleMeal(
  slot: string,
  entry: MealEntry
): Promise<SingleEvalResult> {
  const menuName = (entry.menuName || '').trim();
  const comment = (entry.comment || '').trim();
  const member = entry.member || '익명';
  const imageUrl = (entry.imageUrl || '').trim();

  const isDefaultTitle = !menuName || menuName === '오늘의 한 끼';
  const tDesc = isDefaultTitle ? '(제목 미입력)' : menuName;
  const cDesc = comment || '(등록된 코멘트 없음)';

  // 사내 보안(MDM) 등으로 사진 없이 제목+설명만 올린 경우: 최대 50점 한도 내 텍스트 상세도 평가
  if (isNoPhotoMeal(entry)) {
    const mdmSystemPrompt = `당신은 'AIAL 식사 배틀'의 AI 미식 심사위원입니다.
이 참가자는 회사 보안 규정(MDM 카메라 차단 등)으로 인해 실제 식사 사진을 첨부하지 못하고, 메뉴 이름(제목)과 텍스트 설명만으로 ${slot} 식사를 출품했습니다.

[사진 미첨부(MDM) 출품작 채점 규칙 - 반드시 1점 ~ 50점 범위 엄수!]
사진 증빙이 없으므로 점수는 절대 50점을 초과할 수 없습니다. 하지만 참가자가 메뉴와 맛, 재료, 조리법, 반찬 구성 등을 얼마나 생생하고 자세히 묘사했는지에 따라 1점 ~ 50점 사이에서 최대한 성의 있게 차등 평가하세요:
- 40 ~ 50점: 재료, 조리 방식, 국물/양념의 풍미, 식감, 곁들임 반찬 구성 등이 매우 구체적이고 먹음직스럽게 묘사되어 사진이 없어도 눈앞에 그려질 정도로 정성이 가득한 설명
- 28 ~ 39점: 메뉴 구성과 맛의 포인트가 어느 정도 구체적으로 설명된 성실한 텍스트
- 15 ~ 27점: 메뉴 이름과 간단한 한 줄 소감 정도만 작성된 경우
- 1 ~ 14점: 메뉴 이름만 짧게 적고 설명이 거의 없거나 매우 단출한 경우

[총평 작성 규칙]
1. 2~3문장으로 간결하게 작성하세요.
2. 반드시 "이 식사는 사내 보안(MDM)으로 사진 없이 텍스트로 출품된 [메뉴명]이며, ..."로 시작하고, 설명의 구체성/정성과 사진 미첨부(최대 50점 한도) 사유를 들어 점수를 부여한 이유를 명확히 적으세요.
3. 반드시 순수 JSON 포맷 하나만 출력하세요. (마크다운 코드블록 금지)

응답 포맷:
{"score": 42, "review": "이 식사는 사내 보안(MDM)으로 사진 없이 텍스트로 출품된 ...이며, ... 사진 미첨부 최대 50점 한도 내에서 42점을 부여했습니다."}`;

    const mdmUserPrompt = `참가자: ${member}\n출품 메뉴(제목): ${tDesc}\n식사 상세 설명/코멘트: ${cDesc}\n(사내 보안 MDM으로 사진 미첨부 출품작입니다. 1~50점 한도 내에서 설명의 정성과 구체성을 최대한 평가해주세요.)`;
    const textOnlyContent = [{ type: 'text', text: mdmUserPrompt }];
    const clampMdmScore = (s: number) => Math.max(1, Math.min(50, Math.round(s)));

    if (NVIDIA_API_KEY) {
      for (const model of [NIM_MODEL_1, NIM_MODEL_2, NIM_MODEL_3, NIM_MODEL_4]) {
        const res = await callNimVision(model, mdmSystemPrompt, textOnlyContent, member);
        if (res) {
          return {
            score: clampMdmScore(res.score),
            review: appendModelTag(res.review, model),
          };
        }
      }
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 25000);
      const resp = await fetch(LLM_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${LLM_API_KEY}`,
          Connection: 'close',
        },
        body: JSON.stringify({
          model: LLM_MODEL,
          messages: [
            { role: 'system', content: mdmSystemPrompt },
            { role: 'user', content: mdmUserPrompt },
          ],
          temperature: 0.35,
          stream: false,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (resp.ok) {
        const rawText = await resp.text();
        const s = rawText.indexOf('{');
        const e = rawText.lastIndexOf('}');
        if (s !== -1 && e !== -1) {
          const parsed = JSON.parse(rawText.substring(s, e + 1));
          let evalData = parsed;
          if (parsed.choices?.[0]?.message?.content) {
            const c = parsed.choices[0].message.content.trim();
            const cs = c.indexOf('{');
            const ce = c.lastIndexOf('}');
            if (cs !== -1 && ce !== -1) evalData = JSON.parse(c.substring(cs, ce + 1));
          }
          if (typeof evalData.score === 'number' && typeof evalData.review === 'string') {
            return {
              score: clampMdmScore(evalData.score),
              review: appendModelTag(evalData.review.trim(), LLM_MODEL),
            };
          }
        }
      }
    } catch (mdmErr) {
      console.warn(`[Single Meal Eval] MDM text fallback failed for ${member}:`, mdmErr);
    }

    const detailLen = menuName.length + comment.length;
    const heuristicMdmScore = clampMdmScore(detailLen >= 80 ? 45 : detailLen >= 40 ? 36 : detailLen >= 18 ? 26 : 16);
    return {
      score: heuristicMdmScore,
      review: appendModelTag(
        `이 식사는 사내 보안(MDM)으로 사진 없이 텍스트로 출품된 ${tDesc}이며, 작성해주신 메뉴 설명을 바탕으로 먹음직스러운 한 끼를 떠올릴 수 있었습니다. 사진 미첨부 규정(최대 50점 한도) 내에서 설명의 정성을 반영해 ${heuristicMdmScore}점을 부여했습니다.`,
        'heuristic-rule'
      ),
    };
  }

  const rawImageUrls = (
    Array.isArray(entry.imageUrls) && entry.imageUrls.length > 0
      ? entry.imageUrls
      : imageUrl
      ? [imageUrl]
      : []
  )
    .filter((u: unknown): u is string => typeof u === 'string' && !!u.trim())
    .slice(0, 2);

  const userPrompt =
    rawImageUrls.length > 1
      ? `참가자: ${member}\n출품 메뉴(제목): ${tDesc}\n코멘트: ${cDesc}\n제출된 식사 사진 총 ${rawImageUrls.length}장을 모두 함께 직접 시각적으로 관찰하여 종합 미식 평가와 점수를 매겨주세요.`
      : `참가자: ${member}\n출품 메뉴(제목): ${tDesc}\n코멘트: ${cDesc}\n제출된 식사 사진을 직접 시각적으로 관찰하여 미식 평가와 점수를 매겨주세요.`;

  const isTwoPhotos = rawImageUrls.length >= 2;
  const applyTwoPhotoBonus = (res: SingleEvalResult): SingleEvalResult => {
    if (!isTwoPhotos || res.score <= 0) return res;
    const boosted = Math.min(100, res.score + 3);
    const updatedReview =
      boosted !== res.score
        ? res.review.replace(new RegExp(`${res.score}점`, 'g'), `${boosted}점`)
        : res.review;
    return { score: boosted, review: updatedReview };
  };

  // 1순위 & 2순위: NVIDIA NIM Vision 모델 호출
  if (NVIDIA_API_KEY) {
    const imageBase64List: string[] = [];
    for (const u of rawImageUrls) {
      try {
        const imgRes = await fetch(u, { signal: AbortSignal.timeout(8000) });
        if (imgRes.ok) {
          const ab = await imgRes.arrayBuffer();
          const cType = imgRes.headers.get('content-type') || 'image/jpeg';
          imageBase64List.push(`data:${cType};base64,${Buffer.from(ab).toString('base64')}`);
        }
      } catch (imgErr) {
        console.warn(`[Single Meal Eval] Image download failed for ${member}:`, imgErr);
      }
    }

    const nimSystemPrompt = `당신은 세계 최고 권위의 미식 평가단이자 'AIAL 식사 배틀'의 AI 심사위원입니다.
제출된 ${slot} 식사 사진을 직접 시각적으로 정밀 관찰하여 음식의 종류, 차림새, 재료의 조화, 신선도, 플레이팅을 냉정하고 전문적으로 평가하세요.

[총평 작성 규칙]
1. 총평(review)은 기존 형식(2~3문장)을 유지하되, 맨 마지막에 짤막하고 재치 있는 1줄 코멘트를 덧붙여 작성하세요:
   - 전반부: 반드시 "이 식사는 [메뉴명 또는 사진에서 직접 관찰되는 음식]인 것 같으며, [사진에 보이는 음식의 실제 비주얼/색감/구성/상태에 대한 감각적이고 구체적인 미식 평가]" 형식으로 시작
   - 중반부: 왜 해당 점수를 주었는지에 대한 명확한 이유 (예: 재료의 조화, 조리 퀄리티, 정성, 완성도 등)
   - 마무리 1줄 (재치 코멘트): 점수 사유 문장 뒤에 딱 1줄(짧고 센스 있게) AI 심사위원의 유쾌한 한마디를 덧붙이세요.
     * 출품 제목이나 코멘트에 AI를 향한 질문·도발·농담이 담겨 있다면(예: "너 솔직히 말해 음식 가격 따져서 점수주지?"), 그 말에 위트 있게 직접 받아치세요.
     * 제목과 실제 사진 속 음식이 의도적으로 다른 페이크/장난(불일치)이라면(예: 컵라면 사진에 "한우 오마카세"라고 적음), 사진의 진실을 꿰뚫어보며 유쾌하게 한 마디 팩폭하세요.
     * 제목이 '(제목 미입력)'이거나 기본 자동 문구('오늘의 한 끼')인 경우 참가자가 제목을 적지 않은 것이므로, 절대로 '오늘의 한 끼'라는 문구나 제목 자체를 언급하지 말고 오직 사진 속 음식 자체의 포인트(양, 색감, 반찬, 분위기 등)를 짚는 담백하고 센스 있는 짧은 한 줄만 남기세요.
     * 한자(예: 家庭 등)를 섞지 말고 자연스러운 한국어(한글)로만 작성하세요.
   예시: "이 식사는 순대국인 것 같으며, 진한 사골 육수에 고소한 들깨가루가 듬뿍 어우러져 깊고 묵직한 감칠맛을 선사하는 든든한 한 그릇입니다. 깊은 국물의 완성도와 조화로운 구성을 높게 평가하여 84점을 부여했습니다. (참고로 가격표는 안 보고 비주얼과 맛만 봅니다… 물론 비싼 게 대체로 맛있어 보이긴 하지만요!)"
2. 사진에 식사가 없거나 다른 사물/풍경/인물 셀카, 또는 소스/단무지 종지만 있는 등 온전한 식사가 아닌 경우:
   - 사진에 식사가 없거나 극히 미비함을 냉정하게 지적하고 0점 ~ 20점대(식사가 전혀 아니거나 빈 그릇인 경우 0점)의 최하점을 가차없이 부여하세요.
3. 스크린샷 부정 등록 엄격 실격 판정:
   - 스마트폰 화면 상단 상태바(시계, 배터리 잔량, 와이파이), 하단 홈바, 갤러리 UI나 브라우저 테두리가 포함된 스크린샷 사진인 경우:
   - 규정 위반(화면 캡처 부정 등록)으로 즉시 0점을 부여하고, 총평에 "스마트폰 화면 캡처(스크린샷)로 판정되어 규정 위반으로 실격(0점) 처리합니다."라고 작성하세요.
4. 실물 음식이 아닌 페이크 사진 엄격 실격 판정:
   - TV·모니터·노트북·태블릿·다른 휴대폰 등 화면 속에 나오는 음식을 촬영한 사진(화면 테두리, 픽셀·모아레 무늬, 방송 자막·로고, 화면 반사가 보이는 경우 등)
   - 포스터·메뉴판·광고·전단·잡지·책·사진 인화물 속 음식, 음식 모형·장난감·그림
   - 위 경우는 화면이나 인쇄물 속 음식이 아무리 화려해도 점수를 주지 말고 즉시 0점을 부여하세요. 총평에는 "실제 음식이 아닌 화면(또는 인쇄물) 속 음식 사진으로 판정되어 0점 처리합니다."라는 취지를 밝히세요.
   - 음식이 전혀 없는 출근길·천장·풍경·사물 사진도 0점입니다.

[맛 점수(score) 채점 기준 - 0점부터 100점까지 냉정하고 다채로운 변별력 심사]
절대 모든 음식에 후한 점수를 주지 마세요. 제목 페이크에 절대 속지 말고 오직 사진 속 실제 음식만 기준으로 0점 ~ 100점의 전체 점수 범위를 적극 활용하여 매우 냉정하고 다채롭게 점수를 부여하세요:
- 95 ~ 100점: 환상적인 미식, 최고급 요리, 비주얼과 정성 모두 감탄을 자아내는 프리미엄 식사 (파인다이닝, 고급 한우/스시, 정갈한 진수성찬 등)
- 85 ~ 94점: 훌륭하고 정성 가득한 한 끼, 영양과 맛의 밸런스가 뛰어난 식사 (정성껏 차린 가정식, 인기 맛집의 대표 요리 등)
- 70 ~ 84점: 평범하고 일상적인 무난한 대중적 식사 (일반 백반, 분식, 평범한 한 그릇 요리, 일반 배달음식 등)
- 40 ~ 69점: 단출하거나 가공식품 위주의 식사 (편의점 도시락/라면, 패스트푸드, 다소 부실한 구성)
- 10 ~ 39점: 극히 단출한 인스턴트나 대충 때우는 식사 (단순 컵라면 1개, 빵 한 조각, 간식 수준의 끼니)
- 0 ~ 9점: 식사가 아예 없거나(단무지만 있거나 빈 그릇, 소스 종지만 있음), 인물 셀카, 사물 등 식사와 무관한 사진 (극단적인 경우 0점 부여)

3. 반드시 다른 설명 없이 순수 JSON 포맷 하나만 출력하세요. (마크다운 코드블록 금지)

응답 포맷:
{"score": 85, "review": "이 식사는 ...인 것 같으며, ... 높은 완성도를 평가하여 85점을 부여했습니다."}`;

    const contentList: any[] = [{ type: 'text', text: userPrompt }];
    for (const b64 of imageBase64List) {
      contentList.push({ type: 'image_url', image_url: { url: b64 } });
    }

    // 1순위: NIM Mistral Large (mistralai/mistral-large-4-1t-a52b)
    // 2026-12-04: Mistral 은 느리고 가끔 에러가 나지만 음식 판단이 가장 정확 → 최대 3회까지 재시도
    let tier1Res: SingleEvalResult | null = null;
    for (let attempt = 1; attempt <= 3 && !tier1Res; attempt++) {
      tier1Res = await callNimVision(NIM_MODEL_1, nimSystemPrompt, contentList, member);
      if (!tier1Res && attempt < 3) {
        console.warn(`[Single Meal Eval] ${NIM_MODEL_1} attempt ${attempt} failed for ${member}. Retrying in 20s...`);
        await new Promise((r) => setTimeout(r, 20000));
      }
    }
    if (tier1Res) {
      const b = applyTwoPhotoBonus(tier1Res);
      return {
        score: b.score,
        review: appendModelTag(b.review, NIM_MODEL_1),
      };
    }

    // 2순위: NIM Nemotron 3.5 Super VL (nvidia/nemotron-3.5-super-vl-120b-a12b)
    console.warn(`[Single Meal Eval] 1st NIM (${NIM_MODEL_1}) failed for ${member}. Trying 2nd NIM (${NIM_MODEL_2})...`);
    const tier2Res = await callNimVision(NIM_MODEL_2, nimSystemPrompt, contentList, member);
    if (tier2Res) {
      const b = applyTwoPhotoBonus(tier2Res);
      return {
        score: b.score,
        review: appendModelTag(b.review, NIM_MODEL_2),
      };
    }

    // 3순위: NIM Nemotron 3.5 Bolt E4B (nvidia/nemotron-3.5-bolt-e4b - 초고속 비전 모델)
    console.warn(`[Single Meal Eval] 2nd NIM (${NIM_MODEL_2}) failed for ${member}. Trying 3rd NIM (${NIM_MODEL_3})...`);
    const tier3Res = await callNimVision(NIM_MODEL_3, nimSystemPrompt, contentList, member);
    if (tier3Res) {
      const b = applyTwoPhotoBonus(tier3Res);
      return {
        score: b.score,
        review: appendModelTag(b.review, NIM_MODEL_3),
      };
    }

    // 4순위: NIM Nemotron Omni Reasoning (nvidia/nemotron-3-nano-omni-30b-a3b-reasoning)
    console.warn(`[Single Meal Eval] 3rd NIM (${NIM_MODEL_3}) failed for ${member}. Trying 4th NIM (${NIM_MODEL_4})...`);
    const tier4Res = await callNimVision(NIM_MODEL_4, nimSystemPrompt, contentList, member);
    if (tier4Res) {
      const b = applyTwoPhotoBonus(tier4Res);
      return {
        score: b.score,
        review: appendModelTag(b.review, NIM_MODEL_4),
      };
    }
  }

  // 5순위: sr-combo LLM 텍스트 기반 평가 Fallback
  try {
    const systemPrompt = `당신은 세계 최고 권위의 미식 평가단이자 'AIAL 식사 배틀'의 AI 심사위원입니다.
각 참가자가 제출한 ${slot} 식사 사진의 제목(메뉴명)과 코멘트를 참고하여(없거나 비어있을 수도 있음) 전문적이고 감각적인 미식 총평과 맛 점수를 부여합니다.

[총평 작성 규칙]
1. 총평(review)은 기존과 같이 메뉴와 맛에 대해 평가하고, 이어서 왜 그 점수를 주었는지 간단한 이유를 덧붙여 2~3문장으로 작성하세요:
   - 전반부: 반드시 "이 식사는 [메뉴명 또는 추정되는 음식]인 것 같으며, [어떠어떠해서 어떠어떠하다 식의 구체적인 맛과 풍미 평가]" 형식으로 시작
   - 후반부: 왜 해당 점수를 주었는지에 대한 간단하고 명확한 이유 (예: 재료의 조화, 퀄리티, 정성, 비주얼, 완성도 등)
   예시: "이 식사는 순대국인 것 같으며, 진한 사골 육수에 고소한 들깨가루가 듬뿍 어우러져 깊고 묵직한 감칠맛을 선사하는 든든한 한 그릇입니다. 깊은 국물의 완성도와 조화로운 구성을 높게 평가하여 84점을 부여했습니다."
2. 메뉴명이나 코멘트가 없거나 빈칸이더라도, 적절한 맛있는 식사 메뉴를 상상/추정하여 자연스럽게 작성하세요.

[맛 점수(score) 채점 기준 - 0점부터 100점까지 냉정하고 다채로운 변별력 심사]
절대 모든 음식에 80점 이상의 후한 점수를 주지 마세요. 음식의 퀄리티, 정성, 완성도, 영양 균형에 따라 0점 ~ 100점 사이에서 냉정하게 변별하여 다양한 점수대를 부여하세요:
- 95 ~ 100점: 최고급 요리, 정갈하고 완벽한 조화와 정성이 돋보이는 프리미엄 식사 (파인다이닝, 고급 한우/스시, 정성 가득한 잔칫상 등)
- 85 ~ 94점: 훌륭하고 정성 가득한 한 끼, 영양과 맛의 밸런스가 뛰어난 식사 (정성껏 차린 가정식, 인기 맛집의 대표 메뉴 등)
- 70 ~ 84점: 평범하고 일상적인 무난한 대중적 식사 (일반 백반, 분식, 평범한 한 그릇 요리, 일반 배달음식 등)
- 40 ~ 69점: 단출하거나 가공식품 위주의 식사 (편의점 도시락/라면, 패스트푸드, 다소 부실한 구성)
- 10 ~ 39점: 극히 단출한 인스턴트나 대충 때우는 식사 (단순 컵라면 1개, 빵 한 조각, 간식 수준의 끼니)
- 0 ~ 9점: 식사가 아닌 경우나 극도로 부실한 경우 (최하 0점)

3. 반드시 다른 설명 없이 순수 JSON 포맷 하나만 출력하세요. (마크다운 코드블록 금지)

응답 포맷:
{"score": 75, "review": "이 식사는 ...인 것 같으며, ... 깊은 국물의 완성도와 조화로운 구성을 평가하여 75점을 부여했습니다."}`;

    const fallbackUserPrompt = `참가자: ${member}\n출품 메뉴(제목): ${tDesc}\n코멘트: ${cDesc}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);

    const resp = await fetch(LLM_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${LLM_API_KEY}`,
        Connection: 'close',
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: fallbackUserPrompt },
        ],
        temperature: 0.4,
        stream: false,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (resp.ok) {
      const rawText = await resp.text();
      const start = rawText.indexOf('{');
      const end = rawText.lastIndexOf('}');
      if (start !== -1 && end !== -1) {
        const jsonText = rawText.substring(start, end + 1);
        const parsed = JSON.parse(jsonText);

        let evalData = parsed;
        if (parsed.choices && parsed.choices[0]?.message?.content) {
          const content = parsed.choices[0].message.content.trim();
          const cStart = content.indexOf('{');
          const cEnd = content.lastIndexOf('}');
          if (cStart !== -1 && cEnd !== -1) {
            evalData = JSON.parse(content.substring(cStart, cEnd + 1));
          }
        }

        if (typeof evalData.score === 'number' && typeof evalData.review === 'string') {
          return {
            score: Math.max(0, Math.min(100, Math.round(evalData.score))),
            review: appendModelTag(evalData.review.trim(), LLM_MODEL),
          };
        }
      }
    }
  } catch (llmErr) {
    console.warn(`[Single Meal Eval] LLM fallback call failed for ${member}:`, llmErr);
  }

  // 4순위: Fallback 휴리스틱 평가
  const fallbackMenu = menuName || '정갈하고 든든한 한 끼';
  const fallbackScore = Math.floor(Math.random() * 26) + 60; // 261203 이전 기준 복구: 60~85
  return {
    score: fallbackScore,
    review: appendModelTag(
      `이 식사는 ${fallbackMenu}인 것 같으며, 정성이 담긴 비주얼과 식욕을 돋우는 조화가 돋보이는 식사입니다. 음식의 구성과 차림새를 바탕으로 ${fallbackScore}점을 부여했습니다.`,
      'heuristic-rule'
    ),
  };
}
