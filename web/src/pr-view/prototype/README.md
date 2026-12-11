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
