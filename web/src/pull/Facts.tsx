// What a PR changes, in one line at the top of its panel's Brief, Files and Commits.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import type { At } from "../at";
import type { PullSection } from "../bindings/PullSection";
import { fetchOf, selectPull, type Fetching } from "../selecting";
import { colors } from "../tokens.stylex";
import { Lines, many } from "./parts";

/** Longer than beghu's own waits between attempts (1, 2, 4 and 8 s): GitHub said how long. */
const GITHUB_SAID_S = 8;

/**
 * Whether GitHub asked for this wait. A wait before the first attempt always is: beghu has tried
 * nothing yet.
 */
const asked = (f: Fetching) => f.wait > GITHUB_SAID_S || f.attempt === 1;

/**
 * What a wait for GitHub says: `idle` while nothing goes wrong, else when the next attempt comes,
 * `slow` saying what of. Its seconds tick.
 */
export function createWaiting(failing: () => Fetching | undefined, idle: () => string, slow: string): () => string {
  /** The seconds left of a wait GitHub asked for. */
  const [left, setLeft] = createSignal(0);
  createEffect(
    () => {
      const f = failing();
      return f && asked(f) ? f.at : undefined;
    },
    (at) => {
      if (at === undefined) return;
      const tick = () => setLeft(Math.max(0, Math.ceil((at - performance.now()) / 1000)));
      tick();
      const every = setInterval(tick, 1000);
      return () => clearInterval(every);
    },
  );
  return createMemo(() => {
    const f = failing();
    if (f?.at === undefined) return idle();
    if (asked(f) && left() > 0) return `GitHub asked beghu to slow down, retrying in ${left()} s`;
    if (f.attempt === 1) return "GitHub asked beghu to slow down, retrying";
    return `GitHub is slow to ${slow}, retrying (${f.attempt} of ${f.of})`;
  });
}

/**
 * That beghu is reading the PR from GitHub, for the first time or behind a push, that GitHub fails
 * those reads, or, with a Retry, that it gave up. Nothing otherwise.
 */
export function PullWaiting(props: { pull: PullSection | null; at: At }) {
  const failing = () => fetchOf(props.at);
  const waiting = createWaiting(failing, () => (props.pull ? "Updating from GitHub…" : "Reading from GitHub…"), "answer");
  const gaveUp = () => {
    const f = failing();
    return f !== undefined && f.at === undefined;
  };
  return (
    <>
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
    </>
  );
}

/**
 * What the PR changes, on a row that keeps its height whatever it says. While
 * beghu has nothing yet it says it's reading; behind a push, that it's updating, beside what was
 * there before the push; and while GitHub fails those reads, when the next attempt comes.
 */
export function PullFacts(props: { pull: PullSection | null; at: At }) {
  return (
    <div {...stylex.attrs(s.facts)} data-perf="pull-facts">
      <Show when={props.pull}>
        {(p) => (
          <span {...stylex.attrs(s.totals)} data-perf="pull-totals">
            <b>{many(p().files, "file")}</b> <Lines of={p()} /> <span {...stylex.attrs(s.commits)}>· {many(p().commits, "commit")}</span>
          </span>
        )}
      </Show>
      <PullWaiting pull={props.pull} at={props.at} />
    </div>
  );
}

const s = stylex.create({
  facts: {
    gap: 8,
    alignItems: "center",
    boxSizing: "border-box",
    color: colors.muted,
    display: "flex",
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
    lineHeight: "18px",
    whiteSpace: "nowrap",
    height: 20,
  },
  totals: {
    color: colors.fg,
    flexShrink: 0,
    fontSize: 14,
  },
  commits: {
    color: colors.muted,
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
});
