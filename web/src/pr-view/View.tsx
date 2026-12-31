// The PR view (#181, split in #263): `/:owner/:repo/pull/:number/view`, full screen in the app's
// chrome. This chunk is only its shell: the top bar, and which of the tabs' chunks is loaded and
// shown. Files (files/Files.tsx) shows the PR's diffs, with or without an analysis; Canvas, Path
// and Order (Explorers.tsx) show the analysis. The router starts the reads and the chunk of the tab
// the link opens alongside this one (../analysis.ts `preloadView`), and the PR's detail, which the
// live facts come from, as the panel reads it.
//
// - The top bar: "← ‹repo›#‹n›", back to the PR panel (`P`), the PR's title, and the tabs, on `1`
//   to `4`. On the analysis's three tabs also "analysed at ‹short SHA›, ‹age›", the amber "N
//   commits behind" chip (or "outdated"), and Analyse again, or the live run's state, which opens
//   the panel's popover (no End run here).
// - A tab opened is a new history entry, and stays mounted while another is on, so coming back
//   finds it as it was. A tab nobody opened loads nothing. They follow the ARIA tabs pattern: one
//   tab stop, the arrow keys (and Home, End) switching.
// - On a page (../pages.ts) there's no Files yet: whatever the tab, it's the map
//   (phone/Phone.tsx), with a bar of its own in place of this one.
import * as stylex from "@stylexjs/stylex";
import { createMemo, createSignal, Errored, For, lazy, Loading, onSettled, refresh, Show, untrack, type Accessor } from "solid-js";
import { revalidate, useLocation, useNavigate, type RouteSectionProps } from "@solidjs/router";
import { getIssue, getIssueAt, type IssueDetail } from "../api";
import { getGraph, showsFiles, takePreloaded, type Graph } from "../analysis";
import { Cap } from "../Cap";
import { at, atString, idAt, parseAt } from "../at";
import { touch, type Action } from "../keys";
import { onAnalysis, onPull, onPush } from "../live";
import { pages } from "../pages";
import { lastRead } from "../pull/read";
import { ChunkFailed } from "../router";
import { colors, fonts } from "../tokens.stylex";
import { onTab, tabOf, VIEW_TABS, type Tab } from "../viewUrl";
import { ChunkFailure, names, nextStep, PhoneStub, prHref, type Back } from "./common";
import type { Nav } from "./nav";

const explorers = () =>
  import("./Explorers").catch((e: unknown) => {
    throw new ChunkFailed(`can't load the canvas: ${String(e)}`);
  });
const Explorers = lazy(explorers, { export: "Explorers" });
const Analysed = lazy(explorers, { export: "Analysed" });
const Files = lazy(
  () =>
    import("./files/Files").catch((e: unknown) => {
      throw new ChunkFailed(`can't load Files: ${String(e)}`);
    }),
  { export: "Files" },
);

/** The PR's detail, as the panel reads it: by id once the tab knows it, else by where it is. */
function readDetail(where: string): Promise<IssueDetail> {
  const a = parseAt(where);
  const id = a && untrack(() => idAt(a));
  return id === undefined ? getIssueAt(where) : getIssue(id);
}

export function PrView(props: RouteSectionProps) {
  const where = createMemo(() => atString(at(props.params.owner ?? "", props.params.repo ?? "", props.params.number ?? "")));
  // Another PR's view starts afresh, with none of this one's tabs, places or moves.
  return (
    <Show when={where()} keyed>
      {(w) => <View where={w} />}
    </Show>
  );
}

