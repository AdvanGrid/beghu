// Merge queue and automatic branch deletion probe (wayfinder ticket #252).
// A library for the scenarios in queue-run.mjs, using the user tokens device-token.mjs saves
// (owner, other) and the App's installation token ("inst"). Every call and its answer, verbatim,
// is appended to .dev/probe/252/calls.jsonl.
import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { api, INSTALLATION } from "./toms.mjs";
const dev = new URL("../../.dev/", import.meta.url).pathname.replace(/\/\.t3\/worktrees\/beghu\/[^/]+/, "/dev/beghu");
mkdirSync(`${dev}probe/252`, { recursive: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const now = () => new Date().toISOString();
let inst;
async function token(label) {
  if (label === "none") return null;
  if (label !== "inst") return JSON.parse(readFileSync(`${dev}probe/236/user-${label}.json`)).access_token;
  inst ??= (await api(`/app/installations/${INSTALLATION}/access_tokens`, { method: "POST" })).json.token;
  return inst;
}
/** One REST call: { status, json, accepted }. */
export async function rest(label, method, path, body) {
  const t = await token(label), t0 = Date.now();
  const r = await fetch(`https://api.github.com${path}`, { method, body: body && JSON.stringify(body),
    headers: { ...(t && { authorization: `Bearer ${t}` }), accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" } });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  const rec = { at: now(), label, method, path, body, status: r.status, ms: Date.now() - t0, accepted: r.headers.get("x-accepted-github-permissions"), response: json };
  appendFileSync(`${dev}probe/252/calls.jsonl`, JSON.stringify(rec) + "\n");
  return { status: r.status, json, accepted: rec.accepted };
}
/** One GraphQL call: the whole answer, errors included. */
export const gql = async (label, query, variables = {}) => (await rest(label, "POST", "/graphql", { query, variables })).json;
export const say = (what, v) => console.log(now().slice(11, 23), what, v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** A PR with one new file, `<name>.txt`, on a branch of its own. */
export async function openPr(repo, name, { content = "ok", base = "main", as = "owner", file = `${name}.txt` } = {}) {
  const head = (await rest(as, "GET", `/repos/${repo}/git/ref/heads/${base}`)).json.object.sha;
  await rest(as, "POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${name}`, sha: head });
  const old = await rest(as, "GET", `/repos/${repo}/contents/${file}?ref=${name}`);
  const put = await rest(as, "PUT", `/repos/${repo}/contents/${file}`, { message: `Probe ${name}`, content: Buffer.from(content + "\n").toString("base64"), branch: name, sha: old.json.sha });
  if (put.status > 201) throw new Error(JSON.stringify(put.json));
  const pr = await rest(as, "POST", `/repos/${repo}/pulls`, { title: `Probe ${name}`, head: name, base, body: "Wayfinder #252 probe." });
  if (pr.status !== 201) throw new Error(JSON.stringify(pr.json));
  say(`opened #${pr.json.number} ${name}`, put.json.commit.sha);
  return { repo, name, n: pr.json.number, id: pr.json.node_id, sha: put.json.commit.sha };
}
export const mergeAsync = async (pr, as, body = {}) => {
  const r = await rest(as, "PUT", `/repos/${pr.repo}/pulls/${pr.n}/merge-async`, { sha: pr.sha, ...body });
  say(`#${pr.n} merge-async by ${as} ${JSON.stringify(body)} -> ${r.status} (${r.accepted})`, r.json);
  return r;
};
/** Follow a merge-async uuid until it leaves `pending`, printing each change. */
export async function follow(pr, as, uuid, { every = 1000, max = 60 } = {}) {
  let last;
  for (let i = 0; i < max; i++) {
    const r = await rest(as, "GET", `/repos/${pr.repo}/pulls/${pr.n}/merge-async/${uuid}`);
    const s = `${r.status} ${JSON.stringify(r.json)}`;
    if (s !== last) say(`#${pr.n} uuid ->`, (last = s));
    if (r.json.status !== "pending") return r;
    await sleep(every);
  }
}
/** Seconds until the branch is gone (null: still there after `max` s). */
export async function branchGone(pr, max = 60) {
  const t0 = Date.now();
  while (Date.now() - t0 < max * 1000) {
    const r = await rest("inst", "GET", `/repos/${pr.repo}/git/ref/heads/${pr.name}`);
    if (r.status === 404) { say(`#${pr.n} branch gone`, `${((Date.now() - t0) / 1000).toFixed(1)}s after asking`); return (Date.now() - t0) / 1000; }
    await sleep(500);
  }
  say(`#${pr.n} branch still there`, `${max}s`); return null;
}
/** What a PR's queue fields say. */
export const QUEUE_FIELDS = `number state merged isInMergeQueue isMergeQueueEnabled mergeable mergeStateStatus viewerCanMergeAsAdmin viewerCanEnableAutoMerge
  autoMergeRequest { mergeMethod enabledAt enabledBy { login } }
  mergeQueueEntry { id position state enqueuedAt estimatedTimeToMerge jump solo enqueuer { login } headCommit { oid } baseCommit { oid } }`;
export async function queue(repo, as = "owner", branch = "main") {
  const [owner, name] = repo.split("/");
  return gql(as, `query($o:String!,$n:String!,$b:String!){ repository(owner:$o,name:$n){ deleteBranchOnMerge
    mergeQueue(branch:$b){ id url nextEntryEstimatedTimeToMerge configuration { checkResponseTimeout maximumEntriesToBuild maximumEntriesToMerge mergeMethod mergingStrategy minimumEntriesToMerge minimumEntriesToMergeWaitTime }
      entries(first:20){ totalCount nodes { position state pullRequest { number } headCommit { oid } } } } } }`, { o: owner, n: name, b: branch });
}
export async function prQueue(pr, as = "owner") {
  const [owner, name] = pr.repo.split("/");
  return gql(as, `query($o:String!,$n:String!,$p:Int!){ repository(owner:$o,name:$n){ pullRequest(number:$p){ ${QUEUE_FIELDS} } } }`, { o: owner, n: name, p: pr.n });
}
/** Poll several PRs' queue fields, printing changes, until none is queued (or `max` s). */
export async function watch(prs, { max = 300, every = 1000, until } = {}) {
  const last = {}, seen = new Set(), t0 = Date.now();
  while (Date.now() - t0 < max * 1000) {
    let busy = false;
    for (const pr of prs) {
      const r = await prQueue(pr);
      const p = r.data?.repository?.pullRequest;
      const e = p?.mergeQueueEntry;
      const s = p ? `${p.state} inQueue=${p.isInMergeQueue} ${p.mergeable}/${p.mergeStateStatus} entry=${e ? `${e.position} ${e.state} eta=${e.estimatedTimeToMerge} head=${e.headCommit?.oid.slice(0, 7)} base=${e.baseCommit?.oid.slice(0, 7)}` : "-"} auto=${p.autoMergeRequest?.mergeMethod ?? "-"}` : JSON.stringify(r.errors);
      if (s !== last[pr.n]) say(`  #${pr.n}`, (last[pr.n] = s));
      if (p?.isInMergeQueue) seen.add(pr.n);
      if (p?.isInMergeQueue || (p?.state === "OPEN" && (p?.autoMergeRequest || (!seen.has(pr.n) && Date.now() - t0 < 30e3)))) busy = true;
      if (until?.(p)) return;
    }
    if (!busy) return;
    await sleep(every);
  }
}
/** The queue's timeline items on a PR, verbatim. */
export async function timeline(pr) {
  const [owner, name] = pr.repo.split("/");
  const r = await gql("owner", `query($o:String!,$n:String!,$p:Int!){ repository(owner:$o,name:$n){ pullRequest(number:$p){ timelineItems(last:30, itemTypes:[ADDED_TO_MERGE_QUEUE_EVENT,REMOVED_FROM_MERGE_QUEUE_EVENT,MERGED_EVENT,HEAD_REF_DELETED_EVENT,AUTO_MERGE_ENABLED_EVENT,AUTO_MERGE_DISABLED_EVENT,CLOSED_EVENT]){ nodes { __typename
    ... on AddedToMergeQueueEvent { createdAt actor { login } enqueuer { login } }
    ... on RemovedFromMergeQueueEvent { createdAt actor { login } enqueuer { login } reason beforeCommit { oid } }
    ... on MergedEvent { createdAt actor { login } commit { oid } }
    ... on HeadRefDeletedEvent { createdAt actor { login } headRefName }
    ... on AutoMergeEnabledEvent { createdAt actor { login } } ... on AutoMergeDisabledEvent { createdAt actor { login } reason reasonCode }
    ... on ClosedEvent { createdAt actor { login } } } } } } }`, { o: owner, n: name, p: pr.n });
  for (const x of r.data?.repository.pullRequest.timelineItems.nodes ?? [r.errors]) say(`  #${pr.n} timeline`, x);
}
