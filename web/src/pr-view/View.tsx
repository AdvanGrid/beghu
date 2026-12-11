// The PR view (#181): `/:owner/:repo/pull/:number/view`, full screen in the app's chrome, its own
// chunk. The router starts the analysis graph's fetch alongside this chunk's import, and the
// PR's detail, which the live facts come from (the head, how far behind, the run's state), as the
// panel reads it; the claims' fetch starts as soon as the graph is in.
//
// - The top bar: "← ‹repo›#‹n›" (back to the PR panel), the PR's title, "analysed at ‹short SHA›,
//   ‹age›", the amber "N commits behind" chip (or "outdated"), and Analyse again, or the live
//   run's state, which opens the panel's popover (no End run here). Then the tabs.
// - The graph failing: the route's boundary replaces the canvas and the panel with the error and
//   Retry; the chrome and the top bar stay. No analysis (`NoAnalysis`): a centred empty state with
//   the start; the `analysis` push that says an upload was accepted loads it.
//   `AnalysisMigrationFailed`: its own message.
// - A newer upload while it's open: an accent pill, "A newer analysis is ready · Show it", never
//   swapped by itself. Show it refetches the graph and claims and keeps the reader's place where
//   the selection's ID survives (forward.ts), else the level above.
// - The canvas (canvas/, slice 8) beside the panel, which follows the selection and is resizable
//   as the issue panel is. The canvas's state (its opens and folds, the drawing) belongs to the
//   body, so the panel reads the same drawing (canvas/store.ts).
// - The tabs, Canvas, Path (#184) and Order (#219 §5, the order of actions, once a lens): a switch
//   is a history entry, and the panel never changes on one. Path and Order are chunks of their
//   own, loaded the first time their tab is on. Canvas and Path stay mounted once shown, hidden
//   while another is on, so the canvas keeps its pan and zoom and Path its ✓ marks; Order is
//   mounted only while it's on, and the canvas's drawing isn't under it (they share the canvas's
//   keys: canvas/Canvas.tsx), each one's working state in the canvas's store. A step picked from
//   outside Order (the panel, a conflict, Path) switches to Order in the same entry; a cold link to
//   a step with no `tab` stays on the canvas, and leaving Order keeps the step as the focus.
//   `scenario` and `chapter` are written only under Order: leaving it (by a tab, a crumb or Back)
//   and coming back by its tab brings back the ones it was last shown with. An old link's `lens=order` (state.ts) is rewritten
//   in place of its entry. The canvas's entries carry `path=` only while Path has a trail worth restoring (a
//   pick, or a root other than the focus's: path/trail.ts `trailParam`), and once Path has been
//   shown a focus set elsewhere writes the trail's root out, so Path keeps it (#219 §6). The tabs
//   follow the ARIA tabs pattern: one tab stop, the arrow keys (and Home, End) switching.
// - Moving around (#219, nav.ts): the scope (`at`) and the focus (`sel`) are the URL's, forwarded
//   to the analysis shown (forward.ts: an old link, a restored entry, Show it; one note when both
//   name the same purpose). The history is one model at every width, nav.ts's table: each entry
//   keeps, as it's left, the canvas's snapshot and Order's open pills (and on the phone the map's
//   view and the drawer), and Back or Forward restores it with the focus, never pushing. A new
//   entry drops what the entries after it kept (the browser has dropped them), and a page keeps
//   the latest 200; one further back draws as after a reload. A move reads the focus and the
//   scope through any write made earlier in its tick. The panel's "← ‹place›"
//   (`Nav.came`) went: the browser's Back is that link. `depth` stays for the phone's ← Back.
// - The crumb (#219 §3, Crumb.tsx): one row under the top bar's tabs, on every tab, the view's
//   one way up (Scope › Focus); its scope crumbs (`Nav.scopeTo`) and a step's scenario and chapter
//   (`Nav.order`) are new entries. On a phone it's the drawer's (phone/Phone.tsx).
// - Below 720 px, the phone's view (#186, phone/Phone.tsx, its own chunk): one screen, the canvas
//   as a map under a drawer holding Path's column (Elements) and the panel (Details), with its
//   own top bar in place of this one. Width picks the layout: crossing 720 px swaps them, the
//   scope, the focus and the settings kept. While the graph or the phone's chunk loads, or
//   either fails (no analysis among them), a phone gets a bar with the way out, "← #‹n›" to the
//   PR's panel (`PhoneStub`): the app's header isn't shown on a phone's view (Root.tsx).
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Errored, For, lazy, Loading, onSettled, refresh, Show, untrack, type Accessor } from "solid-js";
import { revalidate, useLocation, useNavigate, type RouteSectionProps } from "@solidjs/router";
import { AnalysisMigrationFailed, getIssue, getIssueAt, NoAnalysis, type IssueDetail } from "../api";
import { AnalyseStart } from "../Analyse";
import { getGraph, takePreloaded, type Graph } from "../analysis";
import { at, atString, idAt, parseAt } from "../at";
import { onAnalysis, onPush } from "../live";
import { Failure, reloadOnce } from "../Root";
import { ChunkFailed } from "../router";
import { colors, fonts, media } from "../tokens.stylex";
import { Analysed } from "./Analysed";
import { Canvas, OrderTab } from "./canvas/Canvas";
import { CanvasContext, createCanvasStore, type Snapshot } from "./canvas/store";
import { ClaimsProvider, createClaims } from "./claims";
import { CrumbRow } from "./Crumb";
import { forward, forwardScope } from "./forward";
import { outsideBoxFacet } from "./layout/graph";
import { buildModel, type Model } from "./model";
import { atParam, HISTORY, NavContext, part, pickScope, readScope, selOfScope, type History, type Nav } from "./nav";
import { Panel } from "./Panel";
import { rootOf, trailParam } from "./path/trail";
import { parseState, sameScope, sameSel, scopeString, selString, writeState, type Replacing, type Scope, type Sel, type Tab, type ViewState } from "./state";
import { ui } from "./ui";
import { keepParams, variant } from "./prototype/data";
import { ProtoView } from "./prototype/ProtoView";
import { Switcher } from "./prototype/bits";

