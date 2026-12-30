// The merge queue scenarios (#252) on the public AdvanGrid/beghu-queue-sandbox: node github-app/probe/queue-run.mjs <scenario>
import { openPr, mergeAsync, follow, branchGone, timeline, rest, gql, say, watch, sleep, now, queue, prQueue } from "./queue.mjs";
const repo = "AdvanGrid/beghu-queue-sandbox", t = Date.now().toString(36).slice(-5);
const pr = (name, content, as) => openPr(repo, `${name}-${t}`, { content, as, file: `q/${name}-${t}.txt` });
/** Wait for the PR's own `test` check to finish. */
const checked = async (p) => { for (;;) { const r = await rest("inst", "GET", `/repos/${repo}/commits/${p.sha}/check-runs`); const c = r.json.check_runs?.find((x) => x.name === "test"); if (c?.status === "completed") return say(`#${p.n} test`, c.conclusion); await sleep(2000); } };
const uuidOf = (r) => r.json.details?.uuid;
const DEQ = `mutation($i:ID!){ dequeuePullRequest(input:{id:$i}){ mergeQueueEntry { id position state pullRequest { number } } } }`;
const ENQ = `mutation($i:ID!,$j:Boolean,$h:GitObjectID){ enqueuePullRequest(input:{pullRequestId:$i, jump:$j, expectedHeadOid:$h}){ mergeQueueEntry { id position state jump } } }`;
const AUTO = `mutation($i:ID!,$m:PullRequestMergeMethod){ enablePullRequestAutoMerge(input:{pullRequestId:$i, mergeMethod:$m}){ pullRequest { isInMergeQueue autoMergeRequest { mergeMethod } } } }`;
const scenarios = {
  // Two PRs through the queue: default and merge_queue, a method the queue doesn't use, repeats while queued.
  async merge() {
    const a = await pr("a", "ok"), b = await pr("b", "sleep 20", "other");
    await Promise.all([checked(a), checked(b)]);
    say("before", (await prQueue(a)).data.repository.pullRequest);
    const ra = await mergeAsync(a, "owner", { merge_action: "default", merge_method: "merge" });
    const w = watch([a, b], { max: 400 });
    await follow(a, "owner", uuidOf(ra));
    const rb = await mergeAsync(b, "other", { merge_action: "merge_queue" });
    await follow(b, "other", uuidOf(rb));
    await mergeAsync(b, "other", { merge_action: "merge_queue" });
    say("queue", await queue(repo));
    await w;
    for (const [p, r, l] of [[a, ra, "owner"], [b, rb, "other"]]) { await follow(p, l, uuidOf(r), { max: 1 }); await branchGone(p, 30); await timeline(p); }
    for (const p of [a, b]) say(`#${p.n} merged by`, ((r) => ({ by: r.merged_by?.login, at: r.merged_at, sha: r.merge_commit_sha }))((await rest("inst", "GET", `/repos/${repo}/pulls/${p.n}`)).json));
  },
  // A group that fails, with a good PR queued behind it.
  async fail() {
    const a = await pr("bad", "fail-queue\nsleep 15"), b = await pr("behind", "ok", "other");
    await Promise.all([checked(a), checked(b)]);
    const ra = await mergeAsync(a, "owner"); await follow(a, "owner", uuidOf(ra));
    const w = watch([a, b], { max: 400 });
    const rb = await mergeAsync(b, "other"); await follow(b, "other", uuidOf(rb));
    await w;
    await follow(a, "owner", uuidOf(ra), { max: 1 });
    say("after", (await prQueue(a)).data.repository.pullRequest);
    say("comments", (await rest("inst", "GET", `/repos/${repo}/issues/${a.n}/comments`)).json.map((c) => [c.user.login, c.body]));
    for (const p of [a, b]) await timeline(p);
  },
  // Refusals and the ways past the queue, for the admin and the Write collaborator.
  async bypass() {
    const names = ["dirA", "dirO", "bypO", "bypA", "syncO", "stale", "failA", "failQ"];
    const p = {}; for (const n of names) p[n] = await pr(n, n.startsWith("fail") ? "fail-pr" : "ok");
    await Promise.all(names.map((n) => checked(p[n])));
    const go = async (x, as, body) => { const r = await mergeAsync(x, as, body); if (uuidOf(r)) await follow(x, as, uuidOf(r)); };
    say("direct_merge, no bypass, admin"); await go(p.dirA, "owner", { merge_action: "direct_merge" });
    say("direct_merge, no bypass, write"); await go(p.dirO, "other", { merge_action: "direct_merge" });
    say("direct_merge + bypass, write"); await go(p.bypO, "other", { merge_action: "direct_merge", bypass_rules: true });
    say("merge_queue + bypass, admin"); await go(p.bypA, "owner", { merge_action: "merge_queue", bypass_rules: true });
    say("default + bypass, admin"); await go(p.dirO, "owner", { merge_action: "default", bypass_rules: true });
    say("direct_merge + bypass + method, admin"); await go(p.dirA, "owner", { merge_action: "direct_merge", bypass_rules: true, merge_method: "merge" });
    say("sync merge, write", await rest("other", "PUT", `/repos/${repo}/pulls/${p.syncO.n}/merge`, { sha: p.syncO.sha }));
    say("stale sha"); await go({ ...p.stale, sha: "43031e9e0ad8b56e9bf1697f8c319fd0454339b6" }, "owner", {});
    say("failing PR check, default, admin"); await go(p.failA, "owner", {});
    say("failing PR check, enqueuePullRequest", await gql("owner", ENQ, { i: p.failA.id }));
    say("failing PR check, write + bypass"); await go(p.failA, "other", { bypass_rules: true });
    say("failing PR check, direct_merge + bypass, admin"); await go(p.failQ, "owner", { merge_action: "direct_merge", bypass_rules: true });
    await watch(names.map((n) => p[n]), { max: 300, every: 2000 });
    for (const n of names) { say(n); await timeline(p[n]); }
  },
  // Every way out of the queue but merging: taken out by a person, a push, a close, a base change; and jumping.
  async leave() {
    const names = ["slow", "mine", "theirs", "push", "close", "base", "jumpO", "jumpA", "past"];
    const p = {}; for (const n of names) p[n] = await pr(n, "ok", n === "theirs" ? "other" : "owner");
    await Promise.all(names.map((n) => checked(p[n])));
    const all = names.map((n) => p[n]);
    const u = {};
    for (const n of names.filter((n) => !n.startsWith("jump"))) { u[n] = uuidOf(await mergeAsync(p[n], "owner")); }
    for (const n of Object.keys(u)) await follow(p[n], "owner", u[n]);
    const show = async (what) => { const q = await queue(repo); say(what, q.data.repository.mergeQueue.entries.nodes.map((e) => `#${e.pullRequest.number}:${e.position}:${e.state}`)); };
    await show("queued");
    say("jump, write", await gql("other", ENQ, { i: p.jumpO.id, j: true })); await show("after");
    say("jump, admin", await gql("owner", ENQ, { i: p.jumpA.id, j: true })); await show("after");
    say("enqueue again", await gql("owner", ENQ, { i: p.jumpA.id }));
    say("take out own (enqueuer)", await gql("owner", DEQ, { i: p.mine.id }));
    say("take out another's (write)", await gql("other", DEQ, { i: p.theirs.id }));
    say("take out again", await gql("owner", DEQ, { i: p.mine.id })); await show("after");
    say("push to a queued head", String((await rest("owner", "PUT", `/repos/${repo}/contents/q/${p.push.name}-2.txt`, { message: "More", content: "b2sK", branch: p.push.name })).status));
    say("close a queued PR", String((await rest("owner", "PATCH", `/repos/${repo}/pulls/${p.close.n}`, { state: "closed" })).status));
    await rest("owner", "POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/base-${t}`, sha: (await rest("inst", "GET", `/repos/${repo}/git/ref/heads/main`)).json.object.sha });
    const bs = await rest("owner", "PATCH", `/repos/${repo}/pulls/${p.base.n}`, { base: `base-${t}` });
    say("change a queued PR's base", { status: bs.status, msg: bs.json.message, errors: bs.json.errors, base: bs.json.base?.ref });
    say("bypass merge of a queued PR, admin"); const r = await mergeAsync(p.past, "owner", { merge_action: "direct_merge", bypass_rules: true }); if (uuidOf(r)) await follow(p.past, "owner", uuidOf(r));
    await show("after");
    await sleep(3000); await show("3 s later");
    await watch(all, { max: 330, every: 3000 });
    for (const n of names) { say(n); if (u[n]) await follow(p[n], "owner", u[n], { max: 1 }); await timeline(p[n]); }
  },
  // Auto-merge, a running check, a conflict, a draft, and a missing approval on a branch with a queue.
  async auto() {
    const a = await pr("auto", "sleep 25"), b = await pr("run", "sleep 25");
    const d = await pr("clean", "ok");
    await sleep(3000);
    say("before", (await prQueue(a)).data.repository.pullRequest);
    const ra = await mergeAsync(b, "owner"); if (uuidOf(ra)) await follow(b, "owner", uuidOf(ra));
    say("running check, enqueuePullRequest", await gql("owner", ENQ, { i: b.id }));
    say("auto-merge MERGE, running check", await gql("other", AUTO, { i: a.id, m: "MERGE" }));
    say("auto-merge, no method, running check", await gql("other", AUTO, { i: a.id }));
    await checked(d);
    say("auto-merge, clean PR", await gql("owner", AUTO, { i: d.id }));
    await watch([a, b, d], { max: 300, every: 1500 });
    for (const x of [a, b, d]) { await timeline(x); await branchGone(x, 5); }
  },
  // Two PRs that change the same file: the second conflicts once the first is in its group.
  async conflict() {
    const a = await openPr(repo, `ca-${t}`, { content: `a ${t}`, file: "shared.txt" }), b = await openPr(repo, `cb-${t}`, { content: `b ${t}`, file: "shared.txt" });
    await Promise.all([checked(a), checked(b)]);
    for (const x of [a, b]) { const r = await mergeAsync(x, "owner"); await follow(x, "owner", uuidOf(r)); }
    await watch([a, b], { max: 300, every: 1000 });
    for (const x of [a, b]) await timeline(x);
    await sleep(5000);
    const r = await mergeAsync(b, "owner"); if (uuidOf(r)) await follow(b, "owner", uuidOf(r));
    const c = await pr("draft", "ok"); await checked(c);
    await gql("owner", `mutation($i:ID!){ convertPullRequestToDraft(input:{pullRequestId:$i}){ pullRequest { isDraft } } }`, { i: c.id });
    const rc = await mergeAsync(c, "owner"); if (uuidOf(rc)) await follow(c, "owner", uuidOf(rc));
  },
  // The admin merges past a busy queue: what happens to the group under way.
  async past() {
    const a = await pr("busy", "sleep 30"), b = await pr("over", "ok"); await Promise.all([checked(a), checked(b)]);
    await follow(a, "owner", uuidOf(await mergeAsync(a, "owner")));
    await watch([a], { max: 60, every: 1000, until: (p) => p?.mergeQueueEntry?.state === "AWAITING_CHECKS" });
    await follow(b, "owner", uuidOf(await mergeAsync(b, "owner", { merge_action: "direct_merge", bypass_rules: true })));
    await watch([a], { max: 300, every: 1000 }); await timeline(a);
  },
  // Run with check_response_timeout_minutes at 1: a check that takes longer.
  async timeout() {
    const a = await pr("late", "sleep 100"); await checked(a);
    await follow(a, "other", uuidOf(await mergeAsync(a, "other")));
    await watch([a], { max: 300, every: 2000 }); await timeline(a);
  },
  // Run with a one-approval rule beside the queue.
  async approval() {
    const a = await pr("unrev", "ok"); await checked(a);
    say("before", (await prQueue(a)).data.repository.pullRequest);
    await follow(a, "owner", uuidOf(await mergeAsync(a, "owner")));
    say("auto-merge", await gql("owner", AUTO, { i: a.id }));
    say("approve", String((await rest("other", "POST", `/repos/${repo}/pulls/${a.n}/reviews`, { event: "APPROVE" })).status));
    await watch([a], { max: 40, every: 1000, until: (p) => p?.isInMergeQueue });
    say("dismissable: request changes while queued", String((await rest("other", "POST", `/repos/${repo}/pulls/${a.n}/reviews`, { event: "REQUEST_CHANGES", body: "Probe" })).status));
    await watch([a], { max: 200, every: 1000 }); await timeline(a);
  },
  // The queue rule is switched off (by the caller, with gh) while a PR waits.
  async off() {
    const a = await pr("off", "sleep 40"); await checked(a);
    await follow(a, "owner", uuidOf(await mergeAsync(a, "owner")));
    say("switch the ruleset off now");
    await watch([a], { max: 150, every: 1000 }); await timeline(a);
  },
  // The head branch after a merge, with another PR based on it; then the same with the setting off (the caller switches it).
  async branch() {
    const bypass = { merge_action: "direct_merge", bypass_rules: true };
    const a = await pr("low", "ok"), b = await openPr(repo, `high-${t}`, { base: a.name, file: `q/high-${t}.txt` });
    await sleep(4000);
    await follow(a, "owner", uuidOf(await mergeAsync(a, "owner", bypass))); const gone = await branchGone(a, 20);
    const read = async (what) => { const r = (await rest("inst", "GET", `/repos/${repo}/pulls/${b.n}`)).json; say(what, { n: b.n, state: r.state, base: r.base.ref, merged: r.merged }); };
    await read("the PR based on it");
    if (gone === null) {
      for (const who of ["other", "other"]) { const r = await rest(who, "DELETE", `/repos/${repo}/git/refs/heads/${a.name}`); say(`DELETE ref by ${who}`, r); }
      await sleep(4000); await read("the PR based on it, after the DELETE");
    }
    await timeline(a);
  },
  // Run with no queue rule and the deletion setting on: auto-merge, and merge-async by a Write collaborator.
  async plain() {
    const a = await pr("pauto", "sleep 10"), b = await pr("pasync", "ok");
    say("auto-merge", await gql("other", AUTO, { i: a.id, m: "SQUASH" }));
    await checked(b); await follow(b, "other", uuidOf(await mergeAsync(b, "other"))); await branchGone(b, 30);
    await watch([a], { max: 120, every: 1000 }); await branchGone(a, 30);
    for (const x of [a, b]) await timeline(x);
  },
};
say(`scenario ${process.argv[2]}`, now());
await scenarios[process.argv[2]]();
say("done");
