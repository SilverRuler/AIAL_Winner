/**
 * 🪜 사다리타기 (시즌2 · 시스템 3) — 가챠권을 걸지 않는 "현실 내기" 기록 도구
 *  - 만들 때 서버가 가로줄과 결과를 확정·저장 → 누가 열어도 같은 사다리, 같은 결과 (화면은 재생만)
 */
import { NextRequest } from 'next/server';
import { getDatabase } from '@/lib/mongodb';
import { recordGachaLog } from '@/lib/gachaServer';
import { announce, arcadeAuth, arcadeSuspended, isMemberName, jsonNoStore } from '@/lib/arcade';

export const dynamic = 'force-dynamic';

const clean = (v: unknown, max: number) =>
  String(v ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export async function GET(request: NextRequest) {
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  const id = new URL(request.url).searchParams.get('id');
  if (id) {
    const g = await db.collection('ladder_games').findOne({ _id: id as any }, { projection: { _id: 0 } });
    return g ? jsonNoStore({ success: true, game: g }) : jsonNoStore({ success: false, message: '사다리를 찾을 수 없어요.' }, 404);
  }
  const list = await db
    .collection('ladder_games')
    .find({}, { projection: { _id: 0, id: 1, title: 1, hostMember: 1, participants: 1, results: 1, createdAt: 1 } })
    .sort({ createdAt: -1 })
    .limit(10)
    .toArray();
  return jsonNoStore({ success: true, games: list });
}

/** 가로줄 생성: 행마다 이웃 칸과 겹치지 않게 랜덤 */
function makeRungs(n: number) {
  const rows = Math.max(8, n * 2 + 4);
  const rungs: { col: number; row: number }[] = [];
  for (let row = 0; row < rows; row++) {
    let prev = -2;
    for (let col = 0; col < n - 1; col++) {
      if (col - prev > 1 && Math.random() < 0.42) {
        rungs.push({ col, row });
        prev = col;
      }
    }
  }
  // 모든 칸 사이에 가로줄이 최소 1개는 있게 (안 그러면 그대로 내려감)
  for (let col = 0; col < n - 1; col++) {
    if (!rungs.some((r) => r.col === col)) {
      for (let row = 0; row < rows; row++) {
        if (!rungs.some((r) => r.row === row && Math.abs(r.col - col) <= 1)) {
          rungs.push({ col, row });
          break;
        }
      }
    }
  }
  rungs.sort((a, b) => a.row - b.row || a.col - b.col);
  return { rows, rungs };
}

function walk(start: number, rows: number, rungs: { col: number; row: number }[]) {
  let c = start;
  for (let row = 0; row < rows; row++) {
    if (rungs.some((r) => r.row === row && r.col === c)) c += 1;
    else if (rungs.some((r) => r.row === row && r.col === c - 1)) c -= 1;
  }
  return c;
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const auth = arcadeAuth(request, body);
  if (!auth.ok) return auth.res;
  const db = await getDatabase();
  if (!db) return jsonNoStore({ success: false, message: 'DB 연결 실패' }, 500);
  if (await arcadeSuspended(db, 'ladder', false)) return jsonNoStore({ success: false, message: '사다리는 점검 중입니다.' }, 423);

  const participants: string[] = Array.isArray(body?.participants) ? [...new Set<string>(body.participants.map((p: unknown) => clean(p, 12)).filter(Boolean))] : [];
  if (participants.length < 2 || participants.length > 12) return jsonNoStore({ success: false, message: '참가자는 2~12명이에요.' }, 400);
  if (!participants.every(isMemberName)) return jsonNoStore({ success: false, message: '참가자는 멤버 중에서 골라주세요.' }, 400);
  const rawPrizes: string[] = Array.isArray(body?.prizes) ? body.prizes.map((p: unknown) => clean(p, 16)) : [];
  const prizes = participants.map((_, i) => rawPrizes[i] || '통과');
  if (!prizes.some((p) => p !== '통과')) return jsonNoStore({ success: false, message: '당첨/벌칙 항목을 1개 이상 적어주세요.' }, 400);
  const title = clean(body?.title, 30) || '사다리타기';

  const { rows, rungs } = makeRungs(participants.length);
  const results = participants.map((member, i) => ({ member, prize: prizes[walk(i, rows, rungs)] }));
  const now = Date.now();
  const id = `lad_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const game = { id, title, hostMember: auth.member, participants, prizes, rows, rungs, results, createdAt: now };
  await db.collection('ladder_games').insertOne({ _id: id as any, ...game });
  await recordGachaLog(db, {
    type: 'ladder',
    member: auth.member,
    message: `🪜 [사다리] ${auth.member}님이 "${title}" 사다리를 만들었습니다 (${participants.length}명)`,
    meta: { ladderId: id },
    createdAt: now,
  });
  if (body?.announce) {
    const lines = results.filter((r) => r.prize !== '통과').map((r) => `${r.member} → ${r.prize}`);
    // 결과는 애니메이션이 끝날 즈음 공지
    setTimeout(() => {
      announce(
        `🪜 <b>[사다리] ${title}</b>\n` + results.map((r) => `• ${r.member} → <b>${r.prize}</b>`).join('\n'),
        `🪜 "${title}" 결과: ${lines.join(', ') || '전원 통과'}`
      );
    }, 9000);
  }
  return jsonNoStore({ success: true, game });
}
