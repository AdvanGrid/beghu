// What the tabs of a PR's panel share: changed lines, a key's cap, a folder's bar, and a tab's
// failure in its place.
import * as stylex from "@stylexjs/stylex";
import { Show } from "solid-js";
import { Gone, NoAccess, ServerError, SessionEnded, signIn, Unavailable, Unreachable } from "../api";
import type { PullBusyFolder } from "../bindings/PullBusyFolder";
import type { PullCommit } from "../bindings/PullCommit";
import type { PullSection } from "../bindings/PullSection";
import type { ShownDetail } from "../overlay";
import { keymap, type Action } from "../keys";
import { showBinding } from "../keyNames";
import { resetOnChange } from "../Root";
import { colors, fonts, media } from "../tokens.stylex";

export const many = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;

/** What the tabs show of the PR's detail. */
export type Pull = Pick<ShownDetail, "id" | "owner" | "repo" | "number" | "pull">;

/** The PR on GitHub. */
export const onGitHub = (d: Pick<Pull, "owner" | "repo" | "number">, rest = "") => `https://github.com/${d.owner}/${d.repo}/pull/${d.number}${rest}`;

/** "+340 −58". */
export function Lines(props: { of: Pick<PullSection, "additions" | "deletions"> }) {
  return (
    <span {...stylex.attrs(s.lines)}>
      <Show when={props.of.additions > 0 || props.of.deletions === 0}>
        <span {...stylex.attrs(s.added)}>+{props.of.additions.toLocaleString("en")}</span>
      </Show>{" "}
      <Show when={props.of.deletions > 0}>
        <span {...stylex.attrs(s.deleted)}>−{props.of.deletions.toLocaleString("en")}</span>
      </Show>
    </span>
  );
}

/** How many lines a commit changes, once beghu knows. */
export function CommitLines(props: { of: Pick<PullCommit, "additions" | "deletions"> }) {
  const lines = () => {
    const { additions, deletions } = props.of;
    return additions === undefined || deletions === undefined ? undefined : { additions, deletions };
  };
  return <Show when={lines()}>{(of) => <Lines of={of()} />}</Show>;
}

/** The key that runs `action` now, as a cap; nothing while it has none. */
export function Cap(props: { action: Action }) {
  const shown = () => {
    const k = keymap()[props.action][0];
    if (k === undefined) return undefined;
    const word = showBinding(k).replace("Shift+", "⇧");
    return word.length === 1 ? word.toUpperCase() : word;
  };
  return (
    <Show when={shown()}>
      {(k) => (
        <kbd aria-hidden="true" {...stylex.attrs(s.cap)}>
          {k()}
        </kbd>
      )}
    </Show>
  );
}

/** A folder's name for people: the root has none of its own. */
export const folderName = (path: string) => (path === "" ? "(root)" : path);

/**
 * A folder's name, bar, number of files and lines, in a row. The bar's length is by its
 * hand-written lines against the busiest folder's (`top`), on a square root, so a small one still
 * shows; its colours are how much of it adds and removes.
 */
export function FolderParts(props: { f: PullBusyFolder; top: number }) {
  return (
    <>
      <span {...stylex.attrs(s.folder)} title={folderName(props.f.path)}>
        {folderName(props.f.path)}
      </span>
      <span {...stylex.attrs(s.bar)} aria-hidden="true">
        <span
          {...stylex.attrs(s.fill)}
          style={{ "--w": `${Math.max(2, Math.sqrt(props.f.written / Math.max(1, props.top)) * 100)}%`, "--add": String(props.f.additions), "--del": String(props.f.deletions) }}
        >
          <span {...stylex.attrs(s.fillAdded)} />
          <span {...stylex.attrs(s.fillDeleted)} />
        </span>
      </span>
      <span {...stylex.attrs(s.count)}>
        {many(props.f.files, "file")}
        {props.f.written > 0 ? "" : ", generated"}
      </span>
      <span {...stylex.attrs(s.total)}>
        <Lines of={props.f} />
      </span>
    </>
  );
}

/** Why a tab's list didn't load. */
function whyFailed(e: unknown): string {
  if (e instanceof Unreachable) return "beghu can't be reached";
  if (e instanceof Unavailable) return "beghu is busy";
  if (e instanceof NoAccess) return "you can't see this any more";
  if (e instanceof Gone) return "it isn't there any more";
  if (e instanceof SessionEnded) return "you're signed out";
  if (e instanceof ServerError) return "beghu failed";
  return "something went wrong";
}

