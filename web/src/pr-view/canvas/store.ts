// The canvas's state, owned by the view's body so the panel reads the same drawing (the Group
// panel's groups, what a hover on the panel lights): the settings from the URL, the canvas's own
// opens and folds with their ← Back steps, the no-lines grid's toggle, and the scene laid out from
// them. Opens and folds are the canvas's (never in the URL, slice 7): each is one Back step that
// says what it undoes; Start over returns to the starting state (layout A, columns open, parts
// folded); a selection's change opens down to it when it's inside a folded block (one Back step).
//
// The fold (#183): while the panel stands on the whole PR, a purpose or the unclaimed parts, the
// canvas draws that place's fold plan (fold.ts), made once per place and lens; its opens and
// folds lay over the plan, Start over returns to it, and standing on another place starts afresh
// (a fresh Back history), as does another lens. Picking a part, a line or anything else keeps the
// canvas as it is when the fold draws it. A pick of a part the fold draws only inside a rest
// block, a folded group or a closed block (from the panel, a conflict, the next level, a cold
// `?sel=part:…`) opens the fold down to it, one Back step: the blocks it sits in open, a group
// holding one of them unfolds, and a part in a rest block is pulled out of it, a block of its own
// in that frame. A pick of a line the fold doesn't draw does the same for its two ends. A part the
// fold can't draw at all (one the lens leaves out, or inside a part outside the diff) is shown in
// the code view instead, as "Code view at" does. "Code view at ‹part›" (or a double-click on a
// part with nothing inside) leaves the fold for layout A opened down to that part; "← Back to
// ‹place›" returns to the fold as it was, as does picking that place in the panel (another place
// starts afresh). It starts on the PR's fold when the analysis has purposes, else in layout A
// (the fallback, `unbacked`); the order lens (slice 11) keeps its own drawing.
//
// On a phone (#186, below 720 px) the fold plan's budget is 8 blocks, and the PR starts folded to
// groups in layout A, never on the PR's fold plan (nor when `unbacked`): standing on the PR again
// returns there. Crossing 720 px (a phone turned, a window resized) starts the canvas afresh for
// the selection only while it's still at its start for the width it was at; otherwise the
// reader's opens and folds are kept, a fold on the plan it was drawn with (the mode's `budget`).
// The phone's history keeps the canvas's state per browser history entry (`snapshot`, `restore`).
//
// Show it (a newer analysis) rebases the canvas onto it, with a fresh Back history: under the
// fold, the new analysis's plan for the place (the PR's if the place went), with the reader's own
// opens and closes of the old plan, and the parts a pick pulled out, that still name a part kept;
// in layout A, the opens that still name a part. If the new analysis can't fold (`unbacked`), the canvas goes to layout A. Only the
// shown analysis's plans are kept. What the panel lights goes with every change of the selection.
import { createContext, createEffect, createMemo, createSignal, onCleanup, untrack, useContext, type Accessor } from "solid-js";
import type { Node } from "../../bindings/analysis";
import { columnGroup } from "../layout/graph";
import type { Layout } from "../layout/types";
import type { Model } from "../model";
import { part, type Nav } from "../nav";
import { drawnFolders } from "../Panel";
import { selString, type Sel } from "../state";
import { placeOf, purposesOf, samePlace, selOfPlace, type Place } from "../purposes";
import { createOrderState, type OrderState } from "../order/state";
import { FOLD_BUDGET, isFoldOut, PHONE_FOLD_BUDGET, planOf, planState, type FoldInput, type FoldPlan } from "./fold";
import { keyRows, type KeyRow } from "./key";
import { COLUMNS, groupsOf, sceneOf, topParts, type CanvasState, type Group, type FoldArgs, type Scene } from "./scene";
import { sameSettings, settingsOf, shownEdges, type Settings } from "./settings";

export const START: CanvasState = { open: new Set(), folded: new Set() };

/** One step ← Back undoes: the state before it, what it did, and the block it was about (it stays still going back). */
export interface Step {
  state: CanvasState;
  what: string;
  at?: string;
}