function View(props: { where: string }) {
  const where = untrack(() => props.where);
  const location = useLocation<Back>();
  const navigate = useNavigate();
  const tab = createMemo((): Tab => {
    const t = tabOf(location.search);
    return t === "files" && !showsFiles(location.search) ? "canvas" : t;
  });
  // A block: StyleX would take an expression for a constant, where it's read in `attrs`.
  const onFiles = () => {
    return tab() === "files";
  };
  /** The tabs' chunks that have been on. */
  const read = createMemo((was?: boolean) => was || onFiles());
  const explored = createMemo((was?: boolean) => was || !onFiles());
  /** The analysis's moves, once it's there: the tabs switch through them. */
  const [nav, setNav] = createSignal<Nav>();
  /** Files writes its address a moment late (files/Files.tsx): this writes it now. */
  let settle = () => {};

  // The first reads are the route preload's, as it started them; any after (a Retry, Show it) go
  // through the query cache. The graph is only read once a tab that shows it is on.
  const graph = createMemo(() => (explored() ? (untrack(() => takePreloaded(where, "graph")) ?? getGraph(where)) : undefined));
  const detail = createMemo(() => untrack(() => takePreloaded(where, "detail")) ?? readDetail(where));
  const reload = () => {
    revalidate(getGraph.keyFor(where));
    void refresh(graph);
  };
  const reloadDetail = () => {
    revalidate([getIssue.key, getIssueAt.key]);
    void refresh(detail);
  };
  // An `analysis` push naming the PR, or the stream's `reset` (anything read before may be stale,
  // and a push may have been missed): its detail again (the run's state, how far behind, and the
  // PR's analysis, which says when a newer one than the one shown is ready). Never the graph:
  // a newer analysis waits for Show it. And a `pull` push: the names of its files' new list.
  onSettled(() => {
    const offAnalysis = onAnalysis((a) => {
      if (names(where, a.repo, a.number)) void refresh(detail);
    });
    const offPull = onPull((p) => {
      if (names(where, p.repo, p.number)) void refresh(detail);
    });
    const offPush = onPush((p) => {
      if (p.kind === "reset" || p.kind === "roles") void refresh(detail);
    });
    return () => {
      offAnalysis();
      offPull();
      offPush();
    };
  });

  const open = (to: Tab) =>
    untrack(() => {
      if (to === tab()) return;
      settle();
      const n = nav();
      if (n) return n.tab(to);
      const was = location.state;
      const state: Back = { back: was?.back, step: nextStep(), depth: (was?.depth ?? 0) + 1 };
      navigate(location.pathname + onTab(location.search, to, { file: lastRead(where) }), { scroll: false, state });
    });

  return (
    <div {...stylex.attrs(s.view)} data-perf="pr-view">
      <Show when={!pages()}>
        <TopBar where={where} graph={graph as Accessor<Graph>} detail={detail} tab={tab()} open={open} leave={() => settle()} />
      </Show>
      <Show when={read()}>
        <div role="tabpanel" id="pr-view-panel-files" aria-labelledby="pr-view-tab-files" {...stylex.attrs(s.slot, !onFiles() && s.off)}>
          <Errored fallback={(err, reset) => <ChunkFailure what="Files" perf="files-failed" error={err()} reset={reset} />}>
            <Loading fallback={<div {...stylex.attrs(s.slot)} aria-busy="true" data-perf="files-loading" />}>
              <Files where={where} detail={detail} reloadDetail={reloadDetail} shown={onFiles} settle={(f) => (settle = f)} />
            </Loading>
          </Errored>
        </div>
      </Show>
      <Show when={explored()}>
        <div {...stylex.attrs(s.slot, onFiles() && s.off)}>
          <Errored
            fallback={(err, reset) => (
              <>
                <Show when={pages()}>
                  <PhoneStub where={where} />
                </Show>
                <ChunkFailure what="the canvas" perf="explorers-failed" error={err()} reset={reset} />
              </>
            )}
          >
            <Loading
              fallback={
                <>
                  <Show when={pages()}>
                    <PhoneStub where={where} />
                  </Show>
                  <div {...stylex.attrs(s.slot)} aria-busy="true" data-perf="view-loading" />
                </>
              }
            >
              <Explorers
                where={where}
                graph={graph as Accessor<Graph>}
                detail={detail}
                reload={reload}
                reloadDetail={reloadDetail}
                onNav={setNav}
                phone={pages}
                lastFile={() => lastRead(where)}
              />
            </Loading>
          </Errored>
        </div>
      </Show>
    </div>
  );
}

