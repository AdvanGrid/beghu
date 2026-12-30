// Held changes in a PR's lists, its files and its commits, as the detail's are (HeldDetail.tsx): a
// push never moves a row under the user. What a row says changes at once. Rows that arrive or go
// wait while the user is in intent mode over the panel, then apply behind the shift cue (a line
// where rows will open, a red outline on those that go). Changes off screen, or while nothing
// shows them, apply at once, and what's at the top of the view stays there.
import { createEffect, createSignal, flush, onCleanup, untrack, type Accessor } from "solid-js";
import { createCueTimer, createHidden, TINT_MS } from "../cue";

/** What the rows' view does for it (Rows.tsx). */
export interface RowsView {
  /** The rows in view, by index: from the first to one past the last. */
  inView: () => { from: number; to: number };
  /** Runs `change`, the row at the top of the view kept where it is. */
  steady: (change: () => void) => void;
}

type Cue = { lines: ReadonlyMap<string, number>; leaving: ReadonlySet<string> };

/** The key a line at the end of the list is under. */
export const END = "";

/** Where rows arrive and which go, from the rows `a` to `b`; and the indexes in `a` it touches. */
function change(a: readonly string[], b: readonly string[]): Cue & { at: number[]; arriving: ReadonlySet<string> } {
  const was = new Set(a);
  const is = new Set(b);
  const index = new Map(a.map((k, i) => [k, i]));
  const lines = new Map<string, number>();
  const at: number[] = [];
  let n = 0;
  const close = (before: string) => {
    if (n > 0) {
      lines.set(before, n);
      at.push(index.get(before) ?? a.length);
    }
    n = 0;
  };
  for (const k of b) {
    if (was.has(k)) close(k);
    else n++;
  }
  close(END);
  const leaving = new Set(a.filter((k) => !is.has(k)));
  for (const k of leaving) at.push(index.get(k)!);
  return { lines, leaving, at, arriving: new Set(b.filter((k) => !was.has(k))) };
}

/**
 * `target`, its rows held as described: `keys` are the rows a list shows, `mix` the list on screen
 * with what `target` says of its rows.
 */
export function createHeldList<L>(o: {
  target: Accessor<L>;
  keys: (l: L) => string[];
  mix: (shown: L, target: L) => L;
  reading: Accessor<boolean>;
  view: () => RowsView | undefined;
}) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const hidden = createHidden();
  const timer = createCueTimer(reduced);
  let applied = untrack(o.target);
  let waiting: L | undefined;
  const [shown, setShown] = createSignal<L>(() => applied);
  const [cue, setCue] = createSignal<Cue>();
  const [arrived, setArrived] = createSignal<ReadonlySet<string>>(new Set<string>());
  let tint: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(tint));

  const stop = () => {
    timer.stop();
    setCue(undefined);
  };
  const apply = (next: L) => {
    const { arriving } = change(untrack(() => o.keys(applied)), untrack(() => o.keys(next)));
    waiting = undefined;
    applied = next;
    stop();
    const show = () => {
      setShown(() => next);
      flush();
    };
    const view = o.view();
    if (view) view.steady(show);
    else show();
    clearTimeout(tint);
    setArrived(arriving);
    if (arriving.size > 0) tint = setTimeout(() => setArrived(new Set<string>()), TINT_MS);
  };
  const consider = (changed: boolean) => {
    if (waiting === undefined) return;
    if (untrack(hidden)) return stop();
    const c = change(untrack(() => o.keys(applied)), untrack(() => o.keys(waiting!)));
    const view = o.view()?.inView();
    if (!view || c.at.every((i) => i < view.from || i > view.to)) return apply(waiting);
    if (!untrack(o.reading)) return stop();
    if (timer.running() && !changed) return;
    setCue(c);
    timer.start(() => waiting !== undefined && apply(waiting));
  };
  createEffect(o.target, (t) => {
    if (t === applied) return;
    queueMicrotask(() => {
      if (t !== untrack(o.target)) return;
      waiting = t;
      setShown(() => o.mix(applied, t));
      flush();
      consider(true);
    });
  });
  createEffect(
    () => o.reading() && !hidden(),
    () => queueMicrotask(() => consider(false)),
  );
  return {
    shown,
    /** How many rows will open before row `key` (or at the `END`), while the cue shows. */
    opening: (key: string) => cue()?.lines.get(key),
    /** Whether row `key` is about to go. */
    leaving: (key: string) => cue()?.leaving.has(key) ?? false,
    /** Whether row `key` just arrived. */
    arrived: (key: string) => arrived().has(key),
  };
}
