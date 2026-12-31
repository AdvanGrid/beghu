// The rows of a diff that are drawn: those in the pane and a few past it, by @tanstack/virtual-core
// at a fixed height, plus the ones a selection starts and ends in, which a scroll mustn't take away
// from under it.
//
// A browser draws nothing past a height of its own (Firefox's is the lowest, 17.9 million pixels),
// and a whole file of a million lines is higher. So past MOST_PX the pane scrolls a shorter box,
// each pixel of it standing for a little more than one of the rows'.
import { createEffect, createSignal, onSettled, untrack } from "solid-js";
import { defaultRangeExtractor, elementScroll, observeElementOffset, observeElementRect, Virtualizer, type Range } from "@tanstack/virtual-core";
import { filesView } from "../../layout.stylex";

export const ROW = filesView.row;
const MOST_PX = 16_000_000;
/** Rows drawn past each edge of the pane. */
const OVERSCAN = 16;

export function createWindow(o: {
  count: () => number;
  scroller: () => HTMLElement;
  /** Rows drawn wherever the pane is, in order. */
  pinned: () => readonly number[];
}) {
  const [rows, setRows] = createSignal<readonly number[]>([]);
  /** How far the rows are drawn from where their own heights put them: nothing, in a box of its true height. */
  const [shift, setShift] = createSignal(0);
  const whole = () => untrack(o.count) * ROW;
  const height = () => Math.min(o.count() * ROW, MOST_PX);
  /** How many of the rows' pixels one of the box's stands for. */
  const ratio = () => {
    const view = o.scroller().clientHeight;
    return whole() <= MOST_PX ? 1 : (whole() - view) / (MOST_PX - view);
  };
  const top = () => o.scroller().scrollTop * ratio();

  const extract = (range: Range): number[] => {
    const near = defaultRangeExtractor(range);
    const far = untrack(o.pinned).filter((i) => i < range.count && (i < near[0]! || i > near.at(-1)!));
    return far.length === 0 ? near : [...near, ...far].sort((a, b) => a - b);
  };
  const publish = () => {
    const next = v.getVirtualIndexes();
    setRows((was) => (was.length === next.length && was.every((x, i) => x === next[i]) ? was : next));
    setShift(whole() <= MOST_PX ? 0 : o.scroller().scrollTop - top());
  };
  const v: Virtualizer<HTMLElement, Element> = new Virtualizer<HTMLElement, Element>({
    count: 0,
    getScrollElement: o.scroller,
    estimateSize: () => ROW,
    overscan: OVERSCAN,
    rangeExtractor: extract,
    observeElementRect,
    observeElementOffset: (me, cb) => observeElementOffset(me, (offset, scrolling) => cb(offset * ratio(), scrolling)),
    scrollToFn: elementScroll,
    onChange: () => publish(),
  });
  let mounted = false;
  const settle = (count: number) => {
    // A new extractor: the core's window doesn't see what one reads.
    v.setOptions({ ...v.options, count, rangeExtractor: (r) => extract(r) });
    if (!mounted) return;
    v._willUpdate();
    publish();
  };
  createEffect(() => [o.count(), o.pinned()] as const, ([count]) => settle(count));
  onSettled(() => {
    const unmount = v._didMount();
    mounted = true;
    settle(untrack(o.count));
    return unmount;
  });

  return {
    /** The rows drawn, by index, in order. */
    rows,
    shift,
    /** The height of the box they're in. */
    height,
    /** The first row that's whole in the pane, and how many fit. */
    first: () => Math.ceil(top() / ROW - 0.01),
    fits: () => Math.floor(o.scroller().clientHeight / ROW),
    /** Scrolls so that row `i` is `below` pixels under the pane's top, as far as the rows go. */
    to: (i: number, below = 0) => {
      const el = o.scroller();
      el.scrollTop = Math.max(0, i * ROW - below) / ratio();
    },
    /** How far under the pane's top row `i` is. */
    under: (i: number) => i * ROW - top(),
  };
}
