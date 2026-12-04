// 🎬 가챠 하이라이트 리플레이 저장소 (GCP gem 서버) — 2026-12-03
//  - oci2 의 가챠 서버가 당첨 리플레이를 PUT 으로 올리고(토큰 필요), 누구나 GET 으로 볼 수 있다.
//  - 파일: $REPLAY_DIR/<id>.json.gz (gzip). nginx: https://gacha2.silverruler.xyz/replay-store/<id>
//  - 환경변수: REPLAY_STORE_TOKEN (필수), REPLAY_DIR (기본 /var/lib/aial-replays), PORT (기본 4610)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const TOKEN = process.env.REPLAY_STORE_TOKEN || "";
const DIR = process.env.REPLAY_DIR || "/var/lib/aial-replays";
const PORT = Number(process.env.PORT || 4610);
const MAX_BYTES = 4 * 1024 * 1024;
if (!TOKEN || TOKEN.length < 24) {
  console.error("REPLAY_STORE_TOKEN 이 없습니다");
  process.exit(1);
}
fs.mkdirSync(DIR, { recursive: true });

const ID_RE = /^g(win|play)_[\w]{4,80}$/;
// 꽝 리플레이(gplay_*)는 30일 보관 (12-05). 당첨(gwin_*)은 계속 보관.
const LOSS_KEEP_MS = 30 * 86400_000;
function sweepLossReplays() {
  fs.readdir(DIR, (err, names) => {
    if (err) return;
    const cut = Date.now() - LOSS_KEEP_MS;
    for (const n of names) {
      if (!n.startsWith("gplay_")) continue;
      const f = path.join(DIR, n);
      fs.stat(f, (e, st) => { if (!e && st.mtimeMs < cut) fs.unlink(f, () => {}); });
    }
  });
}
sweepLossReplays();
setInterval(sweepLossReplays, 3600_000);
const send = (res, code, body, headers = {}) => {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const m = url.pathname.match(/^\/replay-store\/([^/]+)$/);
    if (url.pathname === "/replay-store/health") return send(res, 200, { ok: true });
    if (!m || !ID_RE.test(m[1])) return send(res, 404, { ok: false, message: "not found" });
    const file = path.join(DIR, `${m[1]}.json.gz`);

    if (req.method === "GET" || req.method === "HEAD") {
      fs.stat(file, (err, st) => {
        if (err) return send(res, 404, { ok: false, message: "리플레이가 없습니다." });
        const gz = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
        const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" };
        if (gz) {
          res.writeHead(200, { ...headers, "Content-Encoding": "gzip", "Content-Length": st.size });
          if (req.method === "HEAD") return res.end();
          fs.createReadStream(file).pipe(res);
        } else {
          res.writeHead(200, headers);
          if (req.method === "HEAD") return res.end();
          fs.createReadStream(file).pipe(zlib.createGunzip()).pipe(res);
        }
      });
      return;
    }

    if (req.method === "PUT") {
      if (req.headers["x-replay-token"] !== TOKEN) return send(res, 401, { ok: false, message: "unauthorized" });
      const chunks = [];
      let size = 0;
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_BYTES) {
          send(res, 413, { ok: false, message: "too large" });
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => {
        if (res.writableEnded) return;
        const buf = Buffer.concat(chunks);
        try {
          const doc = JSON.parse(buf.toString("utf8"));
          if (!Array.isArray(doc?.frames)) throw new Error("frames 없음");
        } catch (e) {
          return send(res, 400, { ok: false, message: "bad json" });
        }
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFile(tmp, zlib.gzipSync(buf, { level: 6 }), (err) => {
          if (err) return send(res, 500, { ok: false });
          fs.rename(tmp, file, (e2) => (e2 ? send(res, 500, { ok: false }) : send(res, 200, { ok: true })));
        });
      });
      return;
    }
    send(res, 405, { ok: false });
  })
  .listen(PORT, "127.0.0.1", () => console.log(`replay-store on 127.0.0.1:${PORT} → ${DIR}`));