/** The phone's view (#186): its own chunk, loaded below 720 px. */
const Phone = lazy(
  () =>
    import("./phone/Phone").catch((e: unknown) => {
      throw new ChunkFailed(`can't load the phone's view: ${String(e)}`);
    }),
  { export: "Phone" },
);

/** Whether the window is a phone's width (below 720 px, the tokens' `media.phone`), as it changes. */
function createPhone(): Accessor<boolean> {
  const q = typeof matchMedia === "function" ? matchMedia(media.phone.replace(/^@media\s*/, "")) : undefined;
  const [on, setOn] = createSignal(q?.matches ?? false);
  onSettled(() => {
    if (!q) return;
    const change = () => setOn(q.matches);
    q.addEventListener("change", change);
    return () => q.removeEventListener("change", change);
  });
  return on;
}

/**
 * The phone's steps (#186): each a browser history entry (nav.ts `entry`), keeping what the canvas
 * and the map showed before it for Back. The phone's map and drawer say what they keep (`keep`).
 */
export interface PhoneSteps {
  /** Makes what follows (this tick) a step of its own, even if the URL doesn't change: `Nav.entry`. */
  step: () => void;
  /** Whether there's a step to go back to. */
  canBack: Accessor<boolean>;
  /** What the map and drawer keep per entry, and how they get it back; undone with the returned function. */
  keep: (k: { snap: () => unknown; restore: (s: unknown) => void }) => () => void;
}

/** What a history entry kept: the canvas, Order's open pills, and on the phone the map's own. */
interface Kept {
  canvas: Snapshot;
  pills: ReadonlySet<string>;
  map?: unknown;
}

/** Path (#184): its own chunk, loaded the first time its tab is on. */
const Path = lazy(
  () =>
    import("./path/Path").catch((e: unknown) => {
      throw new ChunkFailed(`can't load Path: ${String(e)}`);
    }),
  { export: "Path" },
);

/** The PR's detail, as the panel reads it: by id once the tab knows it, else by where it is. */
function readDetail(where: string): Promise<IssueDetail> {
  const a = parseAt(where);
  const id = a && untrack(() => idAt(a));
  return id === undefined ? getIssueAt(where) : getIssue(id);
}

/** Whether an `analysis` push (`owner/name`, number) names the PR at `where`. */
function names(where: string, repo: string, number: number): boolean {
  const p = parseAt(where);
  return p !== undefined && `${repo}#${number}`.toLowerCase() === `${p.owner}/${p.repo}#${p.number}`.toLowerCase();
}

/**
 * The view's history state: where its ← goes back to (the PR panel, with the list's view); the
 * entry's number (`step`) and how many entries it is from where the view opened (`depth`, the
 * phone's ← Back); and the run of steps it was made by, if it was (`stepping`: the next step of
 * the same run replaces it, nav.ts).
 */
type Back = { back?: string; step?: number; depth?: number; stepping?: string };

