// A PR panel's tabs (#260): Brief, Files, Checks, Commits and Discussion, under the title and the
// branches. All five are always there, so a digit never changes what it opens. The tab is kept from
// PR to PR (`pullTab`, selecting.ts), while what was opened in it is another PR's own (state.ts).
//
// Discussion's content is the issue panel's own (IssuePanel.tsx: the properties, the description
// and the comments), which this leaves room for. Every other tab has a boundary of its own, so
// one whose list doesn't load takes nothing else with it.
import * as stylex from "@stylexjs/stylex";
import { createEffect, Errored, flush, For, Loading, onCleanup, Show, untrack, type Element } from "solid-js";
import type { DetailIntent, Unit } from "../HeldDetail";
import { area, touch, type Action } from "../keys";
import { detailBars } from "../layout.stylex";
import { PULL_TABS, pullTab, setPullTab, type PullTab } from "../selecting";
import { colors } from "../tokens.stylex";
import { Brief } from "./Brief";
import { Commits } from "./Commits";
import { PullFacts } from "./Facts";
import { Files } from "./Files";
import { hidesPull, showsPull } from "./lists";
import { Cap, onGitHub, TabFailure, type Pull } from "./parts";
import { change, enter, openIn, stateOf } from "./state";

/** Each tab's name, and the key its cap shows: its letter if it has one. */
const TABS: Record<PullTab, { name: string; key: Action }> = {
  brief: { name: "Brief", key: "prTab1" },
  files: { name: "Files", key: "filesTab" },
  checks: { name: "Checks", key: "checksTab" },
  commits: { name: "Commits", key: "commitsTab" },
  discussion: { name: "Discussion", key: "prTab5" },
};

const tabId = (t: PullTab) => `pull-tab-${t}`;
/** The panel under the tabs: Discussion's is the issue panel's to build. */
export const TAB_PANEL = "pull-panel";

export function PullTabs(props: {
  d: Pull;
  scroller: () => HTMLElement;
  intent: DetailIntent;
  /** Reads the detail again. */
  again: () => Promise<void>;
  by: () => Element;
  description: () => Element;
  unit: (unit: Unit, children: Element) => Element;
}) {
  const actions: Action[] = ["prTab1", "prTab2", "prTab3", "prTab4", "prTab5"];
  PULL_TABS.forEach((t, i) => touch(actions[i]!, () => setPullTab(t)));
  touch("filesTab", () => setPullTab("files"));
  touch("checksTab", () => setPullTab("checks"));
  touch("commitsTab", () => setPullTab("commits"));
  touch("wholeDescription", () => {
    const pr = untrack(() => props.d.id);
    // On the Brief it opens and closes; from another tab, it's there to be read.
    change(pr, { whole: untrack(pullTab) !== "brief" || !untrack(() => stateOf(pr)).whole });
    setPullTab("brief");
  });
  touch("openOnGitHub", () => window.open(untrack(() => onGitHub(props.d)), "_blank", "noopener"));
  createEffect(() => props.d.id, enter);
  createEffect(
    () => ({ at: { owner: props.d.owner, repo: props.d.repo, number: props.d.number }, digest: props.d.pull?.digest }),
    ({ at, digest }) => showsPull(at, digest),
  );
  onCleanup(() => untrack(() => hidesPull(props.d)));
  // The focus was in what the last tab showed: it's the panel's again, not the page's.
  createEffect(pullTab, () => {
    if (untrack(area) === "panel" && document.activeElement === document.body) props.scroller().focus({ preventScroll: true });
  });
  // As ARIA's tabs have them: ← and → the tab before or after, Home and End the ends.
  const roam = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const n = PULL_TABS.length;
    const i = PULL_TABS.indexOf(pullTab());
    const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setPullTab(PULL_TABS[to]!);
    flush();
    document.getElementById(tabId(PULL_TABS[to]!))?.focus();
  };
  return (
    <>
      {/* Where the tabs are when they aren't stuck to the panel's top (IssuePanel.tsx). */}
      <div data-perf="pull-tabs-top" />
      <div role="tablist" aria-label="The PR" data-perf="pull-tabs" {...stylex.attrs(s.tabs)} onKeyDown={roam}>
        <For each={PULL_TABS}>
          {(t) => (
            <button
              type="button"
              role="tab"
              id={tabId(t)}
              aria-selected={pullTab() === t ? "true" : "false"}
              aria-controls={TAB_PANEL}
              tabindex={pullTab() === t ? 0 : -1}
              data-perf="pull-tab"
              data-tab={t}
              {...stylex.attrs(s.tab, pullTab() === t && s.on)}
              onClick={() => setPullTab(t)}
            >
              {TABS[t].name}{" "}
              <span {...stylex.attrs(s.cap)}>
                <Cap action={TABS[t].key} />
              </span>
            </button>
          )}
        </For>
      </div>
      <Show when={pullTab() !== "discussion"}>
        {/* Another PR's tab is built afresh: nothing of the last one's shows while it loads. */}
        <Show when={props.d.id} keyed>
          <div role="tabpanel" id={TAB_PANEL} aria-labelledby={tabId(pullTab())} data-perf="pull-panel" data-tab={pullTab()} {...stylex.attrs(s.panel)}>
            <Show when={pullTab() !== "checks"}>
              <PullFacts pull={props.d.pull} at={props.d} />
            </Show>
            <Show when={pullTab() === "brief"}>
              <Tab what="Brief" d={props.d}>
                <Brief
                  d={props.d}
                  by={props.by()}
                  description={props.description()}
                  unit={props.unit}
                  whole={stateOf(props.d.id).whole}
                  setWhole={(whole) => change(props.d.id, { whole })}
                  openFolder={(path) => {
                    openIn(props.d.id, path);
                    setPullTab("files");
                  }}
                  allCommits={() => setPullTab("commits")}
                />
              </Tab>
            </Show>
            <Show when={pullTab() === "files"}>
              <Tab what="files" d={props.d}>
                <Show when={props.d.pull?.digest}>{(digest) => <Files d={props.d} digest={digest()} scroller={props.scroller()} intent={props.intent} again={props.again} />}</Show>
              </Tab>
            </Show>
            <Show when={pullTab() === "checks"}>
              <a href={onGitHub(props.d, "/checks")} target="_blank" rel="noreferrer external" data-perf="checks-elsewhere" {...stylex.attrs(s.elsewhere)}>
                Checks on GitHub ↗
              </a>
            </Show>
            <Show when={pullTab() === "commits"}>
              <Tab what="commits" d={props.d}>
                <Show when={props.d.pull?.commits_digest}>
                  {(digest) => <Commits d={props.d} digest={digest()} scroller={props.scroller()} intent={props.intent} again={props.again} />}
                </Show>
              </Tab>
            </Show>
          </div>
        </Show>
      </Show>
    </>
  );
}

