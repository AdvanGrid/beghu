# What GitHub's reads give and cost for a PR

Research date: 2026-12-11, for wayfinder ticket #228. Sources: live reads of `AdvanGrid/beghu`
and seven private repos of the same organization, and docs.github.com (fetched as Markdown through
`https://docs.github.com/api/article/body?pathname=…`, written below as `/path`). Private repos
appear only as counts and sizes.

Two tokens did the reading: a user token (`gh`'s OAuth token, which can read code), and an
installation token of a dev App with today's permissions (Issues: write, Pull requests: read,
Metadata: read). "Verified" means observed here, "documented" means a GitHub page says it, and
"inferred" is reasoning. Times are from one machine in one session, a few samples each, so read
them as orders of magnitude. Each small request took 300 to 600 ms.

**Test permissions on a private repo only.** The installation token reads everything in a public
repo whatever its permissions, so `AdvanGrid/beghu` shows none of the refusals below.

## Answers

1. **Files and patches.** `GET /pulls/{n}/files` is usable, but it drops data without saying so.
   Two kinds of limit apply, one per file and one per response. The one per response depends on
   `per_page`, so **read 30 files a page, not 100**, and check the totals.
2. **What fills the gaps.** `GET /compare/{base}...{head}` with the diff media type returned
   every file of every PR tried, up to 2,653 files and 16.5 MB. It needs Contents: read.
3. **Commits.** REST and GraphQL both stop at the newest 250. GraphQL still reports the true
   total. Per-commit line counts are the one slow field, and can time the whole query out.
4. **Checks.** GraphQL gives the counts per commit in one point. GraphQL commit objects need
   Contents: read on a private repo, whatever the Checks permission.
5. **Merge state.** Readable today. `UNKNOWN` lasts about two seconds, and reading it is what
   makes GitHub compute it.
6. **Conditional requests.** All twelve REST reads tried answer `304`, and a `304` is free. It
   takes as long as a small `200`.
7. **The totals.** All 38 open PRs of our repos hold 8.3 MB of patches, 2 MB gzipped. Syncing
   every open PR's patches ahead would cost about 100 requests a day. Neither quota nor disk
   rules it out at our size.

## 1. Files and patches

### What GitHub leaves out

Measured on all 21,275 changed files of 843 PRs, `per_page=100`:

| Limit | Where it starts | What the response looks like |
|---|---|---|
| One file's patch, bytes | about 100 KiB: the largest present was 102,107 bytes, the smallest missing 102,505 | no `patch`, right `additions` and `deletions` |
| One file's patch, lines | about 3,000: present at 2,873 changed lines, missing at 3,046 patch lines (58,626 bytes) | the same |
| One response, bytes | 1 MiB of patches. Cuts came at up to 1,047,993 bytes | **every later file on the page has no `patch` and says 0 additions, 0 deletions** |
| One response, lines | 20,000 lines of patches. Cuts came at 19,300 to 19,851 | the same |
| Files in a PR | 3,000 (documented, `/rest/pulls/pulls`, not reached here) | |
| Nothing to show | binaries, pure renames, empty files | no `patch`, 0 and 0 |

Other facts:

- **No patch was ever cut short** on PR 191, where it was checked line by line against the
  counts. A patch is whole or absent.
- `/repositories/creating-and-managing-repositories/repository-limits` documents 20,000 lines
  and 1 MB for a PR's diff, and 20,000 lines and 500 KB for one file. The API's limit per file is
  much lower than that page says.
- In 843 PRs, 171 files in 82 PRs lost their patch to the limit per file. Six of the 38 open PRs
  have one. The files are mostly generated JavaScript, JSON, SQL, YAML and Go.
- Files that hit the limit per file don't seem to use up the budget of the response (inferred
  from where the cuts fall).

### Why the page size matters

The budget is per response, so a smaller page loses less. On PR 191 with `per_page=100`, page 3
hit it, and ten source files came back as empty, among them the 606-line `Cards.tsx`. With
`per_page=50` they are there.

