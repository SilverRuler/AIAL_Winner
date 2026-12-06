/**
 * 🧵 12-07 대형 뽑기 줄 끊기 (#18 보아 핸콕 · #19 알베도) — 줄 체력 (기계마다 1개, DB cut_ropes)
 *  - 한 판 = CUT 1번. PERFECT 2.5 / GOOD 1.25 / MISS 0 을 깎는다. 6 이상이면 끊김 → 새 인형·새 줄(0).
 *  - 단계: 흰(0~1.2) · 회색 · 갈색 · 주황 · 빨강(4.8~)  (웹/Unity 와 같은 기준)
 *  - 마지막으로 맞힌 뒤 1시간마다 1단계(1.2)씩 회복.
 */
import type { Db } from 'mongodb';

export const CUT_ROPE_MACHINES = [17, 18];
export const CUT_HP_MAX = 6;
export const CUT_STAGE_HP = 1.2;
export const CUT_DMG: Record<string, number> = { perfect: 2.5, good: 1.25, miss: 0 };
export const CUT_HEAL_MS = 60 * 60 * 1000;

export type CutRopeDoc = { _id: string; machineIndex: number; hp: number; lastHitAt: number; lastTurnId?: string | null };
export type CutRopeView = { hp: number; stage: number; lastHitAt: number; nextHealAt: number | null };

export const cutStage = (hp: number) => Math.max(0, Math.min(4, Math.floor(hp / CUT_STAGE_HP)));

/** 시간 회복을 반영한 지금 체력(깎인 양) */
export function effectiveCutHp(d: Pick<CutRopeDoc, 'hp' | 'lastHitAt'> | null | undefined, now: number): number {
  if (!d || !(d.hp > 0)) return 0;
  const steps = Math.floor(Math.max(0, now - (d.lastHitAt || 0)) / CUT_HEAL_MS);
  return Math.max(0, Math.round((d.hp - steps * CUT_STAGE_HP) * 100) / 100);
}

export function cutRopeView(d: CutRopeDoc | null | undefined, now: number): CutRopeView {
  const hp = effectiveCutHp(d, now);
  let nextHealAt: number | null = null;
  if (d && hp > 0) {
    const steps = Math.floor(Math.max(0, now - d.lastHitAt) / CUT_HEAL_MS);
    nextHealAt = d.lastHitAt + (steps + 1) * CUT_HEAL_MS;
  }
  return { hp, stage: cutStage(hp), lastHitAt: d?.lastHitAt || 0, nextHealAt };
}

export async function loadCutRopes(db: Db, now: number): Promise<Record<number, CutRopeView>> {
  const docs = (await db.collection('cut_ropes').find({}).toArray()) as any as CutRopeDoc[];
  const out: Record<number, CutRopeView> = {};
  for (const m of CUT_ROPE_MACHINES) out[m] = cutRopeView(docs.find((d) => d.machineIndex === m), now);
  return out;
}
