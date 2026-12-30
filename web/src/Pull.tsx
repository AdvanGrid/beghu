// What only a PR's panel shows (its own chunk, loaded when a PR opens, or when the pointer reaches a
// PR's row): the status badge (Open, Draft, Merged, Closed), `head → base` with the review chip,
// "Open on GitHub" as the primary action, and the link out to reviews and diff comments over the
// thread, the line of what it changes ("12 files +340 −58 · 5 commits", which beghu reads ahead of
// time, and what it says while GitHub hasn't answered), and the Analyse button for the PR view's analysis runs (Analyse.tsx). A PR is read-only
// in beghu: its panel offers no writes to GitHub.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import type { At } from "./at";
import { PR_LABEL, PrIcon, ReviewChip } from "./bits";
import type { PrStatus } from "./bindings/PrStatus";
import type { PullDetail } from "./bindings/PullDetail";
import type { PullSection } from "./bindings/PullSection";
import { fetchOf, selectPull } from "./selecting";
import { colors, fonts } from "./tokens.stylex";

export { AnalyseButton } from "./Analyse";

const BADGE_TEXT: Record<PrStatus, string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };

/** The PR's status, in the same fixed-width badge an issue's state takes. */
export function PullBadge(props: { status: PrStatus }) {
  return (
    <span {...stylex.attrs(s.badge, badgeBg[props.status])} data-perf="badge" title={PR_LABEL[props.status]}>
      <PrIcon status={props.status} plain />
      {BADGE_TEXT[props.status]}
    </span>
  );
}

/** "Open on GitHub", the PR's primary action. */
export function OpenOnGitHub(props: { href: string }) {
  return (
    <a href={props.href} target="_blank" rel="noreferrer external" data-perf="open-on-github" {...stylex.attrs(s.primary)}>
      Open on GitHub ↗
    </a>
  );
}

/** Under the title: the branch it merges from and into, and its review decision. */
export function PullBranches(props: { pr: PullDetail }) {
  return (
    <div {...stylex.attrs(s.branches)} data-perf="branches">
      <span {...stylex.attrs(s.branch)} title={props.pr.head ?? undefined}>
        {props.pr.head ?? "?"}
      </span>
      <span aria-label="into" {...stylex.attrs(s.into)}>
        →
      </span>
      <span {...stylex.attrs(s.branch)} title={props.pr.base ?? undefined}>
        {props.pr.base ?? "?"}
      </span>
      <Show when={props.pr.review}>{(r) => <ReviewChip review={r()} />}</Show>
    </div>
  );
}

const many = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;

/** Longer than beghu's own waits between attempts (1, 2, 4 and 8 s): GitHub said how long. */
const GITHUB_SAID_S = 8;

/**
 * Under the branches: what the PR changes, on a row that keeps its height whatever it says. While
 * beghu has nothing yet it says it's reading; behind a push, that it's updating, beside what was
 * there before the push; and while GitHub fails those reads, when the next attempt comes.
 */
