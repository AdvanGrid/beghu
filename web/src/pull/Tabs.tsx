// A PR panel's tabs (#260): Brief, Files, Checks, Commits and Discussion, under the title and the
// branches. All five are always there, so a digit never changes what it opens. The tab is kept from
// PR to PR (`pullTab`, selecting.ts), while what was opened in it is another PR's own (state.ts).
//
// Discussion's content is the issue panel's own (IssuePanel.tsx: the properties, the description
// and the comments). Every other tab has a boundary of its own, so one whose list doesn't load
// takes nothing else with it.
//
// On a page (pages.ts) the tabs are a strip that scrolls sideways if it must, and a swipe moves
// between them (swipe.ts), the tab beside the open one drawn next to it meanwhile.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Errored, flush, For, lazy, Loading, onCleanup, onSettled, Show, untrack, type Element } from "solid-js";
import type { DetailIntent, Unit } from "../HeldDetail";
import { Cap } from "../Cap";
import { ChunkFailure } from "../chunks";
import { touch, type Action } from "../keys";
import { detailBars } from "../layout.stylex";
import { pages } from "../pages";
import { ChunkFailed } from "../router";
import { PULL_TABS, pullTab, setPullTab, type PullTab } from "../selecting";
import { colors, media } from "../tokens.stylex";
import { Brief } from "./Brief";
import { Commits } from "./Commits";
import { PullFacts } from "./Facts";
import { Files } from "./Files";
import { hidesPull, showsPull } from "./lists";
import { CodeState } from "./Missing";
import { Nothing, onGitHub, TabFailure, type Pull } from "./parts";
import { change, enter, openIn, stateOf } from "./state";
import { createSwipe, type Places } from "./swipe";

/** Each tab's name, and the key its cap shows: its letter if it has one. */
const TABS: Record<PullTab, { name: string; key: Action }> = {
  brief: { name: "Brief", key: "prTab1" },
  files: { name: "Files", key: "filesTab" },
  checks: { name: "Checks", key: "checksTab" },
  commits: { name: "Commits", key: "commitsTab" },
  discussion: { name: "Discussion", key: "prTab5" },
};

/** How long after a panel with tabs is drawn the Checks tab's code loads, clear of the Brief's own frames (ms). */
const CHECKS_CODE_AFTER = 300;

/** The Checks tab's code, which the Brief never waits for. */
const checksCode = () =>
  import("./Checks").catch((e: unknown) => {
    throw new ChunkFailed(`can't load the checks: ${String(e)}`);
  });
const Checks = lazy(checksCode, { export: "Checks" });

const tabId = (t: PullTab) => `pull-tab-${t}`;
const TAB_PANEL = "pull-panel";

