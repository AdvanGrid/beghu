// Moving around the PR view: picks change the selection (a history entry each, desktop's rule;
// the phone's is slice 12's), a tab switch pushes one too, and the view-wide settings (lens,
// Show, Colour by, Boxes, Outlines, Lines) replace the current entry. Every move keeps the
// history entry's state: the PR panel's place the view's ← link goes back to. A pick that follows
// a link (in the panel, or Path's) also records where it came from in its entry's state, so the
// panel can offer the way back, after a reload too.
import { createContext, useContext } from "solid-js";
import type { Model } from "./model";
import type { Replacing, Sel, Tab, ViewState } from "./state";

export interface Nav {
  /** The view's state, from its URL. */
  state: () => ViewState;
  /** The selection the view shows: the URL's, forwarded to this analysis. */
  sel: () => Sel | undefined;
  /**
   * Selects `sel` (undefined: the PR), as a new history entry. `follow`: the reader followed a
   * link to it (the panel's, Path's), so the entry records where they came from (`came`).
   */
  select: (sel: Sel | undefined, follow?: boolean) => void;
  /** Switches the tab, as a new history entry. */
  tab: (tab: Tab) => void;
  /**
   * Sets Path's trail (`path=`; undefined: Path starts at the selection) and the selection its
   * pick makes, as one new history entry; `replace`, in place of the current one.
   */
  walk: (path: string | undefined, sel: Sel | undefined, replace?: boolean, follow?: boolean) => void;
  /** Sets a view-wide setting (undefined: its default), in place of the current entry. */
  set: (key: Replacing, value: string | undefined) => void;
  /**
   * Sets several view-wide settings at once, in place of the current entry; with `sel`, the
   * selection with them (a scenario picked drops another's step). `push`: as a new entry, a pick's.
   */
  setAll: (values: Partial<Record<Replacing, string | undefined>> & { sel?: Sel | undefined }, push?: boolean) => void;
  model: () => Model;
  /**
   * Where the reader came from to this entry by following a link (`select`'s `follow`), if they
   * did and it isn't where they are: that place (undefined: the PR), forwarded to this analysis,
   * and the way back there, the browser's Back to its entry (the entries since kept the
   * selection). None on the phone when that's the entry before: its top bar's Back goes there.
   */
  came: () => Came | undefined;
}

/** Where a followed link was followed from. */
export interface Came {
  sel: Sel | undefined;
  back: () => void;
}

export const NavContext = createContext<Nav>();

export function useNav(): Nav {
  const n = useContext(NavContext);
  if (!n) throw new Error("used outside the PR view");
  return n;
}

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
