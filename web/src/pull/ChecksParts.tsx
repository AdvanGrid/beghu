// How a PR's checks stand, drawn: the counts and the bar over the Brief's and the Checks tab's, a
// state's mark, and how one commit's went.
import * as stylex from "@stylexjs/stylex";
import { For, Show, type Element } from "solid-js";
import type { CheckCounts } from "../bindings/CheckCounts";
import type { CheckState } from "../bindings/CheckState";
import type { CommitChecks } from "../bindings/CommitChecks";
import type { MissingPermission } from "../bindings/MissingPermission";
import { colors, media } from "../tokens.stylex";
import { Missing } from "./Missing";
import { many, onGitHub, type Pull } from "./parts";

/** The states, in the order a list and a bar have them. */
const STATES: readonly CheckState[] = ["failed", "running", "queued", "waiting", "passed", "skipped"];

export const totalOf = (n: CheckCounts): number => STATES.reduce((sum, s) => sum + n[s], 0);

const MARKS: Record<CheckState, string> = { failed: "✕", running: "", queued: "·", waiting: "·", passed: "✓", skipped: "–" };
const NAMES: Record<CheckState, string> = { failed: "Failed", running: "Running", queued: "Queued", waiting: "Waiting", passed: "Passed", skipped: "Skipped" };

/** A state's mark; its name for a screen reader, unless the words beside it say it (`plain`). */
export function CheckMark(props: { state: CheckState; plain?: boolean }) {
  return (
    <span {...stylex.attrs(s.mark, mark[props.state])} role={props.plain ? undefined : "img"} aria-label={props.plain ? undefined : NAMES[props.state]} aria-hidden={props.plain ? "true" : undefined} data-state={props.state}>
      {MARKS[props.state]}
    </span>
  );
}

/** "12 checks ✕ 1 failed ✓ 11 passed", and `more` at its end. */
export function ChecksHead(props: { counts: CheckCounts; children?: Element }) {
  const there = () => STATES.filter((state) => props.counts[state] > 0);
  return (
    <div {...stylex.attrs(s.head)} data-perf="checks-head">
      <b>{many(totalOf(props.counts), "check")}</b>
      <span {...stylex.attrs(s.counts)}>
        <For each={there()}>
          {(state) => (
            <span {...stylex.attrs(s.count)} data-perf="checks-count" data-state={state}>
              <CheckMark state={state} plain />
              {props.counts[state].toLocaleString("en")} {state}
            </span>
          )}
        </For>
      </span>
      {props.children}
    </div>
  );
}

/** Past this many there's no room for a gap between two, and one a state is drawn. */
const SEGMENTS = 60;

/** One segment per check, in the list's order. */
export function ChecksBar(props: { counts: CheckCounts }) {
  const segments = () => {
    const each = totalOf(props.counts) <= SEGMENTS;
    return STATES.flatMap((state) => {
      const n = props.counts[state];
      if (n === 0) return [];
      return each ? Array.from({ length: n }, () => ({ state, n: 1 })) : [{ state, n }];
    });
  };
  return (
    <div {...stylex.attrs(s.bar)} aria-hidden="true" data-perf="checks-bar">
      <For each={segments()} keyed={false}>
        {(one) => <span {...stylex.attrs(s.segment, segment[one().state])} style={{ "--n": String(one().n) }} data-state={one().state} />}
      </For>
    </div>
  );
}

/** That beghu may not read some or all of the checks, who can change that, and where they are. */
export function ChecksMissing(props: { missing: MissingPermission[]; d: Pull }) {
  const cant = () => {
    return props.missing.length === 1 && props.missing[0]!.permission === "Commit statuses" ? "read this repo's commit statuses" : "read this repo's checks";
  };
  return (
    <div {...stylex.attrs(s.missing)} data-perf="checks-missing">
      <Missing cant={cant()} why={props.missing[0]!} />
      <a href={onGitHub(props.d, "/checks")} target="_blank" rel="noreferrer external" {...stylex.attrs(s.link)}>
        Checks on GitHub ↗
      </a>
    </div>
  );
}

