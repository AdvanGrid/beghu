// The PR view's shared pieces: the panel's styles, the change marks, the fold that mounts its
// content only once opened (depth is pulled, one level at a time: nothing under a fold renders,
// or reads the claims, until the reader opens it), and the reveal, a row of an expandable table
// that opens what's under it in place, in a well, for the levels inside a fold: the panel pulls
// depth one level at a time without nesting a fold in a fold.
import * as stylex from "@stylexjs/stylex";
import { createSignal, Show, type Element } from "solid-js";
import type { Change } from "../bindings/analysis";
import { colors, fonts } from "../tokens.stylex";
import { useNav } from "./nav";
import type { Sel } from "./state";

/** `owner/name` for a GitHub URL, each part encoded. */
export function repoPath(repo: string): string {
  return repo.split("/").map(encodeURIComponent).join("/");
}

/** A path in a repo for a GitHub URL, each segment encoded (`#`, `?`, `%` and spaces in a name). */
export function pathSegments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** A file at a commit on GitHub. */
export const githubBlob = (repo: string, sha: string, path: string) => `https://github.com/${repoPath(repo)}/blob/${encodeURIComponent(sha)}/${pathSegments(path)}`;
/** A folder at a commit on GitHub. */
export const githubTree = (repo: string, sha: string, path: string) => `https://github.com/${repoPath(repo)}/tree/${encodeURIComponent(sha)}/${pathSegments(path)}`;

/** A change's sign, for the eye beside its words. */
export const SIGN: Record<Change, string> = { added: "+", removed: "−", modified: "~", unchanged: "·" };
/** A change in words. */
export const CHANGE: Record<Change, string> = { added: "added", removed: "removed", modified: "changed", unchanged: "unchanged" };

export const changeText = stylex.create({
  added: { color: colors.open },
  removed: { color: colors.danger },
  modified: { color: colors.warn },
  unchanged: { color: colors.muted },
});

/** A change's sign, coloured, with its word for screen readers and the tooltip. */
export function Mark(props: { change: Change }) {
  return (
    <span {...stylex.attrs(ui.mark, changeText[props.change])} title={CHANGE[props.change]} aria-label={CHANGE[props.change]}>
      {SIGN[props.change]}
    </span>
  );
}

/**
 * An agent's text (a claim, an answer, a walk), its code spans (`nightlyPolicy`) shown as inline
 * code without their backticks, by CommonMark's rule (`tickSpans`).
 */
export function Ticks(props: { text: string }) {
  return <>{tickSpans(props.text).map((t) => (typeof t === "string" ? t : <code {...stylex.attrs(ui.code)}>{t.code}</code>))}</>;
}

/** An agent's text with its code spans' backticks taken off, for an attribute (a tooltip, a label). */
export function unticked(text: string): string {
  return tickSpans(text)
    .map((t) => (typeof t === "string" ? t : t.code))
    .join("");
}

/**
 * An agent's text cut into plain text and code spans, by CommonMark's code span rule: a run of N
 * backticks opens one, and the next run of exactly N closes it (so ``a`b`` is the code a`b, and a
 * fence's ``` pairs with the next ```); a run with no closing partner stays as written, and the
 * scan goes on after it. A line ending inside becomes a space, and one space comes off each end
 * when both ends have one and the code isn't all spaces. Backslash escapes aren't honoured: an
 * agent's text isn't Markdown, so a backslash before a backtick is a backslash.
 */
function tickSpans(text: string): (string | { code: string })[] {
  if (!text.includes("`")) return [text];
  const out: (string | { code: string })[] = [];
  const run = (at: number) => {
    let end = at;
    while (text[end] === "`") end++;
    return end;
  };
  // `plain`: where the text not yet out began.
  let plain = 0;
  let i = text.indexOf("`");
  while (i !== -1) {
    const open = run(i);
    const n = open - i;
    let close = -1;
    for (let k = text.indexOf("`", open); k !== -1; ) {
      const end = run(k);
      if (end - k === n) {
        close = k;
        break;
      }
      k = text.indexOf("`", end);
    }
    if (close === -1) {
      i = text.indexOf("`", open);
      continue;
    }
    if (i > plain) out.push(text.slice(plain, i));
    let code = text.slice(open, close).replace(/\r\n|\r|\n/g, " ");
    if (code.length > 1 && code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) code = code.slice(1, -1);
    out.push({ code });
    plain = close + n;
    i = text.indexOf("`", plain);
  }
  if (plain < text.length) out.push(text.slice(plain));
  return out;
}

