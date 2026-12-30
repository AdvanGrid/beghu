# Merge queues, and what happens to the head branch after a merge

Research date: 2026-12-29, for wayfinder ticket #252. Sources: App user tokens of the dev App
`beghu-dev-toms` for the same two people as [github-merge-writes.md](github-merge-writes.md): an org
admin who may bypass, and a Write collaborator who may not. AdvanGrid's Team plan gives private
repos no queue, so the queue ran on a new public repo, `AdvanGrid/beghu-queue-sandbox` (PRs 1–38):
a ruleset on `main` with a required check `test` that also runs on `merge_group`, and a queue with
squash, up to 3 entries built and merged at once, and a 1-minute wait.

The probes are in [`github-app/probe/`](../../github-app/probe/): `queue-run.mjs` (one scenario per
name), `queue.mjs` (its calls, logged verbatim to `.dev/probe/252/calls.jsonl`, gitignored) and
`repohooks.mjs` (reads the deliveries of a repo webhook pointed at a `.invalid` host, so GitHub
records every payload and sends it nowhere).

"Verified" means observed here, "documented" means a GitHub page or its OpenAPI file says it.
Messages are GitHub's own, word for word.

## Answers

1. **GitHub deletes the head branch itself, for every kind of merge.** With "Automatically delete
   head branches" on, the branch went 1 to 5 s after a merge through merge-async (by either
   person), a bypass, auto-merge and the queue. beghu has nothing to do.
2. **Deleting a branch through the API closes the PRs based on it.** GitHub's own deletion moves
   them to the merged PR's base first. `DELETE /git/refs/heads/…` doesn't, and an open PR based on
   the branch was closed. So "Delete branch" must never be sent while an open PR uses the branch
   as its base.
3. **`bypass_rules: true` skips the queue, whatever `merge_action` says.** An admin's
   `merge_action: "merge_queue"` with `bypass_rules: true` merged at once. "Add to merge queue" must
   always send `bypass_rules: false`.
4. **The method comes from the queue.** Sending `merge_method` fails the request. A bypass merge
   may choose one, and without one it made a merge commit although the queue squashes.
5. **merge-async stops at `enqueued`.** The `uuid` still says `enqueued` after the PR has merged or
   been taken out. From there only the PR and the webhooks say what happened.
6. **The queue is told by webhooks, except when it's switched off.** `pull_request` `enqueued` and
   `dequeued` (with a `reason`) come 1 to 3 s after the change. Disabling the queue's rule empties
   it with no webhook and no timeline event.
7. **A PR whose group failed looks healthy.** It goes back to `CLEAN` with green checks. The failing
   check is on the group's commit, not on the PR's head.
8. **Nothing needs Administration.** `deleteBranchOnMerge` reads with Metadata, and the queue's
   fields on a PR with Pull requests: read.

## The head branch after a merge

With `delete_branch_on_merge` on (verified):

| Merge | Branch gone |
|---|---|
| merge-async with the bypass, admin | 2–5 s after the merge |
| merge-async, Write collaborator | 3 s |
| auto-merge, no queue | 1 s |
| the queue (enqueued by hand or by auto-merge) | 1–2 s |

- The deletion is credited to whoever the merge is credited to. The PR gets a `HeadRefDeletedEvent`.
- Webhooks: `push` with `deleted: true` and `after` all zeros, and `delete` with
  `ref_type: "branch"`, both 1 to 2 s after the deletion and in either order. `push` alone is
  enough, so beghu doesn't need `delete`.
- **A PR based on the deleted branch** was moved to `main` first (`pull_request.edited`) and stayed
  open.
- **With the setting off** the branch was still there 20 s later.
- `DELETE /repos/{o}/{r}/git/refs/heads/{branch}` by the Write collaborator: `204`
  (`contents=write`). Again: `422 {"message":"Reference does not exist"}`. **An open PR based on the
  branch was closed within 4 s** (`pull_request.closed`, not merged).
- Documented: branch rules can stop the automatic deletion. For a fork's PR it follows the fork's
  own setting, and needs the merger to have write on the fork.

**Reading the setting.** GraphQL `deleteBranchOnMerge` answers an installation token that holds
only Metadata: read (checked on the private sandbox). REST's `delete_branch_on_merge` was missing
from the same repo's answer with Metadata only, and with Contents: read added. Use GraphQL.

## Adding to the queue

`PUT …/merge-async` with `merge_action` `default` or `merge_queue` (the same on a branch with a
queue): 202 as ever, then about 2 s later the `uuid` answers

```json
{"status":"enqueued","details":{"message":"Pull request was added to the merge queue."}}
```

