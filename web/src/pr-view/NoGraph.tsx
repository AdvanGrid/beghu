// What the Canvas, Path and Order tabs show in place of the analysis: that there's none yet, with
// the start of one, or that it didn't load. Its own chunk (Explorers.tsx).
import * as stylex from "@stylexjs/stylex";
import { createSignal, Errored, Loading, onSettled, Show, type Accessor } from "solid-js";
import { createRun, RunNow, TICK_MS, type AnalysedPr } from "../Analyse";
import { AnalysisMigrationFailed, NoAnalysis, type IssueDetail } from "../api";
import { onAnalysis, writesPaused } from "../live";
import { Failure } from "../Root";
import { colors, fonts } from "../tokens.stylex";
import { names } from "./common";

/**
 * The graph didn't load: no analysis yet (the empty state, with the start), a migration that
 * failed (its own message), or another failure (Retry). Signed out, to sign in.
 */
export function GraphFailure(props: { error: unknown; where: string; detail: Accessor<IssueDetail>; reload: () => void; reloadDetail: () => void; reset: () => void }) {
  const retry = () => {
    props.reload();
    props.reset();
  };
  return (
    <Failure error={props.error}>
      <Show
        when={props.error instanceof NoAnalysis}
        fallback={
          <div {...stylex.attrs(s.failed)} role="alert" data-perf="view-failed">
            <p {...stylex.attrs(s.text)}>
              {props.error instanceof AnalysisMigrationFailed
                ? "beghu couldn't bring this analysis up to its current shape. That's a bug on beghu's side; the analysis is kept as it was."
                : "Couldn't load the analysis"}{" "}
              ·{" "}
              <button type="button" {...stylex.attrs(s.link)} onClick={retry}>
                Retry
              </button>
            </p>
          </div>
        }
      >
        <NoAnalysisYet where={props.where} detail={props.detail} load={retry} reloadDetail={props.reloadDetail} />
      </Show>
    </Failure>
  );
}

/** `NoAnalysis`: the empty state, with the start; an accepted upload's push loads it. */
function NoAnalysisYet(props: { where: string; detail: Accessor<IssueDetail>; load: () => void; reloadDetail: () => void }) {
  onSettled(() =>
    onAnalysis((a) => {
      if (a.analysis !== undefined && names(props.where, a.repo, a.number)) props.load();
    }),
  );
  return (
    <div {...stylex.attrs(s.empty)} data-perf="no-analysis">
      <h2 {...stylex.attrs(s.emptyTitle)}>No analysis of this PR yet</h2>
      <p {...stylex.attrs(s.text)}>
        Your own agent makes it: it checks out the PR, maps its parts, what it's for and where it contradicts itself, and uploads the map
        here. Only you can see it.
      </p>
      {/* The start needs the PR's detail (its run, what to pin): without it, say so, with Retry. */}
      <Errored
        fallback={(err, reset) => (
          <Failure error={err()}>
            <p {...stylex.attrs(s.text, s.muted)} role="alert" data-perf="no-analysis-failed">
              Couldn't load the PR's details, so the run can't start from here ·{" "}
              <button
                type="button"
                {...stylex.attrs(s.link)}
                onClick={() => {
                  props.reloadDetail();
                  reset();
                }}
              >
                Retry
              </button>
            </p>
          </Failure>
        )}
      >
        <Loading fallback={<div {...stylex.attrs(s.startLoading)} aria-busy="true" />}>
          <AnalyseStart d={props.detail()} />
        </Loading>
      </Errored>
    </div>
  );
}

/**
 * The PR view's empty state's start (`NoAnalysis`): Analyse this PR with the CLI's alternative,
 * or, while a run is live, its steps and status in the button's place, saying the page fills in
 * when the upload is accepted. No End run here: that's the PR panel's popover's.
 */
function AnalyseStart(props: { d: AnalysedPr }) {
  const m = createRun(props);
  /** Bumped every TICK_MS while a run shows: its ages read the clock again. */
  const [tick, setTick] = createSignal(0);
  onSettled(() => {
    const ticking = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(ticking);
  });
  return (
    <div {...stylex.attrs(s.start)} data-perf="analyse-start" data-run={m.runState()}>
      <Show
        when={m.run()}
        fallback={
          <>
            <button type="button" {...stylex.attrs(s.button, s.primary)} disabled={m.busy() || writesPaused()} onClick={() => void m.analyse()}>
              {m.copied() === "prompt" ? "Copied" : "Analyse this PR"}
            </button>
            <p {...stylex.attrs(s.small, s.muted, s.text)}>
              Copies a prompt to paste into Claude Code, Codex or any agent with a shell and git. Or from a terminal:{" "}
              <code {...stylex.attrs(s.code)}>{m.cli()}</code>{" "}
              <button type="button" {...stylex.attrs(s.button, s.secondary)} onClick={() => void m.copyCli()}>
                {m.copied() === "cli" ? "Copied" : "Copy"}
              </button>
            </p>
          </>
        }
      >
        {(r) => <RunNow m={m} r={r()} tick={tick} show={() => {}} after="This page fills in when the upload is accepted." />}
      </Show>
      <Show when={m.failed()}>
        {(f) => (
          <p role="alert" {...stylex.attrs(s.text, s.bad)} data-perf="analyse-failed">
            {f()}
          </p>
        )}
      </Show>
    </div>
  );
}

const s = stylex.create({
  failed: { padding: 24, color: colors.muted },
  empty: {
    gap: 14,
    paddingInline: 16,
    alignSelf: "center",
    display: "flex",
    flexDirection: "column",
    marginTop: "12vh",
    maxWidth: 520,
  },
  emptyTitle: { margin: 0, fontSize: 20 },
  startLoading: { height: 28 },
  start: { gap: 8, alignItems: "flex-start", display: "flex", flexDirection: "column" },
  text: { margin: 0, fontSize: 13, lineHeight: 1.45 },
  small: { fontSize: 12 },
  muted: { color: colors.muted },
  bad: { color: colors.danger },
  link: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: { default: "none", ":hover": "underline" },
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
  },
  code: { fontFamily: fonts.mono, fontSize: 11.5 },
  button: {
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontWeight: 600,
  },
  primary: {
    borderColor: colors.accentBg,
    paddingInline: 16,
    backgroundColor: colors.accentBg,
    color: colors.accentFg,
    fontSize: 14,
    height: 34,
  },
  secondary: {
    borderColor: colors.line,
    paddingInline: 8,
    backgroundColor: { default: colors.bg, ":hover": colors.hover },
    color: colors.fg,
    fontSize: 12,
    marginInlineStart: 4,
    height: 22,
  },
});
