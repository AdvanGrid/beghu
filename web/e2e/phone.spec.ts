// The PR view on a phone (#186), on the recorded analysis of AdvanGrid/beghu#191 (v2, which
// `./dev-ctl start` and `reset` upload for tomsj): it starts folded to groups under the drawer;
// taps open, fold and pick, a double tap opens inside a part, and Up goes out one level; a part's
// lines are rows whose chip opens the line's details and lights its route, and whose Go › moves
// to the far end; the drawer's heights and tabs; Back through each kind of step, the map's zoom
// and place restored; a purpose's fold within 8 blocks; the key strip following Colour by, and
// the whole key; Drawn as at the end of Details; the order of actions (View's Map switch, #219:
// `tab=order`, a history entry) with time running across, its bar inside the screen, its key
// folded behind Key and saying "double-tap", and the map fitted again on leaving it; the map at its fit from its first frame on a load, with no glide;
// Start over under View wherever there's something to start over from; a link followed in Details
// offering one way back; no app header or key-hint
// bar, and a way out to the PR while the view loads, fails or has no analysis; and at 900 px the
// desktop view, unchanged, a block opened on either side of it staying open and the map's place
// kept. (Pages themselves, #261, are pages.spec.ts's.)
//
// The projects run it at a phone's size with touch: `phone` in Chromium's mobile emulation and
// `phone-webkit` in WebKit (iPhone 13's viewport), as iOS Safari's stand-in
// (playwright.config.ts). Every tap on the map checks the map took it as a finger's
// (`data-tapped="touch"`), not as the click a browser sends after it, so neither project passes
// on the click path. A drag (the drawer's) needs more than a tap: Chromium's DevTools touch
// events drive it, which WebKit has no way to, so that test is Chromium's. WebKit reads the stack through an
// HTTPS front (https-front.ts), as it sends no Secure cookie over http. It only reads tomsj's
// analysis.
import { expect, type Page, type Route } from "@playwright/test";
import { committed } from "./analyses";
import { test } from "./test";

type Json = Record<string, any>;
const V2 = committed("v2");
const VIEW = "/AdvanGrid/beghu/pull/191/view";
/** The view on its canvas: a bare link opens Files. */
const CANVAS = `${VIEW}?tab=canvas`;
const GRAPH = "**/api/AdvanGrid/beghu/pulls/191/analysis";
const tops = V2.purposes.filter((p: Json) => !p.parent);
const nodeOf = (id: string): Json => V2.nodes.find((n: Json) => n.id === id);

const viewport = (page: Page) => page.locator('[data-perf="canvas-viewport"]');
const world = (page: Page) => page.locator('[data-perf="canvas-world"]');
const drawer = (page: Page) => page.locator('[data-perf="phone-drawer"]');
const elements = (page: Page) => page.locator('[data-perf="phone-elements"]');
const panel = (page: Page) => page.locator('[data-perf="phone-drawer"] [data-perf="view-panel"]');
const title = (page: Page) => page.locator('[data-perf="phone-title"]');
const selOf = (page: Page) => new URL(page.url()).searchParams.get("sel");
const attr = (id: string) => id.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
/** A drawn item, not hidden. */
const item = (page: Page, id: string) => page.locator(`[data-item="${attr(id)}"]:not([hidden] *)`);
/** The drawn closed blocks: parts, groups, rest blocks and parts outside the diff. */
const closedBlocks = (page: Page) =>
  page.locator(':is([data-perf="block"], [data-perf="group-block"], [data-perf="rest"], [data-perf="outside-block"]):not([hidden] *):not([data-grid])');
const settled = (page: Page) => expect(page.locator('[data-perf="canvas-lines"]')).not.toHaveAttribute("data-gliding", "");
/** The map's view: its pan and zoom, as the drawing's transform has them. */
const viewOf = (page: Page) =>
  world(page).evaluate((el) => {
    const st = (el as HTMLElement).style;
    return { x: Math.round(parseFloat(st.getPropertyValue("--tx"))), y: Math.round(parseFloat(st.getPropertyValue("--ty"))), z: Number(Number(st.getPropertyValue("--z")).toFixed(3)) };
  });
/** Waits for the map's view to stop moving, and returns it: the same at three reads far enough
 * apart that a pan under way (300 ms), or one a slow host starts late, shows between them. */
async function steadyView(page: Page) {
  // A tap's placement waits out the double tap it may begin (350 ms), then pans (300 ms).
  await page.waitForTimeout(450);
  let last = await viewOf(page);
  let same = 0;
  await expect
    .poll(async () => {
      await page.waitForTimeout(150);
      const now = await viewOf(page);
      same = JSON.stringify(now) === JSON.stringify(last) ? same + 1 : 0;
      last = now;
      return same;
    }, { intervals: [0] })
    .toBeGreaterThanOrEqual(2);
  return last;
}
const height = async (page: Page) => Number(await drawer(page).getAttribute("data-height"));
/** Waits for the drawer to finish gliding: its box as tall as its height (plus its top border), so
 * its tabs are where they'll stay. */
const drawerAtRest = (page: Page) =>
  expect
    .poll(async () => Math.abs((await drawer(page).boundingBox())!.height - (await height(page))) <= 1.5, { intervals: [50, 100, 100, 250] })
    .toBe(true);

async function signIn(page: Page): Promise<void> {
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
}

async function open(page: Page, search = ""): Promise<void> {
  await page.goto(search ? VIEW + search : CANVAS);
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await expect(drawer(page)).toBeVisible();
  await settled(page);
  await drawerAtRest(page);
}

/** The centre of a drawn item's visible face, on the page. */
async function centreOf(page: Page, id: string) {
  const box = (await item(page, id).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 14) };
}
/** Forgets how the map took its last tap, so the next one's is what's read. */
const unmark = (page: Page) => viewport(page).evaluate((el) => delete (el as HTMLElement).dataset.tapped);
/** A finger's tap on the map at `p`, taken as a touch: the map's own touch path, not a click. */
async function tapMap(page: Page, p: { x: number; y: number }) {
  await unmark(page);
  await page.touchscreen.tap(p.x, p.y);
  await expect(viewport(page)).toHaveAttribute("data-tapped", "touch");
}
/**
 * Two quick taps on the same point. In Chromium the four touch events go in one burst, stamped
 * 120 ms apart: two `touchscreen.tap`s wait on each other, and on a loaded host the second can
 * lift more than a double tap's 350 ms after the first.
 */
