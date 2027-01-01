// Touch at desktop width (#186): width picks the layout, input picks the gestures. On the
// recorded analysis of AdvanGrid/beghu#191 (v2, tomsj's) at 1280 px with a touch screen: a tap
// selects as a click does and two quick taps open a block as a double-click does; a long press
// shows the hover card, kept once the finger lifts, until the next touch; two fingers pinch,
// zooming round the point between them; and a tap among lines asks "which line?", listing each
// one near it to pick, or to go to its far end. On the Order tab the key says
// "double-tap" once a finger presses ("double-click" to a mouse), and a double tap on a lifeline's
// head splits it. The fingers are Chromium's own touch events
// (DevTools' Input.dispatchTouchEvent), so the page sees what a touch screen sends.
//
// The `touch` project runs it in Chromium with `hasTouch` (playwright.config.ts). It only reads
// tomsj's analysis.
import { expect, test, type CDPSession, type Page } from "@playwright/test";

const VIEW = "/AdvanGrid/beghu/pull/191/view";
/** The view on its canvas: a bare link opens Files. */
const CANVAS = `${VIEW}?tab=canvas`;
const viewport = (page: Page) => page.locator('[data-perf="canvas-viewport"]');
const world = (page: Page) => page.locator('[data-perf="canvas-world"]');
const selOf = (page: Page) => new URL(page.url()).searchParams.get("sel");
const settled = (page: Page) => expect(page.locator('[data-perf="canvas-lines"]')).not.toHaveAttribute("data-gliding", "");
const card = (page: Page) => page.locator('[data-perf="hover-card"]');
const chooser = (page: Page) => page.locator('[data-perf="line-chooser"]');
const zoomOf = (page: Page) => world(page).evaluate((el) => Number((el as HTMLElement).style.getPropertyValue("--z")));

type Pt = { x: number; y: number };

async function open(page: Page, search = ""): Promise<CDPSession> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
  await page.goto(search ? VIEW + search : CANVAS);
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await settled(page);
  return page.context().newCDPSession(page);
}

const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: Pt[]) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i })) });

/** A finger held still at `p` for `ms`, then lifted. */
async function press(page: Page, cdp: CDPSession, p: Pt, ms: number): Promise<void> {
  await touch(cdp, "touchStart", [p]);
  await page.waitForTimeout(ms);
  await touch(cdp, "touchEnd", []);
}

/** A closed block's face, on the page. */
async function blockAt(page: Page): Promise<{ id: string; at: Pt }> {
  const b = page.locator('[data-perf="block"]:not([hidden] *):not([data-grid])').first();
  const r = (await b.boundingBox())!;
  return { id: (await b.getAttribute("data-id"))!, at: { x: r.x + r.width / 2, y: r.y + Math.min(14, r.height / 2) } };
}

/**
 * A point on the drawing, off every block, with at least two drawn lines within a finger's
 * reach (8 px) and the nearest of them closer than 4 px: where lines run together.
 */
async function amongLines(page: Page): Promise<Pt> {
  const p = await viewport(page).evaluate((vp) => {
    const box = vp.getBoundingClientRect();
    const paths = [...vp.querySelectorAll<SVGPathElement>('[data-perf="canvas-line"]')];
    const onScreen = (path: SVGPathElement, q: DOMPoint) => {
      const m = path.getScreenCTM()!;
      return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f };
    };
    const pts = paths.map((path) => {
      const len = path.getTotalLength();
      const out: { x: number; y: number }[] = [];
      for (let t = 0; t <= len; t += 3) out.push(onScreen(path, path.getPointAtLength(t)));
      return { id: path.dataset.line!, out };
    });
    for (const a of pts)
      for (const p of a.out) {
        if (p.x < box.left + 40 || p.x > box.right - 340 || p.y < box.top + 40 || p.y > box.bottom - 40) continue;
        const at = document.elementFromPoint(p.x, p.y);
        if (at?.closest('[data-perf="block"], [data-perf="group-block"], [data-chrome]')) continue;
        const near = pts.filter((b) => b.id !== a.id && b.out.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 8));
        if (near.length >= 1) return p;
      }
    return null;
  });
  if (!p) throw new Error("no lines running together in view");
  return p;
}

test("a tap selects, two quick taps open; a long press shows the hover card till the next touch", async ({ page }) => {
  const cdp = await open(page);
  const b = await blockAt(page);
  // A tap: a click.
  await press(page, cdp, b.at, 40);
  await expect.poll(() => selOf(page)).toBe(`part:${b.id}`);
  await expect(card(page)).toHaveCount(0);
  // A long press: the hover card, with Drawn as; it stays once the finger lifts, and selects nothing.
  await page.goto(CANVAS);
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/);
  await settled(page);
  const c = await blockAt(page);
  await press(page, cdp, c.at, 800);
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('[data-perf="drawn-as"]')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(card(page)).toBeVisible();
  expect(selOf(page)).not.toBe(`part:${c.id}`);
  // The next touch puts it away.
  const r = (await viewport(page).boundingBox())!;
  await press(page, cdp, { x: r.x + r.width - 30, y: r.y + r.height - 30 }, 40);
  await expect(card(page)).toHaveCount(0);
});