const TAB_KEYS: readonly Action[] = ["prTab1", "prTab2", "prTab3", "prTab4"];
const NAME: Record<Tab, string> = { files: "Files", canvas: "Canvas", path: "Path", order: "Order" };

function TopBar(props: { where: string; graph: Accessor<Graph>; detail: Accessor<IssueDetail>; tab: Tab; open: (tab: Tab) => void; leave: () => void }) {
  const location = useLocation<Back>();
  const pr = () => parseAt(props.where);
  let back!: HTMLAnchorElement;
  VIEW_TABS.forEach((t, i) => touch(TAB_KEYS[i]!, () => props.open(t), undefined, NAME[t]));
  touch("prView", () => back.click(), undefined, "Back to the panel");
  return (
    <header {...stylex.attrs(s.bar)} data-perf="view-bar">
      <a ref={back} href={prHref(props.where, location.state?.back)} {...stylex.attrs(s.back)} data-perf="view-back" onClick={() => props.leave()}>
        ← {pr()?.repo}#{pr()?.number}
      </a>
      <Cap action="prView" />
      <Errored fallback={null}>
        <Loading fallback={<span {...stylex.attrs(s.title)} />}>
          <span {...stylex.attrs(s.title)} data-perf="view-title" title={props.detail().title}>
            {props.detail().title}
          </span>
        </Loading>
      </Errored>
      <Show when={props.tab !== "files"}>
        <Errored fallback={null}>
          <Loading fallback={null}>
            <Analysed graph={props.graph()} detail={props.detail()} />
          </Loading>
        </Errored>
      </Show>
      <span {...stylex.attrs(s.spacer)} />
      <Tabs on={props.tab} open={props.open} />
    </header>
  );
}

function Tabs(props: { on: Tab; open: (tab: Tab) => void }) {
  /** The arrow keys, Home and End: the next, previous, first or last tab, on and focused. */
  const roam = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const n = VIEW_TABS.length;
    const i = VIEW_TABS.indexOf(props.on);
    const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    props.open(VIEW_TABS[to]!);
    document.getElementById(`pr-view-tab-${VIEW_TABS[to]!}`)?.focus();
  };
  return (
    <nav role="tablist" aria-label="Explorers" {...stylex.attrs(s.tabs)} onKeyDown={roam}>
      <For each={VIEW_TABS}>
        {(t, i) => (
          <button
            type="button"
            role="tab"
            id={`pr-view-tab-${t}`}
            aria-controls={`pr-view-panel-${t}`}
            aria-selected={props.on === t ? "true" : "false"}
            tabindex={props.on === t ? 0 : -1}
            {...stylex.attrs(s.tab, props.on === t && s.tabOn)}
            data-perf={`tab-${t}`}
            onClick={() => props.open(t)}
          >
            {NAME[t]} <Cap action={TAB_KEYS[i()]!} />
          </button>
        )}
      </For>
    </nav>
  );
}

const s = stylex.create({
  view: {
    backgroundColor: colors.bg,
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  slot: {
    display: "flex",
    flexBasis: 0,
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  off: { display: "none" },
  bar: {
    gap: 10,
    paddingInline: 14,
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    minHeight: 40,
  },
  back: {
    textDecoration: { default: "none", ":hover": "underline" },
    color: colors.accent,
    flexShrink: 0,
    fontSize: 13,
    whiteSpace: "nowrap",
  },
  title: { overflow: "hidden", flexShrink: 1, fontSize: 14, fontWeight: 600, textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, },
  spacer: { flexGrow: 1 },
  tabs: { gap: 2, display: "flex" },
  tab: {
    borderRadius: 6,
    borderWidth: 0,
    gap: 5,
    paddingBlock: 3,
    paddingInline: 10,
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: fonts.ui,
    fontSize: 12,
    fontWeight: 600,
  },
  tabOn: { backgroundColor: { default: colors.selected, ":hover": colors.selected }, color: { default: colors.fg, ":hover": colors.fg } },
});
