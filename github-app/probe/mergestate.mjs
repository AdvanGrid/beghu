// Read every open sandbox PR's merge state with the dev App's installation token, timed.
// node github-app/probe/mergestate.mjs [repeat] [interval ms]
import { inst } from "./toms.mjs";
const q = `query { repository(owner:"AdvanGrid", name:"beghu-sandbox") { pullRequests(states:OPEN, first:50) { nodes {
  number headRefOid baseRefName baseRefOid mergeable mergeStateStatus reviewDecision autoMergeRequest { enabledAt mergeMethod }
  statusCheckRollup { state } } } } rateLimit { cost remaining } }`;
const [n = 1, gap = 1000] = process.argv.slice(2).map(Number);
for (let i = 0; i < n; i++) {
  const t = Date.now();
  const r = await inst("/graphql", { method: "POST", body: JSON.stringify({ query: q }) });
  const prs = r.json.data.repository.pullRequests.nodes;
  const rows = [];
  for (const p of prs) {
    const c = await inst(`/repos/AdvanGrid/beghu-sandbox/compare/${p.baseRefName}...${p.headRefOid}`);
    rows.push(`#${p.number} ${p.mergeable}/${p.mergeStateStatus} review=${p.reviewDecision} checks=${p.statusCheckRollup?.state} auto=${p.autoMergeRequest ? p.autoMergeRequest.mergeMethod : "-"} behind=${c.json.behind_by} ahead=${c.json.ahead_by} base=${p.baseRefOid.slice(0, 7)}`);
  }
  console.log(new Date(t).toISOString().slice(11, 23), `${Date.now() - t}ms cost=${r.json.data.rateLimit.cost}`, rows.join("  |  "));
  if (i < n - 1) await new Promise((res) => setTimeout(res, gap));
}
