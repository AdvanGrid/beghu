// The canvas's state, owned by the view's body so the panel reads the same drawing (the Group
// panel's groups, what a hover on the panel lights): the settings from the URL, the drawing (what
// it draws and its opens and folds), the no-lines grid's toggle, and the scene laid out from them.
// Opens and folds are never in the URL (slice 7): each (an open, a fold, Fold to groups, Start
// over) is a history entry (#219, nav.ts), the canvas's snapshot kept with the entry it leaves,
// so Back and Forward restore the drawing with the focus. A focus's change opens down to it when
// it's inside a folded block, as part of the entry that made it (or of the entry restored, with
// no snapshot of its own); restoring never makes an entry.
//
// What it draws comes only from the scope (#219, the URL's `at`, nav.ts): a place's fold plan
// (fold.ts, made once per place and lens) at the PR, a purpose or the unclaimed parts, or layout
// A in the code view (the fallback when the analysis can't fold, `unbacked`). Opens and folds lay
// over the plan; Start over returns to it (layout A's start in the code view), dropping what the
// scope kept. Each scope keeps its drawing (§4), per lens under a fold and once in the code view,
// for the analysis shown and the life of the page: coming back to a scope or a lens by a new pick
// (not Back, which restores its entry's snapshot) draws it as the reader left it, else from its
// start, opened down to the focus. A pick of a part the fold draws only inside a rest block, a
// folded group or a closed block opens the fold down to it: the blocks it sits in open, a group
// holding one of them unfolds, and a part in a rest block is pulled out of it, a block of its own
// in that frame. A pick of a line the fold doesn't draw does the same for its two ends. A part
// the fold can't draw at all (one the lens leaves out, or inside a part outside the diff) moves
// the scope to the code view (`draws`, nav.ts `pickScope`; a cold link's focus, in place of its
// entry); a redraw never does (a lens, Show it, a scope's drawing opened down to the focus): the
// focus stays the panel's, undrawn. Back keeps the drawing it leaves for its scope, as a pick
// away does. The order of actions (slice 11), a tab of its own since #219 §5, keeps its working
// state here too (`order`), so it outlives Order's chunk; the drawing waits as it was while
// Order is on.
//
// On a phone (#186, a page: ../../pages.ts) the fold plan's budget is 8 blocks, and the PR's scope
// draws layout A folded to groups, never the PR's fold plan (nor when `unbacked`). A window that
// crosses from one layout to the other starts the canvas afresh for the scope only while it's
// still at its start for the layout it was in, and the reader hasn't moved it; otherwise the
// reader's opens and folds are kept, a fold on the plan it was drawn with (the mode's `budget`),
// and the phone's drawing at the PR stays layout A. Both are in each entry's snapshot, not the
// URL. A drawing is kept under its scope's key in the layout it's now in (the PR's is the lens's
// on desktop, the phone's one), whether it crossed or was restored from an entry made in the
// other. What was in the middle of the map stays there too, as large (`leave`, `turned`).
//
// Show it (a newer analysis) rebases the drawing onto it: under the fold, the new analysis's plan
// for the scope, with the reader's own opens and closes of the old plan, and the parts a pick
// pulled out, that still name a part kept; in layout A, the opens that still name a part. The
// scopes' kept drawings of the current lens are rebased the same way, other lenses' dropped, and
// a snapshot taken before is rebased as it's restored. Only the shown analysis's plans are kept.
// What the panel lights goes with every change of the focus.
import { createContext, createEffect, createMemo, createSignal, onCleanup, untrack, useContext, type Accessor } from "solid-js";
import type { Node } from "../../bindings/analysis";
import { columnGroup } from "../layout/graph";
import type { Layout } from "../layout/types";
import type { Model } from "../model";
import { folds, part, type Nav } from "../nav";
import { drawnFolders } from "../Panel";
import { selString, type Scope, type Sel } from "../state";
import { purposesOf, samePlace, type Place } from "../purposes";
import { createOrderState, type OrderState } from "../order/state";
import { FOLD_BUDGET, isFoldOut, PHONE_FOLD_BUDGET, planOf, planState, type FoldInput, type FoldPlan } from "./fold";
import { keyRows, type KeyRow } from "./key";
import { COLUMNS, groupsOf, sceneOf, topParts, type CanvasState, type Group, type FoldArgs, type Scene } from "./scene";
import { sameSettings, settingsOf, shownEdges, type Settings } from "./settings";