export function PullTabs(props: {
  d: Pull;
  scroller: () => HTMLElement;
  intent: DetailIntent;
  /** Reads the detail again. */
  again: () => Promise<void>;
  by: () => Element;
  description: () => Element;
  /** What Discussion shows. */
  discussion: () => Element;
  unit: (unit: Unit, children: Element) => Element;
  /** Where a swipe opens a tab. */
  places: Places;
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
  // One that fails is tried again as the tab opens, and says so there.
  onSettled(() => {
    const timer = setTimeout(() => void checksCode().catch(() => undefined), CHECKS_CODE_AFTER);
    return () => clearTimeout(timer);
  });
  createEffect(
    () => ({ at: { owner: props.d.owner, repo: props.d.repo, number: props.d.number }, digest: props.d.pull?.digest }),
    ({ at, digest }) => showsPull(at, digest),
  );
  onCleanup(() => untrack(() => hidesPull(props.d)));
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
  let strip!: HTMLDivElement;
  let track!: HTMLDivElement;
  const { beside, moving } = createSwipe({ scroller: () => props.scroller(), track: () => track, places: untrack(() => props.places) });
  /** The tabs that are drawn: the open one, and in a swipe the one beside it. */
  const drawn = createMemo(() => PULL_TABS.filter((t) => t === pullTab() || t === beside()?.tab), { equals: (a, b) => a.join() === b.join() });
  // Another tab opened by a key or a swipe: the focus goes along if a tab had it, so the arrows go
  // on from the open one.
  createEffect(pullTab, (tab) => {
    if (document.activeElement?.role === "tab" && strip.contains(document.activeElement)) document.getElementById(tabId(tab))?.focus({ preventScroll: true });
  });
  // The open tab's name comes to the middle of the strip, if it scrolls.
  createEffect(
    () => ({ tab: pullTab(), paged: pages() }),
    ({ tab, paged }, was) => {
      const name = document.getElementById(tabId(tab));
      if (!paged || !name) return;
      strip.scrollTo({ left: name.offsetLeft - (strip.clientWidth - name.offsetWidth) / 2, behavior: was && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
    },
  );
  // On a page a short tab still fills it, so opening one doesn't move the title.
  const [room, setRoom] = createSignal(0);
  createEffect(pages, (on) => {
    if (!on) return void setRoom(0);
    const sc = props.scroller();
    const fit = () => setRoom(sc.clientHeight - detailBars.tabBarPage);
    const resized = new ResizeObserver(fit);
    resized.observe(sc);
    fit();
    return () => resized.disconnect();
  });
  return (
    <>
      {/* Where the tabs are when they aren't stuck to the panel's top (IssuePanel.tsx). */}
      <div data-perf="pull-tabs-top" />
      <div ref={strip} role="tablist" aria-label="The PR" data-perf="pull-tabs" {...stylex.attrs(s.tabs)} onKeyDown={roam}>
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
      <div {...stylex.attrs(moving() && s.swiping)}>
        <div ref={track} data-perf="pull-track" {...stylex.attrs(s.track, moving() && s.moving)} style={{ "--room": `${room()}px` }}>
          <For each={drawn()}>
            {(t) => {
              const by = () => (beside()?.tab === t ? beside() : undefined);
              return (
                <div
                  role={by() ? undefined : "tabpanel"}
                  id={by() ? undefined : TAB_PANEL}
                  aria-labelledby={by() ? undefined : tabId(t)}
                  aria-hidden={by() ? "true" : undefined}
                  inert={by() !== undefined}
                  data-perf={by() ? "pull-beside" : "pull-panel"}
                  data-tab={t}
                  {...stylex.attrs(t === "discussion" ? s.discussion : s.panel, by() && s.beside)}
                  style={{ "--side": by()?.side, "--lift": `${by()?.lift ?? 0}px` }}
                >
                  <Show when={t !== "discussion"} fallback={props.discussion()}>
                    {/* Another PR's tab is built afresh: nothing of the last one's shows while it loads. */}
                    <Show when={props.d.id} keyed>
                      <Content tab={t} />
                    </Show>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </div>
    </>
  );

  function Content(own: { tab: PullTab }) {
    const tab = untrack(() => own.tab);
    if (tab === "checks") {
      return (
        // Its own reads' failures it shows itself (Checks.tsx).
        <Errored fallback={(err, reset) => <ChunkFailure error={err()} reset={reset} what="checks" />}>
          <Loading fallback={<div aria-busy="true" data-perf="tab-loading" />}>
            <Checks d={props.d} scroller={props.scroller()} intent={props.intent} />
          </Loading>
        </Errored>
      );
    }
    return (
      <>
        <PullFacts pull={props.d.pull} at={props.d} />
        <Show when={tab === "brief"}>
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
              allChecks={() => setPullTab("checks")}
              allCommits={() => setPullTab("commits")}
            />
          </Tab>
        </Show>
        <Show when={tab === "files"}>
          <CodeState pull={props.d.pull} />
          <Tab what="files" d={props.d}>
            <Show when={props.d.pull?.digest}>{(digest) => <Files d={props.d} digest={digest()} scroller={props.scroller()} intent={props.intent} again={props.again} />}</Show>
          </Tab>
        </Show>
        <Show when={tab === "commits"}>
          <CodeState pull={props.d.pull} />
          <Show when={props.d.pull?.reading === "pull" && !props.d.pull.commits_digest}>
            <Nothing>Reading the commits…</Nothing>
          </Show>
          <Tab what="commits" d={props.d}>
            <Show when={props.d.pull?.commits_digest}>
              {(digest) => <Commits d={props.d} digest={digest()} scroller={props.scroller()} intent={props.intent} again={props.again} />}
            </Show>
          </Tab>
        </Show>
      </>
    );
  }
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
    paddingInline: 8,
    backgroundColor: colors.bg,
    boxSizing: "border-box",
    containerType: "inline-size",
    display: "flex",
    position: "sticky",
    scrollbarWidth: "none",
    zIndex: 2,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: { default: detailBars.tabBar, [media.pages]: detailBars.tabBarPage },
    overflowX: { default: "hidden", [media.pages]: "auto" },
    overflowY: "hidden",
    top: { default: detailBars.titleBar, [media.pages]: 0 },
  },
  tab: {
    font: "inherit",
    borderWidth: 0,
    gap: 6,
    paddingBlock: 0,
    paddingInline: { default: 8, [media.pages]: 12 },
    alignItems: "center",
    backgroundColor: {
      default: "transparent",
      ":hover": { default: "transparent", [media.keys]: colors.hover },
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
  // What a swipe draws past the sides is nothing to scroll to.
  swiping: {
    overflowX: "clip",
  },
  track: {
    position: "relative",
    minHeight: "var(--room)",
  },
  // In a swipe: under the finger, or gliding to its place.
  moving: {
    transform: "translateX(var(--swiped))",
    willChange: "transform",
  },
  beside: {
    boxSizing: "border-box",
    position: "absolute",
    left: "calc(var(--side) * 100%)",
    top: "var(--lift)",
    width: "100%",
  },
  discussion: {
    paddingTop: 8,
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
});
