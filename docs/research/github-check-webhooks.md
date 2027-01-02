# Which webhooks report a PR's checks, commits and merge state

Research date: 2026-12-12, for wayfinder ticket #235. Sources: the dev App `beghu-dev-toms`
(installation 175377352, set up in #231) and its webhook delivery log, changes made on
`AdvanGrid/beghu-sandbox` (PRs 19, 21 and 22), GraphQL and REST reads with the App's installation
token (some narrowed to fewer permissions), and docs.github.com. Private repos other than the
sandbox appear only as counts.

The probes are in [`github-app/probe/`](../../github-app/probe/): `toms.mjs` (App and
installation calls), `hooks.mjs` (the deliveries since a time, with payloads, as a timeline) and
`mergestate.mjs` (every open sandbox PR's merge state and behind count). The raw deliveries are in
`.dev/probe/235/` (gitignored). The payload shapes are among Fake GitHub's templates (see
"Templates"). "Jobs, re-runs and what a read costs" was added on 2027-01-02 for #265.

"Verified" means observed here, "documented" means a GitHub page says it, and "inferred" is
reasoning. Times come from the delivery log's `delivered_at`, measured against the payload's own
timestamp or the moment the change was made. Each scenario ran once or twice, so read them as
orders of magnitude.

## Answers

1. **Every change in the ticket's list sends a webhook, except a job starting, a PR's merge state
   moving, and a PR falling behind.** `check_run` has only `created` and `completed` (documented:
   also `rerequested` and `requested_action`, sent only to the App that owns the check). Nothing
   is delivered when a job goes from queued to running. Nothing is delivered to a PR when its
   base branch moves, when a review or a ruleset change unblocks it, or when GitHub finishes
   computing `mergeable`.
2. **Deliveries arrive 1 to 5 s after the change, typically 2 to 3 s** for checks, and 3 to 6 s
   for `push`. That's slower than the 1.3 s median measured for issue events in
   [webhook-delivery.md](webhook-delivery.md). A push to a PR's branch with four jobs made 12
   deliveries over 29 s.
3. **A 30-job push makes 73 deliveries, about 1 MB, over 25 s, up to 27 in one second.** Each
   job sends two, and each workflow run adds a `check_suite.completed`. One of our private repos made
   146 `check_run` and 21 `check_suite` deliveries between 10:15 and 16:41 UTC today, from the
   moment the App began receiving them. **Check events will outnumber every other event beghu receives**, so they must not each
   cause a read or a push to the browser.
4. **The check and status payloads are enough to update a check's row with no read.** The
   merge state, whether a check is required, and how far behind a PR is must be read. The
   payload's own `mergeable_state` can't be trusted: it said `clean` while REST and GraphQL both
   said `blocked`.
5. **Learn about base moves from `push`, then read.** On a push to branch B, every open PR with
   base B goes to `UNKNOWN`. It settled within 5 s here (#228 measured about 2 s). One GraphQL
   query per repo at 1 point reads every open PR on B (`pullRequests(baseRefName: B, states:
   OPEN)`) and, with Contents: read, every PR's behind count (`ref(B) { compare(headRef: sha) }`
   aliased per PR, which takes a SHA, so forks work too).
6. **Forks:** documented as an empty `pull_requests` and a null `head_branch` in `check_run` and
   `check_suite`. `status` never names a PR. **Match every check and status to PRs by head SHA**,
   against the open PRs beghu stores. Not exercised: making a fork means writing outside the
   sandbox.
7. **Rule reads mostly need no Administration.** `GET /rules/branches/{b}` and `GET /rulesets`
   answered with Metadata alone. Classic branch protection
   (`/branches/{b}/protection`) needs Administration: read. This settles the question #231 left
   open.

## What arrives, change by change

Times are seconds after the change was made, from the delivery log. "Lag" is `delivered_at`
minus the payload's own timestamp (`started_at`/`completed_at` for a check run, `updated_at`
otherwise).