export const START: CanvasState = { open: new Set(), folded: new Set() };

/** A glide under way: the drawing it leaves, the block that stays still, and its number. */
export interface Glide {
  from: Scene;
  at?: string;
  n: number;
}

/**
 * What the canvas draws: a place's fold (its `budget` the plan's when it isn't the width's: a fold
 * kept across the layouts), layout A (the code view), or the phone's drawing of the PR's scope, layout
 * A folded to groups (`groups`).
 */
export type Mode = { kind: "fold"; place: Place; budget?: number } | { kind: "code" } | { kind: "groups" };

export interface CanvasStore {
  settings: Accessor<Settings>;
  mode: Accessor<Mode>;
  state: Accessor<CanvasState>;
  scene: Accessor<Scene>;
  glide: Accessor<Glide | undefined>;
  endGlide: () => void;
  showLonely: Accessor<boolean>;
  setShowLonely: (on: boolean) => void;
  /** Opens a part or unfolds a group: a history entry. */
  open: (id: string, at?: string) => void;
  /** Folds a frame, a box or a column, and whatever is open inside it: a history entry. */
  fold: (id: string) => void;
  /** Every group folded: a history entry. */
  foldToGroups: () => void;
  /** Back to the scope's start, dropping what it kept: a history entry. */
  startOver: () => void;
  /** Whether Start over has nothing to do: the drawing is the scope's start for the width. */
  atStart: Accessor<boolean>;
  /**
   * Opens down to what `sel` names, if it's inside a folded block (under the fold, a rest block
   * too), in the current entry. Whether it did, or (`rescope`: a pick or a cold link's focus, never
   * a redraw for a lens, a scope or Show it) moved the scope to the code view, for a part the fold
   * can't draw.
   */
  openTo: (sel: Sel | undefined, rescope?: boolean) => boolean;
  /** Whether the drawing's fold draws `sel` (or can, opened down to it): what a pick needs to stay in the scope (nav.ts `pickScope`). */
  draws: (sel: Sel) => boolean;
  /** Runs `fn`'s opens and folds as part of the current history entry, not entries of their own (the phone's double tap). */
  inEntry: (fn: () => void) => void;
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
  /** The order of actions' own working state (order/state.ts): the Order tab's. */
  order: OrderState;
  /** Whether the view is the phone's: a page. */
  phone: Accessor<boolean>;
  /** The drawing goes, from where it was: the window may be crossing into the other layout. */
  leave: (at: Middle | undefined) => void;
  /** Where the drawing in this one's place in the other layout was, once: this one starts there. */
  turned: () => Middle | undefined;
  /** What the canvas draws now, for the history entry being left. */
  snapshot: () => Snapshot;
  /** Back (or Forward) to a history entry, gliding there; the focus it was taken with is the URL's. Never an entry of its own. */
  restore: (s: Snapshot) => void;
}

/** The point of the drawing in the middle of what shows of it, how large it's drawn, and whether the reader moved it there. */
export interface Middle {
  x: number;
  y: number;
  z: number;
  moved: boolean;
}

