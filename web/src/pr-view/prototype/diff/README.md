# PROTOTYPE: the rest of the diff view (#253)

Throwaway. Question: what does Files do with a file's code beyond its changed rows? Three
candidates each for unchanged lines, changed words, whitespace, images and moved code, on the PR
view's Files tab and on the phone. Its files are a made-up PR of 17 changes, most of them real ones
from this repo's history.

## The answer

Picked by the owner on 2026-12-29: unchanged lines **B**, changed words **C**, whitespace **B**, images **B**, moved code **C** (`?dv=bcbbc`). The rules and what the build needs are in the answer on
[#253](https://github.com/AdvanGrid/beghu/issues/253).

## Run it

1. `cargo build --release` in `prototype/diff-algorithms` on `t3/pr-diff-algorithms-prototype`
   (#248's algorithm), then here
   `node web/src/pr-view/prototype/diff/make-cases.mjs <that>/target/release/diff-algorithms`. It
   writes `web/public/proto-files/cases/` (gitignored). Run it before Vite starts.
2. `./dev-ctl start --scale 1k`, and open the URL `./dev-ctl login tomsj` prints.
3. Desktop: `/AdvanGrid/beghu/pull/191/view?variant=on&place=files&files=d`.
   Phone (below 720 px, or `&phone=1`): `/AdvanGrid/beghu/pull/191?variant=on&pv=c&files=d`.

The black bar at the foot follows the file: it shows that file's question and its candidates, `←`
and `→` change them, and each question keeps its pick (`?dv=`, a letter each for unchanged lines,
words, whitespace, images, moved code).

## The candidates

| | A | B | C |
|---|---|---|---|
| Unchanged lines | 20 at a time | the whole gap, and a row to hide it again | as far as the function around the change, by name |
| Changed words | line by line, when as many were added as removed | the lines most alike | the whole change at once (D: none) |
| Whitespace | one uncoloured row, the new space tinted | a "Hide whitespace" switch | as any change |
| Images | side by side | a slider | one picture that flips, changes outlined |
| Moved code | not marked | blue in both places | blue, and one row where it left |

The same for every candidate: `S` shows the whole file, a gap of 3 lines or fewer isn't hidden, what
was opened stays open until the page is reloaded, a moved file shows both paths with the part that
differs in bold, and an SVG has Picture and Code. Side by side always wraps here.

## How it works

`rows.ts` is the logic, with no DOM: every candidate is worked out from #248's stored hunk list and
the two whole files, so none of them changes what's stored.

- **Lines most alike:** at least half their words in common, paired in order. A line with under 40%
  left in common gets no marks, nor does a line that's new whole. A lone bracket in common between
  two changed words counts as changed.
- **Whitespace:** inside a change, lines equal without their whitespace pair up in order.
- **Moved:** at least 3 lines and 60 characters, the same but for whitespace, up to 3 other lines
  between them. Within one file only.
- **The function around a change** is guessed from indentation. The build would ask the syntax tree.
- **What changed in an image** is compared in the browser, on both images drawn 720 px wide.