export function PrView(props: RouteSectionProps) {
  /** The body's moves, once it's there: the tabs switch through them. */
  const [nav, setNav] = createSignal<Nav>();
  const phone = createPhone();
  const where = createMemo(() => atString(at(props.params.owner ?? "", props.params.repo ?? "", props.params.number ?? "")));
  // The first reads are the route preload's, as it started them; any after (a Retry, Show it,
  // another PR) go through the query cache.
  const graph = createMemo(() => untrack(() => takePreloaded(where(), "graph")) ?? getGraph(where()));
  const detail = createMemo(() => untrack(() => takePreloaded(where(), "detail")) ?? readDetail(where()));
  /** Reads the graph afresh: Retry, Show it, an upload accepted while there was none. */
  const reload = () => {
    revalidate(getGraph.keyFor(where()));
    void refresh(graph);
  };
  /** Reads the PR's detail afresh: a Retry of it (the live stream's pushes clear the cache). */
  const reloadDetail = () => {
    revalidate([getIssue.key, getIssueAt.key]);
    void refresh(detail);
  };
  // An `analysis` push naming the PR, or the stream's `reset` (anything read before may be stale,
  // and a push may have been missed): its detail again (the run's state, how far behind, and the
  // PR's analysis, which says when a newer one than the one shown is ready). Never the graph:
  // a newer analysis waits for Show it.
  onSettled(() => {
    const offAnalysis = onAnalysis((a) => {
      if (names(where(), a.repo, a.number)) void refresh(detail);
    });
    const offPush = onPush((p) => {
      if (p.kind === "reset" || p.kind === "roles") void refresh(detail);
    });
    return () => {
      offAnalysis();
      offPush();
    };
  });
  // PROTOTYPE: today's top bar and body, mounted by the variants or (off) as they were.
  const location = useLocation<Back>();
  const topBar = () => (
      <Show when={!phone()}>
        <TopBar where={where()} graph={graph} detail={detail} nav={nav()} />
      </Show>
  );
  const explorers = () => (
      <Errored
        fallback={(err, reset) => (
          <>
            <Show when={phone()}>
              <PhoneStub where={where()} />
            </Show>
            <GraphFailure error={err()} where={where()} detail={detail} reload={reload} reloadDetail={reloadDetail} reset={reset} />
          </>
        )}
      >
        <Loading
          fallback={
            <>
              <Show when={phone()}>
                <PhoneStub where={where()} />
              </Show>
              <div {...stylex.attrs(s.loading)} aria-busy="true" data-perf="view-loading" />
            </>
          }
        >
          {/* One `Body` per PR: another PR's starts with no pill, no note and nothing being left. */}
          <Show when={where()} keyed>
            {(w) => <Body graph={graph} detail={detail} where={w} reload={reload} onNav={setNav} phone={phone} />}
          </Show>
        </Loading>
      </Errored>
  );
  return (
    <div {...stylex.attrs(s.view)} data-perf="pr-view">
      <Show when={!phone()}>
        <Switcher />
      </Show>
      <Show when={!phone() && variant() !== "off"} fallback={<>{topBar()}{explorers()}</>}>
        <ProtoView where={where()} detail={detail} graph={graph} nav={nav} back={prHref(where(), location.state?.back)} explorers={explorers} />
      </Show>
    </div>
  );
}

/** Where the view's ← goes: back to the PR's panel, with the list's view the reader came from. */
function prHref(where: string, back: string | undefined): string {
  const pr = parseAt(where);
  return back ?? `/${pr?.owner}/${pr?.repo}/pull/${pr?.number}`;
}

/**
 * A phone's top bar while the view has nothing else to show (the graph or the phone's chunk
 * loading, or failing, or no analysis yet): the way out, "← #‹n›", as the phone's own bar has it.
 */
function PhoneStub(props: { where: string }) {
  const location = useLocation<Back>();
  const n = () => parseAt(props.where)?.number;
  return (
    <header {...stylex.attrs(s.stub)} data-perf="phone-bar">
      <a href={prHref(props.where, location.state?.back)} {...stylex.attrs(s.back, s.stubBack)} aria-label={`Back to ${parseAt(props.where)?.repo}#${n()}`} data-perf="phone-pr">
        ← #{n()}
      </a>
    </header>
  );
}

function TopBar(props: { where: string; graph: Accessor<Graph>; detail: Accessor<IssueDetail>; nav?: Nav }) {
  const location = useLocation<Back>();
  const pr = () => parseAt(props.where);
  const back = () => prHref(props.where, location.state?.back);
  return (
    <header {...stylex.attrs(s.bar)} data-perf="view-bar">
      <a href={back()} {...stylex.attrs(s.back)} data-perf="view-back">
        ← {pr()?.repo}#{pr()?.number}
      </a>
      <Errored fallback={null}>
        <Loading fallback={<span {...stylex.attrs(s.title)} />}>
          <span {...stylex.attrs(s.title)} data-perf="view-title" title={props.detail().title}>
            {props.detail().title}
          </span>
        </Loading>
      </Errored>
      <Errored fallback={null}>
        <Loading fallback={null}>
          <Analysed graph={props.graph()} detail={props.detail()} />
        </Loading>
      </Errored>
      <span {...stylex.attrs(s.spacer)} />
      <Tabs nav={props.nav} />
    </header>
  );
}

function TabButton(props: { id: Tab; name: string; on: boolean; disabled: boolean; pick: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      id={`pr-view-tab-${props.id}`}
      aria-controls={props.disabled ? undefined : `pr-view-panel-${props.id}`}
      aria-selected={props.on ? "true" : "false"}
      tabindex={props.on ? 0 : -1}
      disabled={props.disabled}
      {...stylex.attrs(s.tab, props.on && s.tabOn)}
      data-perf={`tab-${props.id}`}
      onClick={() => props.pick()}
    >
      {props.name}
    </button>
  );
}

const TABS: readonly { id: Tab; name: string }[] = [
  { id: "canvas", name: "Canvas" },
  { id: "path", name: "Path" },
  { id: "order", name: "Order" },
];

