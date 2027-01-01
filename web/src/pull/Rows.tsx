// A long list in the panel, of rows of known heights: only those near the view are built, so 3,000
// files scroll as ten do. The panel scrolls, not the list: it's one part of what's in it. The PR
// view's file list is one too, in a scroller of its own.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, flush, For, onSettled, untrack, type Accessor, type Element } from "solid-js";
import { barsOver } from "../pages";
import type { RowsView } from "./held";

/** A row: what it is, whatever its place, and how tall. */
export interface Row {
  key: string;
  h: number;
}

/** A row where it is: its index, and how far down the list it starts. */
export type Placed<R> = { row: R; i: number; y: number };

export interface RowsApi extends RowsView {
  /** Scrolls row `key` into the view, under the panel's bars. */
  reveal: (key: string, to?: "start") => void;
  /** The element of row `key`: built, whether or not it's near the view, while `keep` names it. */
  element: (key: string) => HTMLElement | null;
}

/**
 * Where the row that was `i`th of `was`, and is gone, was: the index in the list now (`index`, by
 * key) of the first row after it that's still there, or the last before it. The rows may have moved
 * too, so not `i` itself.
 */
export function placeOf(was: readonly Row[], i: number, index: ReadonlyMap<string, number>): number {
  const now = (r: Row) => index.get(r.key);
  return was.slice(i + 1).map(now).find((n) => n !== undefined) ?? was.slice(0, i).map(now).findLast((n) => n !== undefined) ?? 0;
}

/** How far past the view rows are built, and how much is before the first measure. */
const AHEAD = 400;