export function PullFacts(props: { pull: PullSection | null; at: At }) {
  const failing = () => fetchOf(props.at);
  /** The seconds left of a wait GitHub asked for. */
  const [left, setLeft] = createSignal(0);
  createEffect(
    () => {
      const f = failing();
      return f && f.wait > GITHUB_SAID_S ? f.at : undefined;
    },
    (at) => {
      if (at === undefined) return;
      const tick = () => setLeft(Math.max(0, Math.ceil((at - performance.now()) / 1000)));
      tick();
      const every = setInterval(tick, 1000);
      return () => clearInterval(every);
    },
  );
  const waiting = createMemo(() => {
    const f = failing();
    if (f?.at === undefined) return props.pull ? "Updating from GitHub…" : "Reading from GitHub…";
    if (f.wait > GITHUB_SAID_S && left() > 0) return `GitHub asked beghu to slow down, retrying in ${left()} s`;
    return `GitHub is slow to answer, retrying (${f.attempt} of ${f.of})`;
  });
  const gaveUp = () => {
    const f = failing();
    return f !== undefined && f.at === undefined;
  };
  return (
    <div {...stylex.attrs(s.facts)} data-perf="pull-facts">
      <Show when={props.pull}>
        {(p) => (
          <span {...stylex.attrs(s.totals)} data-perf="pull-totals">
            {many(p().files, "file")} <span {...stylex.attrs(s.added)}>+{p().additions.toLocaleString("en")}</span>{" "}
            <span {...stylex.attrs(s.deleted)}>−{p().deletions.toLocaleString("en")}</span> · {many(p().commits, "commit")}
          </span>
        )}
      </Show>
      <span role="status" {...stylex.attrs(s.waiting)} data-perf="pull-waiting">
        <Show when={!props.pull || props.pull.updating}>
          <Show when={gaveUp()} fallback={waiting()}>
            Couldn't read it from GitHub
          </Show>
        </Show>
      </span>
      <Show when={(!props.pull || props.pull.updating) && gaveUp()}>
        <button type="button" {...stylex.attrs(s.retry)} data-perf="pull-retry" onClick={() => selectPull(props.at, true)}>
          Retry
        </button>
      </Show>
    </div>
  );
}

/** Over the thread: beghu holds only the conversation; reviews and diff comments are on GitHub. */
export function ReviewsElsewhere(props: { href: string }) {
  return (
    <a href={props.href} target="_blank" rel="noreferrer external" data-perf="reviews-elsewhere" {...stylex.attrs(s.elsewhere)}>
      Reviews and diff comments are on GitHub →
    </a>
  );
}

const s = stylex.create({
  badge: {
    borderRadius: 999,
    gap: 5,
    paddingInline: 10,
    alignItems: "center",
    boxSizing: "border-box",
    color: colors.accentFg,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: 12,
    fontWeight: 600,
    height: 24,
    width: 112,
  },
  primary: {
    borderRadius: 6,
    paddingInline: 10,
    textDecoration: "none",
    alignItems: "center",
    backgroundColor: {
      default: colors.accentBg,
      ":hover": colors.fg,
    },
    color: {
      default: colors.accentFg,
      ":hover": colors.bg,
    },
    display: "inline-flex",
    flexShrink: 0,
    fontSize: 12,
    fontWeight: 600,
    height: 24,
  },
  branches: {
    gap: 6,
    paddingInline: 16,
    alignItems: "center",
    display: "flex",
    fontSize: 12,
    minWidth: 0,
    paddingBottom: 10,
  },
  branch: {
    borderRadius: 4,
    overflow: "hidden",
    paddingInline: 6,
    backgroundColor: colors.bgRaised,
    color: colors.fg,
    fontFamily: fonts.mono,
    fontSize: 11.5,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  into: {
    color: colors.muted,
    flexShrink: 0,
  },
  facts: {
    gap: 8,
    paddingInline: 16,
    alignItems: "center",
    boxSizing: "border-box",
    color: colors.muted,
    display: "flex",
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
    lineHeight: "18px",
    whiteSpace: "nowrap",
    height: 28,
    paddingBottom: 10,
  },
  totals: {
    color: colors.fg,
    flexShrink: 0,
  },
  added: {
    color: colors.open,
  },
  deleted: {
    color: colors.danger,
  },
  waiting: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  retry: {
    padding: 0,
    borderWidth: 0,
    textDecoration: {
      default: "none",
      ":hover": "underline",
    },
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: 12,
    lineHeight: "inherit",
  },
  elsewhere: {
    textDecoration: {
      default: "none",
      ":hover": "underline",
    },
    color: colors.accent,
    fontSize: 12,
    fontWeight: 400,
    paddingInlineStart: 8,
  },
});

const badgeBg = stylex.create({
  open: { backgroundColor: colors.openBg },
  draft: { backgroundColor: colors.notPlannedBg },
  merged: { backgroundColor: colors.doneBg },
  closed: { backgroundColor: colors.dangerBg },
});
