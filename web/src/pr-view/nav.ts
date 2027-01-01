// Moving around the PR view (#219): each axis of reading an analysis has one owner in the URL,
// and one way back, the browser's history, at every width.
//
// - The scope (`at`, state.ts `Scope`): within what. The PR, a purpose, the unclaimed parts, or
//   the code view. The canvas draws it and nothing else decides it: its default, left out of the
//   URL, is the focus's place when the focus is one place, else the PR (`defaultScope`), and the
//   code view when the analysis can't fold. An explicit `at` wins over the focus; one the analysis
//   can't fold reads as the code view (`readScope`).
// - The focus (`sel`): about what. What the panel reads about.
// - A pick (`pickScope`): a purpose or the unclaimed parts (or the PR) sets both the scope and the
//   focus, from anywhere; anything else sets only the focus, unless the scope's fold can't draw it
//   (a part outside the purpose's fold, one the lens leaves out, one inside a part outside the
//   diff), which moves the scope to the code view in the same entry. A background click and
//   Escape set the focus to the scope (`selOfScope`) and never change it.
// - Up (§3): one crumb, Scope › Focus (Crumb.tsx), whose scope crumbs move the scope as a purpose
//   pick does (`scopeTo`), and Backspace walks it up one crumb.
//
// The history rules, the one place they're written (§7). View.tsx's `go` applies them, for the
// desktop and the phone alike:
//
// | Move                                                      | `HISTORY`   | History          |
// | --------------------------------------------------------- | ----------- | ---------------- |
// | the scope (a scope crumb, "Code view at ‹part›")          | `scope`     | a new entry      |
// | the focus (a pick, a purpose's moving the scope too);     | `focus`     | a new entry      |
// | Backspace (up one crumb)                                  |             |                  |
// | the tab                                                   | `tab`       | a new entry      |
// | an open or fold (the canvas's, or Order's chapters and    | `depth`     | a new entry      |
// | pills), Open inside, Fold to groups, Open all, Fold all,  |             | (the canvas's    |
// | Start over                                                |             | through `entry`) |
// | Start Path here                                           | `startPath` | a new entry      |
// | the lens, Show, Colour by, Boxes, Outlines, Lines;        | `setting`   | replaces it      |
// | Order's zoom, direction and split lanes; `scenario` and   |             |                  |
// | `chapter` as a setting                                    |             |                  |
// | stepping through users, j/k and Previous/Next through     | `stepping`  | the first step   |
// | steps                                                     |             | a new entry,     |
// |                                                           |             | then replaces    |
// | going through files, and picking a line (Files writes      | (none)      | replaces it      |
// | these itself: files/Files.tsx)                            |             |                  |
// | the panel's tab; hovering, lighting, pinning a legend row | (none)      | none             |
//
// The order of actions is a tab (#219 §5, `tab=order`): a step picked from outside it switches to
// it in the pick's entry (View.tsx). Order's zoom, direction and split lanes aren't in the URL:
// they make no entry and none restores them.
//
// An entry carries the canvas's snapshot (canvas/store.ts `snapshot`, and Order's open pills; on
// the phone the map's view and the drawer's too), kept as the entry is left: Back and Forward restore the drawing with the
// focus, and never push. A move that changes the canvas and the focus at once (an open-down with
// its pick, Backspace's fold and pick) is one entry: `entry` begins it, and whatever the tick
// writes joins it. A setting's replace never resets the canvas, Order or Path.
import { createContext, useContext } from "solid-js";
import type { Model } from "./model";
import { sameScope, type Place, type Replacing, type Scope, type Sel, type Tab, type ViewState } from "./state";

/** What a move does to the history: the table above. */
export type History = "entry" | "replace" | "stepping";

export const HISTORY = {
  scope: "entry",
  focus: "entry",
  tab: "entry",
  depth: "entry",
  startPath: "entry",
  setting: "replace",
  stepping: "stepping",
} as const satisfies Record<string, History>;

