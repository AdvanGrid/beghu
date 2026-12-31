// A finger dragged over the page, for the specs that run in Chromium and in WebKit. Chromium takes
// DevTools' touch events, which the browser itself scrolls by, as it does a real finger's. WebKit
// has no such way in: there the page is sent the same touch events, so what the app does with a
// finger is checked, and what the browser does (scrolling) isn't. Each event is stamped with when
// it would have come, not when a loaded machine got round to it, so a flick is one everywhere.
import type { Page } from "@playwright/test";

export type Pt = { x: number; y: number };
export type Finger = { move: (to: Pt, ms?: number) => Promise<void>; rest: (ms: number) => void; lift: () => Promise<void> };

const STEP_MS = 16;

/** Puts a finger down at `at`. It stays down till it's lifted. */
export async function press(page: Page, at: Pt): Promise<Finger> {
  const chromium = page.context().browser()?.browserType().name() === "chromium";
  const cdp = chromium ? await page.context().newCDPSession(page) : undefined;
  /** How long the finger has been down, in ms. */
  let clock = 0;
  const t0 = Date.now() / 1000;
  const send = async (type: "touchStart" | "touchMove" | "touchEnd", p: Pt) => {
    if (cdp) return void (await cdp.send("Input.dispatchTouchEvent", { type, timestamp: t0 + clock / 1000, touchPoints: type === "touchEnd" ? [] : [{ x: p.x, y: p.y }] }));
    await page.evaluate(
      ({ type, p, clock }) => {
        const w = window as unknown as { finger?: Element };
        if (type === "touchStart") w.finger = document.elementFromPoint(p.x, p.y)!;
        const target = w.finger!;
        // Playwright's WebKit makes no Touch or TouchEvent of a page's: an event with what one has.
        const touch = { identifier: 1, target, clientX: p.x, clientY: p.y };
        const on = type === "touchEnd" ? [] : [touch];
        const e = new Event(type.toLowerCase(), { bubbles: true, cancelable: true });
        for (const [k, value] of Object.entries({ touches: on, targetTouches: on, changedTouches: [touch], timeStamp: clock })) Object.defineProperty(e, k, { value });
        target.dispatchEvent(e);
      },
      { type, p, clock },
    );
  };
  let now = at;
  await send("touchStart", at);
  return {
    async move(to, ms = 160) {
      const from = now;
      const steps = Math.max(1, Math.round(ms / STEP_MS));
      for (let i = 1; i <= steps; i++) {
        now = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
        clock += STEP_MS;
        await send("touchMove", now);
      }
    },
    rest(ms) {
      clock += ms;
    },
    async lift() {
      await send("touchEnd", now);
      await cdp?.detach();
    },
  };
}

/** A finger from `from` to `to` over `ms`, resting there for `rest` before it lifts. */
export async function swipe(page: Page, from: Pt, to: Pt, { ms = 160, rest = 0 } = {}): Promise<void> {
  const finger = await press(page, from);
  await finger.move(to, ms);
  finger.rest(rest);
  await finger.lift();
}
