#!/usr/bin/env python3
"""
AIAL 식사배틀 수동 재평가 스크립트 (Kimi 3.1 전용)
사용법: python3 /root/AIAL_Winner/re_eval.py
"""
import base64
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests
from pymongo import MongoClient

NIM_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions"
KIMI_MODEL = "moonshotai/kimi-k3.1-pro"
FAKE_FOOD_RE = re.compile(
    r"(TV|티비|텔레비전|모니터|노트북|태블릿|방송|디스플레이|스크린)\s*(화면)?\s*(속|에\s*나오|을\s*촬영|를\s*촬영)"
    r"|화면\s*(속|을\s*촬영|를\s*찍)|(포스터|메뉴판|광고|전단|잡지|인쇄물)\s*(속|사진)|음식\s*모형"
)


def load_env():
    root = Path(__file__).resolve().parent
    for fname in (".env.local", ".env"):
        p = root / fname
        if p.exists():
            for line in p.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def normalize_date(raw: str) -> str:
    s = raw.strip()
    if not s:
        kst = datetime.now(timezone(timedelta(hours=9)))
        return kst.strftime("%Y-%m-%d")
    if re.fullmatch(r"\d{6}", s):
        return f"20{s[:2]}-{s[2:4]}-{s[4:6]}"
    if re.fullmatch(r"\d{8}", s):
        return f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return s
    raise ValueError(f"날짜 형식을 인식할 수 없습니다: {raw} (예: 261212 또는 2026-12-12)")


def normalize_slot(raw: str) -> str:
    s = raw.strip()
    mapping = {"1": "아침", "아침": "아침", "2": "점심", "점심": "점심", "3": "저녁", "저녁": "저녁"}
    if s in mapping:
        return mapping[s]
    raise ValueError(f"타임대 입력이 올바르지 않습니다: {raw} (1/2/3 또는 아침/점심/저녁)")


def fetch_image_data_url(url: str) -> str | None:
    if not url or url == "/mdm.jpg":
        return None
    if url.startswith("data:image/"):
        return url
    try:
        r = requests.get(url, timeout=15)
        if r.ok:
            ct = r.headers.get("content-type", "image/jpeg")
            return f"data:{ct};base64,{base64.b64encode(r.content).decode()}"
    except Exception as e:
        print(f"  [경고] 이미지 다운로드 실패 ({url}): {e}")
    return None


def append_model_tag(review: str, model_name: str) -> str:
    clean = re.sub(r"\s*\(평가모델\s*:\s*[^)]+\)\s*$", "", review).strip()
    return f"{clean} (평가모델 : {model_name})" if clean else f"(평가모델 : {model_name})"


