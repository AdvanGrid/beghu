# Ways to get a PR's complete diffs

Research date: 2026-12-11, for wayfinder ticket #229. It follows
[`github-pr-reads.md`](github-pr-reads.md) (#228), which measured GitHub's patches and `compare`.
Sources: live reads of `AdvanGrid/beghu` and three private repos of the same organization,
`cli/cli`, `emilk/egui` and `rust-lang/rust` (public, for forks, LFS and submodules),
docs.github.com (fetched as Markdown, written below as `/path`), and the crates' sources and
`cargo deny`/`cargo vet` runs against this workspace. Private repos appear only as counts and
sizes.

The token was a user token that can read code (`gh`'s), so every way below was allowed. GitHub
documents that git over HTTPS needs Contents with an App's token
(`/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation`),
which #231 can confirm. "Verified" means observed here, "documented" means a GitHub page says it,
"inferred" is reasoning. Times come from one machine on a heavily loaded host, a few samples
each, so read them as orders of magnitude.

The PRs: **#191** (332 files, 190,612 added lines, 447 blobs, 12 MB of whole files), **#217**
(2 files, 4 blobs, 240 KB), and three private ones: 1,167 files (10 MB of blobs), 199 files with
two 33 MB SQL files (73 MB), and 276 files in a 29,000-file tree.

## Answers

1. **Speaking git's protocol v2 directly is the fastest and the only complete way that can go in
   priority order.** beghu sends its own `fetch` requests over HTTPS, asking for exactly the
   blobs it wants, in the order it wants them, and diffs them itself. PR 191's first ten files
   took 0.2 to 0.3 s after its two trees, and every file 1.1 to 1.2 s. It costs no API quota.
2. **The rows match GitHub's when the diff is git's Myers against the merge base, with
   `--inter-hunk-context=1`.** 7,428 of 7,430 patches came out identical. The two that didn't are
   files that aren't UTF-8, where GitHub replaces bytes with U+FFFD.
3. **Whole files make everything else possible:** files GitHub leaves out, expanding context,
   and highlighting that knows the state before the hunk. Patches and `compare` give none of
   that.
4. **No git library is a light dependency.** `gix` adds 118 crates, 120 of them unvetted.
   `git2` wraps libgit2 in C, which can't fetch partially. The `git` binary isn't in the
   distroless image. What's needed is small: a protocol client on the existing `reqwest`, a pack
   reader on the existing `flate2`, SHA-1, and a diff crate (`imara-diff` or `similar`, two
   unvetted crates each).
5. **The cost is the size of the files, not the patches.** The changed files of our 37 open PRs
   come to 340 MB, 292 MB of it in 13 files over 1 MiB. Below 1 MiB it's 48 MB, and about a
   quarter of that compressed. beghu needs its own cap on file size, and it can learn a blob's
   size before downloading it.

## The ways, side by side

| Way | First file | Every file, PR 191 | Every file, PR 217 | Quota | Complete | Priority order | Whole files |
|---|---|---|---|---|---|---|---|
| `/pulls/{n}/files`, 30 a page (#228) | 0.4 to 1 s | 0.8 s, 12 requests | about 0.4 s | 1 REST a page | no: 14 files of PR 191 | by page, in GitHub's order | no |
| `compare`, diff media type (#228) | first byte 0.6 s | 1.9 to 3.0 s, 8 MB | | 1 REST | yes, up to files git calls binary | no: one stream in path order | no |
| Two recursive trees, then `git/blobs` | 1 to 1.6 s | 6.3 s at 40 parallel, 19 s at 12 | 1.7 s | 1 REST a blob: 447 | yes | yes | yes |
| Two trees, then GraphQL `Blob.text`, 25 or 50 a query | 1.2 to 3 s | 3.7 to 5.3 s | 1.7 s | 1 point a query | no: text stops at 512 KB | yes, a batch at a time | yes, to 512 KB |
| `git` binary, blobless fetch of the two commits, then `git diff` | about 1.3 s | 2.2 to 3.0 s | 1.2 s | none | yes | with explicit `git fetch <oid>…` | yes |
| Protocol v2 by beghu, on a kept connection | 0.5 s warm, 1.4 s cold | 1.1 to 1.2 s | 0.4 s | none | yes | yes, any order, any batch | yes |

The "first file" column includes the two trees where a way needs them, since a blob's SHA comes
from its tree.

### `git/blobs` and GraphQL blobs

- Two recursive trees took 0.6 to 1.3 s together, 150 to 210 KB of JSON for beghu. A recursive
  tree holds at most 100,000 entries and 7 MB (documented, `/rest/git/trees`). It says
  `truncated` past that. None of our open PRs' trees was.
- **REST blobs cost a request each.** PR 191's 447 used 447 of the hour's 5,000. They took 19 s
  at 12 in parallel and 6.3 s at 40, and GitHub allows 100 at once at most
  (`/rest/using-the-rest-api/rate-limits-for-the-rest-api`, secondary limits). A blob may be up
  to 100 MB (`/rest/git/blobs`).
- **GraphQL blobs cut text at 512 KB.** Two of PR 191's files (1.2 MB and 1.0 MB) came back with
  `isTruncated` and 512 KB of text. `byteSize` and `isBinary` for 100 blobs cost one point and
  1.6 to 3.4 s, which makes GraphQL a way to learn sizes, not to read files.

### The `git` binary

Run here with git 2.56 against GitHub, the configuration emptied.

| Clone or fetch of beghu | Time | On disk |
|---|---|---|
| Full bare clone | 26 s | 86 MB |
| Blobless (`--filter=blob:none`), all history | 1.5 s | 904 KB |
| Treeless (`--filter=tree:0`), all history | 0.9 s | 436 KB |
| The PR's two commits, depth 1, blobless | 0.6 to 0.85 s | 144 KB |

After the two commits, the file list (`git diff-tree --raw`) takes 10 ms, and `git diff` fetches
the missing blobs as one batch. PR 191 then took 1.6 to 2.4 s and 2.3 MB on disk. A second
`git diff` on the same copy took 0.3 s. The private PRs:

| PR | Trees | Every blob and the diff | On disk | Again, warm |
|---|---|---|---|---|
| 1,167 files | 0.9 s | 3.8 s | 4.4 MB | 0.26 s |
| 199 files, two 33 MB SQL files | 1.0 s | 11.8 s | 27 MB | 0.85 s |
| 85 files, two 33 MB SQL files | 0.9 s | 8.8 s | 28 MB | 0.63 s |
| 276 files, a 29,000-file tree | 1.4 s | 1.0 s | 1.4 MB | 0.09 s |

- **The image would need git.** Debian's `git` package installs 33 packages and 119 MB, Perl
  included, and `git-remote-http` links 37 libraries (curl, GnuTLS). The final stage is
  distroless with no package manager (`Dockerfile`), so they would have to be copied in by hand.
  Every fetch is a process.
- A token goes to git as an HTTP header (`http.<url>.extraheader`), not in the URL.

### Protocol v2 by beghu

The script (kept out of the repo) spoke `git-upload-pack` over HTTP/2 with httpx: a `fetch`
command with `want` lines, `deepen 1` and `filter blob:none` for the trees, then `want` lines of
blob SHAs alone. GitHub advertises `fetch=shallow wait-for-done filter` and SHA-1 (verified,
`/info/refs`). A pure Python unpacker of 60 lines read every pack, applied the deltas and checked
every object's SHA-1: all present and correct.

| PR | Trees, cold / warm | First 10 files | Every file, by request size |
|---|---|---|---|
| #191 | 1.1 s / 0.27 s, 38 KB | 0.26 to 0.29 s, 66 KB | 10 a request: 34 requests, 1.7 s · 30: 1.2 s · 100: 1.1 s · all in one: 2.1 s |
| #217 | 0.5 s / 0.23 s, 32 KB | 0.2 to 0.3 s | one request, 0.2 to 0.3 s |
| 1,167 files | 1.1 s / 0.35 s, 121 KB | 0.2 to 0.3 s | 30: 2.9 s · 100: 0.9 s · all in one: 4.7 s |
| 199 files, SQL | | | 100: 64 s · all in one: 35 s · **without the four over 1 MiB: 0.5 s** |

- **Several mid-sized requests in parallel beat one.** GitHub packs each request before
  sending, so a single request waits for its whole pack.
- **Packs are about a fifth of the files' size.** PR 191's 12 MB of files came as 2.25 MB.
- **A push** cost the two trees again: 0.34 s and 30 KB for PR 191, though beghu already had the
  parent. Sending `have` lines saved nothing at depth 1. Only the blobs that changed are new.
- **Quota:** twenty fetches moved neither the REST nor the GraphQL counter (verified). GitHub
  recommends at most 15 git reads a second per repository (documented,
  `/repositories/creating-and-managing-repositories/repository-limits`).
- **Forks and deleted branches:** a fork PR's head was fetched from the base repo by SHA, through
  `refs/pull/` (verified on `cli/cli`). So was the head of a merged PR whose branch was deleted.
- **The filter doesn't apply to blobs named in `want`.** Asking for a 1.2 MB blob with
  `filter blob:limit=100k` still sent it. So beghu has to know a blob's size before asking:
  - the recursive tree from REST lists every blob's size, as does GraphQL `byteSize`;
  - or the pack says it in its first bytes: the 33 MB blob's size was readable after 16 KB,
    and the stream could be dropped there. GitHub took 2.7 s to start sending it.
- Pack reading in Python took 0.45 to 1 s for PR 191, so the time to the first file is the
  network's. Rust will be faster (inferred).

## Do the rows match GitHub's?

Each PR's patches from `/pulls/{n}/files` against `git diff` of the same files, from the merge
base to the head, with renames (`-M`), compared row for row with and without the hunks' section
headings. 318 PRs, every patch GitHub gave.

| Repo | Patches | Myers | `--minimal` | Patience | Histogram | Headings also the same |
|---|---|---|---|---|---|---|
| beghu, 64 PRs | 2,192 | **2,192** | 2,190 | 2,173 | 2,172 | 2,192 |
| private, 114 PRs | 4,017 | **4,017** | 4,003 | 3,990 | 3,985 | 3,934 |
| private (PHP), 140 PRs | 1,221 | **1,219** | 1,211 | 1,201 | 1,202 | 976 |

- **`--inter-hunk-context=1` is needed.** git's default keeps two hunks apart when one unchanged
  line separates their contexts, and GitHub joins them. Without it, 87 of beghu's patches
  differed.
- **Myers is GitHub's algorithm** (inferred from the table). Patience and histogram differ on
  about 1% of patches.
- **The two misses are CSV files that aren't UTF-8.** GitHub's patch has U+FFFD where the bytes
  were. beghu would have to do the same, and show the file as GitHub does.
- **Section headings differ** in 1% of one repo's patches and 20% of the PHP repo's. GitHub picks
  them per language. Plain git uses its default rule unless `.gitattributes` names a diff
  driver (inferred). A heading is a hint, not a row: draw beghu's own or none.
- **Renames agree:** 1,224 of 1,224 pairs, none found by only one side.
- **The merge base.** GitHub's files are the diff from the merge base to the head, not from the
  base branch's tip. `compare` returns `merge_base_commit` (1.6 to 2.7 s for PR 191, one REST
  request, with `?per_page=1&page=2` so that no files come with it). GraphQL has no such field.
  Otherwise beghu finds it itself from a treeless fetch of the history, which is 436 KB and 0.9 s
  for all of beghu's (verified), then grows with each push (inferred). A PR that isn't behind
  has the base's tip as its merge base, as PR 191 had.

## Completeness

What each way gives for the files GitHub's patches leave out, counted on four PRs:

| PR | Files without a patch | Why | What a blob fetch gives |
|---|---|---|---|
| #191, 30 a page | 14 | too large (two with 39,288 and 28,959 lines; two of one line each, probably very long) | the whole diff, with the same line counts as GitHub's |
| 1,167 files | 15 | pure renames | the rename, with nothing to diff |
| 199 files | 5 | binary | git calls them binary too, the 33 MB SQL file included |
| 85 files | 1 | binary | the same |

- **Binaries:** git's rule is a NUL byte in the first 8,000 bytes. beghu applies the same rule
  and says the file is binary. Showing images is still fog on the map.
- **LFS:** GitHub's patch shows the pointer file (`version`, `oid sha256:`, `size`), verified on
  `emilk/egui`. A blob fetch gives the same pointer. The real file needs the LFS batch API, with
  its own limit of 3,000 requests a minute (documented). beghu can say "stored in LFS" with the
  size the pointer gives.
- **Submodules:** the patch is one `Subproject commit` line each side (verified on
  `rust-lang/rust`). The tree's entry has mode `160000` and no blob to fetch.
- **Very large files** need beghu's own cap, since no way has one that suits:

  | Changed files of our 37 open PRs, both sides | Files | Bytes |
  |---|---|---|
  | All | 2,631 | 340 MB |
  | Over 1 MiB | 13 | 292 MB |
  | Up to 1 MiB | 2,618 | 48 MB |
  | Up to 100 KiB | 2,531 | 25 MB |
  | Per PR | median 238 KB, p90 67 MB, largest 78 MB | |

  zstd at level 3 made PR 191's files 3.0 MB out of 12 MB, and the 1,167-file PR's 4.4 MB out of
  10 MB.

## One copy for every account

Blobs are named by their content, so one copy per repo can serve every account that syncs it,
whoever's token fetched it (inferred). Two cautions:

- **Key the store by repo, not by SHA alone.** Fork networks share objects: a fork PR's head is
  fetchable from the base repo (verified). A store keyed only by SHA could hand a blob fetched
  for one repo to someone who can read only another. A blob is served under a repo only if it was
  fetched from that repo.
- **Check the account before serving, every time.** Its access to the repo is already known from
  its synced repos and role. The token that fetches needs Contents on that repo's installation.
  An account whose installation declined Contents mustn't be served code that another account's
  installation allowed (inferred: the installation decides what code its users may read through
  beghu).

## Dependencies

Each added to `beghu-server` in a copy of this workspace (270 crates in `Cargo.lock`), then
`cargo deny --locked check` and `cargo vet --locked`. Every one passes `cargo deny`: licences,
advisories, sources and bans.

| Crate | What it gives | New crates | Unvetted |
|---|---|---|---|
| `gix` 0.91 (`blocking-http-transport-reqwest-rust-tls`, `sha1`, `blob-diff`) | git in Rust: protocol, packs, diff | 118 | 120 |
| `gix-pack` 0.78 (`streaming-input`, `sha1`) | reading packs only | 40 | 42 |
| `git2` 0.21 (`https`) | libgit2 in C | 6 | 6 |
| `imara-diff` 0.2 (Apache-2.0) | Myers and histogram diffs | 3 | 2 |
| `similar` 3.2 (Apache-2.0) | Myers, patience, LCS diffs | 2 | 2 |

- **`git2`:** libgit2 is GPL-2.0 with a linking exception. `cargo deny` sees only the Rust
  crate's MIT or Apache-2.0 and doesn't flag it. Its source has no partial clone or `filter`
  (searched `libgit2/src` for `promisor` and `partialclone`). It's C built by `cc`, and so
  outside what `cargo vet` and the clippy rules see.
- **`gix`:** its protocol crate can send `filter`. Its repository side has no lazy fetch of
  missing blobs (inferred from its source), so beghu would drive the protocol itself anyway. 120
  audits or exemptions is the largest supply-chain addition beghu would have made.
- **What a hand-written client needs**, from what's already in `Cargo.lock`: `reqwest` for the
  request (HTTP/1.1 today: the `http2` feature, which brings `h2`, isn't on), `flate2` for zlib,
  and SHA-1, which `ring` has through `rustls` (`SHA1_FOR_LEGACY_USE_ONLY`) or the `sha1` crate
  adds. The protocol is pkt-lines and the pack is a header, zlib streams and two kinds of delta:
  60 lines of Python here. Plus one diff crate. That's at most four new crates (inferred), and
  Fake GitHub has to serve `git-upload-pack` for the tests (#246).
- **Matching GitHub needs Myers with git's tweaks.** Whether `imara-diff`'s or `similar`'s Myers
  gives git's rows exactly wasn't measured. git also slides each change to the best-looking
  place (`--indent-heuristic`, on by default). Turning it off changed nothing on the files tried
  here. Measure against the 7,428 patches above before choosing.

## What keeping code means for the docs

- **`docs/deploy.md`:** a new path on the volume for the code (per repo, disposable, never backed
  up), a disk figure from the totals above once #239 and #240 have decided what's kept, and
  the cap on file size.
- **The privacy page (`web/site/Privacy.tsx`):** it lists what beghu keeps, and code isn't in it.
  It would say: the changed files of the PRs you open, from the repos you sync, kept for as long
  as #240 decides and deleted with the copy of your issues. Who can see it, the hosting
  provider included, is unchanged.
- **`crates/server/src/analyses/pin.rs`** says beghu "reads no code: it stays off
  `contents: read`". That sentence goes.

## For the tickets that follow

- **Where diffs come from (#237).** Protocol v2 by beghu, with whole files, Myers and
  `--inter-hunk-context=1` against the merge base. `/files` stays the fallback without Contents
  and the source of the file list and counts. `compare` isn't needed except for the merge base,
  and the history can give that too.
- **On selection (#238).** With a warm connection, trees take 0.3 s and the first ten files
  another 0.3 s, so a PR's first screen can be under a second without storing anything. Several
  requests of about 30 to 100 files beat one.
- **What's stored (#240).** Files up to 1 MiB, compressed, are about 12 MB for all of today's
  open PRs. The rest is a handful of files that beghu should refuse to fetch at all.
- **Fake GitHub (#246)** has to serve `git-upload-pack` v2: shallow fetches, `filter blob:none`,
  `want` by SHA, and packs with deltas.

## Open questions

- Whether a Rust Myers gives git's rows exactly.
- Whether an installation token without Contents is refused by `git-upload-pack` on a private
  repo, with which status (#231).
- How GitHub's git servers treat many small fetches from one host, beyond the documented 15 a
  second per repo.