| Case | Answer | Message |
|---|---|---|
| already queued | 200 at once | `enqueued`: "Pull request is already in the merge queue." (also for `direct_merge` with the bypass) |
| `merge_method` sent | 202, then `failed` | "Custom merge params are not supported when merging via a merge queue" |
| required check failing | 202, then `failed` | "Pull request could not be added to the merge queue: Pull request has failing required statuses and Pull request Required status check \"test\" is failing." |
| required check not finished | 202, then `failed` | "Pull request could not be added to the merge queue: Pull request Required status check \"test\" is queued." (or "is in progress.") |
| review missing | 202, then `failed` | "Pull request could not be added to the merge queue: Pull request At least 1 approving review is required by reviewers with write access." |
| conflict | 202, then `failed` | "Pull request could not be added to the merge queue: Pull request has merge conflicts and Pull request not in mergeable state" |
| draft | 400 at once | "Pull request is in draft." |
| stale `sha` | 400 at once | "Pull request head branch was modified." |

- `default` is the safe choice for an ordinary merge: it queues when the branch has a queue and
  merges when it doesn't, so a queue switched on a moment ago is respected.
- GraphQL `enqueuePullRequest` gives the same refusals without the "could not be added" opening, and
  "Pull request is already in the queue" for a repeat.
- `jump: true` was accepted from the Write collaborator too, and put the PR first.

### Past the queue (verified)

