# PROTOTYPE: the Files scroll at PR 191's size (#241)

Throwaway. Question: does one scroll of every diff stay smooth on a PR of 332 files and 194,962
rows, and which way of drawing it feels right? The design of Files is settled in #226; this is
only how it's drawn.

It is the PR view's Files tab, on the same route, with PR 191's **complete** diff (every row,
the 14 files GitHub sends no patch for included), coloured whole-file by highlight workers.

## Run it

1. `node web/src/pr-view/prototype/files/make-files.mjs` writes the data (about 25 MB, gitignored)
   into `web/public/proto-files/` from this clone's history (PR 191 is `82790b6e..41a21f65`).
2. `./dev-ctl start --scale 1k`, `./dev-ctl login tomsj`.
3. Open `/AdvanGrid/beghu/pull/191/view?variant=on&place=files&files=a`. Any other PR shows
   #220's 35 files, for a small PR.

## The drawings (`?files=`, or the Prototype bar at the top)

- **A, windowed, one line a row:** rows windowed with virtual-core at a fixed 20 px. Nothing
  wraps; the whole pane scrolls sideways as one, as wide as the PR's widest line up to the cut.
- **B, windowed and wrapped:** the same window, but rows wrap to the pane. Heights are predicted
  from character counts, then rows whose height differs are measured.
- **C, everything drawn:** every file in the DOM with `content-visibility: auto`, the small-PR
  path #230 left open. The browser's own find, selection and screen reader view work.
- **P and Pw, pages:** one file at a time, as the phone's Files does (#232), against A, B and C's
  one scroll of every file. The page is A's window (P) or B's (Pw) over that file alone; its
  scroll ends with the file, which ends with ‹ previous, "Viewed, next" and next › (also in the
  file's bar, with "i of N"). `J`/`K`, `W` and the list change the page; `N` past a page's last
  change goes on to the next page; find searches every file and opens the page of its match.

A line longer than the cut (`?cut=`, 500 characters in A, C and P, 2,000 in B and Pw) shows its start and
"⋯ N more characters", which opens the whole line.

## What else to try

- **Arrival** (`?arrive=`): `kept` is #239's plan (the list and the first screen kept ahead, the
  rest fetched in batches); `select` is nothing kept (the first screen after about 0.5 s); `slow`
  retries every other batch with GitHub's waits and fails one file for good, with Retry. A file
  not yet here is a blank block as tall as its changed lines; when it arrives, the row at the top
  of the pane stays put.
- **Find in A and B:** `Ctrl+F` opens beghu's own find over every row that has arrived (`Enter`,
  `Shift+Enter`); a second `Ctrl+F` in it is the browser's. C leaves `Ctrl+F` to the browser.
- **Selection in A and B:** the row a selection starts in stays drawn while you drag past the
  window, and copying builds the lines from the data, not from what's drawn.
- **Highlighting caps:** a file over 256 KB (`?hlcap=` in KB) or with a line over 2,000
  characters stays plain, and its header says why.
- Keys: `J`/`K` file, `N`/`Shift+N` change, `W` viewed, `\` side by side, `F` grouping, `/`
  filter, `C` fold the group.

The Prototype bar at the top switches the drawing and how the diffs arrive. The bar at the foot shows the time to the first rows, the elements on the page, long tasks since
"reset", the JS heap (Chromium), and how many files have arrived and been coloured.