async function twoTaps(page: Page, p: { x: number; y: number }) {
  if (page.context().browser()?.browserType().name() !== "chromium") {
    await page.touchscreen.tap(p.x, p.y);
    await page.touchscreen.tap(p.x, p.y);
    // iOS sends a double click after them; Playwright's WebKit, whose taps are each on their own, doesn't.
    await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 2 })), p);
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  const at = [{ x: p.x, y: p.y }];
  const t0 = Date.now() / 1000;
  const send = (type: "touchStart" | "touchEnd", dt: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchStart" ? at : [], timestamp: t0 + dt });
  await Promise.all([send("touchStart", 0), send("touchEnd", 0.04), send("touchStart", 0.12), send("touchEnd", 0.16)]);
  await cdp.detach();
}
/** A double tap on the map, taken as touch. */
async function doubleTap(page: Page, p: { x: number; y: number }) {
  await unmark(page);
  await twoTaps(page, p);
  await expect(viewport(page)).toHaveAttribute("data-tapped", "touch");
}
/** Taps an item where its face is on the map, after it's in view and the map's at rest. */
async function tapItem(page: Page, id: string) {
  await settled(page);
  await steadyView(page);
  await tapMap(page, await centreOf(page, id));
}
/** Every closed block drawn lies in the map above the drawer: the drawing is fitted. */
async function expectFitted(page: Page) {
  const map = (await viewport(page).boundingBox())!;
  const top = map.y + map.height - (await height(page));
  const blocks = await closedBlocks(page).all();
  expect(blocks.length).toBeGreaterThan(0);
  for (const b of blocks) {
    const r = (await b.boundingBox())!;
    expect(r.x).toBeGreaterThanOrEqual(map.x - 1);
    expect(r.x + r.width).toBeLessThanOrEqual(map.x + map.width + 1);
    expect(r.y + r.height).toBeLessThanOrEqual(top + 1);
  }
}
/** Taps an open frame's title, where it shows (a line drawn over it or not: lines take no tap). */
async function tapTitle(page: Page, id: string) {
  await settled(page);
  await steadyView(page);
  const r = (await item(page, id).locator("[data-title]").first().boundingBox())!;
  await tapMap(page, { x: r.x + Math.min(40, r.width / 2), y: r.y + r.height / 2 });
}

/** The column group holding top-level part `id`, as the canvas names it. */
const CHANGED = "column:changed";

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("starts folded to groups, under the drawer at half, with nowhere to go back to", async ({ page }) => {
  await open(page);
  // Layout A's columns, each folded into one block: no part drawn.
  await expect(page.locator('[data-perf="group-block"]:not([hidden] *)')).not.toHaveCount(0);
  await expect(page.locator('[data-perf="block"]:not([hidden] *):not([data-grid])')).toHaveCount(0);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "false");
  await expect(title(page)).toHaveText("Whole system");
  await expect(page.locator('[data-perf="phone-back"]')).toHaveCount(0);
  await expect(page.locator('[data-perf="phone-pr"]')).toHaveText("← #191");
  // One screen: no app header, no key-hint bar.
  await expect(page.locator('[data-perf="app-header"]')).toBeHidden();
  await expect(page.locator('[data-perf="app-footer"]')).toBeHidden();
  const phone = (await page.locator('[data-perf="phone"]').boundingBox())!;
  expect(phone.y).toBeLessThanOrEqual(1);
  expect(phone.y + phone.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);
  // No desktop chrome: tabs, toolbar, zoom bar, legend.
  await expect(page.locator('[data-perf="tab-canvas"]')).toHaveCount(0);
  await expect(page.locator('[data-perf="canvas-toolbar"]:not([data-perf="phone-drawer"] *)')).toHaveCount(0);
  await expect(page.locator('[data-perf="zoom-bar"]')).toHaveCount(0);
  await expect(page.locator('[data-perf="legend"]')).toHaveCount(0);
  // The drawer at half, on Elements: the blocks with their parts, then View.
  const vh = page.viewportSize()!.height;
  expect(await height(page)).toBeGreaterThan(vh * 0.35);
  expect(await height(page)).toBeLessThan(vh * 0.55);
  await expect(elements(page)).toHaveAttribute("data-level", "pr");
  await expect(elements(page).locator(`[data-perf="phone-block-heading"][data-id="${CHANGED}"]`)).toBeVisible();
  await expect(elements(page).locator('[data-perf="phone-row"][data-id="crates-analysis"]')).toHaveCount(1);
  await expect(elements(page).locator('[data-perf="phone-view"]')).toHaveCount(1);
  await expect(elements(page).locator('[data-perf="picker-lens"]')).toHaveCount(1);
  await expect(elements(page).locator('[data-perf="lines-menu"]')).toHaveCount(1);
  await expect(elements(page).locator('[data-perf="phone-start-over"]')).toBeDisabled();
  // The whole drawing fits the map above the drawer.
  await expectFitted(page);
  // A mouse on the map (a narrow desktop window) focuses it, so the canvas's keys work.
  const map = (await viewport(page).boundingBox())!;
  await page.mouse.click(map.x + 6, map.y + 50);
  await expect(viewport(page)).toBeFocused();
});