/** A change in words, coloured. */
export function ChangeWord(props: { change: Change }) {
  return <span {...stylex.attrs(changeText[props.change])}>{CHANGE[props.change]}</span>;
}

/**
 * A fold: its summary always, its content only from the first time it's opened (and kept after,
 * so a fold closed and opened again keeps what it loaded).
 */
export function Fold(props: { summary: Element; children: Element; open?: boolean; perf?: string }) {
  const [opened, setOpened] = createSignal(props.open ?? false);
  return (
    <details
      {...stylex.attrs(ui.fold)}
      open={props.open}
      data-perf={props.perf}
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary {...stylex.attrs(ui.summary)}>{props.summary}</summary>
      <Show when={opened()}>
        <div {...stylex.attrs(ui.foldBody)}>{props.children}</div>
      </Show>
    </details>
  );
}

/** A pick: selects what it names (undefined: the PR), in the accent colour with `accent`. */
export function Pick(props: { to: Sel | undefined; children: Element; accent?: boolean; perf?: string }) {
  const nav = useNav();
  return (
    <button type="button" {...stylex.attrs(ui.pick, props.accent && ui.pickAccent)} data-perf={props.perf} onClick={() => nav.select(props.to)}>
      {props.children}
    </button>
  );
}

/**
 * Whether what a control opens is open, muted, as the conflict rows say it: › closed, ⌄ open;
 * after a no-break space, so it never wraps onto a line of its own.
 */
export function Cue(props: { open: boolean }) {
  return (
    <span {...stylex.attrs(ui.muted)} aria-hidden="true">
      {props.open ? "\u00a0⌄" : "\u00a0›"}
    </span>
  );
}

/**
 * A row of an expandable table: its line a button (`aria-expanded`) led by a chevron, what it
 * opens mounted only while open, in a well under the line's text, so what's open keeps its
 * place in the hierarchy. `aside` sits beside the line, outside the button (a control of its
 * own, such as "used by"). A row inside a well that opens in turn opens a well of its own, a
 * step further in. A list of them is a `ui.table` with each item a `ui.tableRow`.
 */
export function Reveal(props: { line: Element; children: Element; perf?: string; aside?: Element }) {
  const [open, setOpen] = createSignal(false);
  return (
    <div {...stylex.attrs(rv.row, open() && rv.open)}>
      <div {...stylex.attrs(rv.head)}>
        <button type="button" {...stylex.attrs(ui.pick, rv.line)} aria-expanded={open() ? "true" : "false"} data-perf={props.perf} onClick={() => setOpen(!open())}>
          <span {...stylex.attrs(rv.chevron)} aria-hidden="true">
            {open() ? "▾" : "▸"}
          </span>
          <span {...stylex.attrs(rv.text)}>{props.line}</span>
        </button>
        {props.aside}
      </div>
      <Show when={open()}>
        <div {...stylex.attrs(rv.body)}>{props.children}</div>
      </Show>
    </div>
  );
}

// The reveal's own: local, so its uses compile to class names.
const rv = stylex.create({
  row: { borderRadius: 4 },
  // Open: the row tinted, its well on the page's own fill, so a row open inside it tints again.
  open: { backgroundColor: colors.bgRaised },
  head: { gap: 6, paddingBlock: 5, paddingInline: 4, alignItems: "baseline", display: "flex", flexWrap: "wrap", },
  // A pick that grows to the row's room, its aside after it; the chevron in a column of its own.
  line: { gap: 6, alignItems: "baseline", display: "flex", flexBasis: 0, flexGrow: 1, lineHeight: 1.4, textAlign: "start" },
  chevron: { color: colors.muted, flexShrink: 0, fontSize: 10, textAlign: "center", width: 10 },
  text: { minWidth: 0 },
  // Under the line's text (the head's padding, the chevron and its gap), boxed.
  body: {
    padding: 8,
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 6,
    backgroundColor: colors.bg,
    display: "flex",
    flexDirection: "column",
    marginInlineEnd: 4,
    marginInlineStart: 20,
    marginBottom: 6,
  },
});

