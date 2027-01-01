// The Canvas, Path and Order tabs of the PR view (View.tsx), with what they share: the analysis's
// graph and its failures, the crumb, the panel, and the state in the URL. A chunk loaded the first
// time one of them is on; from then on it stays mounted, hidden while Files is on, so the canvas
// comes back as it was.
//
// - The graph failing: a boundary of their own replaces the canvas and the panel with the error and
//   Retry; the top bar and Files stay. No analysis (`NoAnalysis`): a centred empty state with
//   the start; the `analysis` push that says an upload was accepted loads it.
//   `AnalysisMigrationFailed`: its own message.
// - A newer upload while it's open: an accent pill, "A newer analysis is ready · Show it", never
//   swapped by itself. Show it refetches the graph and claims and keeps the reader's place where
//   the selection's ID survives (forward.ts), else the level above.
// - The canvas (canvas/, slice 8) beside the panel, which follows the selection and is resizable
//   as the issue panel is. The canvas's state (its opens and folds, the drawing) belongs to the
//   body, so the panel reads the same drawing (canvas/store.ts).
// - Canvas, Path (#184) and Order (#219 §5, the order of actions, once a lens): a switch between
//   them is a history entry, and the panel never changes on one. Each is a chunk of its
//   own, loaded the first time its tab is on. Canvas and Path stay mounted once shown, hidden
//   while another is on, so the canvas keeps its pan and zoom and Path its ✓ marks; Order is
//   mounted only while it's on, and the canvas's drawing isn't under it (they share the canvas's
//   keys: canvas/Canvas.tsx), each one's working state in the canvas's store. A step picked from
//   outside Order (the panel, a conflict, Path) switches to Order in the same entry; a cold link to
//   a step with no `tab` stays on the canvas, and leaving Order keeps the step as the focus.
//   `scenario` and `chapter` are written only under Order: leaving it (by a tab, a crumb or Back)
//   and coming back by its tab brings back the ones it was last shown with. An old link's `lens=order` (state.ts) is rewritten
//   in place of its entry. The canvas's entries carry `path=` only while Path has a trail worth restoring (a
//   pick, or a root other than the focus's: path/trail.ts `trailParam`), and once Path has been
//   shown a focus set elsewhere writes the trail's root out, so Path keeps it (#219 §6).
// - Moving around (#219, nav.ts): the scope (`at`) and the focus (`sel`) are the URL's, forwarded
//   to the analysis shown (forward.ts: an old link, a restored entry, Show it; one note when both
//   name the same purpose). The history is one model at every width, nav.ts's table: each entry
//   keeps, as it's left, the canvas's snapshot and Order's open pills (and on the phone the map's
//   view and the drawer), and Back or Forward restores it with the focus, never pushing. A new
//   entry drops what the entries after it kept (the browser has dropped them), and a page keeps
//   the latest 200; one further back draws as after a reload. A move reads the focus and the
//   scope through any write made earlier in its tick. The panel's "← ‹place›"
//   (`Nav.came`) went: the browser's Back is that link. `depth` stays for the phone's ← Back.
// - The crumb (#219 §3, Crumb.tsx): one row under the top bar's tabs, on all three, the view's
//   one way up (Scope › Focus); its scope crumbs (`Nav.scopeTo`) and a step's scenario and chapter
//   (`Nav.order`) are new entries. On a phone it's the drawer's (phone/Phone.tsx).
// - On a page (../pages.ts: below 900 px, or a phone on its side), the phone's view (#186,
//   phone/Phone.tsx, its own chunk): one screen, the canvas as a map under a drawer holding Path's
//   column (Elements) and the panel (Details), with its own top bar in place of this one. The
//   window picks the layout: crossing swaps them, the scope, the focus, the settings, what's open
//   and the map's place kept (canvas/store.ts). With a mouse the app's hint line stays. While the graph or the phone's chunk loads, or
//   either fails (no analysis among them), a page gets a bar with the way out, "← #‹n›" to the
//   PR's panel (`PhoneStub`): the app's header isn't shown on the view's page (Root.tsx).
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Errored, lazy, Loading, onSettled, Show, untrack, type Accessor } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import type { IssueDetail } from "../api";
import type { Graph } from "../analysis";
import { onAnalysis } from "../live";
import { colors, fonts, media } from "../tokens.stylex";
import { Analysed } from "./Analysed";
import { OrderTab } from "./canvas/OrderTab";
import { CanvasContext, createCanvasStore, type Snapshot } from "./canvas/store";
import { ClaimsProvider, createClaims } from "./claims";
import { chunk, ChunkFailure, names, nextStep, PhoneStub, type Back } from "./common";
import { CrumbRow } from "./Crumb";
import { forward, forwardScope } from "./forward";
import { outsideBoxFacet } from "./layout/graph";
import { buildModel, type Model } from "./model";
import { atParam, HISTORY, NavContext, part, pickScope, readScope, selOfScope, type History, type Nav } from "./nav";
import { Panel } from "./Panel";
import { rootOf, trailParam } from "./path/trail";
import { parseState, sameScope, sameSel, scopeString, selString, writeState, type Replacing, type Scope, type Sel, type Tab, type ViewState } from "./state";

