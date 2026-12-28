# PROTOTYPE: diff algorithms for large files with small changes (#248)

Throwaway. Two questions: which Rust diff gives GitHub's rows, fast and in little memory, on a large
file with a small change; and whether another way of splitting a change reads better.

## Run it

- `cargo build --release` here (its own workspace; the app's lockfile never sees it).
- `python3 cases.py <dir>` makes the large cases, `python3 capcases.py <dir>` the worst diffs at each
  number of changed lines. `target/release/diff-algorithms large <dir> [algorithm,…]` times each
  algorithm in its own process, with its peak memory, and compares its rows with git's.
- `target/release/diff-algorithms match <corpus> <repo>…` compares every algorithm with GitHub's
  patches. The corpus is `<repo>.json` (each PR file's `pr`, `path`, `old`, `new`, `add`, `dele`,
  `patch`, `status`) and `blobs/<sha>`. It isn't committed: two of its three repos are private.
- `node page/make-page.mjs <dir of cases.py>` (after `npm ci --ignore-scripts` in `web/`) writes
  `page/index.html`: the candidates' diffs of the same changes, side by side.

## The candidates on the page

- **A, GitHub's rows:** `gix-imara-diff` 0.3.4, Myers with git's indent heuristic.
- **B, Histogram:** the same crate's histogram, with the same heuristic.
- **C, GitHub's, gaps joined:** A, then unchanged lines with at most 4 characters join the changes
  around them when either is over 5 lines (VS Code's rule).
- **D, blocks paired:** C, with each change cut at its top-level blocks (`src/blocks.rs`), after the
  owner's note that C was best but left `markPair`'s old signature 24 lines above its new one.

## How D cuts a change

A change is a run of removed lines, then a run of added ones. D cuts each run where all its brackets
(`{}`, `[]`, `()`) are closed at the run's lowest indentation, keeps comments with what follows them,
and treats a paragraph of short statements as one block. Old and new blocks pair up in order by the
words they share, rare words counting more. Each pair is drawn as its own change, removed above
added, and blocks without a partner go between the pairs.

- **Line numbers only go up.** Nothing is reordered on either side, so a function that moved past
  another still shows as removed in one place and added in the other.
- **It cuts inside a pair** only at bracketed blocks at the same indentation that share more of their
  words (a class's methods). Cutting between statements broke up rewritten functions.
- **A closing `}` and blank line that both blocks end with** are unchanged lines again.
- **It isn't a parser.** Brackets in multi-line strings and comments can mislead it. Then it cuts in
  an odd place or not at all, but the rows still turn the old file into the new one. Markup inside
  code is its weakest case ("Rewritten markup" on the page).
- **The stored format changes a little:** two changes may touch, with no unchanged line between them.

Checked with `target/release/diff-algorithms check <corpus> <repo>…` on 2,698 distinct two-sided
changes: every one still rebuilds the new file. 289 differ from C, with 371 cuts in all. D added 91 ms
to C's 349 ms for the lot, 2.9 ms at worst. Changed lines: A 93,969, C 95,071, D 94,747.

Pairing compares every old block with every new one, so it stops at 10 million words compared per
change and leaves that change as C draws it. No real change got there. The slowest made-up case took
165 ms, against 12 ms for C (490 functions of 48 lines, all rewritten).

D needs the text of the changed lines. The prototype runs it with both files in memory; with hashed
lines it needs a second read for just those lines, which wasn't built.

## Rows against GitHub's patches

359 PRs, 7,972 patches (2,824 with two sides), 2026-12-22. Same rows as GitHub:

| | beghu (2,199) | private (4,530) | private, PHP (1,243) |
|---|---|---|---|
| `gix-imara-diff` 0.3.4 Myers | **2,199** | **4,530** | **1,243** |
| the same, lines hashed, text not kept (`hashed.rs`) | **2,199** | **4,530** | **1,243** |
| `gix-imara-diff` Myers, minimal | 2,197 | 4,509 | 1,234 |
| `gix-imara-diff` histogram | 2,179 | 4,482 | 1,224 |
| `imara-diff` 0.2.0 Myers | 2,183 | 4,493 | 1,229 |
| `similar` 3.2.1 Myers | 2,124 | 4,424 | 1,162 |
| `similar` 3.2.1 patience | 2,138 | 4,444 | 1,205 |
| C, gaps joined | 2,147 | 4,451 | 1,207 |
| D, blocks paired | 2,082 | 4,384 | 1,179 |

## Large files

Best of 3 runs on a host loaded 40 to 55 on 32 cores, so the times are inflated. "Hashed" reads
the files from disk in 64 KB pieces and keeps a 128-bit keyed hash, an ID and an indent per
distinct line.

| Case | Both files in memory | Hashed | Rows |
|---|---|---|---|
| 17.6 MB fixture, 1,012,002 lines, 100 changed, spread | 743 ms, 114 MB | 911 ms, 56 MB | git's |
| the same, changed together | 639 ms, 73 MB | 667 ms, 33 MB | git's |
| 30.7 MB of SQL in 8,800 long lines, 40 changed | 63 ms, 61 MB | 141 ms, 1 MB | git's |
| 20.6 MB in one line | 52 ms, 40 MB | 80 ms, under 1 MB | git's |
| 300,302 generated lines, rewritten | 2.2 s, 36 MB | 2.5 s, 26 MB | git's |
| 300,302 lines shuffled | 7.7 s, 26 MB | 8.1 s, 16 MB | git's |
| Latin-1 | under 1 ms | 1 ms | git's |

The worst diff found at each number of changed lines, hashed (few distinct lines in random order;
an ordinary replacement of 50,000 lines takes 17 ms):

| Changed lines | 5,000 | 10,000 | 20,000 | 50,000 | 100,000 | 200,000 | 300,000 or more |
|---|---|---|---|---|---|---|---|
| | 28 ms | 56 ms | 136 ms | 452 ms | 1.1 s | 4.1 s | 10 s |