/** A tab's content, with its loading and its failure in its own place. */
function Tab(props: { what: string; d: Pull; children: Element }) {
  return (
    <Errored fallback={(err, reset) => <TabFailure what={props.what} error={err()} reset={reset} on={() => `${props.d.pull?.digest} ${props.d.pull?.commits_digest}`} />}>
      <Loading fallback={<div aria-busy="true" data-perf="tab-loading" />}>{props.children}</Loading>
    </Errored>
  );
}

const s = stylex.create({
  // Stuck under the title's bar, so another tab is a click away however far down a list is.
  tabs: {
    gap: 2,
    overflow: "hidden",
    paddingInline: 8,
    backgroundColor: colors.bg,
    boxSizing: "border-box",
    containerType: "inline-size",
    display: "flex",
    position: "sticky",
    zIndex: 2,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: detailBars.tabBar,
    top: detailBars.titleBar,
  },
  tab: {
    font: "inherit",
    borderWidth: 0,
    gap: 6,
    paddingBlock: 0,
    paddingInline: 8,
    alignItems: "center",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    boxShadow: {
      default: "none",
      ":focus-visible": `inset 0 0 0 2px ${colors.accent}`,
    },
    color: colors.muted,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontWeight: 600,
    outlineStyle: "none",
    borderBottomColor: "transparent",
    borderBottomStyle: "solid",
    borderBottomWidth: 2,
  },
  on: {
    color: colors.fg,
    borderBottomColor: colors.accent,
  },
  // A panel too narrow for the keys shows the names alone.
  cap: {
    display: {
      default: "inline-flex",
      "@container (max-width: 479px)": "none",
    },
  },
  panel: {
    gap: 12,
    paddingInline: 16,
    display: "flex",
    flexDirection: "column",
    fontSize: 13,
    paddingBottom: 16,
    paddingTop: 12,
  },
  elsewhere: {
    textDecoration: {
      default: "none",
      ":hover": "underline",
    },
    alignSelf: "flex-start",
    color: colors.accent,
  },
});