export { Analysed };

/** The phone's view (#186): its own chunk, loaded on a page. */
const Phone = lazy(chunk("the phone's view", () => import("./phone/Phone")), { export: "Phone" });

/**
 * The phone's steps (#186): each a browser history entry (nav.ts `entry`), keeping what the canvas
 * and the map showed before it for Back. The phone's map and drawer say what they keep (`keep`).
 */
export interface PhoneSteps {
  /** Makes what follows (this tick) a step of its own, even if the URL doesn't change: `Nav.entry`. */
  step: () => void;
  /** Whether there's a step to go back to. */
  canBack: Accessor<boolean>;
  /** The map and drawer as they were when the window last left their layout, for them to come back to. */
  left: { drawer?: unknown };
  /** What the map and drawer keep per entry, and how they get it back; undone with the returned function. */
  keep: (k: { snap: () => unknown; restore: (s: unknown) => void }) => () => void;
}

/** What a history entry kept: the canvas, Order's open pills, and on the phone the map's own. */
interface Kept {
  canvas: Snapshot;
  pills: ReadonlySet<string>;
  map?: unknown;
}

/** The canvas's drawing: its own chunk, loaded the first time its tab is on. */
const Canvas = lazy(chunk("the canvas", () => import("./canvas/Canvas")), { export: "Canvas" });

/** Path (#184): its own chunk, loaded the first time its tab is on. */
const Path = lazy(chunk("Path", () => import("./path/Path")), { export: "Path" });

/** What shows in their place when the graph didn't load, no analysis yet included: its own chunk, as most opens never need it. */
const GraphFailure = lazy(chunk("the PR view's failures", () => import("./NoGraph")), { export: "GraphFailure" });

/** What the shell gives them: its reads of the graph and the PR, and what it hears back. */
export interface ExplorersProps {
  where: string;
  graph: Accessor<Graph>;
  detail: Accessor<IssueDetail>;
  /** Reads the graph afresh: Retry, Show it, an upload accepted while there was none. */
  reload: () => void;
  /** Reads the PR's detail afresh: a Retry of it. */
  reloadDetail: () => void;
  /** The moves, once the analysis is shown: the tabs switch through them. */
  onNav: (nav: Nav | undefined) => void;
  phone: Accessor<boolean>;
  /** The file Files last showed of this PR. */
  lastFile: () => string | undefined;
}

export function Explorers(props: ExplorersProps) {
  return (
    <Errored
      fallback={(err, reset) => (
        <>
          <Show when={props.phone()}>
            <PhoneStub where={props.where} />
          </Show>
          <Errored fallback={(broken, again) => <ChunkFailure what="the analysis" perf="view-failed" error={broken()} reset={again} />}>
            <Loading fallback={<div {...stylex.attrs(s.loading)} aria-busy="true" />}>
              <GraphFailure error={err()} where={props.where} detail={props.detail} reload={props.reload} reloadDetail={props.reloadDetail} reset={reset} />
            </Loading>
          </Errored>
        </>
      )}
    >
      <Loading
        fallback={
          <>
            <Show when={props.phone()}>
              <PhoneStub where={props.where} />
            </Show>
            <div {...stylex.attrs(s.loading)} aria-busy="true" data-perf="view-loading" />
          </>
        }
      >
        {/* One `Body` per PR: another PR's starts with no pill, no note and nothing being left. */}
        <Show when={props.where} keyed>
          {(w) => <Body {...props} where={w} />}
        </Show>
      </Loading>
    </Errored>
  );
}

