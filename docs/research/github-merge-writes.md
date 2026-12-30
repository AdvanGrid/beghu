# What GitHub does for each PR write, with a person's own token

Research date: 2026-12-13 and 14, for wayfinder ticket #236. Sources: GitHub App user tokens of the
dev App `beghu-dev-toms` (set up in #231), taken by device flow for two people on
`AdvanGrid/beghu-sandbox`: the owner, an org admin who may bypass, and a Write collaborator who is
an org member, not an admin, and may not. Writes went to sandbox PRs 23–37. Also docs.github.com.

The probes are in [`github-app/probe/`](../../github-app/probe/): `device-token.mjs` (a user token
by device flow), `refresh-token.mjs` (renews one) and `merge.mjs` (one REST or GraphQL call with a
saved token, appended verbatim with its `x-accepted-github-permissions` header to
`.dev/probe/236/calls.jsonl`, gitignored). An async merge was followed by reading
`GET …/merge-async/{uuid}` every 2 s.

"Verified" means observed here, "documented" means a GitHub page says it. Every message below is
GitHub's own text, word for word, including its doubled words and curly apostrophe, because beghu
shows refusals in GitHub's words.

## Answers

1. **Merge through `merge-async` only.** It exists as documented, an App user token may call it
   (Contents: write), and every outcome settled within 2 to 4 s. The sync `PUT …/merge`
   **bypasses silently**: an admin's plain call with no flag merged an unreviewed PR. Through
   merge-async a bypass happens only when beghu sends `bypass_rules: true`, so the click that asks
   for it is the only way to get it.
2. **Rule failures come after the 202, in GitHub's words.** An unmet rule, a failing required check
   and a conflict are accepted (202) and then `failed` with a message. A stale `sha` and a closed
   PR are refused at once (400). A second request while one is pending is a 409 that names the
   first request's `uuid`.
3. **Someone who may not bypass gets no separate answer.** `bypass_rules: true` from them is
   accepted and then fails with the ordinary rule message. beghu decides whether to offer the
   bypass beforehand, from `viewerCanMergeAsAdmin`, and the ruleset's `current_user_can_bypass`.
4. **Auto-merge has three traps.** Enabling it again with another method is accepted and ignored.
   Enabling it on a PR that's already clean is refused ("Pull request Pull request is in clean
   status"). It stays on through a writer's push, a base change, a conflict and failing checks.
   When the last rule is met it merges within about 10 s, credited to whoever enabled it.
5. **Update branch works, but `viewerCanUpdateBranch` doesn't say whether it can.** That field
   follows the repo setting "Always suggest updating pull request branches", not the PR. "Behind"
   comes from the compare (see [github-check-webhooks.md](github-check-webhooks.md)).
6. **Only Actions jobs can be re-run.** `rerun-failed-jobs` works with Actions: write. The checks
   API's rerequest needs Checks: write and only reaches check runs the App itself created, so other
   CI's checks can't be re-run from beghu.
7. **`markFileAsViewed` works with an App user token**, for both accounts.
8. **App user tokens expire after 8 hours** (`expires_in` 28800) and are renewed with a refresh
   token that lasts about six months (`refresh_token_expires_in` 15724800). An expired one answers
   `401 {"message":"Bad credentials"}`.

## Merging

### `PUT /repos/{o}/{r}/pulls/{n}/merge-async` (verified)

Body: `merge_action` (`default`, `direct_merge`, `merge_queue`), `bypass_rules` (default `false`),
`sha`, and for direct merges `merge_method`, `commit_title`, `commit_message` (documented).
`x-accepted-github-permissions: contents=write`.

The 202:

```json
{"status":"pending","details":{"message":"Merge request enqueued.","uuid":"2994633f-…","merge_method":"default","merge_action":"default","expected_head_sha":"345b6c1…","bypass_rules":false}}
```

Following it, `GET …/merge-async/{uuid}` answers 200 with `pending` ("Merge request is in
progress."), then one of these. The result is kept 24 h after its last update, then 404
(documented).

| Case | Answer | Message |
|---|---|---|
| merged | 200, after 2–4 s | `merged`: "Pull request was merged." with the merge `sha` |
| ruleset rule unmet, no bypass | 202, then `failed` | "Repository rule violations found\n\nAt least 1 approving review is required by reviewers with write access.\n\n" |
| required check failing (ruleset) | 202, then `failed` | "Repository rule violations found\n\nRequired status check \"test\" is failing.\n\n" |
| classic protection unmet, no bypass | 202, then `failed` | "At least 1 approving review is required by reviewers with write access." |
| `bypass_rules: true` by an admin | 202, then `merged` | under both the ruleset and classic protection |
| `bypass_rules: true` by someone who may not bypass | 202, then `failed` | the same message as without it |
| conflict | 202, then `failed` | "Pull Request has merge conflicts" |
| stale `sha` | 400 at once | `{"status":"failed","details":{"message":"Pull request head branch was modified."}}` |
| closed PR | 400 at once | "Pull request is closed." |
| already merged | 200 at once | `merged`: "Pull request is already merged." with the `sha` |
| a second request while one is pending | 409 at once | "A merge request already exists for this pull request.", carrying the pending request's `uuid` |

- `merge_method: "squash"` was honoured.
- A push 0.3 s after the 202 didn't cancel the merge. The PR merged at the head it was requested
  at, and the pushed commit stayed on the branch, unmerged. The docs say a push between the
  request and its execution cancels the merge when no `sha` was sent; this merge was faster than
  the push.
- The `merged` event names the person, with no `performed_via_github_app`.

### The sync `PUT …/merge` (verified, not to be used)

- **By the admin, with no flag, on an unreviewed PR under the ruleset:**
  `200 {"sha":…,"merged":true,"message":"Pull Request successfully merged"}`. The bypass is
  silent.
- **By the Write collaborator:**
  - under the ruleset: `405 {"message":"Repository rule violations found\n\nAt least 1 approving review is required by reviewers with write access.\n\n"}`;
  - under classic protection: `405 {"message":"At least 1 approving review is required by reviewers with write access.","documentation_url":"https://docs.github.com/articles/about-protected-branches"}`;
  - with a failing required check: 405 with the same rule message as merge-async.
- The docs recommend merge-async in its place. GraphQL `mergePullRequest` says the same, and has
  no bypass input.

### Knowing beforehand

| Read | Admin | Write collaborator |
|---|---|---|
| `GET /rulesets` (list) | no `current_user_can_bypass` | no `current_user_can_bypass` |
| `GET /rulesets/{id}` | `current_user_can_bypass: "always"`, `bypass_actors` | `"never"`, no `bypass_actors` |
| `GET /branches/{b}/protection` (classic) | 200 | 403 "Resource not accessible by integration" (`administration=read`) |
| GraphQL `viewerCanMergeAsAdmin` | `true` on every PR | `false` |
| GraphQL `viewerPermission` | `ADMIN` | `WRITE` |
| `GET /rules/branches/{b}` | the active rules | the same |

- The ruleset reads need Metadata (and Rulesets) read only.
- Classic protection can't be read with a non-admin's token, because a user token holds only what
  both the App and the person hold. `viewerCanMergeAsAdmin` is the one answer that covers both
  kinds, per PR.
- `current_user_can_bypass` also documents `pull_requests_only` and `exempt`.
- The repo's allowed methods come from GraphQL `mergeCommitAllowed`, `squashMergeAllowed`,
  `rebaseMergeAllowed` and `autoMergeAllowed`, and a ruleset's `pull_request` rule can narrow them
  (`allowed_merge_methods`).
- `mergeable` and `mergeStateStatus` read `UNKNOWN` on the first read after the base moves, and
  settle within about 8 s.

### Merge queue (documented)

Verified since on a public repo: [github-merge-queue.md](github-merge-queue.md).

AdvanGrid's Team plan gives a private repo no queue (#231).

- merge-async with `merge_action: "merge_queue"`, or `default` on a branch with a queue, answers
  `enqueued`. Its docs say: "An enqueued result means the pull request was added to the merge
  queue, not that it has merged", and "Branch protection rules and repository rules are not run at
  this stage, only basic pull request state checks are performed."
- A 200 also means "already in a merge queue".
- GraphQL `enqueuePullRequest` (`expectedHeadOid`, `jump` to the front) and `dequeuePullRequest`.
  `enqueuePullRequest` adds a PR only if it can be added at once. Otherwise "the mutation returns
  an error that explains why".
- `mergeQueue(branch)` on the repository, and `isInMergeQueue` and `mergeQueueEntry` on the PR.
- An admin can merge directly past the queue when protection allows it ("Merge without waiting for
  requirements to be met (bypass branch protections)").
- Required checks must run on `merge_group`, or "The merge will fail as the required status check
  will not be reported."
- A PR whose group fails is removed from the queue.

## Auto-merge (verified, GraphQL)

- `enablePullRequestAutoMerge` returns `autoMergeRequest { mergeMethod enabledAt enabledBy }`.
  `disablePullRequestAutoMerge` returns `null`.
  - Disabling twice isn't an error.
  - The Write collaborator can enable it on someone else's PR.
- **Enabling again with another method changes nothing and reports nothing:** SQUASH, then MERGE,
  left SQUASH. Switching methods is disable, then enable.
- **On a clean PR it's refused:** `UNPROCESSABLE` "Pull request Pull request is in clean status".
  A PR that can merge now takes merge-async, and a blocked one takes auto-merge. beghu chooses
  from `mergeStateStatus`, and has to handle this refusal when the state moves between the read
  and the click.
- **A stale `expectedHeadOid`:** `UNPROCESSABLE` "Failed to add PR #27: expected head oid does
  not match the current head oid".
- **Accepted on a PR that already conflicts.**
- **Auto-merge stayed on through:**
  - a push to the head by the admin, and by the Write collaborator;
  - the base switched by the admin;
  - the base moving under it into a conflict;
  - an update of the branch;
  - failing required checks.
- The docs name only two things that turn it off: "if someone without write permissions pushes
  new changes to the head branch or switches the base branch". Not verified: none of the accounts
  here lacks write access, so it would take a fork PR.
- **Firing:** an approval that met the last rule merged the PR 9 s later. The `merged` event and
  `merged_by` name the person who enabled auto-merge, not the approver or the author.
- Auto-merge events carry the method and who enabled it, but don't bump `updated_at` (#235).
- `viewerCanEnableAutoMerge` is `false` while auto-merge is on (and `viewerCanDisableAutoMerge`
  `true`), and the other way round when it's off.

## Updating the branch (verified)

- REST `PUT …/update-branch`:
  - success: `202 {"message":"Updating pull request branch.","url":…}`
    (`x-accepted-github-permissions: pull_requests=write`; the docs add Contents: write on the head
    repo for an App);
  - conflict: `422 {"message":"merge conflict between base and head"}`;
  - stale `expected_head_sha`: `422 {"message":"expected head sha didn’t match current head ref."}`.
- GraphQL `updatePullRequestBranch` (`updateMethod` `MERGE` or `REBASE`) works too:
  - a conflict is `UNPROCESSABLE` with the same message;
  - it returns before the head moves, so its `headRefOid` is the old one.
- The Write collaborator can do both.
- `viewerCanUpdateBranch` read `true` for every open PR, conflicting ones included, while the repo's
  `allow_update_branch` was on. It read `false` for all of them while it was off, though updates
  worked. It took a few seconds to follow the setting each way.

## Re-running (verified)

- `POST /actions/runs/{id}/rerun-failed-jobs`: `201 {}` for both accounts
  (`x-accepted-github-permissions: actions=write`).
- While that run is running:
  - the same call: `403 {"message":"This workflow is already running"}`;
  - `POST /actions/jobs/{id}/rerun`: `403 {"message":"The workflow run containing this job is already running"}`.
- The new attempt gives **every** job a new check-run id, and the jobs that had passed come back
  as already completed. A check is keyed by name, never by id (#235 found the rollup lists each run).
- `POST /check-runs/{id}/rerequest` and `/check-suites/{id}/rerequest`:
  `403 {"message":"Resource not accessible by integration"}` (`checks=write`), for user and
  installation tokens alike. The docs: 403 "if the check run is not rerequestable or doesn't belong
  to the authenticated GitHub App". So even with Checks: write, beghu could only re-run its own
  checks.
- The run ID comes from `GET /actions/runs?head_sha=…`, or from the check run's suite.

## Viewed (verified)

`markFileAsViewed` and `unmarkFileAsViewed` work with an App user token, for the admin and the
Write collaborator. The view is the person's own (`viewerViewedState`). In an aliased batch, a path
outside the PR fails alone: `UNPROCESSABLE` "Filepath must be part of pull request". GraphQL sends
no `x-accepted-github-permissions`, so the permission it needs couldn't be narrowed here (the App
holds Pull requests: write). It is also unknown for a person with read-only access to the repo.

## Also seen

- Device flow is on for `beghu-dev-toms`: a code entered at github.com/login/device gives a user
  token, with no redirect.
- While these probes ran, AdvanGrid's Actions stopped starting jobs. Each job failed at once with
  "The job was not started because recent account payments have failed or your spending limit
  needs to be increased. Please check the 'Billing & plans' section in your settings". The rollup
  shows it as an ordinary `FAILURE`, so beghu can't tell it from a failing test.
