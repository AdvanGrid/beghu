# PROTOTYPE: PR controls in the PR view

Throwaway. Question: how do checks, commits, merging (conflicts and rule bypass included), the
code and a "basic facts first" default fit into the PR view and the list's PR panel?

Round 1 was three variants (`round-1.tgz`: A overview tab, B rail, C brief and drawers). The owner
picked B's tabbed side panel and C's code, and dropped the overview from the PR view. Round 3
closes the panel's folders at first, puts checks on commits, and calls the code "Files":

- The side panel (`PanelBrief.tsx`): the merge line, then Brief, Files, Checks, Commits, Discussion.
- The PR view (`TheView.tsx`): Files, Canvas, Path, Order, and a status bar with drawers and the
  merge sheet. Files' list is by purpose or by folder.

`?pr=<state>` is the PR's state (ready, running, failing, conflict, locked, merged), in the bar at
the top; `?variant=off` shows the app as it is today.

Checks, reviews, rules and merging are made up in `data.ts` (nothing is sent anywhere). Commits and
diffs are real: AdvanGrid/beghu#191 shows its own, every other PR shows #220's (`make-data.py`).

To see it: `./dev-ctl start --scale 1k`, `./dev-ctl login tomsj`, then
`/AdvanGrid/beghu/pull/191?variant=on&pr=failing` (for the purposes and the canvas, upload its
analyses first: `./dev-ctl analyse AdvanGrid/beghu#191 --version 1`, then `--version 2`), or
`/acme/infra/pull/17?variant=on` for a PR with no analysis. Screenshots are in `shots/`.

## The phone (#232)

`PhonePr.tsx`, below 720 px on a PR's panel, in three variants switched by the black strip at the
top (`?pv=a|b|c`; the strip's select is the PR's state, as on the desktop):

- **A · Under the list.** The panel stays under the list, as a phone has it today: merge line,
  tabs as a strip. Merge… is a full-screen sheet; a bypass asks again in a dialog. A file opens
  Files over everything: every diff in one scroll, long lines scrolling sideways, "List" a sheet
  of the files, "Map" the phone's PR view.
- **B · Pages.** The PR is a page over the list, its tabs at the foot. The merge line opens a
  merge page; a bypass is a button held down for 1.5 s. A file is a page of its own, wrapped,
  with Prev, "Viewed, next" and Next at the foot. "Map" is the phone's PR view.
- **C · Files in the PR view.** The PR is a page, the merge line a bar at the foot that opens a
  sheet; a bypass is a slider. Files is the PR view's, a switch beside its Map: every diff in one
  scroll (Wrap on or off), the file list in a drawer like the map's, its peek the current file
  with ‹ and ›.

Round 2 (the owner picked C): an issue is the same page as a PR, opened from the list and left by
"‹ Issues" or Back, its content the panel's own. On a PR the description shows 4 lines, a swipe
sideways moves between the tabs, and the Discussion tab is the panel's own properties, body and
comments. Files shows one file at a time, its scroll ending with the file; Viewed is a checkbox
in the drawer's peek, beside the file's name; ‹ and › and the drawer's list move in place, so Back
leaves Files. A swipe drags: the next tab comes in beside the finger, and letting go short of a
third of the width (and not flicked) brings the current tab back. `?phone=1` forces the phone layout on a wider screen (an unfolded Fold).

Every screen past the panel (merging, the bypass dialog, Files, A's list) is a history entry, so
the phone's Back walks out of it. To see it: the steps above, then a phone-sized window (or the
browser's device mode) at `/AdvanGrid/beghu/pull/191?variant=on&pr=failing&pv=a`.
