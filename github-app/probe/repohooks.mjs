// Dump a repo webhook's recorded deliveries with payloads (#252). The hook's URL is a .invalid host, so
// GitHub records each delivery as failed and nothing leaves GitHub. Uses `gh` (an admin's token).
// node github-app/probe/repohooks.mjs <owner/repo> <hook id> <since ISO> <out.jsonl> [event,event…]
import { execFileSync } from "node:child_process";
import { writeFileSync, appendFileSync } from "node:fs";
const [repo, hook, since, out, only] = process.argv.slice(2);
const events = only?.split(",");
// Delivery ids exceed 2^53: keep them as strings.
const get = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 1 << 28 }).replace(/("id":\s*)(\d{16,})/g, '$1"$2"'));
const list = []; let cursor = "";
for (;;) {
  const raw = execFileSync("gh", ["api", "-i", `repos/${repo}/hooks/${hook}/deliveries?per_page=100${cursor}`], { encoding: "utf8", maxBuffer: 1 << 28 });
  const body = JSON.parse(raw.slice(raw.indexOf("\r\n\r\n") + 4).replace(/("id":\s*)(\d{16,})/g, '$1"$2"'));
  const page = body.filter((d) => d.delivered_at >= since);
  list.push(...page);
  const next = raw.match(/[?&]cursor=([^&>]+)[^>]*>; rel="next"/)?.[1];
  if (page.length < body.length || !next) break;
  cursor = `&cursor=${next}`;
}
writeFileSync(out, "");
for (const d of list.reverse().filter((d) => !events || events.includes(d.event))) {
  const p = get(`repos/${repo}/hooks/${hook}/deliveries/${d.id}`).request.payload;
  appendFileSync(out, JSON.stringify({ at: d.delivered_at, event: d.event, action: d.action, payload: p }) + "\n");
  const pr = p.pull_request, mg = p.merge_group;
  const what = mg ? `${mg.head_ref} head=${mg.head_sha.slice(0, 7)} base=${mg.base_sha.slice(0, 7)} reason=${p.reason ?? "-"}`
    : d.event === "pull_request" ? `#${pr.number} state=${pr.state} merged=${pr.merged} merged_by=${pr.merged_by?.login ?? "-"} reason=${p.reason ?? "-"} updated=${pr.updated_at}`
    : p.check_run ? `${p.check_run.name} ${p.check_run.status}/${p.check_run.conclusion ?? "-"} branch=${p.check_run.check_suite.head_branch} prs=${p.check_run.pull_requests.length}`
    : p.ref ? `${p.ref_type ?? ""} ${p.ref} ${p.before?.slice(0, 7) ?? ""}..${p.after?.slice(0, 7) ?? ""} deleted=${p.deleted ?? "-"}` : "";
  console.log(d.delivered_at.slice(11, 23), `${d.event}.${d.action ?? ""}`, what, `by ${p.sender?.login}`);
}