export const ui = stylex.create({
  h2: { margin: 0, fontSize: 16, fontWeight: 650, lineHeight: 1.3, overflowWrap: "anywhere" },
  h3: {
    color: colors.muted,
    fontSize: 11,
    fontWeight: 650,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    marginBottom: 6,
    marginTop: 18,
  },
  p: { margin: 0, lineHeight: 1.45, overflowWrap: "anywhere" },
  muted: { color: colors.muted },
  small: { fontSize: 12 },
  mono: { fontFamily: fonts.mono, fontSize: 11.5 },
  // Inline code in an agent's text (`Ticks`): its own fill and text colour, so it shows on every
  // surface it lands on (bg, bgRaised, a hovered or selected row, a hover card) and a muted or
  // accent line around it never puts its colour on the fill.
  code: {
    borderRadius: 4,
    paddingInline: 4,
    backgroundColor: colors.inlineCode,
    color: colors.inlineCodeFg,
    fontFamily: fonts.mono,
    fontSize: "0.88em",
    overflowWrap: "anywhere",
  },
  stack: { gap: 6, display: "flex", flexDirection: "column" },
  row: { gap: 6, alignItems: "baseline", display: "flex", flexWrap: "wrap" },
  list: { margin: 0, padding: 0, gap: 4, listStyle: "none", display: "flex", flexDirection: "column" },
  // An expandable table: a list of reveals, each item a `tableRow`, ruled between rows.
  table: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column" },
  tableRow: { borderBottomColor: colors.line, borderBottomStyle: { default: "solid", ":last-child": "none" }, borderBottomWidth: 1 },
  // Top-aligned, so a mark sits by the first line of text that wraps.
  item: { gap: 6, alignItems: "flex-start", display: "flex", lineHeight: 1.4 },
  mark: { flexShrink: 0, fontWeight: 700, textAlign: "center", width: 12 },
  faded: { opacity: 0.55 },
  // A pick: text that selects what it names.
  pick: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: { default: "none", ":hover": "underline" },
    backgroundColor: "transparent",
    color: colors.fg,
    cursor: "pointer",
    overflowWrap: "anywhere",
    textAlign: "start",
  },
  pickAccent: { color: colors.accent },
  link: {
    textDecoration: { default: "none", ":hover": "underline" },
    color: colors.accent,
    overflowWrap: "anywhere",
  },
  button: {
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 8,
    backgroundColor: { default: colors.bg, ":disabled": colors.bg, ":hover": colors.hover, },
    color: { default: colors.fg, ":disabled": colors.muted },
    cursor: { default: "pointer", ":disabled": "default" },
    fontFamily: fonts.ui,
    fontSize: 12,
    fontWeight: 600,
    height: 24,
  },
  fold: { marginTop: 4 },
  summary: { cursor: "pointer", lineHeight: 1.4, overflowWrap: "anywhere" },
  foldBody: {
    gap: 6,
    paddingBlock: 6,
    borderInlineStartColor: colors.line,
    borderInlineStartStyle: "solid",
    borderInlineStartWidth: 2,
    display: "flex",
    flexDirection: "column",
    marginInlineStart: 4,
    paddingInlineStart: 10,
  },
  chip: {
    borderColor: colors.line,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 6,
    color: colors.muted,
    fontSize: 11,
    whiteSpace: "nowrap",
  },
  warnChip: {
    borderColor: colors.warn,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 7,
    color: colors.warn,
    fontSize: 11,
    fontWeight: 600,
    whiteSpace: "nowrap",
  },
  note: {
    margin: 0,
    padding: 8,
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    backgroundColor: colors.bgRaised,
    fontSize: 12,
    lineHeight: 1.45,
  },
});
