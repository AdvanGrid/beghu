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
3. Open `/AdvanGrid/beghu/pull/191/view?variant=on&place=files&files=p`. Any other PR shows
   #220's 35 files, for a small PR.

## The drawings (`?files=`, or the Prototype bar at the top)

The owner picked **pages** for the desktop, as on the phone (#232). The one-scroll drawings stay
to compare against.

- **P, pages (the default):** one file at a time. Its scroll ends with the file, which ends with
  ‹ previous, "Viewed, next" and next › (also in the file's bar, with "i of N"). `J`/`K`, `W` and
  the list change the page; `N` past a page's last change goes on to the next page.
- **A, one scroll, windowed:** every file in one scroll, rows windowed with virtual-core.
- **C, one scroll, everything drawn:** every file in the DOM with `content-visibility: auto`. The
  browser's own find, selection and screen reader view work.

**Wrap** (`Z`, or the button in the file's bar) is the reader's own choice, kept in this browser.
Without it, rows are a fixed 20 px and the pane scrolls sideways as one; with it, rows wrap to
the pane, their heights predicted from character counts and the rows drawn wrongly measured.
Switching redraws the window and keeps the row at the top where it was. A line longer than the
cut (`?cut=`, 500 characters, or 2,000 wrapped) shows its start and "⋯ N more characters", which
opens the whole line.

## What else to try

- **Arrival** (`?arrive=`): `kept` is #239's plan (the list and the first screen kept ahead, the
  rest fetched in batches); `select` is nothing kept (the first screen after about 0.5 s); `slow`
  retries every other batch with GitHub's waits and fails one file for good, with Retry. A file
  not yet here is a blank block as tall as its changed lines; when it arrives, the row at the top
  of the pane stays put.
- **Find in P and A:** `Ctrl+F` opens beghu's own find over every row that has arrived, and
  the list shows only the files that match, each with its count, until find closes (so `J`/`K`
  go through the matching files). `Enter`/`Shift+Enter` next and previous match, starting from
  the file you're on; `Alt+↓`/`Alt+↑` (or `Ctrl+Enter`/`Ctrl+Shift+Enter`) the next and previous
  file with a match; `Alt+C` match case, `Alt+W` whole words, `Alt+R` a regular expression;
  `Escape` closes. The current match is outlined, and the bar says "2 of 3 in this file · 62 in
  23 files". A second `Ctrl+F` in it is the browser's. C leaves `Ctrl+F` to the browser.
- **Selection in P and A:** the row a selection starts in stays drawn while you drag past the
  window, and copying builds the lines from the data, not from what's drawn.
- **Highlighting caps:** a file over 256 KB (`?hlcap=` in KB) or with a line over 2,000
  characters stays plain, and its header says why.
- Keys: `J`/`K` file, `N`/`Shift+N` change, `W` viewed, `Z` wrap, `\` side by side, `F` grouping, `/`
  filter, `C` fold the group.

The Prototype bar at the top switches the drawing and how the diffs arrive. The numbers at the bottom left show the time to the first rows, the elements on the page, long tasks since
"reset", the JS heap (Chromium), and how many files have arrived and been coloured.