/** A glide under way: the drawing it leaves, the block that stays still, and its number. */
export interface Glide {
  from: Scene;
  at?: string;
  n: number;
}

/** What the canvas draws: a place's fold, or layout A (`from`: the fold it left by "Code view at", if it did). */
/** The canvas's mode. A fold's `budget` is its plan's when it isn't the width's: a fold kept across 720 px. */
export type Mode = { kind: "fold"; place: Place; budget?: number } | { kind: "code"; from?: Place };

export interface CanvasStore {
  settings: Accessor<Settings>;
  mode: Accessor<Mode>;
  /** Leaves the fold for layout A, opened down to `part` and with it selected (unless it is already: `select` false). */
  codeView: (part: string, select?: boolean) => void;
  /** Back from the code view to the fold it left, as it was. */
  backToFold: () => void;
  state: Accessor<CanvasState>;
  scene: Accessor<Scene>;
  history: Accessor<Step[]>;
  glide: Accessor<Glide | undefined>;
  endGlide: () => void;
  showLonely: Accessor<boolean>;
  setShowLonely: (on: boolean) => void;
  /** Opens a part or unfolds a group, as a Back step. */
  open: (id: string, at?: string) => void;
  /** Folds a frame, a box or a column, and whatever is open inside it, as a Back step. */
  fold: (id: string) => void;
  foldToGroups: () => void;
  back: () => void;
  startOver: () => void;
  /** Whether Start over has nothing to do: the state is the start (the plan, under the fold) and there's no Back step. */
  atStart: Accessor<boolean>;
  /** Opens down to what `sel` names, if it's inside a folded block (under the fold, a rest block too): one Back step. Whether it did. */
  openTo: (sel: Sel | undefined) => boolean;
  /** The legend's rows for the drawing on screen. */
  rows: Accessor<KeyRow[]>;
  /** What the panel lights on the canvas (a responsibility's users, a row, a conflict), or nothing; while stepping, the users stepped through. */
  lit: Accessor<Lit | undefined>;
  light: (what: readonly string[] | Lit | undefined) => void;
  /** The panel's "used by N parts" being stepped through (#170 §6), or nothing. */
  stepping: Accessor<Stepping | undefined>;
  /** Selects user `at` of a responsibility (wrapping), stepping through them; undefined ends it. */
  step: (s: Stepping | undefined) => void;
  model: Accessor<Model>;
  /** The order of actions lens's own working state (order/state.ts). */
  order: OrderState;
  /** Whether the view is the phone's (below 720 px). */
  phone: Accessor<boolean>;
  /** What the canvas draws now, for a phone's history entry. */
  snapshot: () => Snapshot;
  /** Back to a phone's history entry, gliding there; the selection it was taken with is the URL's. */
  restore: (s: Snapshot) => void;
}

/** The canvas as one of the phone's history entries left it. */
export interface Snapshot {
  mode: Mode;
  state: CanvasState;
  history: Step[];
}

/** A responsibility's users being stepped through: its part, its ID, its users, and the one selected. */
export interface Stepping {
  owner: string;
  resp: string;
  users: readonly string[];
  at: number;
}

/** Parts and lines the panel lights. */
export interface Lit {
  nodes: readonly string[];
  edges: readonly string[];
}


export const CanvasContext = createContext<CanvasStore>();

export function useCanvas(): CanvasStore {
  const c = useContext(CanvasContext);
  if (!c) throw new Error("used outside the PR view's canvas");
  return c;
}

/**
 * Where the pointer last went down. A click that changes the selection replaces the panel under a
 * pointer that hasn't moved, and the browser then sends the row now under it a `pointerenter`:
 * that isn't a hover, so `hover` ignores an enter at the spot of the last press (a light it set
 * would hide the users a "used by" click lights).
 */
let pressedAt: { x: number; y: number } | undefined;
let watching = false;
const pressed = (e: PointerEvent) => {
  pressedAt = { x: e.clientX, y: e.clientY };
};