def evaluate_with_kimi(meal: dict, slot: str, api_key: str) -> tuple[int, str]:
    member = meal.get("member") or "익명"
    menu_name = (meal.get("menuName") or "").strip()
    comment = (meal.get("comment") or "").strip()
    t_desc = "(제목 미입력)" if (not menu_name or menu_name == "오늘의 한 끼") else menu_name
    c_desc = comment if comment else "(등록된 코멘트 없음)"

    raw_urls = [u.strip() for u in (meal.get("imageUrls") or []) if isinstance(u, str) and u.strip()][:2]
    if not raw_urls and meal.get("imageUrl"):
        raw_urls = [str(meal["imageUrl"]).strip()]

    b64_list = [d for d in (fetch_image_data_url(u) for u in raw_urls) if d]
    if not b64_list:
        raise RuntimeError(f"{member}님의 식사 이미지를 불러오지 못했습니다.")

    sys_prompt = f"""당신은 세계 최고 권위의 미식 평가단이자 'AIAL 식사 배틀'의 AI 심사위원입니다.
제출된 {slot} 식사 사진을 직접 시각적으로 정밀 관찰하여 음식의 종류, 차림새, 재료의 조화, 신선도, 플레이팅을 냉정하고 전문적으로 평가하세요.

[총평 작성 규칙]
1. 총평(review)은 기존 형식(2~3문장)을 유지하되, 맨 마지막에 짤막하고 재치 있는 1줄 코멘트를 덧붙여 작성하세요:
   - 전반부: 반드시 "이 식사는 [메뉴명 또는 사진에서 직접 관찰되는 음식]인 것 같으며, [사진에 보이는 음식의 실제 비주얼/색감/구성/상태에 대한 감각적이고 구체적인 미식 평가]" 형식으로 시작
   - 중반부: 왜 해당 점수를 주었는지에 대한 명확한 이유 (예: 재료의 조화, 조리 퀄리티, 정성, 완성도 등)
   - 마무리 1줄 (재치 코멘트): 점수 사유 문장 뒤에 딱 1줄(짧고 센스 있게) AI 심사위원의 유쾌한 한마디를 덧붙이세요.
     * 출품 제목이나 코멘트에 AI를 향한 질문·도발·농담이 담겨 있다면 그 말에 위트 있게 직접 받아치세요.
     * 제목과 실제 사진 속 음식이 의도적으로 다른 페이크/장난이라면 사진의 진실을 꿰뚫어보며 유쾌하게 한 마디 팩폭하세요.
     * 제목이 '(제목 미입력)'이거나 기본 자동 문구('오늘의 한 끼')인 경우 절대로 '오늘의 한 끼'라는 문구나 제목 자체를 언급하지 말고 오직 사진 속 음식 자체의 포인트만 짚는 짧은 한 줄을 남기세요.
     * 한자(예: 家庭 등)를 섞지 말고 자연스러운 한국어(한글)로만 작성하세요.
   예시: "이 식사는 순대국인 것 같으며, 진한 사골 육수에 고소한 들깨가루가 듬뿍 어우러져 깊고 묵직한 감칠맛을 선사하는 든든한 한 그릇입니다. 깊은 국물의 완성도와 조화로운 구성을 높게 평가하여 86점을 부여했습니다. (참고로 가격표는 안 보고 비주얼과 맛만 봅니다… 물론 비싼 게 대체로 맛있어 보이긴 하지만요!)"
2. 사진에 식사가 없거나 다른 사물/풍경/인물 셀카, 또는 소스/단무지 종지만 있는 등 온전한 식사가 아닌 경우:
   - 사진에 식사가 없거나 극히 미비함을 냉정하게 지적하고 0점 ~ 20점대(식사가 전혀 아니거나 빈 그릇인 경우 0점)의 최하점을 가차없이 부여하세요.
3. 스크린샷 부정 등록 엄격 실격 판정:
   - 스마트폰 화면 상단 상태바(시계, 배터리 잔량, 와이파이), 하단 홈바, 갤러리 UI나 브라우저 테두리가 포함된 스크린샷 사진인 경우 즉시 0점을 부여하고 "스마트폰 화면 캡처(스크린샷)로 판정되어 규정 위반으로 실격(0점) 처리합니다."라고 작성하세요.
4. 실물 음식이 아닌 페이크 사진 엄격 실격 판정:
   - TV·모니터·노트북·태블릿·다른 휴대폰 화면 속 음식, 포스터·메뉴판·광고·전단·잡지·인쇄물 속 음식, 음식 모형·그림은 즉시 0점을 부여하세요.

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
{{"score": 85, "review": "이 식사는 ...인 것 같으며, ... 높은 완성도를 평가하여 85점을 부여했습니다."}}"""

    if len(b64_list) > 1:
        user_prompt = f"참가자: {member}\n출품 메뉴(제목): {t_desc}\n코멘트: {c_desc}\n제출된 식사 사진 총 {len(b64_list)}장을 모두 함께 직접 시각적으로 관찰하여 종합 미식 평가와 점수를 매겨주세요."
    else:
        user_prompt = f"참가자: {member}\n출품 메뉴(제목): {t_desc}\n코멘트: {c_desc}\n제출된 식사 사진을 직접 시각적으로 관찰하여 미식 평가와 점수를 매겨주세요."

    content = [{"type": "text", "text": user_prompt}] + [
        {"type": "image_url", "image_url": {"url": b64}} for b64 in b64_list
    ]

    for attempt in range(1, 4):
        print(f"  [{member}] {KIMI_MODEL} 호출 중... (시도 {attempt}/3, 사진 {len(b64_list)}장)", flush=True)
        try:
            resp = requests.post(
                NIM_API_URL,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "model": KIMI_MODEL,
                    "messages": [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": content},
                    ],
                    "max_tokens": 4096,
                    "temperature": 0.5,
                    "top_p": 0.95,
                    "stream": False,
                },
                timeout=180,
            )
            if resp.status_code == 200:
                full_text = str(resp.json().get("choices", [{}])[0].get("message", {}).get("content", "")).strip()
                s_idx = full_text.find("{")
                e_idx = full_text.rfind("}")
                if s_idx != -1 and e_idx != -1:
                    parsed = json.loads(full_text[s_idx : e_idx + 1])
                    if isinstance(parsed.get("score"), (int, float)) and isinstance(parsed.get("review"), str):
                        score = max(0, min(100, round(parsed["score"])))
                        review = parsed["review"].strip()
                        if score <= 30 and FAKE_FOOD_RE.test(review) if hasattr(FAKE_FOOD_RE, "test") else FAKE_FOOD_RE.search(review):
                            score = 0
                        # 사진 2장 정성 보너스 +3점 (총평 미언급)
                        if len(b64_list) >= 2 and score > 0:
                            boosted = min(100, score + 3)
                            if boosted != score:
                                review = review.replace(f"{score}점", f"{boosted}점")
                            score = boosted
                        return score, append_model_tag(review, KIMI_MODEL)
                print(f"  [경고] JSON 파싱 실패: {full_text[:150]}")
            else:
                print(f"  [경고] HTTP {resp.status_code}: {resp.text[:200]}")
        except Exception as e:
            print(f"  [경고] 요청 오류: {e}")
        if attempt < 3:
            time.sleep(5)

    raise RuntimeError(f"{member}님의 {KIMI_MODEL} 평가가 3회 모두 실패했습니다.")