| Request | Admin | Write collaborator |
|---|---|---|
| `direct_merge` | `failed` "Repository rule violations found\n\nChanges must be made through the merge queue\n\n" | the same |
| `direct_merge` + `bypass_rules` | merged | `failed`, the same message |
| `merge_queue` + `bypass_rules` | **merged, not queued** | not tried |
| `default` + `bypass_rules` | **merged, not queued** | `failed`, with every unmet rule: "Repository rule violations found\n\nRequired status check \"test\" is failing.\n\nChanges must be made through the merge queue\n\n" |
| the sync `PUT …/merge` | not tried (#236: it bypasses silently) | 405, the same message |

- `viewerCanMergeAsAdmin` is `true` for the admin, as without a queue.
- A PR already in the queue can't be bypass-merged: the answer is `enqueued`, "already in the merge
  queue", and nothing changes. It has to be taken out first.
- A bypass merge under a running group invalidates it. About 17 s later the group was rebuilt on the
  new `main` and its checks started over. The queued PR stayed queued.

### Auto-merge on a branch with a queue (verified)

- `enablePullRequestAutoMerge` on a blocked PR works, and adds the PR to the queue when the last rule
  is met (2 to 3 s after the check, 1 s after an approval). `autoMergeRequest` becomes `null` then,
  with no `auto_merge_disabled` webhook.
- The method it reports (`MERGE`) is ignored: the queue squashed.
- **On a clean PR it isn't refused**, as it is without a queue. It adds the PR to the queue at once.

## While it's queued

Fields: `isInMergeQueue`, `isMergeQueueEnabled` (the branch has a queue), `mergeQueueEntry
{ position state enqueuedAt estimatedTimeToMerge headCommit baseCommit enqueuer jump }`, and
`repository.mergeQueue(branch)` with `entries` and `configuration`.

| Entry state | When |
|---|---|
| `QUEUED` | waiting for a group: 14 to 18 s for the first entry, longer past the build limit |
| `AWAITING_CHECKS` | its group is built (`headCommit`) and the checks run |
| `UNMERGEABLE` | it conflicts with an entry ahead of it. It stays until that one merges, then it's removed |
| `MERGEABLE` | checks passed, waiting to merge |
| `LOCKED` | not seen (documented) |

- **Positions settle late.** Seven PRs added in 3 s read 1, 1, 2, 4, 4, 5, 7. A PR that jumped read 8
  while listed first. About 10 s later they were 1 to 6. The order of `entries` was right throughout,
  so take the place from the order, not `position`.
- **`estimatedTimeToMerge` comes and goes** (82, then null, every few seconds). Not worth showing.
- `configuration`'s times are in seconds, though the schema says minutes.
- The PR's `mergeStateStatus` stays `CLEAN` (or `UNKNOWN` for minutes after `main` moves). It says
  nothing about the queue.
- Groups stack: entry 2's `baseCommit` is entry 1's `headCommit`. One push to `main` can merge
  several PRs at once.
- After the checks passed, the merge came 1 to 30 s later.
- **A queued head is frozen.** A push is refused: 409 "Could not create file: A pull request for this
  branch has been added to a merge queue. Branches that\nare queued for merging cannot be updated. To
  modify this branch, dequeue the\nassociated pull request.\n". So is a base change: 422 "Cannot change
  the base branch because the branch has been added to a merge queue."
- Requesting changes on a queued PR doesn't stop it. It read `BLOCKED` and merged all the same.

## Leaving the queue

`dequeuePullRequest(input: { id: <the PR's id> })` works for the enqueuer and for any other Write
collaborator. A PR that isn't queued: `UNPROCESSABLE` "Failed to remove PR #14 \"Probe mine\"".

| Why | Webhook `reason` | Timeline `reason` | By |
|---|---|---|---|
| merged | `MERGE` | `merged` | github-merge-queue |
| taken out by a person | `MANUAL` | `manual` | that person |
| the PR was closed | `MANUAL` | `manual` | github-merge-queue |
| its group's checks failed | `CI_FAILURE` | `failed_checks` | github-merge-queue |
| its checks took longer than the queue allows | `CI_TIMEOUT` | `checks_timed_out` | github-merge-queue |
| it conflicts with what merged before it | `MERGE_CONFLICT` | `merge_conflict` | github-merge-queue |
| the queue's rule was disabled | no webhook | no event | – |

- The webhook also documents `UNKNOWN_REMOVAL_REASON`, `ALREADY_MERGED`, `QUEUE_CLEARED`,
  `ROLL_BACK`, `BRANCH_PROTECTIONS`, `GIT_TREE_INVALID` and `INVALID_MERGE_COMMIT` (not seen).
- **There is no sentence from GitHub**, only the code, and no comment on the PR. beghu has to word
  the reason.
- `RemovedFromMergeQueueEvent.beforeCommit` is the group's commit. Its check runs name the check
  that failed. It's null when there was no group.
- The timeline event can come after `isInMergeQueue` turns false: 0.4 s after a timeout it wasn't
  there yet.
- When a group fails, the entries behind it stay queued and are rebuilt without it in about 2 s.

## Webhooks

- `pull_request.enqueued`: the ordinary payload, nothing about the queue. 1 to 3 s after.
- `pull_request.dequeued`: the ordinary payload plus top-level `reason`. After a merge it comes with
  `closed`, in either order.
- **Neither bumps the PR's `updated_at`**, so a sync by `updated_at` never sees the queue.
- `merge_group.checks_requested` (a group is built) and `merge_group.destroyed` (top-level `reason`
  `merged`, `dequeued` or `invalidated`). The payload has no PR number. It's in the ref:

```json
{"action":"destroyed","reason":"invalidated","merge_group":{
  "head_sha":"44eb2b7…","head_ref":"refs/heads/gh-readonly-queue/main/pr-4-912d5b9…",
  "base_sha":"912d5b9…","base_ref":"refs/heads/main",
  "head_commit":{"id":"44eb2b7…","tree_id":"d192390…","message":"Probe behind (#4)","timestamp":"…","author":{…},"committer":{…}}}}
```

- **The order isn't kept:** a group's `checks_requested` arrived after those of the two groups
  stacked on it, 6 s late.
- **A group makes noise like a branch:** `create`, `push` and `delete` for
  `gh-readonly-queue/main/pr-<n>-<base sha>`, and `check_run`, `check_suite` and `workflow_job` for its
  commit, with an empty `pull_requests`. beghu must keep these out of branches, commits and the PR's own
  checks. By head SHA they match no PR.
- One PR through the queue, from enqueue to merge: 1 `enqueued`, 1 `dequeued`, 1 `closed`, 2
  `merge_group`, 4 pushes, 2 deletes, and its checks. It took 80 s with a 20 s check.

## Permissions

| Read | Needs |
|---|---|
| `deleteBranchOnMerge` (GraphQL) | Metadata |
| `isInMergeQueue`, `isMergeQueueEnabled`, `mergeQueueEntry`, the timeline | Pull requests: read (FORBIDDEN with Metadata alone, or with Merge queues: read and no Pull requests) |
| `mergeQueue(branch)` | not refused with Metadata alone |
| the queue's rule and settings, from `/rules/branches/{b}` | Metadata |

Checked with narrowed installation tokens on the private sandbox, where every queue answer is empty.
A public repo answers everything to any token, so what a real queue on a private repo needs isn't
proven. beghu's App already holds Merge queues: read, which the `merge_group` event needs.

## Not verified

- A queue on a private repo (Enterprise Cloud only).
- A queue with several PRs per group under `HEADGREEN`, and the reasons listed as not seen.
- A person with read-only access, and forks.

## Also seen

- The private sandbox's Actions still don't start ("recent account payments have failed or your
  spending limit needs to be increased"). Public repos aren't affected.
- The Blacksmith App edits each new PR's body a few seconds after it opens, so AdvanGrid's repos get an
  extra `pull_request.edited` per change.