test("the drawer is at half from its first frames on a load, with no glide up to it", async ({ page }) => {
  // From the page's start: each frame's drawer height against its room's, and every height
  // transition the drawer runs.
  await page.addInitScript(() => {
    const w = window as unknown as { frames: number[]; glides: number };
    w.frames = [];
    w.glides = 0;
    document.addEventListener("transitionrun", (e) => {
      if ((e as TransitionEvent).propertyName === "height" && (e.target as Element).matches('[data-perf="phone-drawer"]')) w.glides++;
    });
    const tick = () => {
      const d = document.querySelector<HTMLElement>('[data-perf="phone-drawer"]');
      if (d) w.frames.push(d.getBoundingClientRect().height / d.parentElement!.getBoundingClientRect().height);
      if (w.frames.length < 30) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.goto(CANVAS);
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await page.waitForFunction(() => (window as unknown as { frames: number[] }).frames.length >= 30);
  // Past its glide's 220 ms: none ran.
  await page.waitForTimeout(300);
  const glidesSoFar = () => page.evaluate(() => (window as unknown as { glides: number }).glides);
  const frames = await page.evaluate(() => (window as unknown as { frames: number[] }).frames);
  // Within a frame or two of its first, and at every frame after: half its room.
  for (const f of frames.slice(1)) expect(f).toBeCloseTo(0.5, 2);
  expect(await glidesSoFar()).toBe(0);
  expect(await drawer(page).evaluate((el) => el.getAnimations().length)).toBe(0);
  // A change after that still glides: the handle's tap down to 150 px.
  await page.locator('[data-perf="phone-grip"]').tap();
  await expect.poll(() => height(page)).toBe(150);
  // The height is set at the tap; the browser starts the glide, and says so, at its next frame.
  await expect.poll(glidesSoFar).toBe(1);
  await drawerAtRest(page);
  expect(await glidesSoFar()).toBe(1);
});

test("the map is at its fit from its first drawn frame on a load, with no glide to it", async ({ page }) => {
  // From the page's start: the drawing's transform at each frame the map has drawn it.
  await page.addInitScript(() => {
    const w = window as unknown as { views: { x: number; y: number; z: number }[]; ticks: number };
    w.views = [];
    w.ticks = 0;
    const tick = () => {
      w.ticks++;
      const vp = document.querySelector<HTMLElement>('[data-perf="canvas-viewport"]');
      const world = document.querySelector<HTMLElement>('[data-perf="canvas-world"]');
      if (vp?.dataset.drawn && world) {
        const st = world.style;
        w.views.push({ x: parseFloat(st.getPropertyValue("--tx")), y: parseFloat(st.getPropertyValue("--ty")), z: Number(st.getPropertyValue("--z")) });
      }
      if (w.views.length < 40 && w.ticks < 2000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.goto(CANVAS);
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  // 40 frames is past the glide's 300 ms.
  await page.waitForFunction(() => (window as unknown as { views: unknown[] }).views.length >= 40);
  const fitted = await steadyView(page);
  expect(fitted.z).toBeLessThan(1);
  const views = await page.evaluate(() => (window as unknown as { views: { x: number; y: number; z: number }[] }).views);
  // Every drawn frame, the first included, at the fit: no frame at zoom 1, none on the way.
  for (const v of views) expect({ x: Math.round(v.x), y: Math.round(v.y), z: Number(v.z.toFixed(3)) }).toEqual(fitted);
  await expectFitted(page);
  // A later fit still glides: Fit, after an open moved the view.
  await tapItem(page, CHANGED);
  const moved = await steadyView(page);
  expect(moved).not.toEqual(fitted);
  await page.evaluate(() => {
    const w = window as unknown as { zs: number[] };
    w.zs = [];
    const world = document.querySelector<HTMLElement>('[data-perf="canvas-world"]')!;
    const tick = () => {
      w.zs.push(Number(world.style.getPropertyValue("--z")));
      if (w.zs.length < 2000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.locator('[data-perf="phone-fit"]').tap();
  // A frame between the block's zoom and the whole (opened) drawing's: it glided (one is enough,
  // as a busy host may draw few frames in its 300 ms).
  const to = (await steadyView(page)).z;
  expect(to).not.toBeCloseTo(moved.z, 2);
  const zs = await page.evaluate(() => (window as unknown as { zs: number[] }).zs);
  const [first, last] = [zs[0]!, zs.at(-1)!];
  const between = zs.filter((z) => z > Math.min(first, last) + 1e-6 && z < Math.max(first, last) - 1e-6);
  expect(between.length).toBeGreaterThan(0);
});

test("a way out to the PR while the view loads, when it fails, and with no analysis yet", async ({ page }) => {
  const out = page.locator('[data-perf="phone-pr"]');
  // Loading: the graph held back.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(GRAPH, async (route: Route) => {
    await held;
    await route.continue();
  });
  await page.goto(CANVAS, { waitUntil: "commit" });
  await expect(page.locator('[data-perf="view-loading"]')).toBeAttached();
  await expect(out).toBeVisible();
  await expect(out).toHaveText("← #191");
  await expect(out).toHaveAttribute("href", "/AdvanGrid/beghu/pull/191");
  await expect(page.locator('[data-perf="app-header"]')).toBeHidden();
  release();
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await page.unroute(GRAPH);
  // Failing: Retry, and the way out, which leads to the PR's panel.
  await page.route(GRAPH, (route: Route) => route.fulfill({ status: 500, json: { error: "internal", message: "test" } }));
  await page.goto(CANVAS);
  await expect(page.locator('[data-perf="view-failed"]')).toContainText("Couldn't load the analysis");
  await expect(out).toBeVisible();
  await out.tap();
  await page.waitForURL((u) => u.pathname === "/AdvanGrid/beghu/pull/191");
  await page.unroute(GRAPH);
  // No analysis yet: the empty state, and the way out.
  await page.route(GRAPH, (route: Route) => route.fulfill({ status: 404, json: { error: "no_analysis", message: "test" } }));
  await page.goto(CANVAS);
  await expect(page.locator('[data-perf="no-analysis"]')).toBeVisible();
  await expect(out).toBeVisible();
  await expect(page.locator('[data-perf="app-header"]')).toBeHidden();
  await page.unroute(GRAPH);
});

test("a tap opens a folded block, picks a part, and an open block's title folds it", async ({ page }) => {
  await open(page);
  await tapItem(page, CHANGED);
  await settled(page);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => selOf(page)).toBe(`group:${CHANGED}`);
  await expect(title(page)).toHaveText("Changed");
  await expect(elements(page)).toHaveAttribute("data-level", "group");
  await expect(elements(page).locator('[data-perf="phone-fold-block"]')).toBeVisible();
  // Its width fills the map, at 0.4 or more.
  const z = (await steadyView(page)).z;
  expect(z).toBeGreaterThanOrEqual(0.4);
  const map = (await viewport(page).boundingBox())!;
  const col = (await item(page, CHANGED).boundingBox())!;
  expect(col.width).toBeGreaterThan(map.width * 0.8 - 1);
  // Its boxes come out folded: a tap opens one.
  const box = await page.locator(`[data-perf="group-block"][data-item^="box:changed:"]:not([hidden] *)`).first().getAttribute("data-item");
  await tapItem(page, box!);
  await settled(page);
  await expect(item(page, box!)).toHaveAttribute("aria-expanded", "true");
  // A part picks it; the drawer stays on its tab, at half or more.
  const partId = await item(page, box!).evaluate((el) => {
    const frame = el.getBoundingClientRect();
    for (const b of document.querySelectorAll<HTMLElement>('[data-perf="block"]:not([hidden] *)')) {
      const r = b.getBoundingClientRect();
      if (r.left >= frame.left && r.right <= frame.right && r.top >= frame.top && r.bottom <= frame.bottom) return b.dataset.id!;
    }
    return null;
  });
  expect(partId).not.toBeNull();
  await tapItem(page, partId!);
  await expect.poll(() => selOf(page)).toBe(`part:${partId}`);
  await expect(title(page)).toHaveText(nodeOf(partId!).name);
  await expect(elements(page)).toHaveAttribute("data-level", "part");
  // At the reader's zoom, 0.45 at least, in the middle of the map above the drawer.
  const v = await steadyView(page);
  expect(v.z).toBeGreaterThanOrEqual(0.45);
  const at = await centreOf(page, partId!);
  const mid = map.x + map.width / 2;
  expect(Math.abs(at.x - mid)).toBeLessThan(40);
  // The box's title folds it, dropping the pick inside: the box is what the drawer shows. (Fit
  // first: the pick's zoom leaves the title under the key strip.)
  await page.locator('[data-perf="phone-fit"]').tap();
  await tapTitle(page, box!);
  await settled(page);
  await expect(item(page, box!)).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => selOf(page)).toBe(`group:${box}`);
  await expect(elements(page)).toHaveAttribute("data-level", "group");
  // A tap in an open block's own room shows that block in the drawer.
  await steadyView(page);
  const room = await item(page, CHANGED).evaluate((el) => {
    const r = el.getBoundingClientRect();
    for (let y = r.bottom - 6; y > r.top + 30; y -= 7)
      for (let x = r.left + 6; x < r.right - 6; x += 9) {
        const at = document.elementFromPoint(x, y);
        if (at === el || (at?.parentElement === el && !at.closest("[data-title]"))) return { x, y };
      }
    return null;
  });
  expect(room).not.toBeNull();
  await tapMap(page, room!);
  await expect.poll(() => selOf(page)).toBe(`group:${CHANGED}`);
});

test("a double tap opens inside a part, as Open inside does; Up goes out one level and picks it", async ({ page }) => {
  // crates-analysis has parts inside: picked from the list, then opened inside on the map.
  await open(page, "?sel=part:crates-analysis");
  await settled(page);
  await expect(elements(page)).toHaveAttribute("data-level", "part");
  await expect(elements(page).locator('[data-perf="phone-open-inside"]')).toContainText("Open inside (4 parts)");
  await steadyView(page);
  const p = await centreOf(page, "crates-analysis");
  await doubleTap(page, p);
  await settled(page);
  await expect(item(page, "crates-analysis")).toHaveAttribute("aria-expanded", "true");
  await expect(title(page)).toHaveText(`Inside ${nodeOf("crates-analysis").name}`);
  await expect(elements(page)).toHaveAttribute("data-level", "inside");
  await expect(elements(page).locator('[data-perf="phone-row"]')).not.toHaveCount(0);
  await expect(selOf(page)).toBe("part:crates-analysis");
  // Up: out one level, the part you came from picked.
  const up = page.locator('[data-perf="phone-up"]');
  await expect(up).toHaveText(/^↑ Up to /);
  await up.tap();
  await settled(page);
  await expect(item(page, "crates-analysis")).toHaveAttribute("aria-expanded", "false");
  await expect(title(page)).toHaveText(nodeOf("crates-analysis").name);
  await expect(elements(page)).toHaveAttribute("data-level", "part");
  await expect(up).toHaveCount(0);
  // The drawer's Open inside does the same.
  await elements(page).locator('[data-perf="phone-open-inside"]').tap();
  await settled(page);
  await expect(item(page, "crates-analysis")).toHaveAttribute("aria-expanded", "true");
  await expect(title(page)).toHaveText(`Inside ${nodeOf("crates-analysis").name}`);
});

test("a double tap that opens inside is one step with its first tap's pick: Back once goes to before both", async ({ page }) => {
  // A block open with crates-analysis in it, picked by neither.
  await open(page, "?sel=part:crates-server");
  await settled(page);
  const before = { sel: selOf(page), title: await title(page).textContent() };
  await expect(item(page, "crates-analysis")).toHaveAttribute("aria-expanded", "false");
  await steadyView(page);
  await doubleTap(page, await centreOf(page, "crates-analysis"));
  await settled(page);
  await expect(item(page, "crates-analysis")).toHaveAttribute("aria-expanded", "true");
  await expect(title(page)).toHaveText(`Inside ${nodeOf("crates-analysis").name}`);
  await expect.poll(() => selOf(page)).toBe("part:crates-analysis");
  await page.locator('[data-perf="phone-back"]').tap();
  await expect.poll(() => selOf(page)).toBe(before.sel);
  await expect(title(page)).toHaveText(before.title!);
  await settled(page);
  await expect(item(page, "crates-analysis")).toHaveAttribute("aria-expanded", "false");
});

test("a part's lines are rows: the chip opens the line's details and lights its route, Go › moves to the far end", async ({ page }) => {
  await open(page, "?sel=part:crates-server");
  await expect(elements(page)).toHaveAttribute("data-level", "part");
  const out = elements(page).locator('[data-perf="phone-out"]');
  await expect(out).toContainText("Uses or sends to");
  const rows = elements(page).locator('[data-perf="phone-row"]:has([data-perf="phone-chip"])');
  await expect(rows).not.toHaveCount(0);
  const row = rows.first();
  const far = (await row.getAttribute("data-id"))!;
  const members = (await row.locator('[data-perf="phone-chip"]').getAttribute("data-line"))!;
  // The chip: the line's details in the Details tab, its route lit and the rest faded.
  await row.locator('[data-perf="phone-chip"]').tap();
  await expect.poll(() => selOf(page)).toBe(`line:${members}`);
  await expect(page.locator('[data-perf="phone-tab-details"]')).toHaveAttribute("aria-selected", "true");
  await expect(panel(page)).toBeVisible();
  await settled(page);
  await expect(page.locator("[data-line-drawn][data-lit]")).not.toHaveCount(0);
  await expect(page.locator('[data-item][data-focus="dim"]:not([hidden] *)').first()).toBeAttached();
  // Back on Elements, the part's rows are still there, the chip lit.
  await page.locator('[data-perf="phone-tab-elements"]').tap();
  await expect(elements(page)).toHaveAttribute("data-level", "part");
  await expect(elements(page).locator(`[data-perf="phone-chip"][data-line="${members}"]`).first()).toHaveAttribute("aria-pressed", "true");
  // Go ›: the far end, picked.
  await elements(page).locator(`[data-perf="phone-row"][data-id="${far}"] [data-perf="phone-go"]`).first().tap();
  await expect.poll(() => selOf(page)).toBe(`part:${far}`);
  await expect(title(page)).toHaveText(nodeOf(far).name);
  // Lines are never tapped on the map: a tap on one picks nothing. The point is on a drawn line,
  // in the map above the drawer, and what the page has there is the line.
  await settled(page);
  await steadyView(page);
  const map = (await viewport(page).boundingBox())!;
  const bottom = map.y + map.height - (await height(page));
  const onLine = await viewport(page).evaluate((vp, bottom) => {
    const top = vp.getBoundingClientRect().top + 40;
    for (const path of vp.querySelectorAll<SVGPathElement>('[data-perf="canvas-line"]')) {
      const len = path.getTotalLength();
      const m = path.getScreenCTM()!;
      for (let t = 0.05; t < 0.95; t += 0.02) {
        const p = path.getPointAtLength(len * t);
        const x = m.a * p.x + m.c * p.y + m.e, y = m.b * p.x + m.d * p.y + m.f;
        if (y < top || y > bottom - 10 || x < 10 || x > innerWidth - 10) continue;
        const at = document.elementFromPoint(x, y);
        if (at?.closest("[data-line],[data-line-drawn]") && !at.closest("[data-chrome]")) return { x, y, line: path.dataset.line! };
      }
    }
    return null;
  }, bottom);
  expect(onLine, "a drawn line in the map above the drawer").not.toBeNull();
  await tapMap(page, onLine!);
  await page.waitForTimeout(500);
  // The tap is what's under the line (here the block it crosses), never the line.
  expect(selOf(page)).not.toMatch(/^line:/);
  await expect(page.locator('[data-perf="phone-tab-details"]')).toHaveAttribute("aria-selected", "false");
});

test("the drawer: the handle's tap between 150 px and half, a still tap switches tabs, a pick opens it to half", async ({ page }) => {
  await open(page);
  const half = await height(page);
  const grip = page.locator('[data-perf="phone-grip"]');
  await expect(grip).toHaveAttribute("aria-expanded", "true");
  // A tap on the handle: 150 px, and back to half.
  await grip.tap();
  await expect.poll(() => height(page)).toBe(150);
  await expect(grip).toHaveAttribute("aria-expanded", "false");
  await grip.tap();
  await expect.poll(() => height(page)).toBe(half);
  await grip.tap();
  await expect.poll(() => height(page)).toBe(150);
  // The tabs are ARIA tabs over one panel: one tab stop, the arrow keys switching.
  const tabs = page.locator('[data-perf="phone-drawer"] [role="tab"]');
  await expect(tabs).toHaveCount(2);
  await expect(page.locator('[data-perf="phone-tab-elements"]')).toHaveAttribute("tabindex", "0");
  await expect(page.locator('[data-perf="phone-tab-details"]')).toHaveAttribute("tabindex", "-1");
  await expect(page.locator('[data-perf="phone-drawer-body"]')).toHaveAttribute("role", "tabpanel");
  await expect(page.locator('[data-perf="phone-drawer-body"]')).toHaveAttribute("aria-labelledby", "phone-tab-elements");
  await page.locator('[data-perf="phone-tab-elements"]').focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-perf="phone-tab-details"]')).toBeFocused();
  await expect(page.locator('[data-perf="phone-tab-details"]')).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(page.locator('[data-perf="phone-tab-elements"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-perf="phone-back"]')).toHaveCount(0);
  await grip.tap();
  await expect.poll(() => height(page)).toBe(150);
  // A still tap on a tab switches tabs, and isn't a step.
  await page.locator('[data-perf="phone-tab-details"]').tap();
  await expect(page.locator('[data-perf="phone-tab-details"]')).toHaveAttribute("aria-selected", "true");
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('[data-perf="phone-back"]')).toHaveCount(0);
  // A pick on the map keeps the tab, and opens the drawer to half at least.
  await expect.poll(() => height(page)).toBe(half);
  await page.locator('[data-perf="phone-grip"]').tap();
  await expect.poll(() => height(page)).toBe(150);
  await tapItem(page, CHANGED);
  await expect.poll(() => height(page)).toBe(half);
  await expect(page.locator('[data-perf="phone-tab-details"]')).toHaveAttribute("aria-selected", "true");
  await expect(panel(page).locator('[data-perf="group-panel"]')).toBeVisible();
});

test("the drawer drags by a tab and by its handle, a finger's drag never a tab switch", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "a finger's drag needs Chromium's DevTools touch events; WebKit can only tap");
  await open(page);
  const vh = (await page.locator('[data-perf="phone"]').boundingBox())!.height;
  const cdp = await page.context().newCDPSession(page);
  const finger = (type: "touchStart" | "touchMove" | "touchEnd", p?: { x: number; y: number }) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 0 }] : [] });
  const drag = async (from: { x: number; y: number }, toY: number) => {
    // The finger lands on what drags the drawer: its handle or its tabs.
    const on = await page.evaluate((p) => !!document.elementFromPoint(p.x, p.y)?.closest('[data-perf="phone-grip"], [role="tablist"]'), from);
    expect(on, "the drag starts on the drawer's handle or tabs").toBe(true);
    await finger("touchStart", from);
    for (let i = 1; i <= 10; i++) await finger("touchMove", { x: from.x, y: from.y + ((toY - from.y) * i) / 10 });
    await finger("touchEnd");
  };
  // Up by a tab: nearly full. A drag isn't a tab switch.
  const tab = (await page.locator('[data-perf="phone-tab-details"]').boundingBox())!;
  await drag({ x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 }, 40);
  await expect.poll(() => height(page)).toBeGreaterThanOrEqual(vh - 44 - 56 - 1);
  await expect(page.locator('[data-perf="phone-tab-elements"]')).toHaveAttribute("aria-selected", "true");
  await drawerAtRest(page);
  // Down by the handle: 150 px.
  const grip = (await page.locator('[data-perf="phone-grip"]').boundingBox())!;
  await drag({ x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 }, vh - 60);
  await expect.poll(() => height(page)).toBe(150);
  await expect(page.locator('[data-perf="phone-tab-elements"]')).toHaveAttribute("aria-selected", "true");
});

