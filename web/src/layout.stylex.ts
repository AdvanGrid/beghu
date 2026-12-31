// The list's layout constants: here, so the styles that draw a row's parts and the width
// arithmetic about them (IssueList.tsx, columns.ts) read the same numbers.
import * as stylex from "@stylexjs/stylex";

/** The stacked label and blocker columns: one slot column's width and the gap after it. */
export const slots = stylex.defineConsts({
  labelSlot: 88,
  labelGap: 8,
  blockerSlot: 64,
  blockerGap: 4,
});

/**
 * A row's assignees: an avatar's size (bits.tsx's default) and the gap between them (the cell's
 * style). IssueList.tsx reads both to tell whether a row's avatars fit their cell, which then
 * needn't clip.
 */
export const rowAvatars = stylex.defineConsts({
  size: 18,
  gap: 2,
});

/**
 * The list's column widths (columns.ts), set once on the list's column as custom properties and
 * read by every row cell's static style: resizing a column restyles no row.
 */
export const colW = stylex.defineVars({
  labels: "0px",
  blockers: "0px",
  progress: "0px",
  ref: "0px",
  who: "0px",
  updated: "0px",
});

/**
 * The issue detail's sticky title bar's height (IssuePanel.tsx): Diff mode's header sticks under
 * it (diff/BodyDiff.tsx), and turning Diff on scrolls the body's post to just under it. A PR's tabs
 * (pull/Tabs.tsx, `tabBar` high) stick between the two. On a page (pages.ts, `barsOver`) there's no
 * title bar, the page's own bar over it says the title, and the tabs are a finger's height.
 */
export const detailBars = stylex.defineConsts({
  titleBar: 34,
  tabBar: 36,
  tabBarPage: 44,
});

/** The app's own bars (Root.tsx), their line in them: its header, its foot, and the bar over a page. */
export const appBars = stylex.defineConsts({
  header: 45,
  foot: 25,
  page: 48,
});

/** The PR view's Files (pr-view/files/): its list's width, a diff's row, and what stands before a line's text (its two numbers and its sign). */
export const filesView = stylex.defineConsts({
  list: 300,
  row: 20,
  number: 46,
  sign: 18,
});