/** The canvas as a history entry left it: the drawing, the scope and lens it was kept under, and the analysis it was of. */
export interface Snapshot {
  mode: Mode;
  state: CanvasState;
  key: string;
  graph: string;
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

/** The drawing on screen: what it draws, its opens and folds, and the scope (and lens) it's kept under (`keyOf`). */
interface Drawing {
  mode: Mode;
  state: CanvasState;
  key: string;
}

/** What a scope's drawing is kept under: the scope, and the lens under a fold (the code view's is one, whatever the lens). */
function keyOf(sc: Scope, lens: string, phone: boolean): string {
  if (sc.kind === "code") return "code";
  if (sc.kind === "pr" && phone) return "pr\u0000groups";
  return `${sc.kind === "purpose" ? `purpose\u0000${sc.id}` : sc.kind}\u0000${lens}`;
}

/** Key `key` in the layout `phone` says: the PR's is the lens's on desktop, one on the phone (a snapshot taken in the other). */
function keyAt(key: string, lens: string, phone: boolean): string {
  if (!key.startsWith("pr\u0000")) return key;
  return phone ? "pr\u0000groups" : key.endsWith("\u0000groups") ? `pr\u0000${lens}` : key;
}

/** The lens a key was kept under, if a fold's. */
const lensOfKey = (key: string) => (key === "code" || key.endsWith("\u0000groups") ? undefined : key.slice(key.lastIndexOf("\u0000") + 1));

export function createCanvasStore(nav: Nav, phone: Accessor<boolean> = () => false): CanvasStore {
  const model = () => nav.model();
  /** The fold plan's budget of blocks: the phone's, or the desktop's. */
  const budgetAt = (ph: boolean) => (ph ? PHONE_FOLD_BUDGET : FOLD_BUDGET);
  // Equal settings are the same: a selection's change of the URL keeps the drawing as it is.
  const settings = createMemo(() => settingsOf(nav.state(), nav.model()), { equals: sameSettings });
  const purposes = createMemo(() => purposesOf(nav.model()));
  /** What scope `sc` draws from the start, at a phone's width (`ph`) or not. */
  const modeOf = (sc: Scope, ph = phone()): Mode => (sc.kind === "code" ? { kind: "code" } : ph && sc.kind === "pr" ? { kind: "groups" } : { kind: "fold", place: sc });
  /** Every group folded (the four columns, and the boxes they come out with): Fold to groups, and the phone's start. */
  const groupsFolded = (groups: Iterable<{ id: string; kind: string }>): CanvasState => ({
    open: new Set(),
    folded: new Set<string>([...COLUMNS.map(columnGroup), ...[...groups].filter((g) => g.kind !== "column").map((g) => g.id)]),
  });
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
  /** The state mode `md` starts in, at a phone's width (`ph`) or not: the plan, or layout A's start (folded to groups on a phone). */
  const startState = (md: Mode, ph = phone()): CanvasState =>
    md.kind === "fold" ? planState(untrack(() => planFor(md.place, md.budget ?? budgetAt(ph))).plan) : ph || md.kind === "groups" ? groupsFolded(groupsOf(model(), settings()).groups.values()) : START;

  // The drawing follows the scope's start until the first change pins it. `cur` is the drawing as
  // last set, which reads see at once (the signals' new values only show once the change settles).
  const [modeSet, setMode] = createSignal<Mode>();
  const mode = createMemo(() => modeSet() ?? modeOf(nav.scope()));
  const [stateSet, setState] = createSignal<CanvasState>();
  const state = createMemo(() => stateSet() ?? startState(mode()));
  let cur: (Drawing & { graph: string }) | undefined;
  const now = (): Drawing & { graph: string } =>
    cur ?? untrack(() => ({ mode: mode(), state: state(), key: keyOf(nav.scope(), settings().lens, phone()), graph: model().g.id }));
  /** Each scope's drawing as the reader left it (§4), by `keyOf`: of the shown analysis, for the life of the page. */
  const kept = new Map<string, Drawing>();
  /**
   * A drawing set wholesale, until its scene is laid out: a scope's (`open`: then opened down to
   * the focus) or a restored entry's (`keep`: drawn as it was). Till then nothing opens down
   * against the scene on screen, which is the drawing being left.
   */
  let settling: "open" | "keep" | undefined;
  /** The focus a restored entry was restored with: its drawing stays as the entry had it, not opened down to it again. */
  let keptFor: string | undefined;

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
    // The first user is a new entry, the rest replace it: Back leaves the stepping in one go.
    nav.select(part(st.users[at]!), `used-by\u0000${st.owner}\u0000${st.resp}`);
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

  /** Draws `d`, gliding from the drawing on screen (`at`: the block that stays still); `settle`: a drawing set wholesale. */
  const draw = (d: Drawing, at?: string, settle?: "open" | "keep") => {
    const was = now();
    cur = { ...d, graph: model().g.id };
    if (was.mode === d.mode && was.state === d.state) return;
    if (settle) settling = settle;
    setGlide({ from: untrack(scene), at, n: ++glides });
    setMode(d.mode);
    setState(d.state);
  };
  /** Whether `d` is its scope's start at the width: nothing kept for it. */
  const isStart = (d: Drawing, ph = phone()) => sameMode(d.mode, modeOf(untrack(nav.scope), ph)) && same(d.state, startState(d.mode, ph));
  /** The drawing on screen kept for its scope, for a new pick of it later (none kept at its start). */
  const remember = (d: Drawing = now()) => {
    const atItsStart = !(d.mode.kind === "fold" && d.mode.budget !== undefined) && same(d.state, startState(d.mode));
    if (atItsStart) kept.delete(d.key);
    else kept.set(d.key, { mode: d.mode, state: d.state, key: d.key });
  };
  /** A change the reader made (an open, a fold): one history entry, unless it changes nothing. */
  const change = (next: CanvasState, at?: string) => {
    const d = now();
    if (same(d.state, next)) return;
    if (!quiet) nav.entry();
    keptFor = undefined;
    draw({ ...d, state: next }, at);
  };
  let quiet = false;

  // The scope (or, under a fold, the lens) changing: its kept drawing, else its start, opened down
  // to the focus. A restored entry set its own drawing first (its key the scope's already), and
  // Show it rebases the drawing itself (below).
  createEffect(
    () => [nav.scope(), settings().lens] as const,
    ([sc, lens]) => {
      untrack(() => {
        const d = now();
        if (!cur) {
          // Pinned from here on: the start no longer follows the scope.
          cur = d;
          setMode(d.mode);
          setState(d.state);
        }
        if (d.graph !== model().g.id) return;
        const key = keyOf(sc, lens, phone());
        if (key === d.key) return;
        remember(d);
        const k = kept.get(key);
        const md = k?.mode ?? modeOf(sc);
        keptFor = undefined;
        draw({ mode: md, state: k?.state ?? startState(md), key }, undefined, "open");
      });
    },
  );
  // A scope's drawing, laid out: opened down to the focus, in the same entry. Never to the code
  // view: a lens or Show it redrawing the scope leaves a focus its fold can't draw in the panel
  // (only a pick, or a cold link's focus, moves the scope).
  createEffect(scene, () => {
    const was = settling;
    settling = undefined;
    if (was === "open") untrack(() => store.openTo(nav.sel(), false));
  });

  /** Where the drawing that just went was, and the one the drawing in its place in the other layout takes. */
  let place: Middle | undefined;
  let turned: Middle | undefined;

  // The window crossed into the other layout: a canvas still at its start for the one it was in,
  // and where it started, starts afresh for the scope, as a link would open it here. Otherwise the
  // reader's place is kept: its opens and folds, and a fold the plan it was drawn with, kept under
  // the key of the layout it's now in (the PR's is the lens's on desktop, one on the phone).
  createEffect(phone, (on, was) => {
    if (was === undefined || on === was) return;
    untrack(() => {
      const d = now();
      const sc = nav.scope(), key = keyOf(sc, settings().lens, on);
      turned = place;
      if (isStart(d, was) && !turned?.moved) {
        turned = undefined;
        const md = modeOf(sc, on);
        draw({ mode: md, state: startState(md, on), key }, undefined, "open");
        return;
      }
      if (d.mode.kind === "fold" && d.mode.budget === undefined) draw({ ...d, mode: { ...d.mode, budget: budgetAt(was) }, key });
      else cur = { ...d, key };
    });
  });

  /** The previous analysis's plans of the lens shown when Show it left it, for what's rebased onto the new one. */
  let left: { graph: string; lens: string; plans: Map<string, FoldPlan> } | undefined;
  /**
   * Drawing `d` of analysis `was`, on the analysis shown: under the fold, the new plan for the same
   * place with the reader's own opens and closes of the old plan, and the parts a pick pulled out,
   * kept where they still name a part; in layout A, its opens that still name a part. Undefined
   * when its place is gone (or no longer folds).
   */
  const rebase = (d: Drawing, was: string): Drawing | undefined => {
    const m = model();
    const named = (xs: Iterable<string>) => new Set([...xs].filter((x) => m.nodes.has(x)));
    if (d.mode.kind !== "fold") return { ...d, state: { open: named(d.state.open), folded: d.state.folded } };
    const pl = d.mode.place;
    if (!folds(m, pl)) return undefined;
    const plan = planFor(pl, d.mode.budget ?? budgetAt(phone())).plan;
    const prev = left?.graph === was ? left.plans.get(planKey(was, left.lens, pl, d.mode.budget ?? budgetAt(phone()))) : undefined;
    const opened = prev ? [...d.state.open].filter((x) => !prev.open.has(x) && m.nodes.has(x)) : [];
    const closed = prev ? new Set([...prev.open].filter((x) => !d.state.open.has(x))) : new Set<string>();
    const pulled = prev ? [...(d.state.pulled ?? [])].filter((x) => m.nodes.has(x)) : [];
    const next: CanvasState = { open: new Set([...[...plan.open].filter((x) => !closed.has(x)), ...opened]), folded: new Set(plan.fold) };
    return { ...d, state: pulled.length ? { ...next, pulled: new Set(pulled) } : next };
  };

  // Show it: the drawing and the kept ones rebased onto the newer analysis.
  createEffect(
    () => model().g.id,
    (id, was) => {
      if (was === undefined || id === was) return;
      untrack(() => {
        const lens = settings().lens;
        // The plans the old analysis made, before they're let go.
        left = { graph: was, lens, plans: new Map([...plans].filter(([k]) => k.startsWith(`${was}\u0000${lens}\u0000`)).map(([k, v]) => [k, v.plan])) };
        for (const k of [...plans.keys()]) if (!k.startsWith(`${id}\u0000`)) plans.delete(k);
        for (const [k, d] of [...kept]) {
          const l = lensOfKey(k);
          const r = l === undefined || l === lens ? rebase(d, was) : undefined;
          if (r) kept.set(k, r);
          else kept.delete(k);
        }
        // The scope/lens effect above pinned the drawing (`cur`) when it first ran.
        const d = now();
        const sc = nav.scope(), key = keyOf(sc, lens, phone());
        // The scope as forwarded: the same one rebased, else (it went) its kept drawing or start.
        const r = key === d.key ? rebase(d, was) : undefined;
        const k = r ?? kept.get(key);
        const md = k?.mode ?? modeOf(sc);
        keptFor = undefined;
        draw({ mode: md, state: k?.state ?? startState(md), key }, undefined, "open");
      });
    },
  );

  const rows = createMemo(() => {
    const sc = scene();
    const at = sc.fold?.purpose;
    return keyRows(nav.model(), settings(), sc, at === undefined ? undefined : purposes().colour(at), phone());
  });
  /** `s` without `id` open, nor any block inside it (in the analysis, or in the group's parts). */
  const without = (s: CanvasState, id: string): CanvasState => {
    const m = model();
    const g = untrack(scene).groups.get(id);
    const inside = (x: string) => (g ? g.members.some((top) => m.within(x, top)) : m.within(x, id));
    return { ...s, open: new Set([...s.open].filter((x) => !inside(x))) };
  };

  const atStart = createMemo(() => {
    const md = modeOf(nav.scope());
    return sameMode(mode(), md) && same(state(), untrack(() => startState(md)));
  });
  const store: CanvasStore = {
    settings,
    mode,
    atStart,
    state,
    scene,
    rows,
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
      const s = now().state;
      if (s.folded.has(id)) {
        const folded = new Set(s.folded);
        folded.delete(id);
        // A column opened after Fold to groups brings its boxes out folded.
        change({ ...s, folded }, at ?? id);
        return;
      }
      if ((model().children.get(id) ?? []).length === 0 || s.open.has(id)) return;
      change({ ...s, open: new Set([...s.open, id]) }, at ?? id);
    },
    fold(id) {
      const s = now().state;
      const g = untrack(scene).groups.get(id);
      if (g) {
        const next = without(s, id);
        change({ ...next, folded: new Set([...next.folded, id]) }, id);
        return;
      }
      if (!s.open.has(id)) return;
      change(without(s, id), id);
    },
    foldToGroups() {
      // The four columns folded; their boxes come out folded when a column opens. Like the
      // reader's opens, the parts a pick pulled out go: each back in its rest block, so a column
      // or frame opened after it draws what the plan does (a pick pulls it out again).
      change(groupsFolded(untrack(scene).groups.values()));
    },
    startOver() {
      const d = now();
      const sc = untrack(nav.scope);
      const md = modeOf(sc);
      const to = startState(md);
      const key = keyOf(sc, untrack(settings).lens, phone());
      kept.delete(d.key);
      kept.delete(key);
      if (sameMode(d.mode, md) && same(d.state, to)) return;
      if (!quiet) nav.entry();
      draw({ mode: md, state: to, key });
    },
    inEntry(fn) {
      const was = quiet;
      quiet = true;
      try {
        fn();
      } finally {
        quiet = was;
      }
    },
    phone,
    leave(at) {
      place = at;
      // Only for a drawing in this one's place now: not for one a tab brings later.
      queueMicrotask(() => (place = undefined));
    },
    turned() {
      const t = turned;
      turned = undefined;
      return t;
    },
    snapshot: () => {
      const d = now();
      return { mode: d.mode, state: d.state, key: d.key, graph: d.graph };
    },
    restore(snap) {
      // The drawing being left is kept for its scope, as a pick away from it keeps it (§4). A
      // snapshot taken before Show it, rebased as the kept drawings were; the drawing it holds
      // becomes its scope's kept one too.
      const was = now();
      if (was.graph === model().g.id) remember(was);
      const d = snap.graph === model().g.id ? snap : rebase(snap, snap.graph);
      if (!d) return;
      draw({ mode: d.mode, state: d.state, key: keyAt(d.key, untrack(settings).lens, phone()) }, undefined, "keep");
      keptFor = selKey(untrack(nav.sel));
      remember(now());
    },
    openTo(sel, rescope = true) {
      // A drawing set wholesale this tick isn't laid out yet: a scope's opens down once it is.
      if (settling) return false;
      if (keptFor !== undefined) {
        if (keptFor === selKey(sel)) return false;
        keptFor = undefined;
      }
      const d = now();
      if (d.mode.kind === "fold") {
        const need = pulls(model(), untrack(scene), sel);
        if (!need) return false;
        if ("code" in need) {
          if (!rescope) return false;
          nav.rescope({ kind: "code" });
          return true;
        }
        const s = d.state;
        const next = { open: new Set([...s.open, ...need.open]), folded: new Set([...s.folded].filter((x) => !need.unfold.has(x))), pulled: new Set([...(s.pulled ?? []), ...need.pull]) };
        if (same(s, next)) return false;
        draw({ ...d, state: next });
        return true;
      }
      // A part with no lines, in the hidden grid (the code view a leaf's double-click went to):
      // the grid is shown, and the scene laid out with it opens down to the part.
      const sc = untrack(scene);
      if (sel?.kind === "part" && !untrack(showLonely) && sel.ids.some((id) => sc.holder(id) === undefined && sc.wouldHold(id) !== undefined)) {
        setShowLonely(true);
        settling = "open";
        return true;
      }
      const need = openings(model(), sc, sel, d.state.folded, groupsOf(model(), untrack(settings)).groups);
      if (!need) return false;
      const s = d.state;
      const next = { open: new Set([...s.open, ...need.open]), folded: new Set([...s.folded].filter((x) => !need.unfold.has(x))) };
      if (same(s, next)) return false;
      draw({ ...d, state: next });
      return true;
    },
    draws(sel) {
      if (now().mode.kind !== "fold") return true;
      const need = pulls(model(), untrack(scene), sel);
      return !(need && "code" in need);
    },
  };
  return store;
}

const selKey = (s: Sel | undefined) => (s ? selString(s) : "");

/** Whether two modes draw the same way: the same kind, at the same place, a fold on the same plan. */
function sameMode(a: Mode, b: Mode): boolean {
  if (a.kind === "fold") return b.kind === "fold" && samePlace(a.place, b.place) && a.budget === b.budget;
  return a.kind === b.kind;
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