/** What one of the panel's rows or cards lights on the canvas while hovered or focused: it goes when the row is left, or goes away. */
export function useLight(): {
  on: (what: readonly string[] | Lit) => void;
  /** `on` from a `pointerenter`, unless the pointer is still where it was last pressed. */
  hover: (e: PointerEvent, what: readonly string[] | Lit) => void;
  off: () => void;
} {
  const c = useCanvas();
  if (!watching && typeof window !== "undefined") {
    watching = true;
    window.addEventListener("pointerdown", pressed, { capture: true, passive: true });
  }
  let lit = false;
  onCleanup(() => {
    if (lit) c.light(undefined);
  });
  const on = (what: readonly string[] | Lit) => {
    lit = true;
    c.light(what);
  };
  return {
    on,
    hover: (e, what) => {
      if (pressedAt && e.clientX === pressedAt.x && e.clientY === pressedAt.y) return;
      on(what);
    },
    off: () => {
      lit = false;
      c.light(undefined);
    },
  };
}

export function createCanvasStore(nav: Nav, phone: Accessor<boolean> = () => false): CanvasStore {
  const model = () => nav.model();
  /** The fold plan's budget of blocks: the phone's, or the desktop's. */
  const budgetAt = (ph: boolean) => (ph ? PHONE_FOLD_BUDGET : FOLD_BUDGET);
  // Equal settings are the same: a selection's change of the URL keeps the drawing as it is.
  const settings = createMemo(() => settingsOf(nav.state(), nav.model()), { equals: sameSettings });
  const purposes = createMemo(() => purposesOf(nav.model()));
  /** Whether the analysis can fold at `pl`: it has purposes (unclaimed parts, for that place), and the lens isn't the order of actions. */
  const folds = (pl: Place) => nav.state().lens !== "order" && (pl.kind === "unclaimed" ? model().a.unclaimed.length > 0 : purposes().tops.length > 0);
  /** The mode the view starts in: the fold of the place the selection names, else the PR's, else layout A. */
  const startMode = (ph = phone()): Mode => {
    const pl = placeOf(nav.sel(), purposes()) ?? { kind: "pr" as const };
    // The phone folds only at a purpose or the unclaimed parts: at the PR it starts folded to groups.
    if (ph) return pl.kind !== "pr" && folds(pl) ? { kind: "fold", place: pl } : { kind: "code" };
    return folds(pl) ? { kind: "fold", place: pl } : folds({ kind: "pr" }) ? { kind: "fold", place: { kind: "pr" } } : { kind: "code" };
  };
  /** Every group folded (the four columns, and the boxes they come out with): Fold to groups, and the phone's start. */
  const groupsFolded = (groups: Iterable<{ id: string; kind: string }>): CanvasState => ({
    open: new Set(),
    folded: new Set<string>([...COLUMNS.map(columnGroup), ...[...groups].filter((g) => g.kind !== "column").map((g) => g.id)]),
  });
  // The mode and the state are derived from the graph (which may still be on its way) until the
  // first change sets them.
  const [modeSet, setMode] = createSignal<Mode>();
  const mode = createMemo(() => modeSet() ?? startMode());
  // Each place's plan, made once per analysis, place and lens: only the shown analysis's are kept.
  const plans = new Map<string, { input: FoldInput; plan: FoldPlan }>();
  const planKey = (graph: string, lens: string, pl: Place, budget = budgetAt(phone())) => `${graph}\u0000${lens}\u0000${pl.kind === "purpose" ? pl.id : pl.kind}\u0000${budget}`;
  const planFor = (pl: Place, budget = budgetAt(phone())): { input: FoldInput; plan: FoldPlan } => {
    const m = model(), st = settings();
    const key = planKey(m.g.id, st.lens, pl, budget);
    let x = plans.get(key);
    if (!x) {
      const p = purposes();
      const input: FoldInput = {
        m,
        members: p.members(pl),
        tops: topParts(m, { ...st, show: "all" }, shownEdges(m, st)),
        outside: p.outside(pl).map((o) => ({ node: o.node, question: o.conflict.question })),
        budget,
      };
      plans.set(key, (x = { input, plan: planOf(input) }));
    }
    return x;
  };
  /** The state mode `md` starts in, at a phone's width (`ph`) or not. */
  const startState = (md: Mode, ph = phone()): CanvasState =>
    md.kind === "fold"
      ? planState(untrack(() => planFor(md.place, md.budget ?? budgetAt(ph))).plan)
      : ph && md.from === undefined
        ? groupsFolded(groupsOf(model(), settings()).groups.values())
        : START;
  const [stateSet, setState] = createSignal<CanvasState>();
  const state = createMemo(() => stateSet() ?? startState(mode()));
  const [history, setHistory] = createSignal<Step[]>([]);
  /** The selection a phone's history entry was restored with: the place it stands on is drawn as restored. */
  let restoredAt: string | undefined;
  /** The fold the code view left, kept as it was for ← Back to it. */
  let left: { place: Place; state: CanvasState; history: Step[] } | undefined;
  const [showLonely, setShowLonely] = createSignal(false);
  const [glide, setGlide] = createSignal<Glide>();
  const [hovered, setLit] = createSignal<Lit | undefined>(undefined);
  const light = (what: readonly string[] | Lit | undefined) => setLit(what === undefined ? undefined : Array.isArray(what) ? { nodes: what, edges: [] } : (what as Lit));
  const [stepping, setStepping] = createSignal<Stepping>();
  /** A row hovered lights its own; else, while stepping, the users stay lit. */
  const lit = createMemo((): Lit | undefined => {
    const st = stepping();
    return hovered() ?? (st ? { nodes: st.users, edges: [] } : undefined);
  });
  // A light never outlives the selection it was set under (a row clicked, a card gone); stepping
  // ends with a selection that isn't its user.
  createEffect(nav.sel, (sel) => {
    setLit(undefined);
    const st = untrack(stepping);
    if (st && !(sel?.kind === "part" && sel.ids.length === 1 && sel.ids[0] === st.users[st.at])) setStepping(undefined);
  });
  const stepTo = (st: Stepping | undefined) => {
    if (!st || !st.users.length) return setStepping(undefined);
    const at = ((st.at % st.users.length) + st.users.length) % st.users.length;
    setStepping({ ...st, at });
    nav.select(part(st.users[at]!));
  };
  let glides = 0;
  let last: Layout | undefined;
  const folders = (n: Node) => drawnFolders(nav.model(), n).length;
  const scene = createMemo(() => {
    const md = mode();
    const fold: FoldArgs | undefined = md.kind === "fold" ? { place: md.place, purposes: purposes(), ...planFor(md.place, md.budget) } : undefined;
    const sc = sceneOf(nav.model(), settings(), state(), showLonely(), last, folders, fold);
    last = sc.layout;
    return sc;
  });
  /** The state Start over returns to: the fold's plan, or layout A's start. */
  const start = () => startState(untrack(mode));
  /** Changes what the canvas draws, gliding from the drawing on screen. */
  const switchTo = (md: Mode, st: CanvasState, h: Step[], at?: string) => {
    setGlide({ from: untrack(scene), at, n: ++glides });
    setMode(md);
    setState(st);
    setHistory(h);
  };
  // Standing on a place: its fold (afresh, or as the code view left it); anything else keeps the canvas.
  createEffect(
    () => [placeOf(nav.sel(), purposes()), nav.state().lens === "order"] as const,
    ([pl, order]) => {
      untrack(() => {
        const md = mode();
        // Pinned from here on: the start's mode and state no longer follow the selection.
        if (modeSet() === undefined) {
          setMode(md);
          setState(state());
        }
        if (order) {
          if (md.kind === "fold") switchTo({ kind: "code" }, START, []);
          return;
        }
        // A phone's history entry restored: its canvas is drawn as it was, whatever place it's at.
        const at = restoredAt;
        restoredAt = undefined;
        if (at !== undefined && at === selKey(nav.sel())) return;
        // The phone at the PR: folded to groups, afresh unless the canvas is there already.
        if (phone() && pl?.kind === "pr") {
          if (md.kind === "code" && md.from === undefined) return;
          left = undefined;
          switchTo({ kind: "code" }, startState({ kind: "code" }), []);
          return;
        }
        if (!pl || !folds(pl)) return;
        if (md.kind === "fold" && samePlace(md.place, pl)) return;
        if (md.kind === "code" && left && samePlace(left.place, pl)) {
          const back = left;
          left = undefined;
          switchTo({ kind: "fold", place: back.place }, back.state, back.history);
          return;
        }
        left = undefined;
        switchTo({ kind: "fold", place: pl }, planState(planFor(pl).plan), []);
      });
    },
  );

  // Another lens under the fold: that lens's plan for the place, afresh (plans are per lens).
  createEffect(
    () => settings().lens,
    (lens, was) => {
      if (was === undefined || lens === was) return;
      untrack(() => {
        const md = mode();
        if (md.kind === "fold") switchTo({ kind: "fold", place: md.place }, planState(planFor(md.place).plan), []);
      });
    },
  );

  // Across 720 px: a canvas still at its start for the width it was at starts afresh for the
  // selection, as a link would open it at this one. Otherwise the reader's place is kept: its opens
  // and folds, and a fold the plan it was drawn with.
  createEffect(phone, (on, was) => {
    if (was === undefined || on === was) return;
    untrack(() => {
      const md = mode();
      const wasStart = startMode(was);
      const atStartThen = history().length === 0 && sameMode(md, wasStart) && same(state(), startState(md, was));
      if (atStartThen) {
        left = undefined;
        const next = startMode(on);
        switchTo(next, startState(next, on), []);
        return;
      }
      if (md.kind === "fold" && md.budget === undefined) setMode({ ...md, budget: budgetAt(was) });
    });
  });

  // Show it: the canvas rebased onto the newer analysis, with a fresh Back history.
  createEffect(
    () => model().g.id,
    (id, was) => {
      if (was === undefined || id === was) return;
      untrack(() => {
        const m = model(), lens = settings().lens;
        const md = mode();
        // The plans the old analysis made, before they're let go.
        const previous = new Map([...plans].filter(([k]) => k.startsWith(`${was}\u0000${lens}\u0000`)).map(([k, v]) => [k, v.plan]));
        const old = (pl: Place) => previous.get(planKey(was, lens, pl));
        for (const k of [...plans.keys()]) if (!k.startsWith(`${id}\u0000`)) plans.delete(k);
        if (modeSet() === undefined) return; // still the start's: it follows the new analysis by itself
        const exists = (pl: Place) => pl.kind !== "purpose" || purposes().byId.has(pl.id);
        /**
         * A fold's state on the new plan for `pl`: the reader's own opens and closes of `before`
         * over `was`'s plan, and the parts a pick pulled out of a rest block, kept where they
         * still name a part.
         */
        const rebase = (pl: Place, from: Place, before: CanvasState): CanvasState => {
          const plan = planFor(pl).plan;
          const prev = samePlace(pl, from) ? old(from) : undefined;
          const opened = prev ? [...before.open].filter((x) => !prev.open.has(x) && m.nodes.has(x)) : [];
          const closed = prev ? new Set([...prev.open].filter((x) => !before.open.has(x))) : new Set<string>();
          const pulled = prev ? [...(before.pulled ?? [])].filter((x) => m.nodes.has(x)) : [];
          const next: CanvasState = { open: new Set([...[...plan.open].filter((x) => !closed.has(x)), ...opened]), folded: new Set(plan.fold) };
          return pulled.length ? { ...next, pulled: new Set(pulled) } : next;
        };
        /** Where a fold of `pl` goes: the same place, the PR's if it went, or none (the new analysis can't fold). */
        const where = (pl: Place): Place | undefined => (exists(pl) && folds(pl) ? pl : folds({ kind: "pr" }) ? { kind: "pr" } : undefined);
        if (md.kind === "fold") {
          const sel = placeOf(nav.sel(), purposes());
          const to = sel && folds(sel) ? sel : where(md.place);
          left = undefined;
          if (to) switchTo({ kind: "fold", place: to }, rebase(to, md.place, state()), []);
          else switchTo({ kind: "code" }, START, []);
          return;
        }
        // Layout A: its opens that still name a part; the fold it left, rebased too.
        const s = state();
        if (left) {
          const to = where(left.place);
          left = to && { place: to, state: rebase(to, left.place, left.state), history: [] };
        }
        switchTo({ kind: "code", from: left?.place }, { open: new Set([...s.open].filter((x) => m.nodes.has(x))), folded: s.folded }, []);
      });
    },
  );

  const rows = createMemo(() => {
    const sc = scene();
    const at = sc.fold?.purpose;
    return keyRows(nav.model(), settings(), sc, at === undefined ? undefined : purposes().colour(at), phone());
  });
  const name = (id: string) => {
    const g = untrack(scene).groups.get(id);
    return g ? g.title : model().name(id);
  };
  const step = (next: CanvasState, what: string, at?: string) => {
    const before = untrack(state);
    if (same(before, next)) return;
    setHistory((h) => [...h, { state: before, what, at }]);
    setGlide({ from: untrack(scene), at, n: ++glides });
    setState(next);
  };
  /** `s` without `id` open, nor any block inside it (in the analysis, or in the group's parts). */
  const without = (s: CanvasState, id: string): CanvasState => {
    const m = model();
    const g = untrack(scene).groups.get(id);
    const inside = (x: string) => (g ? g.members.some((top) => m.within(x, top)) : m.within(x, id));
    return { ...s, open: new Set([...s.open].filter((x) => !inside(x))) };
  };

  const atStart = createMemo(() => history().length === 0 && same(state(), untrack(() => startState(mode()))));
  const store: CanvasStore = {
    settings,
    mode,
    atStart,
    codeView(id, select = true) {
      const md = untrack(mode);
      const m = model();
      if (!m.nodes.has(id)) return;
      if (md.kind === "fold") left = { place: md.place, state: untrack(state), history: untrack(history) };
      const from = md.kind === "fold" ? md.place : md.from;
      // Layout A opened down to the part: every block it sits in.
      const sys = m.system?.id;
      const open = new Set(m.ancestors(id).filter((x) => x !== sys));
      switchTo({ kind: "code", from }, { open, folded: new Set() }, [], id);
      if (select) nav.select(part(id));
    },
    backToFold() {
      const md = untrack(mode);
      if (md.kind !== "code" || !left) return;
      const back = left;
      left = undefined;
      switchTo({ kind: "fold", place: back.place }, back.state, back.history);
      const sel = selOfPlace(back.place);
      nav.select(sel);
    },
    state,
    scene,
    rows,
    history,
    glide,
    endGlide: () => setGlide(undefined),
    showLonely,
    setShowLonely,
    model,
    lit,
    light,
    stepping,
    step: stepTo,
    order: createOrderState(phone),
    open(id, at) {
      const s = untrack(state);
      if (s.folded.has(id)) {
        const folded = new Set(s.folded);
        folded.delete(id);
        // A column opened after Fold to groups brings its boxes out folded.
        step({ ...s, folded }, `opened ${name(id)}`, at ?? id);
        return;
      }
      if ((model().children.get(id) ?? []).length === 0 || s.open.has(id)) return;
      step({ ...s, open: new Set([...s.open, id]) }, `opened ${name(id)}`, at ?? id);
    },
    fold(id) {
      const s = untrack(state);
      const g = untrack(scene).groups.get(id);
      if (g) {
        const next = without(s, id);
        step({ ...next, folded: new Set([...next.folded, id]) }, `folded ${g.title}`, id);
        return;
      }
      if (!s.open.has(id)) return;
      step(without(s, id), `folded ${model().name(id)}`, id);
    },
    foldToGroups() {
      // The four columns folded; their boxes come out folded when a column opens. Like the
      // reader's opens, the parts a pick pulled out go: each back in its rest block, so a column
      // or frame opened after it draws what the plan does (a pick pulls it out again).
      step(groupsFolded(untrack(scene).groups.values()), "folded to groups");
    },
    phone,
    snapshot: () => untrack(() => ({ mode: mode(), state: state(), history: history() })),
    restore(snap) {
      // The place effect, if the selection moved with it, leaves the restored canvas alone; a
      // restore that kept the selection mustn't hold a later pick of it back.
      const at = (restoredAt = selKey(untrack(nav.sel)));
      queueMicrotask(() => {
        if (restoredAt === at) restoredAt = undefined;
      });
      if (snap.mode.kind === "fold") left = undefined;
      if (untrack(mode) === snap.mode && same(untrack(state), snap.state)) return void setHistory(snap.history);
      switchTo(snap.mode, snap.state, snap.history);
    },
    back() {
      const h = untrack(history);
      const last = h.at(-1);
      if (!last) return;
      setHistory(h.slice(0, -1));
      // The block the step was about stays still, and comes into view once the glide lands.
      setGlide({ from: untrack(scene), at: last.at, n: ++glides });
      setState(last.state);
    },
    startOver() {
      const h = untrack(history);
      const to = start();
      if (same(untrack(state), to) && h.length === 0) return;
      setHistory([]);
      // The first step's block stays still: the one the reader started from.
      setGlide({ from: untrack(scene), at: h[0]?.at, n: ++glides });
      setState(to);
    },
    openTo(sel) {
      if (untrack(mode).kind === "fold") {
        const need = pulls(model(), untrack(scene), sel);
        if (!need) return false;
        if ("code" in need) {
          store.codeView(need.code, false);
          return true;
        }
        const s = untrack(state);
        const next = { open: new Set([...s.open, ...need.open]), folded: new Set([...s.folded].filter((x) => !need.unfold.has(x))), pulled: new Set([...(s.pulled ?? []), ...need.pull]) };
        if (same(s, next)) return false;
        step(next, `opened down to ${need.name}`);
        return true;
      }
      const need = openings(model(), untrack(scene), sel, untrack(state).folded, groupsOf(model(), untrack(settings)).groups);
      if (!need) return false;
      const s = untrack(state);
      const next = { open: new Set([...s.open, ...need.open]), folded: new Set([...s.folded].filter((x) => !need.unfold.has(x))) };
      if (same(s, next)) return false;
      step(next, `opened down to ${need.name}`);
      return true;
    },
  };
  return store;
}