test("two quick taps on a block with parts inside open it, as a double-click does", async ({ page }) => {
  const cdp = await open(page);
  const opener = page.locator('[data-perf="block"][aria-expanded="false"]:not([hidden] *)').first();
  const id = (await opener.getAttribute("data-item"))!;
  const r = (await opener.boundingBox())!;
  const at = { x: r.x + r.width / 2, y: r.y + Math.min(14, r.height / 2) };
  // Within 350 ms: the four touches back to back.
  for (let k = 0; k < 2; k++) {
    await touch(cdp, "touchStart", [at]);
    await touch(cdp, "touchEnd", []);
  }
  await settled(page);
  await expect(page.locator(`[data-item="${id}"]`)).toHaveAttribute("aria-expanded", "true");
});

test("two fingers pinch, zooming round the point between them", async ({ page }) => {
  const cdp = await open(page);
  const r = (await viewport(page).boundingBox())!;
  const mid = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  const before = await zoomOf(page);
  // The drawing's point under the fingers' middle, before.
  const under = async () =>
    world(page).evaluate((el, m) => {
      const st = (el as HTMLElement).style;
      const vp = el.parentElement!.getBoundingClientRect();
      const z = Number(st.getPropertyValue("--z")), tx = parseFloat(st.getPropertyValue("--tx")), ty = parseFloat(st.getPropertyValue("--ty"));
      return { x: (m.x - vp.left - tx) / z, y: (m.y - vp.top - ty) / z };
    }, mid);
  const a = await under();
  await touch(cdp, "touchStart", [{ x: mid.x - 40, y: mid.y }, { x: mid.x + 40, y: mid.y }]);
  for (let k = 1; k <= 6; k++) await touch(cdp, "touchMove", [{ x: mid.x - 40 - 10 * k, y: mid.y }, { x: mid.x + 40 + 10 * k, y: mid.y }]);
  await touch(cdp, "touchEnd", []);
  const after = await zoomOf(page);
  expect(after).toBeGreaterThan(before * 1.4);
  const b = await under();
  expect(Math.abs(b.x - a.x)).toBeLessThan(3);
  expect(Math.abs(b.y - a.y)).toBeLessThan(3);
  // A pinch selects nothing.
  expect(selOf(page)).toBeNull();
});

test("a tap among lines asks which line: a pick selects it, Go › goes to its far end", async ({ page }) => {
  const cdp = await open(page);
  const at = await amongLines(page);
  await press(page, cdp, at, 40);
  await expect(chooser(page)).toBeVisible();
  const rows = chooser(page).locator('[data-perf="line-choice"]');
  expect(await rows.count()).toBeGreaterThanOrEqual(2);
  const id = (await rows.nth(1).getAttribute("data-line"))!;
  const members = await viewport(page)
    .locator('[data-perf="canvas-line"]')
    .evaluateAll((els, line) => els.find((e) => (e as HTMLElement).dataset.line === line)!.getAttribute("data-members")!, id);
  // A pick: that line selected, the question put away.
  await rows.nth(1).locator('[data-perf="line-choice-pick"]').tap();
  await expect.poll(() => selOf(page)).toBe(`line:${members.split(" ").join(",")}`);
  await expect(chooser(page)).toHaveCount(0);
  // Again, and Go ›: a part at the line's far end is selected once the glide lands.
  await page.goto(CANVAS);
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/);
  await settled(page);
  await press(page, cdp, await amongLines(page), 40);
  await expect(chooser(page)).toBeVisible();
  await chooser(page).locator('[data-perf="line-choice-go"]').first().tap();
  await expect(chooser(page)).toHaveCount(0);
  await expect.poll(() => selOf(page), { timeout: 5000 }).toMatch(/^(part|group):/);
  // A tap on a block is the block's, lines near it or not.
  const b = await blockAt(page);
  await settled(page);
  await press(page, cdp, (await blockAt(page)).at, 40);
  await expect.poll(() => selOf(page)).toBe(`part:${b.id}`);
  await expect(chooser(page)).toHaveCount(0);
});

test("the order of actions' key says double-click to a mouse and double-tap once a finger presses, and a double tap on a head splits it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
  await page.goto(`${VIEW}?tab=order`);
  const frame = page.locator('[data-perf="order-drawing"]');
  await expect(frame).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  // At desktop width the key is open, as it was.
  const split = page.locator('[data-perf="legend"] [data-perf="legend-row"][data-row="split"]');
  await expect(split).toContainText("Splits into its parts: double-click its head");
  // A finger's press on the lens: the key says a finger's gesture; a mouse's, back again.
  const head = page.locator('[data-perf="order-lane"][aria-label$="splits it into its parts"]').first();
  const id = (await head.getAttribute("data-id"))!;
  const centre = async () => {
    const r = (await head.boundingBox())!;
    return { x: r.x + r.width / 2, y: r.y + Math.min(14, r.height / 2) };
  };
  let at = await centre();
  await page.touchscreen.tap(at.x, at.y);
  await expect(split).toContainText("Splits into its parts: double-tap its head");
  await page.mouse.click(at.x, at.y);
  await expect(split).toContainText("Splits into its parts: double-click its head");
  // And what it says to a finger works: a double tap on the head splits it.
  await page.waitForTimeout(400);
  at = await centre();
  await page.touchscreen.tap(at.x, at.y);
  await page.touchscreen.tap(at.x, at.y);
  await expect(page.locator(`[data-perf="split-chip"][data-id="${id}"]`)).toBeVisible();
});
