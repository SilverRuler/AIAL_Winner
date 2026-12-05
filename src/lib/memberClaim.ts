// 멤버 중복 접속 방지 — 프로세스 메모리 (pm2 단일 프로세스 기준)
//  로그인 없이 멤버 버튼으로 고르는 구조라, 한 기기(브라우저 = clientId)가 고른 멤버는
//  하트비트가 끊길 때까지 다른 기기에서 고를 수 없게 잡아 둔다.
export const MEMBER_CLAIM_TTL_MS = 35_000;

interface Claim {
  cid: string;
  lastSeen: number;
}
const g = globalThis as unknown as { __aialMemberClaims?: Map<string, Claim> };
function claims(): Map<string, Claim> {
  if (!g.__aialMemberClaims) g.__aialMemberClaims = new Map();
  return g.__aialMemberClaims;
}
function prune(now: number) {
  for (const [m, c] of claims()) if (now - c.lastSeen > MEMBER_CLAIM_TTL_MS) claims().delete(m);
}
export const isValidClientId = (cid: unknown): cid is string => typeof cid === "string" && /^[\w-]{8,64}$/.test(cid);

/** 멤버를 잡거나(하트비트 겸) 실패 시 ok:false. 한 기기는 멤버 하나만 잡는다. */
export function claimMember(member: string, cid: string, now = Date.now()): { ok: boolean } {
  prune(now);
  const cur = claims().get(member);
  if (cur && cur.cid !== cid) return { ok: false };
  for (const [m, c] of claims()) if (c.cid === cid && m !== member) claims().delete(m);
  claims().set(member, { cid, lastSeen: now });
  return { ok: true };
}

/** 읽기 전용: 이 cid 가 지금 이 멤버를 잡고 있나 (잡기·갱신 안 함) */
export function isClaimedBy(member: string, cid: string, now = Date.now()): boolean {
  prune(now);
  const cur = claims().get(member);
  return !!cur && cur.cid === cid;
}

export function releaseMember(member: string, cid: string) {
  const cur = claims().get(member);
  if (cur && cur.cid === cid) claims().delete(member);
}

/** 다른 기기가 잡고 있는 멤버 목록 (내 cid 제외) */
export function getClaimedMembers(cid?: string | null, now = Date.now()): string[] {
  prune(now);
  const out: string[] = [];
  for (const [m, c] of claims()) if (c.cid !== cid) out.push(m);
  return out;
}
