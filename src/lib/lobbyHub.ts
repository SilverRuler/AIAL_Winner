// 🏛️ 3D 로비 실시간 허브 — 프로세스 메모리 (pm2 단일 프로세스 기준)
//  - 위치: 멤버별 마지막 위치 (방향키로 움직인 내 캐릭터) · 30초 동안 소식이 없으면 사라짐
//  - 채팅: 최근 80개 · 6시간 보관 (서버 재시작 시 초기화)
export interface LobbyPos {
  member: string;
  x: number;
  z: number;
  yaw: number;
  at: number;
}
export interface LobbyChat {
  id: string;
  member: string;
  text: string;
  ts: number;
  /** 12-05: 로비에서 게임 중인 사람 앞에서 말 걸기 → 그 사람 게임 화면 왼쪽 위에도 표시 */
  to?: string;
  /** 12-05: 관리자 "/전체 ..." → 모든 화면(로비·게임) 왼쪽 위에 표시 */
  broadcast?: boolean;
}
const POS_TTL_MS = 30_000;
const CHAT_MAX = 80;
const CHAT_KEEP_MS = 6 * 3600_000;
const CHAT_GAP_MS = 700;

/** 12-05 감정표현 (👋 💃 🎉 😭 👍 ❤️) — 8초 동안만 보관 */
export interface LobbyEmote {
  id: string;
  member: string;
  emote: string;
  at: number;
}
export const LOBBY_EMOTES = ['wave', 'dance', 'cheer', 'sad', 'thumbs', 'heart'] as const;
const EMOTE_KEEP_MS = 8_000;
const EMOTE_GAP_MS = 1_200;

const g = globalThis as unknown as {
  __aialLobbyHub?: { pos: Map<string, LobbyPos>; chat: LobbyChat[]; gate: Map<string, number>; emotes?: LobbyEmote[]; emoteGate?: Map<string, number> };
};
function hub() {
  if (!g.__aialLobbyHub) g.__aialLobbyHub = { pos: new Map(), chat: [], gate: new Map() };
  const h = g.__aialLobbyHub;
  if (!h.emotes) h.emotes = [];
  if (!h.emoteGate) h.emoteGate = new Map();
  return h as Required<typeof h>;
}

export function addLobbyEmote(member: string, emote: string, now = Date.now()): LobbyEmote | null {
  if (!(LOBBY_EMOTES as readonly string[]).includes(emote)) return null;
  const h = hub();
  if (now - (h.emoteGate.get(member) || 0) < EMOTE_GAP_MS) return null;
  h.emoteGate.set(member, now);
  const e: LobbyEmote = { id: `em_${now}_${Math.random().toString(36).slice(2, 6)}`, member, emote, at: now };
  h.emotes.push(e);
  while (h.emotes.length > 40 || (h.emotes.length && now - h.emotes[0].at > EMOTE_KEEP_MS)) h.emotes.shift();
  return e;
}
export function getLobbyEmotes(now = Date.now()): LobbyEmote[] {
  return hub().emotes.filter((e) => now - e.at < EMOTE_KEEP_MS);
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export function setLobbyPos(member: string, x: number, z: number, yaw: number, now = Date.now()) {
  hub().pos.set(member, {
    member,
    x: Math.round(clamp(x, -15.5, 15.5) * 100) / 100, // 12-08: 로비 1.3배 (x ±14.3, z ±10.66)
    z: Math.round(clamp(z, -11.5, 11.5) * 100) / 100,
    yaw: Math.round(((yaw % 360) + 360) % 360),
    at: now,
  });
}
export function getLobbyPositions(now = Date.now()): LobbyPos[] {
  const out: LobbyPos[] = [];
  for (const [m, p] of hub().pos) {
    if (now - p.at > POS_TTL_MS) hub().pos.delete(m);
    else out.push(p);
  }
  return out;
}

/** 줄바꿈·제어문자 제거, 80자 제한 */
export function cleanChatText(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

export function addLobbyChat(member: string, text: string, now = Date.now(), system = false, extra: { to?: string; broadcast?: boolean } = {}): LobbyChat | null {
  const h = hub();
  if (!system && now - (h.gate.get(member) || 0) < CHAT_GAP_MS) return null;
  h.gate.set(member, now);
  const msg: LobbyChat = { id: `lc_${now}_${Math.random().toString(36).slice(2, 7)}`, member, text, ts: now };
  if (extra.to) msg.to = extra.to;
  if (extra.broadcast) msg.broadcast = true;
  h.chat.push(msg);
  while (h.chat.length > CHAT_MAX || (h.chat.length && now - h.chat[0].ts > CHAT_KEEP_MS)) h.chat.shift();
  return msg;
}

export function getLobbyChat(since: number, now = Date.now()): LobbyChat[] {
  return hub().chat.filter((c) => c.ts > since && now - c.ts < CHAT_KEEP_MS);
}
