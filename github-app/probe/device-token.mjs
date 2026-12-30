// A GitHub App user token for beghu-dev-toms by device flow (wayfinder ticket #236):
// node github-app/probe/device-token.mjs <label>. Prints the code to enter at github.com/login/device,
// then saves the token to .dev/probe/236/user-<label>.json (mode 600).
import { readFileSync, writeFileSync } from "node:fs";
const dev = new URL("../../.dev/", import.meta.url).pathname.replace(/\/\.t3\/worktrees\/beghu\/[^/]+/, "/dev/beghu");
const { client_id } = JSON.parse(readFileSync(`${dev}github-app/beghu-dev-toms.json`));
const label = process.argv[2] ?? "owner";
const post = async (url, body) => (await fetch(url, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const code = await post("https://github.com/login/device/code", { client_id });
console.log(`enter ${code.user_code} at ${code.verification_uri} (expires in ${code.expires_in}s)`);
let interval = code.interval;
for (;;) {
  await new Promise((r) => setTimeout(r, interval * 1000));
  const t = await post("https://github.com/login/oauth/access_token", { client_id, device_code: code.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code" });
  if (t.error === "authorization_pending") continue;
  if (t.error === "slow_down") { interval = t.interval; continue; }
  if (t.error) { console.log("error", t.error, t.error_description); process.exit(1); }
  const who = await (await fetch("https://api.github.com/user", { headers: { authorization: `Bearer ${t.access_token}` } })).json();
  writeFileSync(`${dev}probe/236/user-${label}.json`, JSON.stringify({ ...t, login: who.login, at: new Date().toISOString() }), { mode: 0o600 });
  console.log("saved token for", who.login);
  break;
}