const selKey = (s: Sel | undefined) => (s ? selString(s) : "");

/** Whether two modes draw the same way: the same kind, at the same place, a fold on the same plan. */
function sameMode(a: Mode, b: Mode): boolean {
  if (a.kind === "fold") return b.kind === "fold" && samePlace(a.place, b.place) && a.budget === b.budget;
  return b.kind === "code" && (a.from === undefined ? b.from === undefined : b.from !== undefined && samePlace(a.from, b.from));
}

function same(a: CanvasState, b: CanvasState): boolean {
  const eq = (x: ReadonlySet<string>, y: ReadonlySet<string>) => x.size === y.size && [...x].every((v) => y.has(v));
  return eq(a.open, b.open) && eq(a.folded, b.folded) && eq(a.pulled ?? NONE, b.pulled ?? NONE);
}
const NONE: ReadonlySet<string> = new Set();

/**
 * Under the fold, what a pick of `sel` needs to be drawn: the blocks to open, the groups and
 * columns to unfold, and the parts to pull out of their rest blocks; or the code view, for a part
 * the fold can't draw. Undefined if it's drawn already (or names no part).
 */
function pulls(m: Model, sc: Scene, sel: Sel | undefined): { open: Set<string>; unfold: Set<string>; pull: Set<string>; name: string } | { code: string } | undefined {
  const f = sc.fold;
  if (!sel || !f) return undefined;
  const sys = m.system?.id;
  let ids: string[] = [];
  if (sel.kind === "part") ids = sel.ids.filter((id) => m.nodes.has(id));
  else if (sel.kind === "line")
    for (const id of sel.ids) {
      const e = m.edges.get(id);
      // A line the fold draws (rolled up to its blocks) is drawn: only one it drops opens down to its ends.
      if (e && !(sc.drawnAs.get(id) ?? []).some((l) => sc.lines.has(l))) ids.push(e.from, e.to);
    }
  const open = new Set<string>(), unfold = new Set<string>(), pull = new Set<string>();
  let name = "";
  for (const id of new Set(ids)) {
    if (id === sys || sc.holder(id) === id) continue;
    const r = f.rep(id);
    // Not drawn by the fold at all, or only as the part outside the diff it's inside: the code view.
    if (r === undefined || (isFoldOut(r) && r !== `fold-out:${id}`)) {
      if (sel.kind === "part" && sel.ids.length === 1) return { code: id };
      continue;
    }
    if (isFoldOut(r)) {
      // A part outside the diff, in its folded column.
      const col = columnGroup("conflict");
      if (sc.items.get(col)?.folded) unfold.add(col);
      name ||= m.name(id);
      continue;
    }
    const chain = [...m.ancestors(id)].filter((x) => x !== sys);
    for (const x of chain) open.add(x);
    if (r !== id) pull.add(id);
    for (const g of sc.groups.values()) {
      if (g.kind === "fold" && [id, ...chain].some((x) => g.members.includes(x))) unfold.add(g.id);
      if (g.kind === "column" && g.column !== "conflict" && sc.items.get(g.id)?.folded && g.members.includes(chain.at(-1) ?? id)) unfold.add(g.id);
    }
    name ||= m.name(id);
  }
  if (!open.size && !unfold.size && !pull.size) return undefined;
  return { open, unfold, pull, name };
}