export interface Nav {
  /** The view's state, from its URL. */
  state: () => ViewState;
  /** The tab of the canvas's three that's on, or was when Files was opened: what's drawn. */
  on: () => Tab;
  /** The focus the view shows: the URL's, forwarded to this analysis. */
  sel: () => Sel | undefined;
  /** The scope the view stands in: the URL's `at` (or its default), forwarded, as the analysis can fold it. */
  scope: () => Scope;
  model: () => Model;
  /**
   * A pick of `sel` (undefined: the PR): a new entry, the scope as `pickScope` says; a step's
   * switches to the Order tab in it. `stepping`
   * names a run of steps (a responsibility's users, a scenario's steps): its first is a new entry,
   * the rest replace it.
   */
  select: (sel: Sel | undefined, stepping?: string) => void;
  /** The focus back to the scope (a background click, Escape), the scope kept: a new entry. */
  clear: () => void;
  /** A scope crumb: the scope `scope`, the focus its own (nothing at the PR and in the code view), as a new entry. */
  scopeTo: (scope: Scope) => void;
  /**
   * A step's scenario or chapter crumb: the Order tab on `scenario`, the focus back to the scope,
   * as a new entry; its chapters folded, or with `chapter` (0-based) only that one folded.
   */
  order: (scenario: string, chapter?: number) => void;
  /** "Code view at ‹part›": the code view, opened down to `part`, focused on it, as a new entry. */
  codeView: (part: string) => void;
  /** The scope moved without a pick (the fold can't draw a cold link's focus): in place of the current entry. */
  rescope: (scope: Scope) => void;
  /** Switches the tab (the phone's Map switch too, for Order), as a new history entry. */
  tab: (tab: Tab) => void;
  /**
   * Sets Path's trail (`path=`; undefined: Path starts at the focus) and the focus its pick makes,
   * the scope as `pickScope` says, as one new history entry; `replace`, in place of the current one.
   */
  walk: (path: string | undefined, sel: Sel | undefined, replace?: boolean) => void;
  /** Start Path here: Path's trail started at the focus, the focus and the scope kept, as a new entry. */
  startPath: () => void;
  /** Sets a view-wide setting (undefined: its default), in place of the current entry. */
  set: (key: Replacing, value: string | undefined) => void;
  /**
   * Sets several view-wide settings at once, in place of the current entry; with `sel`, the focus
   * with them (a scenario picked drops another's step), the scope kept, and `sel: undefined` the
   * focus back to the scope's own (`selOfScope`), never nothing under a purpose. `push`: as a new
   * entry (Order's opens and folds: depth).
   */
  setAll: (values: Partial<Record<Replacing, string | undefined>> & { sel?: Sel | undefined }, push?: boolean) => void;
  /**
   * Makes what follows (this tick) one new history entry, even if the URL doesn't change: an open
   * or fold, with the pick it makes if it makes one. The canvas's snapshot is kept for the entry
   * being left.
   */
  entry: () => void;
}

export const NavContext = createContext<Nav>();

export function useNav(): Nav {
  const n = useContext(NavContext);
  if (!n) throw new Error("used outside the PR view");
  return n;
}

// These read the model, not purposes.ts: an import of it here moves it out of the view's chunk
// into one of its own (Rolldown), which costs the view's bytes.

/** Whether the analysis can draw a place's fold: it has purposes (unclaimed parts, for those). */
export function folds(m: Model, pl: Place): boolean {
  if (pl.kind === "unclaimed") return m.a.unclaimed.length > 0;
  return m.a.purposes.length > 0 && (pl.kind === "pr" || m.purposes.has(pl.id));
}

/** The place a focus stands on, if it's one: nothing (the PR), one purpose, the unclaimed parts. */
function placeOf(sel: Sel | undefined, m: Model): Place | undefined {
  if (!sel) return { kind: "pr" };
  if (sel.kind === "purpose" && sel.ids.length === 1 && m.purposes.has(sel.ids[0]!)) return { kind: "purpose", id: sel.ids[0]! };
  return sel.kind === "unclaimed" ? { kind: "unclaimed" } : undefined;
}

/** `at`'s default for focus `sel`: its place, if it's one, else the PR; the code view when the analysis can't fold there. */
export function defaultScope(sel: Sel | undefined, m: Model): Scope {
  const pl = placeOf(sel, m);
  if (pl && folds(m, pl)) return pl;
  return folds(m, { kind: "pr" }) ? { kind: "pr" } : { kind: "code" };
}

/** The scope the URL's `at` (forwarded) and focus stand in: `at`, else its default; one the analysis can't fold reads as the code view. */
export function readScope(at: Scope | undefined, sel: Sel | undefined, m: Model): Scope {
  const s = at ?? defaultScope(sel, m);
  return s.kind === "code" || folds(m, s) ? s : { kind: "code" };
}

/** `at` as the URL writes it with focus `sel`: absent at its default. */
export function atParam(at: Scope | undefined, sel: Sel | undefined, m: Model): Scope | undefined {
  return at === undefined || sameScope(at, defaultScope(sel, m)) ? undefined : at;
}

/**
 * The scope a pick of `sel` leaves the view in, from scope `now`: a place's own (the PR's for
 * nothing); else `now`, unless its fold can't draw `sel` (`draws`), which is the code view's.
 */
export function pickScope(sel: Sel | undefined, now: Scope, m: Model, draws: (sel: Sel) => boolean): Scope {
  const pl = placeOf(sel, m);
  if (pl) return folds(m, pl) ? pl : defaultScope(undefined, m);
  if (sel && now.kind !== "code" && !draws(sel)) return { kind: "code" };
  return now;
}

/** The focus a scope stands for: a purpose, the unclaimed parts; nothing at the PR and in the code view. */
export const selOfScope = (s: Scope): Sel | undefined => (s.kind === "code" || s.kind === "pr" ? undefined : s.kind === "unclaimed" ? s : { kind: "purpose", ids: [s.id] });

/** The run of steps the step panel's Previous and Next and Order's j/k make: its first a new entry, the rest replace it. */
export const STEPS = "steps";

/** What `ids` name in `m`, selected together: parts, lines or purposes (the first's kind). */
export function selOf(m: Model, ids: string[]): Sel {
  const first = ids[0] ?? "";
  const kind = m.edges.has(first) ? "line" : m.purposes.has(first) ? "purpose" : "part";
  return { kind, ids };
}

/** A part's selection. */
export const part = (id: string): Sel => ({ kind: "part", ids: [id] });
/** A line's selection. */
export const line = (id: string): Sel => ({ kind: "line", ids: [id] });