| PR | `per_page` | Requests | All pages, 12 at a time | Changed lines reported |
|---|---|---|---|---|
| #191, 332 files | 100 | 4 | 2.0 s (0.8 to 1.1 s in an earlier run) | 186,346 of 191,178 |
| | 50 | 7 | 1.0 s | all |
| | 30 | 12 | 0.8 s | all |
| #138, 876 files | 100 | 9 | 1.2 s | 163,338 of 169,972 |
| | 30 | 30 | 1.7 s | all |
| private, 2,653 files | 100 | 27 | 2.3 s | 283,945 of 387,030 |
| | 50 | 54 | 3.7 s | 383,963 of 387,030 |
| | 30 | 89 | 4.9 s | all |

PR 191's four pages one after another take 4.4 s.

At `per_page=100`, 9 of the 843 PRs lost files this way. A page of 30 can still hit the budget:
only about six files are sure to fit, since each may have almost 3,000 lines. So beghu has to
detect it:

- The files' `additions` and `deletions` must sum to the PR's own. If they don't, a page was cut.
- On that page, the cut runs from some file to the end. Every file there has no `patch` and zero
  counts. Read that stretch again with a smaller page.
- GraphQL `files` (path, additions, deletions, change type, viewed state) had the right counts
  for the files REST had zeroed, 100 at a time in 400 to 800 ms. It has no patch. **Use it for
  the file list and the counts, and REST only for patches.**

A file's `contents_url` names the head's SHA, so a push changes every page, and no page answers
`304` after one (inferred). The file's `sha` is its blob, so beghu can tell which files really
changed, but only after it has downloaded the page.

### The other ways to get the diff

| Read | Complete? | Limits found | Permission on a private repo |
|---|---|---|---|
| `compare/{base}...{head}`, diff media type | yes, files over 100 KiB included | none up to 2,653 files and 16.5 MB | Contents: read |
| `pulls/{n}`, diff media type | yes, files over 100 KiB included | `406` over 300 files or 20,000 lines | Contents: read. Refused with Pull requests: read, though the response header says that's enough |
| `pulls/{n}`, patch media type | one patch per commit, not the PR's diff | the same `406`, and `422` "taking too long to generate" on a 90-commit PR | Pull requests: read |
| `compare`, JSON | not useful | `500` "this diff is temporarily unavailable" on PR 191 | Contents: read |

`compare` as a diff, per PR: #191 is 8.0 MB in 1.9 to 3.0 s with the first byte at 0.6 s. #138
is 12.3 MB in 4.5 s. The 2,653-file PR is 16.5 MB in 7.7 s with the first byte at 2.4 s. It's one
request, in path order, and it can't be asked to start at a given file. It also has no upper
bound, so beghu needs its own: one 20-file PR's diff is 30 MB, almost all of it one SQL dump.

The 300-file limit and the 20,000-line limit of `pulls/{n}` don't count files already over the
limit per file. That SQL dump, 266,892 lines, came back whole.

## 2. Commits

- **REST** `GET /pulls/{n}/commits` stops at 250 (documented, `/rest/pulls/pulls`). On PR 191,
  with 289 commits, it gave **the newest 250**, in old-to-new order, and left out the first 39.
  It's heavy, at about 4 KB a commit, and has no line counts.
- **GraphQL** `commits` stops at the same 250 and then says `hasNextPage: false`, but its
  `totalCount` is 289. So beghu can say "250 of 289 shown". For the rest, GitHub points to the
  commits list, which needs Contents: read.
- **Line counts are slow.** On a private 107-commit PR, `commits(last:100)` took:

  | Fields | Time |
  |---|---|
  | SHA, message, date | 0.5 to 0.6 s |
  | each commit's check counts | 0.6 to 1.0 s |
  | each commit's `additions` and `deletions` | 2.3 s, 9.7 s, and a `502` after 10.6 s |

  Ask for line counts separately, in small pages. The last three commits, which the Brief shows,
  take 0.4 to 1.5 s with everything.

## 3. Checks

- **Counts:** `statusCheckRollup.contexts` has `checkRunCountsByState` and
  `statusContextCountsByState`. They list every state, zeros included. For 100 commits it's one
  point and 0.5 to 1.7 s.
- **The checks themselves** come 100 a page with `name`, `status`, `conclusion`, `startedAt`,
  `completedAt`, `title`, `detailsUrl` and `isRequired(pullRequestNumber:)`. One point, 0.3 to
  1.1 s, and 10 KB for 20 checks. REST `check-runs` gives the same in 70 KB without `isRequired`,
  and statuses take a second call.