test("Back restores each step in turn: opens, picks, Open inside, Up, a jump to Details and a purpose fold", async ({ page }) => {
  await open(page);
  type Seen = { sel: string | null; title: string; view: { x: number; y: number; z: number }; tab: string; open: string | null };
  const seen = async (): Promise<Seen> => {
    await settled(page);
    return {
      sel: selOf(page),
      title: (await title(page).textContent())!,
      view: await steadyView(page),
      tab: (await page.locator('[data-perf="phone-tab-details"]').getAttribute("aria-selected")) === "true" ? "details" : "elements",
      open: await item(page, CHANGED).getAttribute("aria-expanded"),
    };
  };
  // The settings replace the entry: no step of their own.
  await elements(page).locator('[data-perf="picker-show"]').selectOption("reach");
  await expect.poll(() => new URL(page.url()).searchParams.get("show")).toBe("reach");
  await elements(page).locator('[data-perf="picker-show"]').selectOption("all");
  await expect.poll(() => new URL(page.url()).searchParams.get("show")).toBeNull();
  await expect(page.locator('[data-perf="phone-back"]')).toHaveCount(0);
  const trail: Seen[] = [await seen()];
  await tapItem(page, CHANGED); // opening a block
  await expect.poll(() => selOf(page)).toBe(`group:${CHANGED}`);
  // Back now, and the PR's number still leads out.
  await expect(page.locator('[data-perf="phone-back"]')).toHaveText("← Back");
  await expect(page.locator('[data-perf="phone-pr"]')).toHaveText("#191");
  trail.push(await seen());
  await elements(page).locator('[data-perf="phone-row"][data-id="crates-analysis"] [data-perf="phone-row-pick"]').tap(); // a pick in the list
  await expect.poll(() => selOf(page)).toBe("part:crates-analysis");
  trail.push(await seen());
  await elements(page).locator('[data-perf="phone-open-inside"]').tap(); // Open inside
  await expect(title(page)).toHaveText(/^Inside /);
  trail.push(await seen());
  await page.locator('[data-perf="phone-up"]').tap(); // Up
  await expect(title(page)).toHaveText(nodeOf("crates-analysis").name);
  trail.push(await seen());
  await elements(page).locator('[data-perf="phone-details"]').tap(); // a jump to Details
  await expect(page.locator('[data-perf="phone-tab-details"]')).toHaveAttribute("aria-selected", "true");
  trail.push(await seen());
  // A purpose's fold: the purpose this part serves, picked in the walkthrough.
  await panel(page).locator('[data-perf="in-purpose"] button').first().tap();
  await expect.poll(() => selOf(page)).toMatch(/^purpose:/);
  await expect(page.locator('[data-perf="key-chip"][data-dot]').first()).toBeAttached();
  trail.push(await seen());
  // Back through each: the canvas, the map's view, the tab and the title as each step left them.
  for (let i = trail.length - 1; i >= 1; i--) {
    const now = await seen();
    expect(now, `step ${i}`).toEqual(trail[i]);
    if (i % 2) await page.locator('[data-perf="phone-back"]').tap();
    else await page.goBack();
  }
  expect(await seen()).toEqual(trail[0]);
  await expect(page.locator('[data-perf="phone-back"]')).toHaveCount(0);
});