/** How the checks of one commit went: "1 failed 10/11 run". Skipped ones aren't counted. */
export function CommitChecksParts(props: { of: CommitChecks | undefined }) {
  const state = (n: CommitChecks): CheckState => (n.failed > 0 ? "failed" : n.run < n.total ? "running" : "passed");
  return (
    <Show when={props.of}>
      {(n) => (
        <span {...stylex.attrs(s.commit)} data-perf="commit-checks" data-state={n().total === 0 ? "none" : state(n())} title={n().total === 0 ? "No checks ran on it" : `${n().run} of ${many(n().total, "check")} finished${n().failed > 0 ? `, ${n().failed} failed` : ""}`}>
          <Show when={n().total > 0} fallback="no checks">
            <Show when={n().failed > 0}>
              <span {...stylex.attrs(s.failed)}>{n().failed} failed</span>
            </Show>
            <span {...stylex.attrs(s.run)}>
              {n().run}/{n().total} run
            </span>
            <CheckMark state={state(n())} plain />
          </Show>
        </span>
      )}
    </Show>
  );
}

const turn = stylex.keyframes({ to: { rotate: "360deg" } });

const s = stylex.create({
  mark: {
    borderRadius: "50%",
    alignItems: "center",
    boxSizing: "border-box",
    display: "inline-flex",
    flexShrink: 0,
    fontSize: 9,
    fontWeight: 700,
    justifyContent: "center",
    lineHeight: 1,
    height: 14,
    width: 14,
  },
  head: {
    alignItems: "center",
    columnGap: 10,
    display: "flex",
    flexWrap: "wrap",
    fontSize: 13,
    rowGap: 2,
  },
  counts: {
    color: colors.muted,
    columnGap: 10,
    display: "flex",
    flexGrow: 1,
    flexWrap: "wrap",
    fontSize: 12,
  },
  count: {
    gap: 5,
    alignItems: "center",
    display: "inline-flex",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  bar: {
    gap: 2,
    display: "flex",
    height: 5,
  },
  segment: {
    borderRadius: 2,
    flexBasis: 0,
    flexGrow: "var(--n)",
    minWidth: 1,
  },
  missing: {
    alignItems: "center",
    columnGap: 10,
    display: "flex",
    flexWrap: "wrap",
    fontSize: 12,
  },
  link: {
    textDecoration: {
      default: "none",
      ":hover": "underline",
    },
    color: colors.accent,
  },
  commit: {
    gap: 5,
    alignItems: "center",
    color: colors.muted,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  failed: {
    color: colors.danger,
  },
  // Beside a commit's title and lines a phone has room for its mark and its failures.
  run: {
    display: {
      default: "inline",
      [media.pages]: "none",
    },
  },
});

const mark = stylex.create({
  failed: {
    backgroundColor: colors.dangerBg,
    color: colors.accentFg,
  },
  // A ring that turns.
  running: {
    borderColor: colors.line,
    borderStyle: "solid",
    borderWidth: 2,
    animationDuration: "1.2s",
    animationIterationCount: "infinite",
    animationName: {
      default: turn,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationTimingFunction: "linear",
    borderTopColor: colors.warn,
  },
  queued: {
    borderColor: colors.warn,
    borderStyle: "solid",
    borderWidth: 1,
    color: colors.warn,
  },
  waiting: {
    borderColor: colors.muted,
    borderStyle: "dashed",
    borderWidth: 1,
    color: colors.muted,
  },
  // The two that ask nothing of anyone have no fill, so a failure stands out.
  passed: {
    color: colors.open,
    fontSize: 12,
  },
  skipped: {
    color: colors.muted,
    fontSize: 12,
  },
});

const segment = stylex.create({
  failed: {
    backgroundColor: colors.danger,
  },
  running: {
    backgroundColor: colors.warn,
  },
  queued: {
    backgroundColor: colors.warn,
    opacity: 0.45,
  },
  waiting: {
    backgroundColor: colors.warn,
    opacity: 0.45,
  },
  passed: {
    backgroundColor: colors.open,
  },
  skipped: {
    backgroundColor: colors.line,
  },
});