/** How many entries' snapshots a page keeps for Back. */
const KEPT = 200;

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
function Body(props: ExplorersProps) {
  const location = useLocation<Back>();
  const navigate = useNavigate();
  const model = createMemo(() => buildModel(props.graph()));
  const claims = createClaims(() => model().g.claimsUrl);
  /** Boxes' default for outside systems in this analysis, which the URL leaves out. */
  const outside = createMemo(() => outsideBoxFacet(model().a.facets));
  // An entry pushed with the same URL (an open, a fold: nav.ts) leaves the state as it was.
  const search = createMemo(() => location.search);
  // On a page there's no Files yet: its tab is the map's.
  const st = createMemo((): ViewState => {
    const now = parseState(search(), outside());
    return now.tab === "files" && props.phone() ? { ...now, tab: "canvas", file: undefined, line: undefined } : now;
  });
  /** The tab of these that's on; under Files, the one that was. */
  const on = createMemo((was?: Tab): Tab => (st().tab === "files" ? (was ?? "canvas") : st().tab));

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
    entry = { back: untrack(() => location.state)?.back, step: nextStep(), depth: (entry.depth ?? 0) + 1 };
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

  /** The canvas's tab has been on: it stays mounted (hidden under Path), keeping its pan and zoom. */
  const canvasShown = createMemo((was?: boolean) => was || on() === "canvas");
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
    const url = location.pathname + writeState({ ...next, at: atParam(next.at, next.sel, untrack(model)) }, untrack(outside));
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
    const next = { ...now, tab, file: tab === "files" ? props.lastFile() : undefined, line: undefined };
    return tab === "order" ? { ...next, ...orderLeft } : next;
  };

  const nav: Nav = {
    state: st,
    on,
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
        navigate(location.pathname + location.search, { scroll: false, state: st });
      });
    },
  };
  const steps: PhoneSteps = {
    step: nav.entry,
    canBack: () => depth() > 0,
    left: {},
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
  const onPath = () => on() === "path";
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
  /** The room there is. Under Files there's none, and the last one there was stands. */
  const measure = () => {
    if (row.clientWidth > 0) setRoom(row.clientWidth);
  };
  const width = () => {
    const total = room() - DIVIDER;
    const want = preferred() ?? Math.max(MIN_SIDE, total * 0.4);
    return Math.round(Math.max(MIN_SIDE, Math.min(want, total - MIN_SIDE)));
  };
  let row!: HTMLDivElement;
  onSettled(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    measure();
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
          <div {...stylex.attrs(s.canvasSlot)} role="tabpanel" id="pr-view-panel-canvas" aria-labelledby="pr-view-tab-canvas" hidden={on() !== "canvas"}>
            {/* Once the panel has its width: the canvas places its drawing in the room it finds. */}
            <Show when={canvasShown() && room() > 0}>
              <Errored fallback={(err, reset) => <ChunkFailure what="the canvas" perf="canvas-failed" error={err()} reset={reset} />}>
                <Loading fallback={<div {...stylex.attrs(s.loading)} aria-busy="true" data-perf="canvas-loading" />}>
                  <Canvas shown={() => on() === "canvas"} />
                </Loading>
              </Errored>
            </Show>
          </div>
          {/* Always there for its tab's `aria-controls`; Order itself only while its tab is on. */}
          <div {...stylex.attrs(s.canvasSlot)} role="tabpanel" id="pr-view-panel-order" aria-labelledby="pr-view-tab-order" hidden={on() !== "order"} data-perf="order-slot">
            <Show when={on() === "order"}>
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
          <aside aria-label="Details" {...stylex.attrs(s.panel, s.panelWidth(width()))}>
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
  loading: { flexGrow: 1 },
  phoneSlot: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0 },
  body: {
    display: "flex",
    flexDirection: { default: "row", [media.pages]: "column" },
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
