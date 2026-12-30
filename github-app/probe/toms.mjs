// App-JWT and installation-token calls for the beghu-dev-toms App (credentials in .dev/github-app/).
// node github-app/probe/toms.mjs <path> [--inst]   (--inst: with an installation token for AdvanGrid)
import { readFileSync } from "node:fs";
import { createSign } from "node:crypto";
// In a T3 worktree, the credentials are still in the main checkout's .dev/.
const dir = new URL("../../.dev/github-app", import.meta.url).pathname.replace(/\/\.t3\/worktrees\/beghu\/[^/]+/, "/dev/beghu");
const app = JSON.parse(readFileSync(`${dir}/beghu-dev-toms.json`));
const pem = readFileSync(`${dir}/beghu-dev-toms.pem`, "utf8");
export const INSTALLATION = 175377352;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
export function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: app.client_id })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(pem, "base64url")}`;
}
async function call(path, token, init = {}) {
  const r = await fetch(path.startsWith("http") ? path : `https://api.github.com${path}`, {
    ...init, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...init.headers },
  });
  const text = await r.text();
  // Delivery ids exceed 2^53: keep every bare integer of 16+ digits as a string.
  const safe = text.replace(/([:\[,]\s*)(\d{16,})(?=\s*[,}\]])/g, '$1"$2"');
  let json = null; try { json = JSON.parse(safe); } catch {}
  return { status: r.status, link: r.headers.get("link"), headers: r.headers, json };
}
export const api = (path, init) => call(path, jwt(), init);
let tok;
export async function inst(path, init) {
  if (!tok || tok.exp < Date.now() + 60e3) {
    const r = await api(`/app/installations/${INSTALLATION}/access_tokens`, { method: "POST" });
    tok = { t: r.json.token, exp: Date.parse(r.json.expires_at) };
  }
  return call(path, tok.t, init);
}
export async function deliveries(sinceIso) {
  const out = []; let url = "/app/hook/deliveries?per_page=100";
  while (url) {
    const r = await api(url);
    for (const d of r.json) { if (d.delivered_at < sinceIso) return out; out.push(d); }
    url = r.link?.match(/<([^>]+)>; rel="next"/)?.[1];
  }
  return out;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = process.argv[3] === "--inst" ? await inst(process.argv[2]) : await api(process.argv[2]);
  console.log(r.status, JSON.stringify(r.json, null, 2));
}