- **No check had an output title.** All of ours come from GitHub Actions, where a job has none.
  Duration and a link is what a reader will normally get. #226 already says so.
- `isRequired` worked under rulesets: 8 of 20 on beghu.
- The list can hold the same name twice (19 names for 20 checks on PR 217), so don't key on the
  name.
- `GET /commits/{ref}/status` says `pending` when there are no statuses at all. Read
  `total_count` before `state`.
- Our heads have 18 to 20 checks at the median in the two repos that run them, and 49 at most.
  None uses commit statuses.

## 4. Merge state

- **`UNKNOWN`** was the state of 19 of 38 open PRs at the first read, one list query per repo.
  That query made GitHub compute them. When the same query was sent again, 1.3 to 2.1 s after the
  first had answered, none were `UNKNOWN`. So read, wait about two seconds, read again. Nothing
  else is needed.
- **A moving base brings it back.** Minutes later the repo whose `main` gets 30 pushes a day was
  `UNKNOWN` again for all its open PRs, and the six other repos were not. No PR changed, so
  nothing on the PR itself says so.
- `mergeStateStatus` came back as `CLEAN`, `UNSTABLE` (a check not required is failing or still
  going), `BLOCKED`, `BEHIND` and `DIRTY`. `BLOCKED` doesn't say which rule.
- Both merged PRs read here said `UNKNOWN`, so don't wait for an answer on one.
- **The rules** are in `GET /rules/branches/{branch}`, which needs only Metadata: read and takes
  0.3 s. `[]` means no ruleset applies. Classic branch protection isn't in it (documented,
  `/rest/repos/rules`: it returns rules from rulesets), and reading that needs Administration:
  read. With classic protection, beghu would know `BLOCKED` and `isRequired` but not the rest.
- **`viewerCanMergeAsAdmin` and `viewerCanEnableAutoMerge` are about the token.** An installation
  token gets `false` for both. The user token got `true` for the first on one private PR.
  So these must be read per person, with their own token, and can't be part of what beghu syncs
  once for everyone.
- `viewerViewedState` has the same property.
- How far behind a branch is (`headRef.compare.behindBy`) needs Contents: read.

## 5. What today's permissions can't read

On a private repo, with the installation token:

| Read | Result | Needs |
|---|---|---|
| PR, `/files` with patches, `/commits` (REST), rules, `mergeable`, GraphQL `files` | works | nothing new |
| GraphQL `commits.nodes` | `null` plus a `FORBIDDEN` error, even for the SHA alone. `totalCount` works | Contents: read |
| GraphQL `statusCheckRollup` on the PR | `null` plus `FORBIDDEN` | Checks: read and Commit statuses: read (to confirm in #231) |
| REST check runs and check suites | `403` | Checks: read |
| REST commit status | `403` | Commit statuses: read |
| `compare`, `commits/{sha}`, blobs, contents, trees, `headRef`, `branches/{branch}` | `403` or `FORBIDDEN` | Contents: read |

This matters for an installation that grants Checks but declines Contents. The PR's commits then
have to come from REST, and their checks from REST `check-runs`, one request a commit, unless #231
shows otherwise. A `null` rollup without an error means the commit has no checks. With a
`FORBIDDEN` error it means beghu may not look, so the error has to be read.

## 6. Conditional requests

Verified with both tokens, each repeated twice: `pulls/{n}`, `/files`, `/commits`, `/reviews`,
`check-runs`, `status`, `check-suites`, `rules/branches`, `compare`, `commits/{sha}` and the PR
list all answer `304`, and `x-ratelimit-used` didn't move. GitHub documents the same
(`/rest/using-the-rest-api/best-practices-for-using-the-rest-api`).

- They save quota and bytes, not time: 270 to 670 ms for a `304`.
- ETags differ between tokens, so keep one per token kind.
- `x-ratelimit-used` jumped between two counters for the same token and the same `core` limit
  (277 and 1,314 in one minute). Don't compute a request's cost from two readings.
- GraphQL has no conditional requests.

## 7. Costs and time-outs in GraphQL

Every query on one PR cost one point, 100 commits with their check counts included. Five PRs in
one query cost five. Time is the limit, not points: GitHub answers `502` after about 10 s.

- One query with everything about a PR took 0.6 to 1.9 s on small PRs, and **`502` on two large
  open ones**, three times out of four. For ten PRs at once it also failed.
- The PR list with `changedFiles`, `additions` and `deletions` failed at 100 PRs a page on the
  largest repo, took 9.8 s at 50, and 0.8 s at 25 (up to 5.6 s further back). Without
  `changedFiles` and line counts, 100 take 0.7 s. **beghu's import must not add these fields to
  its pages of 100.**

Split a PR's facts into a few queries sent together: the numbers and the merge state, the file
list, the last three commits with checks, the checks. Each took 0.3 to 1.5 s.

## 8. The totals

843 PRs: every PR of four repos, the latest 500 of the largest, and all open ones elsewhere.

| Per PR | Median | p95 | p99 | Largest |
|---|---|---|---|---|
| Files | 5 | 98 | | 2,653 |
| Changed lines | 151 | 8,423 | | 387,030 |
| Commits | 2 | 23 | | 289 |
| Patches GitHub gives (`per_page=100`) | 12 KB | 436 KB | 1.4 MB | 11.4 MB |
| `/files` JSON, gzipped | 4 KB | 108 KB | 351 KB | 3.7 MB |

| The organization | |
|---|---|
| Open PRs | 38 in these queries (15 or 16 in the largest repo), 16 of them idle for over a year |
| PRs opened a day | 12 over the last 30 days, 8 over 90 |
| How long a PR lives | 1.8 hours at the median, 11 days at p95 |
| Pushes to branches a day | 35 on average, 105 at most, 15 in the busiest hour |
| Pushes to `main` a day | 42 on average, most of them in one repo |
| All patches of the open PRs | 8.3 MB, or 2.0 MB as gzipped JSON |
| All patches of all 843 PRs | 99 MB, or 28 MB as gzipped JSON |

What that makes each way of syncing cost, with 30 files a page (1.6 requests for an average PR,
2.4 for an average open one):

| | Everything ahead, patches included | Facts ahead, patches on selection | All on selection |
|---|---|---|---|
| First sync of the open PRs | 91 REST, about 150 points | about 150 points | nothing |
| A normal day | about 100 REST for pushes and new PRs, 140 points for pushes, 85 for pushes to `main` | 225 points | a few requests per selection |
| The busiest hour | about 36 REST, 60 points | 60 points | |
| Disk, open PRs and a day of closed ones | about 10 MB, 3 MB compressed | under 1 MB | nothing lasting |
| Wait on selection | none | 0.4 to 1 s for a median PR | the same, the panel included |

The limit is 5,000 requests and 5,000 points an hour. The points are an estimate: four queries a
push, and two list queries whenever a base branch moves. Check events are not counted. #235
measures those, and they may well be the largest number.

An account a hundred times ours would have 3,800 open PRs, 0.8 GB of patches (0.2 GB compressed)
and 9,100 requests for its first sync, which is two hours of quota (inferred, by scaling). That's
where syncing everything ahead stops being free. The gigabytes the owner worries about come from
whole files and clones, and from PRs like the one with the SQL dump, not from patches.

## For the tickets that follow

- **Choosing where diffs come from (#237).** `/files` at 30 a page is enough without Contents for
  all but about 0.8% of files. With Contents, one `compare` fills in the rest, but brings the
  whole PR with it.
- **What is synced ahead (#239).** The size argument against syncing open PRs' patches doesn't
  hold for an account like ours. Idle PRs are almost half of the open ones and cost nothing after
  the first sync.
- **The permissions (#231, #244).** Declining Contents costs more than merging and complete
  diffs. It also costs the commits in GraphQL, and how far behind the branch is.
- **Fake GitHub (#246)** has to model the limit per file, the budget per response with its zeroed
  files, the 250 commits with the true `totalCount`, `UNKNOWN` until the second read, and
  `FORBIDDEN` next to a `null`.

## Open questions

- The exact per-file line limit, between 2,873 and 3,046.
- Whether `statusCheckRollup` on a PR works with Checks and Commit statuses but without Contents
  (#231).
- Whether the ETag of `pulls/{n}` changes when only `mergeable` does.
- `viewerCanEnableAutoMerge` was never `true` here, since no repo read has a PR that allows it
  (#236).