/**
 * What must open for `sel` to be drawn: a part's every enclosing block, and the folded group its
 * top-level part is in; a line's, down to where its ends part ways, when they're inside one
 * drawn block. Undefined if it's drawn already, or not drawable.
 */
function openings(m: Model, sc: Scene, sel: Sel | undefined, folded: ReadonlySet<string>, all: ReadonlyMap<string, Group>): { open: Set<string>; unfold: Set<string>; name: string } | undefined {
  if (!sel) return undefined;
  const open = new Set<string>();
  const unfold = new Set<string>();
  const sys = m.system?.id;
  const chainOf = (id: string) => [...m.ancestors(id)].reverse().filter((x) => x !== sys);
  // Every folded group holding it: a folded column's boxes too, which the scene doesn't draw.
  const groupsOf = (top: string) => [...all.values()].filter((g) => g.members.includes(top) && folded.has(g.id)).map((g) => g.id);
  let name = "";
  if (sel.kind === "part") {
    for (const id of sel.ids) {
      if (!m.nodes.has(id) || sc.items.has(id)) continue;
      const chain = chainOf(id);
      const top = chain[0] ?? id;
      if (sc.holder(top) === undefined) continue; // not drawn at all (the lens, Show, or no lines)
      for (const g of groupsOf(top)) unfold.add(g);
      for (const x of chain) open.add(x);
      name ||= m.name(id);
    }
  } else if (sel.kind === "line") {
    for (const id of sel.ids) {
      const e = m.edges.get(id);
      if (!e || (sc.drawnAs.get(id) ?? []).some((l) => sc.lines.has(l))) continue;
      const a = [...chainOf(e.from), e.from], b = [...chainOf(e.to), e.to];
      if (sc.holder(a[0]!) === undefined || sc.holder(b[0]!) === undefined) continue;
      for (const g of [...groupsOf(a[0]!), ...groupsOf(b[0]!)]) unfold.add(g);
      for (let k = 0; k < Math.min(a.length, b.length) - 1 && a[k] === b[k]; k++) open.add(a[k]!);
      name ||= `${m.name(e.from)} → ${m.name(e.to)}`;
    }
  } else if (sel.kind === "group") {
    const g = sc.groups.get(sel.id) ?? all.get(sel.id);
    if (g && g.kind !== "column") for (const c of all.values()) if (c.kind === "column" && c.members.includes(g.members[0]!) && folded.has(c.id)) unfold.add(c.id);
    name = g?.title ?? sel.id;
  }
  if (!open.size && !unfold.size) return undefined;
  return { open, unfold, name };
}