def main():
    load_env()
    mongo_uri = os.environ.get("MONGODB_URI", "")
    api_key = os.environ.get("NVIDIA_API_KEY", "")
    if not mongo_uri or not api_key:
        print("오류: MONGODB_URI 또는 NVIDIA_API_KEY가 설정되지 않았습니다 (.env.local 확인).")
        sys.exit(1)

    date_raw = input("재평가할 날짜를 입력하세요 (예: 261212, 엔터=오늘) : ")
    target_date = normalize_date(date_raw)
    slot_raw = input("재평가할 타임대를 고르세요 : 1) 아침 , 2) 점심, 3) 저녁 : ")
    target_slot = normalize_slot(slot_raw)

    client = MongoClient(mongo_uri)
    col = client["aial_winner"]["meals"]

    entries = list(col.find({"date": target_date, "slot": target_slot}))
    if not entries:
        print(f"\n{target_date} {target_slot}에 등록된 식사가 없습니다.")
        return

    print(f"\n[{target_date} {target_slot} 등록 현황]")
    for e in entries:
        sc = e.get("score")
        win = " 👑WIN" if e.get("isWinner") else ""
        print(f" - {e.get('member')} | {e.get('menuName')} | {sc if sc is not None else '미평가'}점{win}")

    who_raw = input("\n재평가할 인원을 고르세요 (이름 또는 쉼표 구분, 전체=all) : ").strip()
    if not who_raw:
        print("취소되었습니다.")
        return

    if who_raw.lower() in ("all", "전체"):
        targets = entries
    else:
        wanted = {x.strip() for x in who_raw.split(",") if x.strip()}
        targets = [e for e in entries if e.get("member") in wanted]

    if not targets:
        print(f"'{who_raw}'에 해당하는 등록 기록을 찾지 못했습니다.")
        return

    now = int(time.time() * 1000)
    print(f"\n=== Kimi 3.1 ({KIMI_MODEL}) 재평가 시작 ===")
    for t in targets:
        score, review = evaluate_with_kimi(t, target_slot, api_key)
        col.update_one(
            {"_id": t["_id"]},
            {"$set": {"score": score, "aiReview": review, "evaluatedAt": now, "updatedAt": now}},
        )
        print(f"\n✅ {t.get('member')} 재평가 완료: {score}점")
        print(f"   총평: {review}")

    # 우승 배치 재계산
    refreshed = list(col.find({"date": target_date, "slot": target_slot}))
    evaluated = [e for e in refreshed if isinstance(e.get("score"), (int, float))]
    if evaluated:
        max_score = max(int(e["score"]) for e in evaluated)
        print(f"\n=== {target_date} {target_slot} 최종 순위 및 우승자 재적용 (최고점 {max_score}점) ===")
        refreshed.sort(key=lambda x: int(x.get("score") or -1), reverse=True)
        for e in refreshed:
            sc = e.get("score")
            new_win = isinstance(sc, (int, float)) and int(sc) == max_score
            if bool(e.get("isWinner")) != new_win:
                col.update_one({"_id": e["_id"]}, {"$set": {"isWinner": new_win, "updatedAt": now}})
            badge = " 👑 WIN" if new_win else ""
            print(f" - {e.get('member')}: {sc if sc is not None else '미평가'}점{badge}")


if __name__ == "__main__":
    main()
