# Fetching a PR's diffs the moment it's selected

Research date: 2026-12-16, for wayfinder ticket #238. It follows
[`diff-sources.md`](diff-sources.md) (#229) and the source chosen in #237: whole files over git's
protocol v2, diffed by beghu against a merge base taken from a treeless history kept per repo,
with `/files` giving the list, the counts and the statuses.

**The question:** if none of a PR's code is stored, how long after selecting it can its diffs be
on screen, and what helps?

Sources: a throwaway client written for this ticket (Node 26, HTTP/2, kept out of the repo like
#229's), run against GitHub with the `beghu-dev-toms` App's installation token (Contents: write);
live reads of `AdvanGrid/beghu` and three private repos of the same organization (counts and sizes
only); instant.page, the Keystroke-Level Model and NN/g for the human side. "Verified" means
observed here, "documented" means a source says it, "inferred" is reasoning.

**The host:** a load average of 40 to 45 on 32 cores. The round trip to GitHub was 32 to 34 ms
(an HTTP/2 PING to `github.com` and `api.github.com`), so GitHub's own work dominates the times,
not the distance. Tables give the median of 5 runs, with the range where it matters.

## The PRs

| PR | Files | Changed lines | Kind | Blob packs fetched |
|---|---|---|---|---|
| #217 | 2 | +49 −76 | tiny: beghu's 25th percentile | 29 KB |
| #218 | 7 | +256 −30 | typical: beghu's median is 6 files | 48 KB |
| #213 | 29 | +851 −178 | large: beghu's 75th percentile is 29 files | 288 KB |
| #191 | 332 | +190,612 −566 | the largest | 1.86 MB |

beghu's 65 PRs: 2, 6, 29 and 60 files at the 25th, 50th, 75th and 90th percentiles.

## Answers

1. **The first screen can be ready 0.45 to 0.6 s after selection, warm, at every size**, if the
   file list and the repo's history are already kept. That's two requests one after the other:
   the two trees (0.2 to 0.35 s), then the first screen's blobs (0.2 to 0.3 s). PR 191's first
   screen took 0.47 s, the same as the two-file PR's.
2. **Reading `/files` at selection is the slow part.** It took 0.45 to 0.65 s for the small PRs,
   which pushes their first screen to 0.7 to 0.9 s. For PR 191 it took 3.6 to 3.7 s (12 pages in
   parallel, 8 s one after another), so its first screen waited until 3.8 s. The list is cheap
   to keep: it changes only on a push.
3. **Everything:** 0.45 to 0.8 s for the small PRs, 0.9 to 1 s for 29 files, 2.3 to 2.7 s for
   PR 191 (with its two files over 20,000 changed lines left out).
4. **Order matters only for the first request.** It should hold just the files of the first
   screen. One request for everything put PR 191's first screen at 2.9 s, against 0.47 s. After
   that, batches of 30 with four in flight, or of 100 all at once, end within 0.1 s of each
   other. Putting the big files last changed nothing measurable.
5. **A file the reader jumps to arrives 0.2 to 0.3 s after asking**, even while the PR's bulk is
   still downloading. A jump costs one request, so a bounded queue that can be reordered loses
   nothing.
6. **Starting earlier pays only if it starts before the reader looks.** A practised `J` then `P`
   is about 0.2 s apart, less than the 0.45 s first screen, and no hover precedes a key. Hovering
   gives a mouse about 0.3 s more and a finger 0.09 s (documented, instant.page). Keeping the
   changed blobs' SHAs ahead too makes the first screen one request (0.2 to 0.3 s). Keeping the
   first screen's blobs ahead makes it immediate.
7. **A held `J` costs one request per PR passed, and cancelling is cheap.** At 30 repeats a second,
   19 PRs started 19 tree fetches in 0.66 s: about 29 a second against GitHub's recommended 15
   git reads a second per repo. The list's existing 150 ms rest starts none of them. At that rate
   the PR landed on was on screen just as soon. At 11 a second, the rest cost its 150 ms.
8. **GitHub closes an idle connection after 30 s, and one that has made no request after 5 s.**
   HTTP/2 PINGs don't keep it open. One request every 25 s does: a 191-byte `info/refs`, which
   costs no quota. A cold connection adds 0.1 to 0.25 s.
9. **The GraphQL size and binary lookup can leave the path.** `/files`' counts already tell
   binary from text as git's rule does, on every file checked. GraphQL's `isBinary` called 10 of
   them text and left 9 unanswered. Looked up by path beside the trees, the lookup took 1 to
   4.3 s, longer than the trees themselves.

## The pipeline that was timed

From selection (t = 0), with what beghu keeps before then marked "kept":

1. The merge base, from the repo's treeless history (kept). Worked out in 1 ms for beghu.
2. `/files`, all pages at once, 30 a page (kept, in the variants marked "list kept").
3. One `fetch` of the merge base and the head, `deepen 1` and `filter blob:none`: both trees.
   31 KB for beghu. The changed blobs come from comparing them.
4. The blobs, by SHA, in batches by a policy. Files with no changed lines (binaries, pure renames)
   and files over the cap (20,000 changed lines here, a placeholder for #248) are never fetched.
5. Each file diffed (Myers, 3 lines of context, hunks joined 7 lines apart) the moment both its
   sides are in.

"First screen" is every file whose rows start in the first 36 rows (about 800 px of Files, at
20 px a row and a header per file), by the real row counts. "First file" is the first file in the
list's order. Diffing in JavaScript on this host took 6 to 70 ms per small PR, and 300 to 620 ms
in total for PR 191, which overlaps the network. Rust will do it in less time (inferred).

## Selection to diffs

The policies:

- **list at selection:** `/files` read at t = 0. The first request is the first screen's files,
  then 30 a request, four in flight.
- **list kept:** the same, with the list already in hand.
- **list kept, one request:** every blob in one request.
- **list at selection, 30s at once:** every batch of 30 sent at once, as #229 did.
- **list kept, 100s:** the first screen first, then 100 a request, all at once, big files last.

### Warm: connections open

| PR | Policy | Trees | `/files` | First screen | Everything |
|---|---|---|---|---|---|
| #217 | list at selection | 220 | 480 | 795 | 795 |
| | **list kept** | 209 | | **454** (412–588) | 454 |
| | list kept, one request | 280 | | 562 | 563 |
| #218 | list at selection | 306 | 461 | 669 | 704 |
| | **list kept** | 209 | | **429** (417–902) | 472 |
| | list kept, one request | 227 | | 550 | 615 |
| #213 | list at selection | 235 | 498 | 721 | 991 |
| | **list kept** | 354 | | **609** (545–733) | 942 |
| | list kept, big files last | 245 | | 462 (421–619) | 893 |
| | list kept, one request | 243 | | 623 | 782 |
| #191 | list at selection | 259 | 3,568 | 3,817 (2,456–3,932) | 5,733 |
| | **list kept** | 227 | | **472** (415–520) | 2,366 |
| | list kept, 100s | 226 | | 435 (429–706) | 2,268 |
| | list kept, one request | 243 | | 2,869 | 2,872 |
| | list at selection, 30s at once | 292 | 3,596 | 5,104 | 5,983 |

Times in ms from selection.

### Cold: new connections

Each policy again with both connections opened at selection (the connect took 80 to 165 ms):

| PR | List kept: first screen | Everything | List at selection: first screen |
|---|---|---|---|
| #217 | 664 (570–793) | 664 | 857 |
| #218 | 802 (601–899) | 805 | 872 |
| #213 | 728 (647–895) | 961 | 943 |
| #191 | 587 (554–699) | 2,673 | 3,922 |

A cold connection costs 0.1 to 0.25 s over a warm one.

### Cold: the repo's history not yet fetched

The first PR selected in a repo beghu has never fetched waits for the history first (list kept,
cold connection):

| PR | History | Trees | First screen | Everything |
|---|---|---|---|---|
| #217 | 707 | 954 | 1,382 | 1,383 |
| #218 | 725 | 1,036 | 1,349 | 1,471 |
| #213 | 575 | 813 | 1,076 | 1,370 |
| #191 | 573 | 828 | 1,248 | 3,356 |

## The repo's history

A treeless fetch of the default branch's whole history, on a new connection, 3 runs:

| Repo | Commits | Bytes | First fetch | Top-up after 30 first-parent commits |
|---|---|---|---|---|
| beghu | 549 | 297 KB | 0.5 to 0.86 s | 0.48 to 0.56 s, 224 KB (379 new commits with the merged branches) |
| `AdvanGrid/lorawan-devices` (public) | 875 | 627 KB | 0.95 to 1.24 s | 0.24 to 0.26 s, 33 KB |
| private, 145 MB repo | 318 | 192 KB | 0.45 to 0.58 s | 0.24 to 0.27 s, 60 KB |
| private, 171 MB repo | 6,106 | 1.4 MB | 1.37 to 1.83 s | 0.22 to 0.51 s, 11 KB |
| private, 5.3 GB repo | 8,946 | 3.5 MB | 3.76 to 4.01 s | 0.29 to 0.41 s, 121 KB |

- **The first fetch grows with the commits, not the repo's size.** A treeless history was 230
  to 720 bytes a commit. The 5.3 GB repo's history is 3.5 MB.
- **A top-up sends only what the `have` lines don't reach:** 0.2 to 0.6 s, and small.
- So if a repo's history is fetched when the repo is first synced, and topped up on each push,
  no selection ever waits for it (inferred).

## Order

- **The first request decides the first screen.** GitHub packs a request whole before it sends
  anything. PR 191's 2.3 MB took 0.55 s to the first byte and 2.7 s in all, so a first screen
  inside it waits for everything. A first request of just the first screen's files took 0.2 to
  0.3 s.
- **After the first screen, the policy barely matters.** PR 191 ended at 2.27 s with 100s all at
  once, 2.37 s with 30s four at a time, and 2.87 s as one request. Several mid-sized requests
  beat one, as #229 found.
- **Big files last:** no measurable change. The first request already leaves them out, and the
  rest come in the same time whatever the order.
- **A jump** (the reader presses `J` in Files, clicks a far file, or points at a folder) costs one
  request for that file, timed on PR 191 while its bulk downloaded:

  | While | The jumped-to file |
  |---|---|
  | nothing in flight | 193 to 267 ms |
  | the bulk, 30s four at a time | 210 to 315 ms |
  | every batch in flight at once | 260 to 436 ms |
  | the bulk as one request | 243 to 368 ms |

  HTTP/2 shares the connection, so a small request isn't stuck behind a big one. Keeping a few
  requests in flight, and the rest in a queue beghu can reorder, makes "the folder under the
  pointer" or "the file in the brief" one request away (inferred).
- **The brief's files, generated files:** these change only which files go in the first request
  or come next in the queue. Each costs the same as a jump: about 0.25 s once asked for.

## Starting earlier

What a head start buys, with the first screen at 0.45 to 0.6 s on a warm connection:

| Start on | Lead before the reader looks | What it covers |
|---|---|---|
| selection | the time to the next action (below) | everything if the reader takes 0.6 s or more |
| hover, desktop | about 0.3 s more (documented, instant.page: "when a user has hovered for 65 ms there is one chance out of two that they will click on that link … leaving on average over 300 ms") | a click, then the Files tab; nothing for keys |
| touch, phone | about 0.09 s ("starts touching their display before releasing it, leaving on average 90 ms") | little |
| the neighbours, once the selection rests 150 ms (as the list preloads details) | a whole step | the next `J` |
| PRs most likely opened next (your review requests, your own PRs) | everything | the first screen is immediate |

What each start costs, per PR (verified, the packs fetched): the trees, 31 KB for beghu and up to
121 KB for a 29,000-file tree (#229); and the blobs, 29 KB, 48 KB, 288 KB and 1.86 MB for the four
PRs. No API quota.

What could be kept, with the first screen it gives:

| Kept before selection | First screen, warm | Cost (inferred, from the sizes above) |
|---|---|---|
| nothing (list read at selection) | 0.7 to 0.9 s; 3.8 s for PR 191 | none |
| the file list and the history | 0.45 to 0.6 s | the list: ~100 REST requests a day at our size (#228); the history: 0.2 to 4 MB a repo |
| also each open PR's changed blob SHAs (from its trees) | 0.2 to 0.3 s (one request) | a tree fetch per push (31 KB for beghu); two SHAs and a path a changed file |
| also each open PR's first-screen blobs | 0 | a few KB to about 100 KB a PR |

The changed blob SHAs come from the trees. The head side's are in `/files` (`sha`) too: all 7 of
PR 218's matched the trees (verified). Only the merge base's side needs the trees.

## The human side

How long a person takes from selecting a PR to opening Files can't be measured here, and beghu
records nothing of it yet. The Keystroke-Level Model (Card, Moran and Newell, 1980, via
Wikipedia's table) gives the scale (documented):

- a keystroke (K): 0.2 s for an average skilled typist (0.08 to 1.2)
- mentally preparing (M): 1.35 s
- pointing with a mouse (P): 1.1 s
- a button press (B): 0.1 s

From those (inferred):

| What the reader does | Time from selection to Files |
|---|---|
| `J` then `P`, already decided | about 0.2 s (one K) |
| `J`, reads the brief, decides, `P` | 1.5 s or more (M + K, plus reading) |
| clicks a PR, then points at the Files tab and clicks | about 1.3 s or more (P + B, plus M) |
| on a phone, taps a PR, then swipes to Files | not measured |

NN/g's limits (documented): 0.1 s feels instantaneous, 1 s keeps the flow of thought
uninterrupted, and 10 s keeps attention.

So:

- **Starting on selection covers the reader who looks at the brief first.**
- **The practised `J`-`P` chord is faster than any fetch that starts on selection.** It needs the
  hover's head start, or a kept first screen, to be immediate. Otherwise it sees the file list
  at once and the rows about 0.3 s later.
- **Worth recording in beghu** once Files exists: the time from selection to opening Files, as a
  number #239 can revisit.

## A held `J`

Twenty beghu PRs stepped through, each step starting its PR's fetch (the trees, then the first
screen), and leaving it cancelling the fetch. 2 runs each:

| Repeat rate | Fetch on every step | Bytes during the hold | First screen of the PR landed on | With the 150 ms rest instead |
|---|---|---|---|---|
| 30 a second (a fast setting) | 19 tree fetches in 0.66 s, about 29 a second | 199 KB | 722 to 756 ms | 706 to 808 ms (none fetched during the hold) |
| 11 a second (a slower setting) | 19 in 1.75 s, about 11 a second | 199 KB | 439 to 442 ms | 580 to 598 ms |

- **Fetching on every step passes GitHub's recommendation** of at most 15 git reads a second per
  repo (documented, `/repositories/creating-and-managing-repositories/repository-limits`) at fast
  repeat rates. Many tabs or accounts in one repo would add up.
- **It gains nothing at fast rates.** GitHub seems to finish the cancelled fetches' work, and the
  landed PR's first screen came no sooner (inferred from the times).
- **At slow rates it gains the rest's 150 ms.**
- **A click is no repeat:** it can start at once (inferred).

### Cancelling

PR 191's whole blob request (2.3 MB) was cancelled with an HTTP/2 `RST_STREAM` at a set time. 3
runs each:

| Cancelled at | Received before | Received after | The next request on the same connection |
|---|---|---|---|
| 100 or 300 ms | 26 bytes | 0 | 186 to 238 ms |
| 600 ms | 26 to 44 KB | 0 to 39 KB | 184 to 497 ms |
| 1 s | 181 to 462 KB | 28 to 46 KB | 241 to 274 ms |
| 1.5 s | 818 to 919 KB | 35 to 41 KB | 185 to 261 ms |

- **Nothing arrives before GitHub has packed the request.** That was 0.55 s here, so a cancel
  before then costs no bytes. GitHub's own work on it probably isn't saved (inferred).
- **After a cancel, at most about one flow-control window still arrives** (46 KB here).
- **The connection stays usable.**

## Connections

- **`github.com` and `api.github.com` close a connection with `GOAWAY` 30.0 s after its last
  request** (verified, both hosts). A connection that has made no request at all is closed after
  5 s.
- **HTTP/2 PINGs every 10 s didn't keep it open:** closed at 29.8 s. A git `info/refs` every 25 s
  did, for the 130 s tried. That's 191 bytes and 0.2 to 0.28 s each, with no quota.
- **GitHub refused a stream twice in about 300 runs** (`REFUSED_STREAM`). A refused stream was
  never started, so it can be sent again (documented, RFC 9113 §8.7). The client has to retry it.
- **A cold connection:** DNS 1 to 42 ms, TCP 33 to 52 ms, TLS 43 to 97 ms.
- **The installation token** is reused for its hour, so it costs nothing per selection (inferred).
  A first token is one more request.

## The size and binary lookup

#237's flow asked GraphQL for `byteSize` and `isBinary` before fetching. Timed on PR 191, 3 runs:

| How | Queries | First answer | All |
|---|---|---|---|
| by path (`object(expression: "<sha>:<path>")`), from t = 0 beside the trees | 5 | 1,050 to 1,916 ms | 3,243 to 4,350 ms |
| by SHA (`object(oid:)`), after the trees | 5 | 395 to 475 ms | 478 to 731 ms |
| (the trees, for comparison) | | | 239 to 384 ms |

Whether a file is binary is already known without it. Over 170 PRs of four repos, `/files` at 30 a
page, with the PR's totals matching the sum of its files in every one:

| Repo | PRs | Files with changed lines | of them binary (GraphQL) | Files with 0 and 0 that aren't renames | What they are |
|---|---|---|---|---|---|
| beghu | 65 | 2,145 | 0 | 8 | all deleted; GraphQL calls the 6 it found binary |
| private, 171 MB | 40 | 755 | 0 | 16 | all added, all with a NUL in the first 8,000 bytes; GraphQL calls 10 of them text |
| private, 145 MB | 40 | 127 | 0 | 0 | |
| private, 5.3 GB | 40 | 787 | 0 | 21 | 11 images and fonts and 1 deleted file, binary to GraphQL; 9 changed files of about 33 MB, each with a NUL in the first 8,000 bytes, which GraphQL doesn't answer |

- **GitHub counts lines only in what git calls text.** Every file `/files` gave changed lines was
  text to GraphQL. Every file it gave 0 and 0, other than renames, that was checked on its bytes
  (29 of them) was binary by git's rule: a NUL in the first 8,000 bytes. GraphQL's `isBinary`
  called 10 of those text and left 9 unanswered.
- **So the counts decide what's fetched.** A file with no changed lines has no rows to fetch.
  Binary, a pure rename or a mode change is told apart by its status and the trees' modes. A
  file over the cap is left out by its count.
- **The NUL check after a fetch stays as the safety net.**
- **A binary's "old size → new size"** can come from `object(oid:) { byteSize }` after the trees,
  off the first screen's path (0.4 to 0.7 s for PR 191's 447 blobs).
- **The counts can be trusted only when they add up.** A response that passed GitHub's budget
  reports later files as 0 and 0 (#228), so the check on the sums stays.

## For the tickets that follow

- **[Decide what is synced ahead and what starts on selection](https://github.com/AdvanGrid/beghu/issues/239).**
  The options, by what's kept:
  - **Nothing:** 0.7 to 0.9 s to the first screen, and 3.8 s for a PR of PR 191's size, because
    the list itself is slow.
  - **The list and the history:** 0.45 to 0.6 s for every size. The list changes only on a push,
    and the history is topped up on pushes.
  - **Also the changed blob SHAs:** 0.2 to 0.3 s.
  - **Also the first screen's blobs:** immediate.

  Other points:
  - Start on selection after the list's 150 ms rest, or at once on a click.
  - Start on hover after about 65 ms.
  - Keep each GitHub connection warm with a request at least every 25 s while anyone is using
    beghu. A cold connection adds 0.1 to 0.25 s.
  - The first request holds the first screen only. Then batches of 30 to 100, at most about four
    in flight, from a queue that a jump or the pointer can reorder.
  - Retry `REFUSED_STREAM` at once. Retry other failures with back-off, as #237 says.
- **[Decide where PR data is stored and when it's pruned](https://github.com/AdvanGrid/beghu/issues/240).**
  - A repo's treeless history is 0.2 to 3.5 MB here, 230 to 720 bytes a commit.
  - Fetching it when the repo is first synced keeps it off every selection's path. Its first
    fetch took up to 4 s.
- **[Decide how a PR's data reaches the browser](https://github.com/AdvanGrid/beghu/issues/242).**
  - The list can be drawn at t = 0 when it's kept.
  - The first screen's rows come in one piece 0.45 to 0.6 s later, and the rest over seconds for a
    big PR.
  - Files has to show rows as each file arrives, not when the PR is complete.
- **[Choose where diffs come from](https://github.com/AdvanGrid/beghu/issues/237), as amended:**
  the GraphQL `byteSize`/`isBinary` lookup leaves the path to the first screen. `/files`' counts
  and statuses decide what's fetched, and sizes are read afterwards for binaries only.
- **[Decide what Fake GitHub and the fixtures must model](https://github.com/AdvanGrid/beghu/issues/246).**
  - `GOAWAY` after 30 s idle and 5 s without a first request.
  - `REFUSED_STREAM` on demand.
  - A pack that's sent only once it's complete, so the first-request policy shows in tests.

## Open questions

- How long people really take from selection to Files, measured in beghu once Files exists.
- The phone: a tap gives 0.09 s of head start, and the phone may be on a slow network. The
  server's side is the same.
- Whether GitHub keeps working on a cancelled fetch. The landed PR's time at 30 repeats a second
  suggests it does, but nothing here shows it directly.
- Times from a server in another region. Here the round trip was 33 ms. Most of each request was
  GitHub building the pack (0.15 to 0.3 s for a small one), which no region changes.
