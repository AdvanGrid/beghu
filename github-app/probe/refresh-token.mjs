// Refresh a saved App user token (they expire after 8 h): node github-app/probe/refresh-token.mjs <label>
import { readFileSync, writeFileSync } from "node:fs";
const dev = new URL("../../.dev/", import.meta.url).pathname.replace(/\/\.t3\/worktrees\/beghu\/[^/]+/, "/dev/beghu");
const { client_id, client_secret } = JSON.parse(readFileSync(`${dev}github-app/beghu-dev-toms.json`));
const file = `${dev}probe/236/user-${process.argv[2]}.json`;
const old = JSON.parse(readFileSync(file));
const t = await (await fetch("https://github.com/login/oauth/access_token", { method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
  body: JSON.stringify({ client_id, client_secret, grant_type: "refresh_token", refresh_token: old.refresh_token }) })).json();
if (t.error) { console.log("error", t.error, t.error_description); process.exit(1); }
writeFileSync(file, JSON.stringify({ ...t, login: old.login, at: new Date().toISOString() }), { mode: 0o600 });
console.log("refreshed", old.login, "expires_in", t.expires_in, "refresh_token_expires_in", t.refresh_token_expires_in);
