// Swiping between a PR's tabs on a page (pages.ts, #261). The tab follows the finger with its
// neighbour beside it. Past a third of the width, or a flick, the neighbour is the tab; short of
// that the tab comes back; and past the first or the last it gives a little. What scrolls sideways
// under the finger scrolls instead, and a drag that starts up or down is the page's.
//
// The neighbour is built as the finger first goes its way, at the height it opens at, and is the
// same DOM once it's the tab. While the finger moves only one transform changes.
import { createEffect, createSignal, flush, onCleanup, untrack, type Accessor } from "solid-js";
import { pages } from "../pages";
import { PULL_TABS, pullTab, type PullTab } from "../selecting";

/** How far a finger goes before it's sideways or not, in px. */
const LOCK_PX = 10;
/** A flick: how fast it leaves (px a ms), and how far it went at least. */
const FLICK = 0.4;
const FLICK_PX = 30;
/** What an end gives, of the way the finger went. */
const GIVE = 0.25;
const SETTLE_MS = 180;
/** A finger that rested this long before it left flicks nothing. */
const RESTED_MS = 100;

/** The tab beside the one that's open: on its left (-1) or its right, and how much further down it's drawn. */
export type Beside = { tab: PullTab; side: 1 | -1; lift: number };

/** What the detail does for it (IssuePanel.tsx). */
export interface Places {
  /** How far down the detail is scrolled as a swipe opens `tab`. */
  opensAt: (tab: PullTab) => number;
  /** Opens it there. */
  open: (tab: PullTab, at: number) => void;
}

// Not inherited: moving the tabs restyles nothing in them.
try {
  CSS.registerProperty({ name: "--swiped", syntax: "<length>", inherits: false, initialValue: "0px" });
} catch {
  // Registered already (a hot reload), or a browser without it: the tabs move all the same.
}

/** What scrolls sideways under a touch on `el`, inside the detail's scroller. */
function sideways(el: Element, scroller: HTMLElement): Element | undefined {
  for (let n: Element | null = el; n && n !== scroller; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return n;
  }
  return undefined;
}

/** Whether a touch on `el`, on nothing that scrolls sideways, may move the tabs: not on what takes a drag itself. */
const free = (el: Element) => !el.closest('input, textarea, select, video, audio, [contenteditable]') && getSelection()?.isCollapsed !== false;