/** A tab whose list didn't load says so in its place, with Retry; new data (`on`) tries again too. */
export function TabFailure(props: { what: string; error: unknown; reset: () => void; on: () => unknown }) {
  resetOnChange(props.on, props.reset);
  return (
    <p {...stylex.attrs(s.note)} role="alert" data-perf="tab-failed">
      Couldn't load the {props.what}: {whyFailed(props.error)} ·{" "}
      <button type="button" {...stylex.attrs(s.link)} data-perf="tab-retry" onClick={() => (props.error instanceof SessionEnded ? signIn() : props.reset())}>
        Retry
      </button>
    </p>
  );
}

/** Over a list a push left behind: its newer one didn't load. */
export function Behind(props: { what: string; retry: () => void }) {
  return (
    <p {...stylex.attrs(s.note)} role="status" data-perf="list-behind">
      Couldn't load the new {props.what}; these are from before the last push ·{" "}
      <button type="button" {...stylex.attrs(s.link)} onClick={() => props.retry()}>
        Retry
      </button>
    </p>
  );
}

/** What an empty list says. */
export function Nothing(props: { children: string }) {
  return (
    <p {...stylex.attrs(s.note)} data-perf="nothing">
      {props.children}
    </p>
  );
}

/** The end of a list GitHub cut: how much of it there is, and a link to the rest. */
export function ListedOnly(props: { children: string; href: string }) {
  return (
    <p {...stylex.attrs(s.note)} data-perf="listed-only">
      {props.children} ·{" "}
      <a href={props.href} target="_blank" rel="noreferrer external" {...stylex.attrs(s.link)}>
        See them on GitHub ↗
      </a>
    </p>
  );
}

const s = stylex.create({
  lines: {
    flexShrink: 0,
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  added: {
    color: colors.open,
  },
  deleted: {
    color: colors.danger,
  },
  cap: {
    borderColor: colors.line,
    borderRadius: 4,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 4,
    color: colors.muted,
    display: { default: "none", [media.keys]: "inline-block" },
    fontFamily: fonts.mono,
    fontSize: 10.5,
    fontWeight: 500,
    lineHeight: "15px",
    textAlign: "center",
    whiteSpace: "nowrap",
    minWidth: 8,
  },
  folder: {
    overflow: "hidden",
    flexBasis: "34%",
    flexGrow: 0,
    // On a phone there isn't always room for the counts beside it.
    flexShrink: { default: 0, [media.pages]: 1 },
    fontFamily: fonts.mono,
    fontSize: 12,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  bar: {
    display: "flex",
    flexBasis: 0,
    flexGrow: 1,
    height: 6,
    minWidth: { default: 20, [media.pages]: 0 },
  },
  fill: {
    borderRadius: 3,
    overflow: "hidden",
    display: "flex",
    width: "var(--w)",
  },
  fillAdded: {
    backgroundColor: colors.open,
    flexBasis: 0,
    flexGrow: "var(--add)",
  },
  fillDeleted: {
    backgroundColor: colors.danger,
    flexBasis: 0,
    flexGrow: "var(--del)",
  },
  count: {
    color: colors.muted,
    flexShrink: 0,
    fontSize: 12,
    textAlign: "end",
    whiteSpace: "nowrap",
    minWidth: 52,
  },
  total: {
    flexShrink: 0,
    textAlign: "end",
    width: 98,
  },
  note: {
    margin: 0,
    color: colors.muted,
    fontSize: 12,
    lineHeight: "20px",
  },
  link: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: {
      default: "none",
      ":hover": "underline",
    },
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
  },
});

/** A row of a list in the panel: a folder, a file, a commit. */
export const row = stylex.create({
  base: {
    font: "inherit",
    borderRadius: 6,
    borderWidth: 0,
    gap: 10,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${colors.accent}`,
    },
    paddingBlock: 0,
    paddingInline: 8,
    textDecoration: "none",
    alignItems: "center",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    boxSizing: "border-box",
    color: colors.fg,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    outlineOffset: -2,
    textAlign: "start",
    minWidth: 0,
  },
  // In a long list (Rows.tsx): as tall as it says, and where it says.
  placed: {
    position: "absolute",
    transform: "translateY(var(--y))",
    height: "var(--h)",
    left: 0,
    right: 0,
    top: 0,
  },
  selected: {
    backgroundColor: colors.selected,
  },
});
