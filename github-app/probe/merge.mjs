// Merge, bypass, auto-merge, update-branch and re-run probe (wayfinder ticket #236) on AdvanGrid/beghu-sandbox.
// node github-app/probe/merge.mjs <token-label> <METHOD> <path> [json-body]   (REST)
// node github-app/probe/merge.mjs <token-label> gql '<query>' [json-variables]  (GraphQL)
// <token-label>: a user token saved by device-token.mjs (owner, other), or "inst" for an installation token.
// Every call and its answer, verbatim, is appended to .dev/probe/236/calls.jsonl.
import { readFileSync, appendFileSync } from "node:fs";
import { api, INSTALLATION } from "./toms.mjs";
const instToken = async () => (await api(`/app/installations/${INSTALLATION}/access_tokens`, { method: "POST" })).json.token;
const dev = new URL("../../.dev/", import.meta.url).pathname.replace(/\/\.t3\/worktrees\/beghu\/[^/]+/, "/dev/beghu");
const [label, method, path, body] = process.argv.slice(2);
const token = label === "inst"
  ? await instToken()
  : JSON.parse(readFileSync(`${dev}probe/236/user-${label}.json`)).access_token;
const gql = method === "gql";
const url = gql ? "https://api.github.com/graphql" : `https://api.github.com${path}`;
const init = { method: gql ? "POST" : method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" } };
if (gql) init.body = JSON.stringify({ query: path, variables: body ? JSON.parse(body) : {} });
else if (body) init.body = body;
const t0 = Date.now();
const r = await fetch(url, init);
const text = await r.text();
let json; try { json = JSON.parse(text); } catch { json = text; }
const rec = { at: new Date().toISOString(), label, method, path, body: body ? JSON.parse(body) : undefined, status: r.status, ms: Date.now() - t0,
  sso: r.headers.get("x-github-sso"), accepted: r.headers.get("x-accepted-github-permissions"), response: json };
appendFileSync(`${dev}probe/236/calls.jsonl`, JSON.stringify(rec) + "\n");
console.log(r.status, "accepted-permissions:", rec.accepted);
console.log(JSON.stringify(json, null, 2).slice(0, 3000));