/** `track` holds the tabs' content; the tab beside is drawn by it, a width to its side. */
export function createSwipe(o: { scroller: () => HTMLElement; track: () => HTMLElement; places: Places }): { beside: Accessor<Beside | undefined>; moving: Accessor<boolean> } {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const [beside, setBeside] = createSignal<Beside>();
  const [moving, setMoving] = createSignal(false);
  /** The finger: where it came down, where it went sideways from once it has, and its last moves. */
  let finger: { id: number; x: number; y: number; from?: number; last: { x: number; t: number }[] } | undefined;
  /** A finger on what scrolls sideways itself: a line of code, a table, the strip of tabs. */
  let theirs: { of: Element; x: number; y: number } | undefined;
  let settling: Animation | undefined;
  let x = 0;

  const neighbour = (side: 1 | -1): PullTab | undefined => PULL_TABS[PULL_TABS.indexOf(untrack(pullTab)) + side];
  const draw = (to: number) => {
    x = to;
    o.track().style.setProperty("--swiped", `${to}px`);
  };
  const done = () => {
    settling = undefined;
    setBeside(undefined);
    setMoving(false);
  };
  /** Glides from where it is to its place. */
  const settle = () => {
    const from = x;
    draw(0);
    if (from === 0 || reduced.matches) return done();
    const glide = o.track().animate([{ transform: `translateX(${from}px)` }, { transform: "translateX(0px)" }], { duration: SETTLE_MS, easing: "ease-out" });
    settling = glide;
    glide.onfinish = () => settling === glide && done();
  };
  /** What's gliding is there now: another finger came down. */
  const finish = () => {
    settling?.cancel();
    if (settling) done();
  };
  /** The open tab alone, in its place, wherever the finger and the glide were. */
  const drop = () => {
    finger = theirs = undefined;
    settling?.cancel();
    draw(0);
    done();
  };
  const back = () => {
    const was = finger;
    finger = undefined;
    if (was?.from !== undefined) settle();
  };

  /** What the finger came down on, listened to itself. */
  let under: EventTarget | undefined;
  // A touch's events go to what it began on, and once the page has taken that away (a tab's list came
  // in its place), no further.
  const gone = (to: (e: TouchEvent) => void) => (e: Event) => {
    if (!o.scroller().contains(e.currentTarget as Node)) to(e as TouchEvent);
  };
  const follow = (el: EventTarget | undefined) => {
    for (const [name, on] of lost) {
      under?.removeEventListener(name, on);
      el?.addEventListener(name, on, { passive: false });
    }
    under = el;
  };

  const start = (e: TouchEvent) => {
    finish();
    follow(e.target!);
    theirs = undefined;
    // A second finger is a pinch.
    if (e.touches.length > 1) return back();
    const t = e.changedTouches[0]!;
    const el = e.target as Element;
    const of = sideways(el, o.scroller());
    if (of) theirs = { of, x: t.clientX, y: t.clientY };
    finger = !of && free(el) ? { id: t.identifier, x: t.clientX, y: t.clientY, last: [] } : undefined;
  };
  const move = (e: TouchEvent) => {
    if (theirs) {
      // At its end already, it has nowhere to go, and the browser would take the drag for its own
      // Back (Chrome does), closing the PR. No CSS on it stops that.
      const [dx, dy] = [e.touches[0]!.clientX - theirs.x, e.touches[0]!.clientY - theirs.y];
      const { scrollLeft, scrollWidth, clientWidth } = theirs.of;
      const ended = dx > 0 ? scrollLeft <= 0 : scrollLeft + clientWidth >= scrollWidth - 1;
      if (ended && Math.abs(dx) > Math.abs(dy) && e.cancelable) e.preventDefault();
      return;
    }
    const t = finger && [...e.changedTouches].find((c) => c.identifier === finger!.id);
    if (!finger || !t) return;
    if (finger.from === undefined) {
      const [dx, dy] = [Math.abs(t.clientX - finger.x), Math.abs(t.clientY - finger.y)];
      if (Math.max(dx, dy) < LOCK_PX) return;
      if (dy > dx) return void (finger = undefined);
      finger.from = t.clientX;
      setMoving(true);
    }
    if (e.cancelable) e.preventDefault();
    finger.last = [...finger.last.slice(-4), { x: t.clientX, t: e.timeStamp }];
    const by = t.clientX - finger.from;
    if (by === 0) return draw(0);
    const side = by < 0 ? 1 : -1;
    const tab = neighbour(side);
    if (untrack(beside)?.tab !== tab) setBeside(tab && { tab, side, lift: o.scroller().scrollTop - o.places.opensAt(tab) });
    const w = o.scroller().clientWidth;
    draw(tab ? Math.max(-w, Math.min(w, by)) : by * GIVE);
  };
  const end = (e: TouchEvent) => {
    if (!finger || ![...e.changedTouches].some((c) => c.identifier === finger!.id)) return;
    const { from, last } = finger;
    finger = undefined;
    if (from === undefined) return;
    flush();
    const to = untrack(beside);
    const [a, z] = [last[0]!, last.at(-1)!];
    const speed = z.t > a.t && e.timeStamp - z.t < RESTED_MS ? (z.x - a.x) / (z.t - a.t) : 0;
    const w = o.scroller().clientWidth;
    const flicked = Math.abs(speed) > FLICK && Math.abs(x) > FLICK_PX;
    // Flicked back the way it came, however far it got, it comes back.
    if (!to || !(flicked ? Math.sign(speed) === Math.sign(x) : Math.abs(x) > w / 3)) return settle();
    const was = untrack(pullTab);
    const top = o.scroller().scrollTop;
    const at = o.places.opensAt(to.tab);
    // In one frame the neighbour is the tab, where it was drawn, and the tab its neighbour.
    o.places.open(to.tab, at);
    setBeside({ tab: was, side: to.side === 1 ? -1 : 1, lift: at - top });
    flush();
    draw(x + to.side * w);
    settle();
  };

  const lost: [string, (e: Event) => void][] = [
    ["touchmove", gone(move)],
    ["touchend", gone(end)],
    ["touchcancel", gone(back)],
  ];

  createEffect(pages, (on, was) => {
    // Beside the list there's no swiping: a finger that was down moves nothing any more.
    if (!on) return void (was && drop());
    const el = o.scroller();
    el.addEventListener("touchstart", start, { passive: true });
    // Not passive: once it's the tabs' drag, the page keeps still.
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", back);
    return () => {
      follow(undefined);
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", back);
    };
  });
  // A tab opened another way meanwhile (a key, a push's link).
  createEffect(pullTab, (tab) => {
    if (finger?.from !== undefined || untrack(beside)?.tab === tab) drop();
  });
  onCleanup(() => settling?.cancel());
  return { beside, moving };
}
