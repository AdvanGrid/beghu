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

## Rows against GitHub's patches

414 PRs, 7,972 patches (2,824 with two sides), 2026-12-22. Same rows as GitHub:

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