export function Rows<R extends Row>(props: {
  rows: readonly R[];
  scroller: HTMLElement;
  /** A row that's always built, as the one with the focus is: the selected one. */
  keep?: string;
  /** What's stuck over the scroller's top: the panel's bars, its title's and its tabs', unless it says. */
  over?: number;
  /** Scrolls the panel, as the app's own scroll (not the user's). */
  scrollTo: (top: number) => void;
  api: (api: RowsApi) => void;
  attrs: Record<string, string | undefined>;
  onKeyDown?: (e: KeyboardEvent) => void;
  /** What stands at the end of the rows, with no height. */
  after?: Element;
  children: (at: Accessor<Placed<R>>) => Element;
}) {
  let box!: HTMLDivElement;
  const bars = () => untrack(() => props.over ?? barsOver(true));
  /** Each row's start, and the end of the last. */
  const starts = createMemo(() => {
    const out = [0];
    for (const r of props.rows) out.push(out.at(-1)! + r.h);
    return out;
  });
  const index = createMemo(() => new Map(props.rows.map((r, i) => [r.key, i])));
  /** The part of the list the panel shows, in its own pixels. */
  const [view, setView] = createSignal({ top: 0, bottom: 800 });
  const measure = () => {
    const at = box.getBoundingClientRect().top - props.scroller.getBoundingClientRect().top;
    const top = Math.max(0, -at);
    const bottom = Math.max(0, props.scroller.clientHeight - at);
    const v = untrack(view);
    if (v.top !== top || v.bottom !== bottom) setView({ top, bottom });
  };
  /** The row at `y`: the last that starts at or above it. */
  const rowAt = (y: number) => {
    const s = starts();
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid]! <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const range = createMemo(
    () => {
      const v = view();
      // In steps, so a scroll builds rows a few at a time and most of its events nothing.
      const from = Math.floor(Math.max(0, v.top - AHEAD) / AHEAD) * AHEAD;
      const to = Math.ceil((v.bottom + AHEAD) / AHEAD) * AHEAD;
      return { from: rowAt(from), to: Math.min(props.rows.length, rowAt(to) + 1) };
    },
    { equals: (a, b) => a.from === b.from && a.to === b.to },
  );
  /** The row with the focus: built however far the panel scrolls, or the focus would go with it. */
  const [focused, setFocused] = createSignal<string>();
  /** The rows built, by key: one that's where it was stays the same object, and is drawn no more. */
  let built = new Map<string, Placed<R>>();
  const placed = createMemo((): Placed<R>[] => {
    const { from, to } = range();
    const s = starts();
    const next = new Map<string, Placed<R>>();
    const add = (i: number) => {
      const row = props.rows[i]!;
      const was = built.get(row.key);
      next.set(row.key, was?.row === row && was.i === i && was.y === s[i] ? was : { row, i, y: s[i]! });
    };
    const kept = [...new Set([props.keep, focused()])].map((k) => index().get(k ?? "")).filter((i) => i !== undefined);
    kept.sort((a, b) => a - b);
    for (const i of kept) if (i < from) add(i);
    for (let i = from; i < to; i++) add(i);
    for (const i of kept) if (i >= to) add(i);
    built = next;
    return [...next.values()];
  });
  const element = (key: string) => box.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
  // A push took the row with the focus: it goes to the selected row, or else to the one that took
  // its place. (With none, the panel takes it: IssuePanel.tsx.)
  let last: { rows: readonly R[]; i: number } = { rows: [], i: 0 };
  createEffect(
    () => ({ key: focused(), i: index().get(focused() ?? ""), rows: props.rows }),
    ({ key, i, rows }) => {
      if (key === undefined) return;
      if (i !== undefined) return void (last = { rows, i });
      setFocused(undefined);
      if (document.activeElement !== document.body) return;
      const to = untrack(() => props.keep ?? rows[placeOf(last.rows, last.i, index())]?.key);
      const row = to === undefined ? null : element(to);
      (row?.matches("[tabindex]") ? row : row?.querySelector("a"))?.focus({ preventScroll: true });
    },
  );
  const leaves = () =>
    queueMicrotask(() => {
      // Gone from a row that's still here. (One that's removed is the effect's, above.)
      const key = untrack(focused);
      if (key !== undefined && element(key) && !box.contains(document.activeElement)) setFocused(undefined);
    });
  untrack(() => props.api)({
    element,
    inView: () => {
      const v = untrack(view);
      return untrack(() => ({ from: rowAt(v.top + bars()), to: rowAt(v.bottom) }));
    },
    steady: (change) => {
      const v = untrack(view);
      const i = untrack(() => rowAt(v.top + bars()));
      const key = v.top > 0 ? untrack(() => props.rows[i]?.key) : undefined;
      const was = untrack(() => starts()[i]!);
      change();
      const now = key === undefined ? undefined : untrack(() => index().get(key));
      if (now !== undefined) {
        const by = untrack(() => starts()[now]!) - was;
        if (by !== 0) props.scrollTo(props.scroller.scrollTop + by);
      }
      measure();
    },
    reveal: (key, to) => {
      flush();
      const i = untrack(() => index().get(key));
      if (i === undefined) return;
      const [y, end] = untrack(() => [starts()[i]!, starts()[i + 1]!]);
      const at = box.getBoundingClientRect().top - props.scroller.getBoundingClientRect().top;
      const over = at + y - bars();
      const under = at + end - props.scroller.clientHeight;
      if (over < 0 || to === "start") props.scrollTo(props.scroller.scrollTop + over);
      else if (under > 0) props.scrollTo(props.scroller.scrollTop + under);
      measure();
    },
  });
  onSettled(() => {
    const el = props.scroller;
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      resized.disconnect();
    };
  });
  return (
    <div ref={box} {...props.attrs} data-k="rows" onKeyDown={(e) => props.onKeyDown?.(e)} onFocusIn={(e) => setFocused(e.target.closest<HTMLElement>("[data-row]")?.dataset.row)} onFocusOut={leaves} style={{ "--h": `${starts().at(-1)}px` }} {...stylex.attrs(s.box)}>
      <For each={placed()} keyed={(p) => p.row.key}>
        {(p) => props.children(p)}
      </For>
      <div {...stylex.attrs(s.end)}>{props.after}</div>
    </div>
  );
}

const s = stylex.create({
  box: {
    position: "relative",
    height: "var(--h)",
  },
  end: {
    insetInline: 0,
    position: "absolute",
    bottom: 0,
  },
});