test("a link followed in Details: the top bar's Back is the way back, past a step that keeps the selection too; Details has no ← of its own", async ({ page }) => {
  const at = tops[1]!;
  await open(page, `?sel=purpose:${encodeURIComponent(at.id.replace(/^purpose:/, ""))}`);
  await page.locator('[data-perf="phone-tab-details"]').tap();
  // The panel's came-from link went with #219: Back is that link, at every width.
  const came = panel(page).locator('[data-perf="came-from"]');
  await panel(page).locator('[data-perf="walk-next"] [data-perf="next-row"]').first().tap();
  await expect.poll(() => selOf(page)).toMatch(/^part:/);
  const landed = selOf(page);
  await expect(page.locator('[data-perf="phone-back"]')).toBeVisible();
  await expect(came).toHaveCount(0);
  // A jump to Details is a step of its own that keeps the selection: Back twice to the purpose.
  await page.locator('[data-perf="phone-tab-elements"]').tap();
  await elements(page).locator('[data-perf="phone-details"]').tap();
  await expect(page.locator('[data-perf="phone-tab-details"]')).toHaveAttribute("aria-selected", "true");
  expect(selOf(page)).toBe(landed);
  await expect(came).toHaveCount(0);
  await page.locator('[data-perf="phone-back"]').tap();
  await expect(page.locator('[data-perf="phone-tab-elements"]')).toHaveAttribute("aria-selected", "true");
  expect(selOf(page)).toBe(landed);
  await page.locator('[data-perf="phone-back"]').tap();
  await expect.poll(() => selOf(page)).toBe(`purpose:${at.id.replace(/^purpose:/, "")}`);
  await expect(title(page)).toHaveText(at.name);
  await expect(page.locator('[data-perf="phone-back"]')).toHaveCount(0);
});

