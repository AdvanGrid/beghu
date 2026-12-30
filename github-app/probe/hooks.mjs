// Dump the dev App's deliveries for the sandbox since a time, with payloads, and print a timeline.
// node github-app/probe/hooks.mjs <since ISO> <out.jsonl> [repo_id]
import { appendFileSync, writeFileSync } from "node:fs";
import { api, deliveries } from "./toms.mjs";
const [since, out, repoId = "1434073180"] = process.argv.slice(2);
const list = (await deliveries(since)).filter((d) => String(d.repository_id) === repoId).reverse();
writeFileSync(out, "");
const t0 = Date.parse(since);
for (const d of list) {
  const full = (await api(`/app/hook/deliveries/${d.id}`)).json;
  const p = full.request.payload;
  appendFileSync(out, JSON.stringify({ ...d, payload: p }) + "\n");
  const cr = p.check_run, cs = p.check_suite;
  // The payload's own moment, to time the delivery against.
  const own = cr ? (cr.completed_at ?? cr.started_at) : cs ? (cs.updated_at) : p.updated_at ?? p.pull_request?.updated_at ?? p.review?.submitted_at ?? p.head_commit?.timestamp;
  const lag = own ? ((Date.parse(d.delivered_at) - Date.parse(own)) / 1000).toFixed(1) + "s" : "";
  const what = cr ? `${cr.name} ${cr.status}/${cr.conclusion ?? "-"} prs=${cr.pull_requests.length} app=${cr.app.slug}`
    : cs ? `${cs.status}/${cs.conclusion ?? "-"} prs=${cs.pull_requests.length} app=${cs.app.slug} runs=${cs.latest_check_runs_count}`
    : p.context ? `${p.context} ${p.state} branches=${p.branches?.length}`
    : p.pull_request ? `#${p.pull_request.number} mergeable=${p.pull_request.mergeable} state=${p.pull_request.mergeable_state}`
    : p.ref ? `${p.ref} ${p.before?.slice(0, 7)}..${p.after?.slice(0, 7)}` : "";
  console.log(`${((Date.parse(d.delivered_at) - t0) / 1000).toFixed(1).padStart(7)}s  ${d.event}.${d.action ?? ""}  ${what}  lag ${lag}  ${JSON.stringify(full.request.payload).length}B`);
}
console.log(list.length, "deliveries");