/** Canvas, Path and Order: a switch is a history entry (none until the analysis is in, nor its panels: no `aria-controls` till then). */
function Tabs(props: { nav?: Nav }) {
  const on = (): Tab => (props.nav ? props.nav.state().tab : "canvas");
  /** The arrow keys, Home and End: the next, previous, first or last tab, on and focused. */
  const roam = (e: KeyboardEvent) => {
    const n = TABS.length, at = TABS.findIndex((t) => t.id === on());
    const to = e.key === "ArrowRight" ? (at + 1) % n : e.key === "ArrowLeft" ? (at - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0 || !props.nav || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    props.nav.tab(TABS[to]!.id);
    document.getElementById(`pr-view-tab-${TABS[to]!.id}`)?.focus();
  };
  return (
    <nav role="tablist" aria-label="Explorers" {...stylex.attrs(s.tabs)} onKeyDown={roam}>
      <For each={TABS}>{(t) => <TabButton id={t.id} name={t.name} on={on() === t.id} disabled={!props.nav} pick={() => props.nav?.tab(t.id)} />}</For>
    </nav>
  );
}

/**
 * The graph didn't load: no analysis yet (the empty state, with the start), a migration that
 * failed (its own message), or another failure (Retry). Signed out, to sign in.
 */
function GraphFailure(props: { error: unknown; where: string; detail: Accessor<IssueDetail>; reload: () => void; reloadDetail: () => void; reset: () => void }) {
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
            <p {...stylex.attrs(ui.p)}>
              {props.error instanceof AnalysisMigrationFailed
                ? "beghu couldn't bring this analysis up to its current shape. That's a bug on beghu's side; the analysis is kept as it was."
                : "Couldn't load the analysis"}{" "}
              ·{" "}
              <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} onClick={retry}>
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
      <p {...stylex.attrs(ui.p)}>
        beghu never reads your code. Your own agent does: it checks out the PR, maps its parts, what it's for and where it contradicts itself,
        and uploads the map here. Only you can see it.
      </p>
      {/* The start needs the PR's detail (its run, what to pin): without it, say so, with Retry. */}
      <Errored
        fallback={(err, reset) => (
          <Failure error={err()}>
            <p {...stylex.attrs(ui.p, ui.muted)} role="alert" data-perf="no-analysis-failed">
              Couldn't load the PR's details, so the run can't start from here ·{" "}
              <button
                type="button"
                {...stylex.attrs(ui.pick, ui.pickAccent)}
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

/** How many entries' snapshots a page keeps for Back. */
const KEPT = 200;

/** Below this width the panel goes under the canvas. */
const NARROW = 900;
/** The narrowest either side of the divider may be. */
const MIN_SIDE = 320;
const DIVIDER = 4;
/** Where this device keeps the panel's width. */
const WIDTH_KEY = "beghu.pr-view-panel";

function readWidth(): number | undefined {
  try {
    const v = Number(localStorage.getItem(WIDTH_KEY));
    return v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}

function writeWidth(w: number | undefined): void {
  try {
    if (w === undefined) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(w));
  } catch {
    // Kept for this page only.
  }
}

/** The analysis on screen: the canvas and the panel, the newer-analysis pill, and the URL's state. */
function Body(props: { graph: Accessor<Graph>; detail: Accessor<IssueDetail>; where: string; reload: () => void; onNav: (nav: Nav | undefined) => void; phone: Accessor<boolean> }) {
  const location = useLocation<Back>();
  const navigate = useNavigate();
  const model = createMemo(() => buildModel(props.graph()));
  const claims = createClaims(() => model().g.claimsUrl);
  /** Boxes' default for outside systems in this analysis, which the URL leaves out. */
  const outside = createMemo(() => outsideBoxFacet(model().a.facets));
  // An entry pushed with the same URL (an open, a fold: nav.ts) leaves the state as it was.
  const search = createMemo(() => location.search);
  const st = createMemo(() => parseState(search(), outside()));

  /** The analysis being left by Show it: the focus's and the scope's places are kept against it. */
  const [leaving, setLeaving] = createSignal<Model>();
  /**
   * The forwarding note on screen, with the URL's `sel` and `at` it was made from and the ones it
   * forwarded to: it stays while the URL says either, and goes with the next pick, or when Back or
   * Forward moves the URL anywhere else.
   */
  const [note, setNote] = createSignal<{ text: string; from: string; to: string }>();
  /**
   * A newer analysis than the one shown: its ID, from the `analysis` push, or from the PR's
   * detail, read again on the stream's `reset` (a push missed while the stream was down).
   */
  const [newer, setNewer] = createSignal<string>();
  /** The URL's focus and scope, as one string: what the note was made from. */
  const placeKey = (sel: Sel | undefined, at: Scope | undefined) => `${sel ? selString(sel) : ""}\u0000${at ? scopeString(at) : ""}`;
  const urlPlace = createMemo(() => placeKey(st().sel, st().at));
  createEffect(urlPlace, (now) => {
    const n = untrack(note);
    if (n && now !== n.from && now !== n.to) setNote(undefined);
  });

  const forwarded = createMemo(() => forward(st().sel, model(), leaving()));
  const sel = createMemo(() => forwarded().sel, { equals: sameSel });
  const forwardedAt = createMemo(() => forwardScope(st().at, model(), leaving()));
  const scope = createMemo(() => readScope(forwardedAt().at, sel(), model()), { equals: sameScope });

  // A focus or scope this analysis doesn't have went where `carried` says: the URL says so too
  // (in place of its entry), and the note says why: one note when both name the same purpose.
  createEffect(
    () => [forwarded(), forwardedAt()] as const,
    ([f, a]) => {
      untrack(() => {
        const was = st();
        if (leaving()) setLeaving(undefined);
        if (sameSel(was.sel, f.sel) && sameScope(was.at, a.at)) return;
        const same = was.at?.kind === "purpose" && was.sel?.kind === "purpose" && was.sel.ids.length === 1 && was.sel.ids[0] === was.at.id;
        const text = [f.note, same ? undefined : a.note].filter((x) => x !== undefined).join(" · ");
        if (text) setNote({ text, from: placeKey(was.sel, was.at), to: placeKey(f.sel, a.at && atParam(a.at, f.sel, model())) });
        go({ ...was, sel: f.sel, at: a.at }, HISTORY.setting);
      });
    },
  );

  // The history (nav.ts): the entry on screen (its step, as its history state has it), what each
  // entry kept as it was left (the canvas's snapshot, and the phone's map's), and the entry begun
  // this tick: the URL's change that follows pushes it, or at the tick's end, if none does, it
  // pushes the same URL (two writes in one tick, a push and a replace, would be one to the
  // router).
  let entry: Back = untrack(() => location.state) ?? {};
  let seq = Date.now();
  const kept = new Map<number, Kept>();
  let keeper: { snap: () => unknown; restore: (s: unknown) => void } | undefined;
  /** The entry begun this tick, not pushed yet. */
  let pending: Back | undefined;
  const [depth, setDepth] = createSignal(entry.depth ?? 0);
  /** What the entry being left showed, for Back (or Forward) to it. */
  const keep = () => kept.set(entry.step ?? 0, { canvas: untrack(() => canvas.snapshot()), pills: canvas.order.snapshot(), map: keeper?.snap() });
  /**
   * A new entry: kept what the one being left showed; its state carries the view's ←. The entries
   * after the one being left are gone from the browser's history (steps grow with time), and only
   * the latest `KEPT` are kept: one further back draws its scope's kept drawing, as after a reload.
   */
  const newEntry = (): Back => {
    keep();
    const from = entry.step ?? 0;
    for (const k of [...kept.keys()]) if (k > from) kept.delete(k);
    if (kept.size > KEPT) for (const k of [...kept.keys()].sort((a, b) => a - b).slice(0, kept.size - KEPT)) kept.delete(k);
    entry = { back: untrack(() => location.state)?.back, step: ++seq, depth: (entry.depth ?? 0) + 1 };
    setDepth(entry.depth!);
    return entry;
  };
  // Back or Forward to another entry: what it kept, if this page made it, never an entry of its
  // own. Before the canvas's store, so its own effects see the canvas as restored. An entry with
  // nothing kept (Back after a reload) draws its scope's kept drawing or start (canvas/store.ts).
  createEffect(
    () => location.state?.step ?? 0,
    (step) => {
      if (step === (entry.step ?? 0)) return;
      untrack(() => {
        keep();
        entry = location.state ?? {};
        setDepth(entry.depth ?? 0);
        const k = kept.get(step);
        if (!k) return;
        canvas.restore(k.canvas);
        canvas.order.restore(k.pills);
        keeper?.restore(k.map);
      });
    },
  );

  /** Path's tab has been on: it stays mounted (hidden under the canvas), keeping its ✓ marks. */
  const [pathShown, setPathShown] = createSignal(false);

  /**
   * The state last written this tick: the URL's own shows it only once the write settles, so a
   * second move in the same tick builds on this, not on the state the first replaced.
   */
  let written: ViewState | undefined;
  const latest = () => written ?? st();
  /** The focus and the scope as last written this tick (`latest`), else the URL's, forwarded. */
  const selNow = () => (written ? written.sel : untrack(sel));
  const scopeNow = () => (written ? readScope(written.at, written.sel, untrack(model)) : untrack(scope));
  /** Writes `next` to the URL as `how` says (nav.ts `HISTORY`); `stepping` names a run of steps. */
  const go = (next: ViewState, how: History, stepping?: string) => {
    if (!written) queueMicrotask(() => (written = undefined));
    written = next;
    const url = untrack(() => keepParams(location.pathname + writeState({ ...next, at: atParam(next.at, next.sel, untrack(model)) }, untrack(outside))));
    // An entry begun this tick pushes with the URL's change.
    if (pending) {
      const st = pending;
      pending = undefined;
      return navigate(url, { scroll: false, state: st });
    }
    if (how === "stepping") how = stepping !== undefined && location.state?.stepping === stepping ? "replace" : "entry";
    if (url === location.pathname + location.search) return;
    if (how === "entry") {
      const st = newEntry();
      if (stepping !== undefined) st.stepping = stepping;
      return navigate(url, { scroll: false, state: st });
    }
    navigate(url, { replace: true, scroll: false, state: location.state });
  };
  /**
   * A focus set outside Path, once Path has been shown, with no `path=`: the trail it shows (rooted
   * at the focus being left) is written out, so Path keeps it rather than re-rooting (§6).
   */
  const keepTrail = (to: Sel | undefined): string | undefined => {
    const now = latest();
    if (now.path !== undefined || !untrack(pathShown)) return now.path;
    const was = selNow();
    return sameSel(was, to) ? undefined : trailParam({ root: rootOf(was), picks: [] }, to);
  };
  /** The tab a pick of `to` shows: Order for a step (#219 §5), in the pick's entry; else the tab on. */
  const tabFor = (to: Sel | undefined, now: ViewState): ViewState => (to?.kind === "step" && now.tab !== "order" ? toTab(now, "order") : now);
  /** Moves the focus to `to` and the scope to `at`. */
  const focus = (to: Sel | undefined, at: Scope, how: History, stepping?: string) => {
    setNote(undefined);
    const now = latest();
    if (sameSel(to, selNow()) && sameScope(at, scopeNow()) && tabFor(to, now) === now) return;
    go({ ...tabFor(to, now), path: keepTrail(to), sel: to, at }, how, stepping);
  };
  /**
   * What Order was left with (its scenario and open chapters, which the URL writes only under
   * Order): coming back to its tab brings them back, however it was left (its tab, a step's
   * crumb, Back).
   */
  let orderLeft: Pick<ViewState, "scenario" | "chapter"> = {};
  createEffect(st, (now) => {
    if (now.tab === "order") orderLeft = { scenario: now.scenario, chapter: now.chapter };
  });
  /** `now` on tab `tab`: leaving Order keeps its scenario and chapters for later, coming back restores them. */
  const toTab = (now: ViewState, tab: Tab): ViewState => {
    if (now.tab === "order") orderLeft = { scenario: now.scenario, chapter: now.chapter };
    return tab === "order" ? { ...now, ...orderLeft, tab } : { ...now, tab };
  };

  const nav: Nav = {
    state: st,
    sel,
    scope,
    model,
    select: (to, stepping) => focus(to, pickScope(to, scopeNow(), untrack(model), (s) => canvas.draws(s)), stepping === undefined ? HISTORY.focus : HISTORY.stepping, stepping),
    clear: () => {
      const at = scopeNow();
      focus(selOfScope(at), at, HISTORY.focus);
    },
    scopeTo: (at) => focus(selOfScope(at), at, HISTORY.scope),
    order: (scenario, k) => {
      setNote(undefined);
      const at = scopeNow();
      const now = toTab(latest(), "order");
      const first = untrack(model).a.scenarios[0]?.id;
      const id = scenario === first ? undefined : scenario.replace(/^scenario:/, "");
      // Only chapter `k` folded, of the ones open on the same scenario; else all folded.
      const chapter = k === undefined || now.scenario !== id ? undefined : (now.chapter ?? "").split(",").filter((x) => x && x !== String(k + 1)).join(",") || undefined;
      go({ ...now, scenario: id, chapter, sel: selOfScope(at), at }, HISTORY.focus);
    },
    codeView: (id) => focus(part(id), { kind: "code" }, HISTORY.scope),
    rescope: (at) => {
      // Not over a move made this tick: the canvas looks again once it lands.
      if (!written && !sameScope(at, untrack(scope))) go({ ...st(), at }, HISTORY.setting);
    },
    tab: (tab: Tab) => {
      const now = latest();
      if (tab === now.tab) return;
      // Path's trail, if it has one, rides along; back on Path, a focus it doesn't show leaves it as
      // it is, offering to start there (path/Path.tsx).
      go({ ...toTab(now, tab), at: scopeNow() }, HISTORY.tab);
    },
    walk: (path, to, replace = false) => {
      setNote(undefined);
      const at = pickScope(to, scopeNow(), untrack(model), (s) => canvas.draws(s));
      go({ ...tabFor(to, latest()), path, sel: to, at }, replace ? HISTORY.setting : HISTORY.focus);
    },
    startPath: () => {
      // The trail rooted at the focus (no `path=`), the scope kept: the focus isn't a pick.
      setNote(undefined);
      go({ ...latest(), at: scopeNow(), path: undefined }, HISTORY.startPath);
    },
    set: (key: Replacing, value: string | undefined) => go({ ...latest(), at: scopeNow(), [key]: value }, HISTORY.setting),
    setAll: (values, push = false) => {
      if ("sel" in values) setNote(undefined);
      const at = scopeNow();
      // No focus is the scope's own (a purpose's, the unclaimed parts'), as a background click's.
      const sel = "sel" in values ? { sel: values.sel ?? selOfScope(at) } : {};
      go({ ...latest(), at, ...values, ...sel }, push ? HISTORY.depth : HISTORY.setting);
    },
    entry: () => {
      if (pending) return;
      const st = (pending = newEntry());
      queueMicrotask(() => {
        if (pending !== st) return;
        pending = undefined;
        navigate(untrack(() => keepParams(location.pathname + location.search)), { scroll: false, state: st });
      });
    },
  };
  const steps: PhoneSteps = {
    step: nav.entry,
    canBack: () => depth() > 0,
    keep: (k) => {
      keeper = k;
      return () => {
        if (keeper === k) keeper = undefined;
      };
    },
  };
  onSettled(() => {
    props.onNav(nav);
    return () => props.onNav(undefined);
  });
  const onPath = () => st().tab === "path";
  createEffect(onPath, (on) => {
    if (on) setPathShown(true);
  });

  const canvas = createCanvasStore(nav, props.phone);

  // A link from before Order was a tab (`lens=order`, read as `tab=order` or dropped: state.ts)
  // says so in the URL too, in place of its entry.
  createEffect(
    () => new URLSearchParams(search()).get("lens") === "order",
    (old) => {
      if (old) untrack(() => go(latest(), HISTORY.setting));
    },
  );

  // An `analysis` push naming this PR with another analysis than the one shown: a newer upload.
  onSettled(() =>
    onAnalysis((a) => {
      if (a.analysis !== undefined && names(props.where, a.repo, a.number) && a.analysis !== untrack(model).g.id) setNewer(a.analysis);
    }),
  );
  createEffect(
    () => model().g.id,
    (id) => {
      if (untrack(newer) === id) setNewer(undefined);
    },
  );

  const showIt = () => {
    setLeaving(untrack(model));
    setNewer(undefined);
    props.reload();
  };

  // The panel's width, kept on this device, and the divider that sets it.
  const [preferred, setPreferred] = createSignal(readWidth());
  const [room, setRoom] = createSignal(0);
  const [narrow, setNarrow] = createSignal(false);
  const width = () => {
    const total = room() - DIVIDER;
    const want = preferred() ?? Math.max(MIN_SIDE, total * 0.4);
    return Math.round(Math.max(MIN_SIDE, Math.min(want, total - MIN_SIDE)));
  };
  let row!: HTMLDivElement;
  onSettled(() => {
    const ro = new ResizeObserver(() => {
      setRoom(row.clientWidth);
      setNarrow(window.innerWidth < NARROW);
    });
    ro.observe(row);
    setRoom(row.clientWidth);
    setNarrow(window.innerWidth < NARROW);
    const onStorage = (e: StorageEvent) => {
      if (e.key === WIDTH_KEY) setPreferred(readWidth());
    };
    window.addEventListener("storage", onStorage);
    return () => {
      ro.disconnect();
      window.removeEventListener("storage", onStorage);
    };
  });
  const drag = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const right = row.getBoundingClientRect().right;
    const move = (m: PointerEvent) => setPreferred(right - m.clientX);
    const done = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", done);
      handle.removeEventListener("pointercancel", done);
      writeWidth(width());
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", done);
    handle.addEventListener("pointercancel", done);
  };

  return (
    <NavContext value={nav}>
      <CanvasContext value={canvas}>
      <ClaimsProvider read={claims}>
        <Show when={!props.phone()}>
          <CrumbRow />
        </Show>
        <div ref={row} {...stylex.attrs(s.body)} data-perf="view-body" data-analysis={model().g.id}>
          <Errored fallback={null}>
            <Loading fallback={null}>
              <DetailSaysNewer detail={props.detail} model={model} newer={setNewer} />
            </Loading>
          </Errored>
          <Show when={newer()}>
            <div {...stylex.attrs(s.newer)} role="status" data-perf="newer">
              A newer analysis is ready
              <button type="button" {...stylex.attrs(s.newerButton)} onClick={showIt}>
                Show it
              </button>
            </div>
          </Show>
          <Show when={props.phone()}>
            <Errored
              fallback={(err, reset) => (
                <div {...stylex.attrs(s.phoneSlot)}>
                  <PhoneStub where={props.where} />
                  <ChunkFailure what="the phone's view" perf="phone-failed" error={err()} reset={reset} />
                </div>
              )}
            >
              <Loading
                fallback={
                  <>
                    <PhoneStub where={props.where} />
                    <div {...stylex.attrs(s.loading)} aria-busy="true" data-perf="phone-loading" />
                  </>
                }
              >
                <Phone steps={steps} where={props.where} graph={props.graph} detail={props.detail} note={note()?.text} dismiss={() => setNote(undefined)} Analysed={Analysed} />
              </Loading>
            </Errored>
          </Show>
          <Show when={!props.phone()}>
          <div {...stylex.attrs(s.canvasSlot)} role="tabpanel" id="pr-view-panel-canvas" aria-labelledby="pr-view-tab-canvas" hidden={st().tab !== "canvas"}>
            <Canvas shown={() => st().tab === "canvas"} />
          </div>
          {/* Always there for its tab's `aria-controls`; Order itself only while its tab is on. */}
          <div {...stylex.attrs(s.canvasSlot)} role="tabpanel" id="pr-view-panel-order" aria-labelledby="pr-view-tab-order" hidden={st().tab !== "order"} data-perf="order-slot">
            <Show when={st().tab === "order"}>
              <OrderTab />
            </Show>
          </div>
          {/* Always there for its tab's `aria-controls`; Path itself only once its tab has been on. */}
          <div {...stylex.attrs(s.canvasSlot)} role="tabpanel" id="pr-view-panel-path" aria-labelledby="pr-view-tab-path" hidden={!onPath()} data-perf="path-slot">
            <Show when={pathShown() || onPath()}>
              <Errored fallback={(err, reset) => <ChunkFailure what="Path" perf="path-failed" error={err()} reset={reset} />}>
                <Loading fallback={<div {...stylex.attrs(s.loading)} aria-busy="true" data-perf="path-loading" />}>
                  <Path shown={onPath} />
                </Loading>
              </Errored>
            </Show>
          </div>
          <Show when={!narrow()}>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the panel"
              aria-valuemin={MIN_SIDE}
              aria-valuemax={Math.max(MIN_SIDE, room() - DIVIDER - MIN_SIDE)}
              aria-valuenow={width()}
              title="Drag to resize; double-click to reset"
              {...stylex.attrs(s.divider)}
              onPointerDown={drag}
              onDblClick={() => {
                setPreferred(undefined);
                writeWidth(undefined);
              }}
            />
          </Show>
          <aside aria-label="Details" {...stylex.attrs(s.panel, narrow() ? s.panelNarrow : s.panelWidth(width()))}>
            <Panel note={note()?.text} dismiss={() => setNote(undefined)} />
          </aside>
          </Show>
        </div>
      </ClaimsProvider>
      </CanvasContext>
    </NavContext>
  );
}

/**
 * A chunk of the view's (Path's, the phone's) didn't load: the URL reloads once (a deploy that
 * replaced the build is the usual cause), then it says so, with Retry.
 */
function ChunkFailure(props: { what: string; perf: string; error: unknown; reset: () => void }) {
  const location = useLocation();
  const chunk = untrack(() => props.error instanceof ChunkFailed);
  const reloading = chunk && reloadOnce(location.pathname + location.search + location.hash);
  return (
    <Failure error={props.error}>
      <Show when={!reloading}>
        <div {...stylex.attrs(s.failed)} role="alert" data-perf={props.perf}>
          <p {...stylex.attrs(ui.p)}>
            Couldn't load {props.what}
            {chunk ? "; beghu may have been updated" : ""} ·{" "}
            <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} onClick={() => props.reset()}>
              Retry
            </button>
          </p>
        </div>
      </Show>
    </Failure>
  );
}

/**
 * The PR's detail says its analysis is newer than the one shown (an upload whose push this tab
 * missed): the pill. Only a newer one, so a detail read before Show it never offers the older.
 */
function DetailSaysNewer(props: { detail: Accessor<IssueDetail>; model: Accessor<Model>; newer: (id: string) => void }) {
  createEffect(
    () => {
      const a = props.detail().pr?.analysis;
      const g = props.model().g;
      return a && a.id !== g.id && a.createdAt >= g.createdAt ? a.id : undefined;
    },
    (id) => {
      if (id !== undefined) props.newer(id);
    },
  );
  return null;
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
    paddingBlock: 3,
    paddingInline: 10,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontSize: 12,
    fontWeight: 600,
  },
  tabOn: { backgroundColor: { default: colors.selected, ":hover": colors.selected }, color: { default: colors.fg, ":hover": colors.fg } },
  loading: { flexGrow: 1 },
  stub: {
    paddingInline: 12,
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    fontFamily: fonts.ui,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: 44,
  },
  stubBack: { fontSize: 14 },
  phoneSlot: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0 },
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
  body: {
    display: "flex",
    flexDirection: { default: "row", [media.stacked]: "column" },
    flexGrow: 1,
    position: "relative",
    minHeight: 0,
  },
  canvasSlot: { flexBasis: 0, flexGrow: 1, minHeight: 0, minWidth: 0 },
  divider: {
    backgroundColor: { default: colors.line, ":hover": colors.accent },
    cursor: "col-resize",
    flexShrink: 0,
    width: 4,
  },
  panel: { backgroundColor: colors.bg, flexShrink: 0, minHeight: 0, overflowY: "auto", },
  panelWidth: (w: number) => ({ width: w }),
  panelNarrow: { flexBasis: 0, flexGrow: 1, borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1 },
  newer: {
    borderRadius: 999,
    gap: 10,
    paddingBlock: 6,
    paddingInline: 14,
    alignItems: "center",
    backgroundColor: colors.accentBg,
    boxShadow: `0 4px 14px ${colors.popShadow}`,
    color: colors.accentFg,
    display: "flex",
    fontFamily: fonts.ui,
    fontSize: 13,
    position: "absolute",
    transform: "translateX(-50%)",
    zIndex: 5,
    left: "50%",
    top: 12,
  },
  newerButton: {
    borderColor: colors.accentFg,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 10,
    backgroundColor: "transparent",
    color: colors.accentFg,
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 600,
  },
});