test("a purpose's fold, from the panel or a link: within 8 blocks, its dots in the key strip; the PR folds to groups again", async ({ page }) => {
  for (const p of tops) {
    await open(page, `?sel=purpose:${encodeURIComponent(p.id.replace(/^purpose:/, ""))}`);
    await expect(elements(page)).toHaveAttribute("data-level", "purpose");
    expect(await closedBlocks(page).count(), p.id).toBeLessThanOrEqual(8);
    expect(await closedBlocks(page).count(), p.id).toBeGreaterThan(0);
    await expect(page.locator(`[data-perf="key-chip"][data-dot="${attr(p.id)}"]`)).toBeAttached();
    await expect(title(page)).toHaveText(p.name);
  }
  // From the PR's walkthrough in Details: the purpose's fold is a step, and Back folds to groups again.
  await open(page);
  await page.locator('[data-perf="phone-tab-details"]').tap();
  const first = tops[0]!;
  await panel(page).locator('[data-perf="walk-next"] [data-perf="next-row"]').first().tap();
  await expect.poll(() => selOf(page)).toBe(`purpose:${first.id.replace(/^purpose:/, "")}`);
  await settled(page);
  expect(await closedBlocks(page).count()).toBeLessThanOrEqual(8);
  await expect(page.locator('[data-perf="group-block"][data-item^="column:"]:not([hidden] *)')).toHaveCount(0);
  await page.locator('[data-perf="phone-back"]').tap();
  await expect.poll(() => selOf(page)).toBeNull();
  await settled(page);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator('[data-perf="block"]:not([hidden] *):not([data-grid])')).toHaveCount(0);
});

test("the key strip follows Colour by, and more ▾ opens the whole key over the map", async ({ page }) => {
  await open(page);
  const chips = page.locator('[data-perf="key-chip"]');
  await expect(chips.first()).toBeVisible();
  for (const c of await chips.all()) expect(await c.getAttribute("data-row")).toMatch(/^change:/);
  // One line: the strip is a line high, whatever wraps past it unseen.
  const strip = (await page.locator('[data-perf="key-strip"]').boundingBox())!;
  expect(strip.height).toBeLessThan(40);
  // Another Colour by: its most-used values.
  const facet = V2.facets.find((f: Json) => !f.id.startsWith("outside-") && f.values.length > 1);
  await elements(page).locator('[data-perf="picker-colour"]').selectOption(facet.id);
  await expect.poll(() => new URL(page.url()).searchParams.get("colour")).toBe(facet.id);
  await expect(chips.first()).toHaveAttribute("data-row", /^value:/);
  await expect(page.locator('[data-perf="phone-back"]')).toHaveCount(0);
  // more ▾: the whole key over the map; again, it folds.
  await page.locator('[data-perf="key-more"]').tap();
  const key = page.locator('[data-perf="phone-key"]');
  await expect(key).toBeVisible();
  await expect(key.locator('[data-perf="legend-row"]')).not.toHaveCount(0);
  await page.locator('[data-perf="key-more"]').tap();
  await expect(key).toHaveCount(0);
  // With parts drawn, the whole key leads with the colour's values.
  await tapItem(page, CHANGED);
  await page.locator('[data-perf="group-block"][data-item^="box:changed:"]:not([hidden] *)').first().tap();
  await settled(page);
  await page.locator('[data-perf="key-more"]').tap();
  await expect(key.locator('[data-perf="legend-section"]').first()).toHaveAttribute("data-section", facet.name);
});

test("Details ends with a folded Drawn as: the hover card's content for the selection", async ({ page }) => {
  await open(page, "?sel=part:crates-server");
  await page.locator('[data-perf="phone-tab-details"]').tap();
  const fold = page.locator('[data-perf="phone-drawn-as"]');
  await expect(fold).toBeAttached();
  await expect(fold).not.toHaveAttribute("open", "");
  await fold.locator("summary").tap();
  await expect(fold.locator('[data-perf="drawn-as"]')).toBeVisible();
  await expect(fold.locator('[data-perf="drawn-as-row"]')).not.toHaveCount(0);
  // A block gets the Group panel, and its own Drawn as.
  await open(page, `?sel=group:${CHANGED}`);
  await page.locator('[data-perf="phone-tab-details"]').tap();
  await expect(panel(page).locator('[data-perf="group-panel"]')).toBeVisible();
  await expect(page.locator('[data-perf="phone-drawn-as"]')).toBeAttached();
});

test("View's Map switch: the order of actions (a history entry, `tab=order`), time running across with no switch, its bar inside the screen; Blocks again fits the map", async ({ page }) => {
  // The map fitted, then the order of actions: the drawing that comes back on leaving it is a new
  // one, and it's fitted too (not drawn at full size from the corner).
  await open(page);
  // The lens picker lists only the lenses: the order of actions is the map's switch.
  await expect(elements(page).locator('[data-perf="picker-lens"] option[value="order"]')).toHaveCount(0);
  const blocks = elements(page).locator('[data-perf="phone-map-blocks"]');
  const order = elements(page).locator('[data-perf="phone-map-order"]');
  await expect(blocks).toHaveAttribute("aria-pressed", "true");
  const entries = await page.evaluate(() => history.length);
  await order.tap();
  await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe("order");
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);
  await expect(order).toHaveAttribute("aria-pressed", "true");
  // Under it, View is the switch: the blocks' toolbar and Start over aren't for this drawing.
  await expect(elements(page).locator('[data-perf="canvas-toolbar"]')).toHaveCount(0);
  await expect(elements(page).locator('[data-perf="phone-start-over"]')).toHaveCount(0);
  const frame = page.locator('[data-perf="order-drawing"]');
  await expect(frame).toHaveAttribute("data-dir", "across", { timeout: 30_000 });
  await expect(page.locator('[data-perf="time-down"]')).toHaveCount(0);
  await expect(drawer(page)).toBeVisible();
  // The bar wraps inside the screen: the scenario picker on a line of its own.
  const width = page.viewportSize()!.width;
  await expect(page.locator('[data-perf="scenario-picker"]')).toBeVisible();
  for (const el of await page.locator('[data-perf="order-bar"] > *').all()) {
    const r = (await el.boundingBox())!;
    expect(r.x).toBeGreaterThanOrEqual(-1);
    expect(r.x + r.width, await el.textContent() ?? "").toBeLessThanOrEqual(width + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  // Elements offers no blocks to open on a map that draws the scenarios.
  await expect(elements(page).locator('[data-perf="phone-block-heading"]')).toHaveCount(0);
  await expect(elements(page).locator('[data-perf="phone-view"]')).toHaveCount(1);
  // Back undoes the switch, the map as it was; Blocks again is a new entry, the map fitted afresh.
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe("canvas");
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await page.goForward();
  await expect(frame).toHaveAttribute("data-dir", "across", { timeout: 30_000 });
  await blocks.tap();
  await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe("canvas");
  expect(await page.evaluate(() => history.length)).toBe(entries + 2);
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await settled(page);
  await steadyView(page);
  await expectFitted(page);
  await expect(elements(page).locator(`[data-perf="phone-block-heading"][data-id="${CHANGED}"]`)).toBeVisible();
});

test("Back from the order of actions to Blocks puts the map's view back as the entry left it, not fitted afresh", async ({ page }) => {
  await open(page);
  // An open moves the map off its fit: the column's width fills it.
  const fitted = await steadyView(page);
  await tapItem(page, CHANGED);
  await settled(page);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "true");
  const left = await steadyView(page);
  expect(left).not.toEqual(fitted);
  await elements(page).locator('[data-perf="phone-map-order"]').tap();
  await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe("order");
  await expect(page.locator('[data-perf="order-drawing"]')).toHaveAttribute("data-dir", "across", { timeout: 30_000 });
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe("canvas");
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await settled(page);
  expect(await steadyView(page)).toEqual(left);
});

