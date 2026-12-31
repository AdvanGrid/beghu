// Where a detail is scrolled to, kept as its width changes: a tablet turned, or a window dragged
// across the width where pages begin (pages.ts), lays the same words out in other lines, so the
// pixels scrolled say nothing. What was at the top of the view stays there.
import { onSettled, untrack } from "solid-js";
import { barsOver, pages } from "./pages";

/** What was at the top of the view, and how far into it that was (0 to 1). */
type Place = { el: Element; into: number };

/** Keeps the place of `scroller`, a PR's (`pr`) or an issue's detail, across the layouts. */
export function keepPlace(scroller: () => HTMLElement, pr: () => boolean): void {
  onSettled(() => {
    const sc = scroller();
    let place: Place | undefined;
    /** The scroll this last set: its own, not the reader's. */
    let own = -1;
    let width = sc.clientWidth;
    let paged = untrack(pages);
    const top = () => sc.getBoundingClientRect().top + untrack(() => barsOver(pr()));
    const note = () => {
      if (sc.scrollTop === own) return;
      own = -1;
      const box = sc.getBoundingClientRect();
      const y = top();
      const el = sc.scrollTop > 0 ? document.elementFromPoint(box.left + Math.min(40, box.width / 2), y + 1) : null;
      // Something over the detail (the lightbox) keeps the place as it was.
      if (sc.scrollTop > 0 && (el === null || el === sc || !sc.contains(el))) return;
      const r = el?.getBoundingClientRect();
      place = el && r && r.height > 0 ? { el, into: (y - r.top) / r.height } : undefined;
    };
    const resized = new ResizeObserver(() => {
      if (sc.clientWidth === width) return;
      width = sc.clientWidth;
      const was = paged;
      paged = untrack(pages);
      if ((!was && !paged) || !place?.el.isConnected) return;
      const r = place.el.getBoundingClientRect();
      sc.scrollTop += r.top + place.into * r.height - top();
      own = sc.scrollTop;
    });
    resized.observe(sc);
    sc.addEventListener("scrollend", note);
    return () => {
      resized.disconnect();
      sc.removeEventListener("scrollend", note);
    };
  });
}