| Change | Deliveries | When | Notes |
| --- | --- | --- | --- |
| Push to a PR's branch (4 Actions jobs, 1 status) | `push`, `pull_request.synchronize`, `check_run.created` ×4, `status`, `check_run.completed` ×4, `check_suite.completed` | 4.5 s (`push`), 5.5 s (`synchronize`), 12 s (all four `created`), 29 s (last) | `synchronize` has `mergeable: null`. `check_suite.completed` arrived before the suite's last `check_run.completed`. |
| A PR opened with 30 jobs plus the 4 | `pull_request.opened`, `check_run.created` ×34, `check_run.completed` ×34, `check_suite.completed` ×2, `status`, `push` | over 25 s, up to 27 in 1 s | 73 deliveries, 992 KB of payload. |
| Checks queued, running, finished | `created` (status `queued`), then `completed` | lag 1 to 5 s each | **No delivery when a job starts running.** All 30 matrix jobs were created as `queued`. |
| A failing job | `check_run.completed` with `conclusion: failure`, `check_suite.completed` `failure` | lag 2 to 3 s | |
| Re-run of failed jobs (`gh run rerun --failed`) | `check_run.created` for a **new** check run id in the **old** suite, its `completed`, a second `check_suite.completed` | 6 s and 10 s | The suite's `latest_check_runs_count` dropped from 4 to 3, so don't rely on it. No `rerequested` (sent only to the check's own App). |
| Commit status, pending then success | `status` each time | 0.7 to 1.3 s | `branches` lists the branches whose head is the commit. No PR is named. |
| A review (the App approving) | `pull_request_review.submitted` | about 1 s | Its `pull_request` has no `mergeable` fields. The PR went from `BLOCKED` to `CLEAN` with no other delivery. |
| Push to the base branch | `push` for `main`, then `main`'s own checks (`pull_requests` empty) | 5 s | **Nothing for the PRs.** Both open PRs read `UNKNOWN` at once, then `CONFLICTING`/`DIRTY` and `MERGEABLE`/`BLOCKED` within 5 s. |
| Ruleset change (review count 1 → 0 and back) | `repository_ruleset.edited`, carrying the whole ruleset and `changes` | 1.7 s | The PRs' merge state changed at once (`BLOCKED` → `CLEAN`, `reviewDecision` → null), with no PR delivery. |
| Auto-merge switched on, then off | `pull_request.auto_merge_enabled`, `pull_request.auto_merge_disabled` | under 4 s, counted from the start of the `gh` command | `auto_merge` gives `enabled_by` and `merge_method`. The disable has `reason` ("Manually disabled by user"). **Neither bumps the PR's `updated_at`.** |
| A merge (squash, admin bypass) | `pull_request.closed` (`merged`, `merge_commit_sha`, `merged_by`), `push` to `main`, then `main`'s checks | 4.9 s, 5.2 s | The other open PRs went `UNKNOWN` and settled within 4 s, with no delivery. A check that completes after its PR closed has an empty `pull_requests`. |

Payload sizes: `check_run` 13 to 14 KB, `check_suite` 10 to 11 KB, `status` 11 KB, `push` 9 KB,
`pull_request` 24 to 25 KB, `repository_ruleset` 9 KB. Most of each is the `repository`,
`organization`, `sender` and `installation` objects.

## What each payload gives, and what beghu must read

- **`check_run`:** the check's `id`, `name`, `head_sha`, `status`, `conclusion`, `started_at`,
  `completed_at`, `html_url`, `details_url`, `output` (title, summary, annotation count), the
  `app` that runs it and its `check_suite` (`id`, `head_branch`, `head_sha`). `pull_requests`
  holds `{number, head: {ref, sha}, base: {ref, sha}}` for open same-repo PRs only. It doesn't say
  whether the check is required, or which workflow it belongs to. **Enough to add or update the
  check's row.**
- **`status`:** `sha`, `context`, `state`, `description`, `target_url`, `created_at`,
  `updated_at` and `branches`. **Enough to update the status's row**, once the SHA is matched to
  PRs.
- **`check_suite.completed`:** the suite's overall `conclusion` and `head_sha`. It adds nothing a
  row doesn't already have once its runs are in, and its run count is unreliable after a re-run.
  Useful only as "this run is done", a moment to read the merge state.
- **`pull_request.*`:** the whole PR, but `mergeable` is null after `opened` and `synchronize`
  and `mergeable_state` can be wrong. `auto_merge_enabled`/`_disabled` and `closed` (merged,
  merge commit, merged by) are enough on their own.
- **`pull_request_review.submitted`:** the review (`state`, `user`, `submitted_at`, `commit_id`),
  but not the PR's `reviewDecision` or merge state.
- **`push`:** `ref`, `before`, `after`, `forced`, up to 20 `commits` and `head_commit`. For a PR's
  head branch, `pull_request.synchronize` follows. For a base branch nothing follows.
- **`repository_ruleset.*`:** the whole ruleset and what changed. Branch protection sends
  `branch_protection_rule.*` (#231).

**Must be read** (GraphQL, 1 point per repo, about 1 to 2 s):

- `mergeable` and `mergeStateStatus`, after any of: a push to the PR's head or base, a review, a
  check completing, a status, a ruleset or protection change. Retry once if it reads `UNKNOWN`.
- `reviewDecision`, after a review or a ruleset change.
- Whether each check is required (`isRequired(pullRequestNumber:)` on the rollup's contexts,
  #228), after a ruleset or protection change and for a new check name.
- How far behind the PR is. The PR's own `baseRefOid` (REST `base.sha`) **doesn't move when the
  base does**: it read `de11087` throughout while `main` moved twice. Read it with
  `ref(qualifiedName: "refs/heads/B") { compare(headRef: "<head sha>") { aheadBy behindBy } }`,
  which needs Contents: read. Without Contents beghu can't know (also #228).
- Whether a check is running rather than queued, if the panel is to show it: the rollup's
  `CheckRun.status` says `IN_PROGRESS`. Subscribing to `workflow_job` (Actions: read) would send
  `in_progress` for Actions jobs only. Not tried here.

## Folding bursts

Measured, not decided. How PR data reaches the browser is [Decide how a PR's data reaches the
browser](https://github.com/AdvanGrid/beghu/issues/242).

- **Check deliveries cost no read.** Apply each `check_run` and `status` to stored rows keyed by
  check run id (or SHA and context), and keep the newest per name for the panel. A re-run is a new
  id in the old suite, and two runs on one head (a push and a label) give two of every name
  (#231 found the same in the rollup).
- **Mark, then flush.** Each delivery marks its PRs (found by head SHA) as changed. A flush per PR
  goes out at most once a second, and no later than a few seconds after the first mark. The
  30-job push's 73 deliveries over 25 s would then be about 25 browser pushes at most, and under
  10 with a 3 s window. Merge state changes far less often than checks.
- **Read the merge state once per quiet moment, per repo, not per delivery.** After a base push,
  a review, a ruleset change, or when a PR's marks go quiet (about 2 s with no delivery, or a
  `check_suite.completed`), read every affected PR in one GraphQL query: 1 point, whatever the
  number of PRs on that base.
- **Merge state never arrives by webhook.** A PR that's open in a browser can't be kept right by
  deliveries alone: something has to read after a base push or a ruleset change, even with no
  delivery naming the PR.

## Jobs, re-runs and what a read costs

Recorded on `AdvanGrid/beghu-queue-sandbox` (public, its Actions run) with a PR opened and closed
for it, and read on both sandboxes, for #265.

- **The dev App isn't subscribed to `workflow_job`, so nothing came of a started job.** The event
  needs Actions: read and a subscription, which installations have to approve. The manifest asks
  for both. Its templates are GitHub's documented shape, not a recording, and the contract check
  lists it as never seen until an App has it. Without it a check shows as queued until it finishes,
  except that beghu reads the rollup every 30 s while someone has its PR open.
- `workflow_job.id` is the check run's id (documented, and the ids in a run's URLs agree). The
  event has no suite id; `run_id`, `workflow_name` and `head_sha` tell its workflow.
- A re-run is a new check run id in the same suite, and the rollup lists only that suite's newest
  attempt. A second trigger on the same head is a new suite, and the rollup lists both: beghu shows
  the newest run of each App, workflow, event and name.
- A queued check's `startedAt` is when it was queued.
- `check_suite.completed` came before its suite's last `check_run.completed` again, so beghu takes
  nothing from it but "something changed here".
- Deliveries came 1.4 to 3.7 s after the change.
- **Every read costs 1 point.** The whole rollup of 1 PR: 0.4 s, 12 KB. Of 10 PRs in one query:
  1.0 s; 20: 1.4 s; 40: 2.6 s. The counts of 20, 50 and 100 commits: 0.9, 1.3 and 2.1 s.
- What a token needs, by what's taken away: without Checks every check run is `null` with a
  `FORBIDDEN` error, without Commit statuses every status is, and without both the rollup itself
  is. Without Actions each `workflowRun` is. `isRequired` needs nothing more, and a PR's rollup
  needs no Contents, while a commit's own (`object(oid:)`) does on a private repo.
- `CheckRun.permalink` is the webhook's `html_url`.

## Templates

The shapes of these events are in `crates/fake-github/templates/webhook.json`, recorded from
these deliveries: `check_run.created` and `.completed`, `check_suite.completed`, `status`, and
`pull_request`'s `opened`, `labeled`, `unlabeled`, `auto_merge_enabled` and
`auto_merge_disabled`, and, for the slices that read a repo's rules, `repository_ruleset.edited`
and `branch_protection_rule.edited`. `workflow_job`'s three are GitHub's documented shape. The contract check's
write run opens a PR on the public sandbox each week, whose checks give the read run fresh ones.

Behaviours a template can't hold, which Fake GitHub has in its code:

- `check_run` sends only `created` and `completed`. An Actions job is created `queued`.
- A re-run makes a new check run in the old suite, and the suite completes again.
- `check_suite.completed` can arrive before the suite's last `check_run.completed`.
- `pull_requests` is empty for a fork's checks, and for checks that finish after the PR closed.
- A push to a base branch sends `push` only. The PRs on it read `UNKNOWN` for a few seconds.
- Auto-merge events don't change `updated_at`.