test("the order of actions' key starts folded behind Key, unremembered, and says double-tap; a double tap on a head splits it", async ({ page }) => {
  await open(page);
  await elements(page).locator('[data-perf="phone-map-order"]').tap();
  const frame = page.locator('[data-perf="order-drawing"]');
  await expect(frame).toHaveAttribute("data-dir", "across", { timeout: 30_000 });
  // Folded: only its Key button, over the drawing's corner.
  const key = page.locator('[data-perf="legend"]');
  const keyButton = page.locator('[data-perf="legend-open"]');
  await expect(key).toHaveCount(0);
  await expect(keyButton).toHaveText("Key");
  // At the bottom right, over none of the lifelines' heads down the left.
  const kb = (await keyButton.boundingBox())!;
  for (const h of await page.locator('[data-perf="order-lane"]').all()) {
    const r = (await h.boundingBox())!;
    const overlaps = r.x < kb.x + kb.width && kb.x < r.x + r.width && r.y < kb.y + kb.height && kb.y < r.y + r.height;
    expect(overlaps, `Key over ${await h.getAttribute("data-id")}`).toBe(false);
  }
  // Open, it says a finger's gesture.
  await keyButton.tap();
  await expect(key).toBeVisible();
  await expect(key.locator('[data-perf="legend-row"][data-row="split"]')).toContainText("Splits into its parts: double-tap its head");
  await expect(key).not.toContainText("double-click");
  // Folded again; neither is remembered, so the desktop's key keeps its own.
  await page.locator('[data-perf="legend-close"]').tap();
  await expect(keyButton).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("beghu.pr-view-key"))).toBeNull();
  // And a reload starts it folded again.
  await keyButton.tap();
  await expect(key).toBeVisible();
  await page.reload();
  await expect(frame).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await expect(keyButton).toBeVisible();
  await expect(key).toHaveCount(0);
  // What it says works: a double tap on a head that splits (one above the drawer), splits it.
  const top = (await drawer(page).boundingBox())!.y;
  const heads = page.locator('[data-perf="order-lane"][aria-label$="splits it into its parts"]');
  let at: { id: string; x: number; y: number } | undefined;
  for (const h of await heads.all()) {
    const r = (await h.boundingBox())!;
    if (r.y + r.height / 2 < top - 10) {
      at = { id: (await h.getAttribute("data-id"))!, x: r.x + 30, y: r.y + r.height / 2 };
      break;
    }
  }
  expect(at).toBeDefined();
  await twoTaps(page, at!);
  await expect(page.locator(`[data-perf="split-chip"][data-id="${attr(at!.id)}"]`)).toBeVisible();
});

test("Start over is under View wherever there's something to start over from, and says why it's disabled at the start", async ({ page }) => {
  await open(page);
  const startOver = elements(page).locator('[data-perf="phone-start-over"]');
  const why = elements(page).locator('[data-perf="phone-start-over-why"]');
  // At the start: disabled, saying why.
  await expect(startOver).toBeDisabled();
  await expect(why).toBeVisible();
  await expect(startOver).toHaveAttribute("aria-describedby", (await why.getAttribute("id"))!);
  // A block opened: the drawer is about it, and View is under its list, Start over enabled.
  await tapItem(page, CHANGED);
  await settled(page);
  await expect(elements(page)).toHaveAttribute("data-level", "group");
  await expect(elements(page).locator('[data-perf="phone-view"]')).toHaveCount(1);
  await expect(startOver).toBeEnabled();
  await expect(why).toHaveCount(0);
  // A part picked inside it: still there.
  const box = (await page.locator(`[data-perf="group-block"][data-item^="box:changed:"]:not([hidden] *)`).first().getAttribute("data-item"))!;
  await tapItem(page, box);
  await settled(page);
  await expect(item(page, box)).toHaveAttribute("aria-expanded", "true");
  await expect(elements(page).locator('[data-perf="phone-view"]')).toHaveCount(1);
  await expect(startOver).toBeEnabled();
  // Start over from there: everything folded to groups again, and the whole drawing fitted.
  await startOver.scrollIntoViewIfNeeded();
  await startOver.tap();
  await settled(page);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator('[data-perf="block"]:not([hidden] *):not([data-grid])')).toHaveCount(0);
  await steadyView(page);
  await expectFitted(page);
  // Nothing to start over from now: View goes from a list that isn't the PR's or a purpose's.
  if ((await elements(page).getAttribute("data-level")) === "pr") await expect(startOver).toBeDisabled();
  else await expect(elements(page).locator('[data-perf="phone-view"]')).toHaveCount(0);
});

test("at 900 px and wider the desktop view is unchanged; below it, the phone's, the selection kept", async ({ page }) => {
  await open(page, "?sel=part:crates-server");
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.locator('[data-perf="tab-canvas"]')).toBeVisible();
  await expect(page.locator('[data-perf="canvas-toolbar"]')).toBeVisible();
  await expect(page.locator('[data-perf="zoom-bar"]')).toBeVisible();
  await expect(page.locator('[data-perf="app-header"]')).toBeVisible();
  await expect(page.locator('[data-perf="app-footer"]')).toBeVisible();
  await expect(drawer(page)).toHaveCount(0);
  await expect(selOf(page)).toBe("part:crates-server");
  await page.setViewportSize({ width: 899, height: 800 });
  await expect(drawer(page)).toBeVisible();
  await expect(title(page)).toHaveText(nodeOf("crates-server").name);
});

test("a block opened on the phone stays open across 900 px and back, as a window dragged keeps the reader's place", async ({ page }) => {
  await open(page);
  await tapItem(page, CHANGED);
  await settled(page);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "true");
  const box = (await page.locator(`[data-perf="group-block"][data-item^="box:changed:"]:not([hidden] *)`).first().getAttribute("data-item"))!;
  await tapItem(page, box);
  await settled(page);
  await expect(item(page, box)).toHaveAttribute("aria-expanded", "true");
  // Wide: the desktop view, the same blocks open and the same selection.
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(page.locator('[data-perf="tab-canvas"]')).toBeVisible();
  await settled(page);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "true");
  await expect(item(page, box)).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => selOf(page)).toBe(`group:${box}`);
  // Kept under the desktop's key for the PR (the lens's): another lens and back brings it back.
  const lens = page.locator('[data-perf="picker-lens"]');
  await lens.selectOption("data");
  await expect.poll(() => new URL(page.url()).searchParams.get("lens")).toBe("data");
  await settled(page);
  await lens.selectOption("modules");
  await expect.poll(() => new URL(page.url()).searchParams.get("lens")).toBeNull();
  await settled(page);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "true");
  await expect(item(page, box)).toHaveAttribute("aria-expanded", "true");
  // And back: still open, and Back still has its steps.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(drawer(page)).toBeVisible();
  await settled(page);
  await expect(item(page, CHANGED)).toHaveAttribute("aria-expanded", "true");
  await expect(item(page, box)).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('[data-perf="phone-back"]')).toBeVisible();
});

test("the map keeps the reader's zoom and place across 900 px, and a map they never moved is fitted anew", async ({ page }) => {
  await open(page);
  /** The map point at the middle of what the drawer leaves of it, and the zoom. */
  const middle = () =>
    page.evaluate(() => {
      const st = (document.querySelector('[data-perf="canvas-world"]') as HTMLElement).style;
      const [x, y, z] = ["--tx", "--ty", "--z"].map((k) => parseFloat(st.getPropertyValue(k))) as [number, number, number];
      const box = document.querySelector('[data-perf="canvas-viewport"]')!.getBoundingClientRect();
      const foot = document.querySelector('[data-perf="phone-drawer"]')?.getBoundingClientRect().top ?? box.bottom;
      return { x: (box.width / 2 - x) / z, y: ((foot - box.top) / 2 - y) / z, z };
    });
  // Never moved: the desktop fits its own.
  const fitted = await middle();
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(page.locator('[data-perf="tab-canvas"]')).toBeVisible();
  await settled(page);
  await expect.poll(async () => Math.abs((await middle()).z - fitted.z)).toBeGreaterThan(0.01);
  // Zoomed in by hand, it stays where the reader has it, at both widths.
  const zoomIn = page.locator('[data-perf="zoom-in"]');
  await zoomIn.click();
  await zoomIn.click();
  await steadyView(page);
  const seen = await middle();
  for (const size of [{ width: 390, height: 844 }, { width: 1000, height: 700 }]) {
    await page.setViewportSize(size);
    if (size.width < 900) await expect(drawer(page)).toBeVisible();
    else await expect(drawer(page)).toHaveCount(0);
    await settled(page);
    await steadyView(page);
    const now = await middle();
    expect(now.z).toBeCloseTo(seen.z, 2);
    // To the pixel across; down, the phone's middle is under its key strip, 34 px high.
    expect(Math.abs(now.x - seen.x) * now.z).toBeLessThan(2);
    expect(Math.abs(now.y - seen.y) * now.z).toBeLessThan(19);
  }
});

test("a purpose's fold keeps its scope (`at`) and its canvas across 900 px, and Back walks the same entries at both widths", async ({ page }) => {
  const at = tops[1]!;
  const slug = `purpose:${at.id.replace(/^purpose:/, "")}`;
  await open(page, `?sel=${encodeURIComponent(slug)}`);
  await expect(title(page)).toHaveText(at.name);
  // A part picked on the purpose's fold: the scope stays the purpose, which the URL says.
  const first = page.locator('[data-perf="block"]:not([hidden] *):not([data-grid])').first();
  const id = (await first.getAttribute("data-item"))!;
  await tapItem(page, id);
  await expect.poll(() => selOf(page)).toBe(`part:${id}`);
  const picked = selOf(page);
  const atOf = () => new URL(page.url()).searchParams.get("at");
  expect(atOf()).toBe(slug);
  // Wide: the desktop's view, the same scope and focus.
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(page.locator('[data-perf="tab-canvas"]')).toBeVisible();
  await expect(page.locator('[data-perf="crumbs"]')).toContainText(`All purposes › ${at.name} ›`);
  await expect(page.locator('[data-perf="crumbs"] [aria-current="location"]')).toHaveText(nodeOf(id).name);
  expect(selOf(page)).toBe(picked);
  expect(atOf()).toBe(slug);
  // Back at the desktop's width: the entry the phone made before the pick.
  await page.goBack();
  await expect.poll(() => selOf(page)).toBe(slug);
  await expect(page.locator('[data-perf="crumbs"]')).toHaveText(`All purposes › ${at.name}`);
  // And Forward, back on the phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(drawer(page)).toBeVisible();
  await page.goForward();
  await expect.poll(() => selOf(page)).toBe(picked);
  expect(atOf()).toBe(slug);
});

test("the crumb (#219 §3) is one line at the top of the drawer, above its tabs: a part's parents pick them; a long one is cut from the left, its last crumb always shown", async ({ page }) => {
  const crumb = drawer(page).locator('[data-perf="crumbs"]');
  const n = nodeOf("crates-analysis.src.schema");
  const src = nodeOf(n.parent);
  await open(page, `?sel=part:${n.id}`);
  await expect(crumb).toHaveText(`All purposes › ${nodeOf(src.parent).name} › ${src.name} › ${n.name}`);
  // The top bar's title stays.
  await expect(title(page)).toBeVisible();
  // One line, above the drawer's tabs.
  const row = (await crumb.boundingBox())!;
  const tabs = (await drawer(page).locator('[role="tablist"]').boundingBox())!;
  expect(row.y + row.height).toBeLessThanOrEqual(tabs.y + 1);
  expect(row.height).toBeLessThanOrEqual(34);
  // A parent is a part pick, a step of its own.
  await crumb.locator('button[data-perf="crumb"]', { hasText: src.name }).tap();
  await expect.poll(() => selOf(page)).toBe(`part:${src.id}`);
  await expect(crumb).toHaveText(`All purposes › ${nodeOf(src.parent).name} › ${src.name}`);
  await page.goBack();
  await expect.poll(() => selOf(page)).toBe(`part:${n.id}`);
  // A step's crumb, longer than the phone is wide: its start is cut off, its last crumb shown whole.
  const sc = V2.scenarios.find((x: Json) => x.chapters.length > 1);
  await open(page, `?sel=step:${sc.id.slice("scenario:".length)}/${sc.chapters[1].from + 1}`);
  const last = crumb.locator('[aria-current="location"]');
  await expect(last).toHaveText(`Step ${sc.chapters[1].from + 1}`);
  const first = (await crumb.locator('[data-perf="crumb"]').first().boundingBox())!;
  const end = (await last.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(first.x).toBeLessThan(0);
  expect(end.x).toBeGreaterThanOrEqual(0);
  expect(end.x + end.width).toBeLessThanOrEqual(width);
});
