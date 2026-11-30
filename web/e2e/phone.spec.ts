// The PR view on a phone (#186), on the recorded analysis of AdvanGrid/beghu#191 (v2, which
// `./dev-ctl start` and `reset` upload for tomsj): it starts folded to groups under the drawer;
// taps open, fold and pick, a double tap opens inside a part, and Up goes out one level; a part's
// lines are rows whose chip opens the line's details and lights its route, and whose Go › moves
// to the far end; the drawer's heights and tabs; Back through each kind of step, the map's zoom
// and place restored; a purpose's fold within 8 blocks; the key strip following Colour by, and
// the whole key; Drawn as at the end of Details; the order of actions with time running across;
// and at 720 px the desktop view, unchanged.
//
// The projects run it at a phone's size with touch: `phone` in Chromium's mobile emulation and
// `phone-webkit` in WebKit (iPhone 13's viewport), as iOS Safari's stand-in
// (playwright.config.ts). It only reads tomsj's analysis.
import { expect, test, type Page } from "@playwright/test";
import { committed } from "./analyses";

type Json = Record<string, any>;
const V2 = committed("v2");
const VIEW = "/AdvanGrid/beghu/pull/191/view";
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
/** Waits for the map's view to stop moving, and returns it. */
async function steadyView(page: Page) {
  // A tap's placement waits out the double tap it may begin (350 ms), then pans (300 ms).
  await page.waitForTimeout(450);
  let last = await viewOf(page);
  await expect
    .poll(async () => {
      const now = await viewOf(page);
      const same = JSON.stringify(now) === JSON.stringify(last);
      last = now;
      return same;
    }, { intervals: [150, 150, 250, 400] })
    .toBe(true);
  return last;
}
const height = async (page: Page) => Number(await drawer(page).getAttribute("data-height"));

async function signIn(page: Page): Promise<void> {
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
}

async function open(page: Page, search = ""): Promise<void> {
  await page.goto(VIEW + search);
  await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await expect(drawer(page)).toBeVisible();
  await settled(page);
}

/** The centre of a drawn item's visible face, on the page. */
async function centreOf(page: Page, id: string) {
  const box = (await item(page, id).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 14) };
}
/** Two quick taps on the same point. */
async function doubleTap(page: Page, p: { x: number; y: number }) {
  await page.touchscreen.tap(p.x, p.y);
  await page.touchscreen.tap(p.x, p.y);
}
/** Taps an item where its face is on the map, after it's in view and the map's at rest. */
async function tapItem(page: Page, id: string) {
  await settled(page);
  await steadyView(page);
  const p = await centreOf(page, id);
  await page.touchscreen.tap(p.x, p.y);
}
/** Taps an open frame's title, where it shows (a line drawn over it or not: lines take no tap). */
async function tapTitle(page: Page, id: string) {
  await settled(page);
  await steadyView(page);
  const r = (await item(page, id).locator("[data-title]").first().boundingBox())!;
  await page.touchscreen.tap(r.x + Math.min(40, r.width / 2), r.y + r.height / 2);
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
  await expect(page.locator('[data-perf="phone-pr"]')).toBeVisible();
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
  const map = (await viewport(page).boundingBox())!;
  const top = map.y + map.height - (await height(page));
  for (const b of await closedBlocks(page).all()) {
    const r = (await b.boundingBox())!;
    expect(r.x).toBeGreaterThanOrEqual(map.x - 1);
    expect(r.x + r.width).toBeLessThanOrEqual(map.x + map.width + 1);
    expect(r.y + r.height).toBeLessThanOrEqual(top + 1);
  }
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
  await page.touchscreen.tap(room!.x, room!.y);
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
  // Lines are never tapped on the map: a tap on one picks nothing.
  await settled(page);
  await steadyView(page);
  const onLine = await page.locator('[data-perf="canvas-line"]').first().evaluate((el) => {
    const path = el as SVGPathElement;
    const len = path.getTotalLength();
    for (let t = 0.2; t < 0.9; t += 0.05) {
      const p = path.getPointAtLength(len * t);
      const m = path.getScreenCTM()!;
      const x = m.a * p.x + m.c * p.y + m.e, y = m.b * p.x + m.d * p.y + m.f;
      const at = document.elementFromPoint(x, y);
      if (at && at.closest("[data-line],[data-line-drawn]") && !at.closest("[data-chrome]") && y < innerHeight * 0.4) return { x, y };
    }
    return null;
  });
  if (onLine) {
    await page.touchscreen.tap(onLine.x, onLine.y);
    await page.waitForTimeout(500);
    await expect.poll(() => selOf(page)).toBe(`part:${far}`);
  }
});

test("the drawer: three heights by the handle and the tabs, a still tap switches tabs, a pick opens it to half", async ({ page }) => {
  await open(page);
  const vh = (await page.locator('[data-perf="phone"]').boundingBox())!.height;
  const half = await height(page);
  // A tap on the handle: 150 px, and back to half.
  await page.locator('[data-perf="phone-grip"]').tap();
  await expect.poll(() => height(page)).toBe(150);
  await page.locator('[data-perf="phone-grip"]').tap();
  await expect.poll(() => height(page)).toBe(half);
  // Dragged up by a tab: nearly full; down by the handle: 150 px. A drag isn't a tab switch.
  await page.waitForTimeout(300); // the drawer's height glides
  const tab = (await page.locator('[data-perf="phone-tab-details"]').boundingBox())!;
  await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
  await page.mouse.down();
  await page.mouse.move(tab.x + tab.width / 2, tab.y - 150, { steps: 6 });
  await page.mouse.move(tab.x + tab.width / 2, 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => height(page)).toBeGreaterThanOrEqual(vh - 44 - 56 - 1);
  await expect(page.locator('[data-perf="phone-tab-elements"]')).toHaveAttribute("aria-selected", "true");
  await page.waitForTimeout(300);
  const grip = (await page.locator('[data-perf="phone-grip"]').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200, { steps: 6 });
  await page.mouse.move(grip.x + grip.width / 2, vh - 60, { steps: 6 });
  await page.mouse.up();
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

test("the order of actions: time runs across, with no switch", async ({ page }) => {
  await page.goto(`${VIEW}?lens=order`);
  const frame = page.locator('[data-perf="order-drawing"]');
  await expect(frame).toHaveAttribute("data-dir", "across", { timeout: 30_000 });
  await expect(page.locator('[data-perf="time-down"]')).toHaveCount(0);
  await expect(drawer(page)).toBeVisible();
});

test("at 720 px and wider the desktop view is unchanged; below it, the phone's, the selection kept", async ({ page }) => {
  await open(page, "?sel=part:crates-server");
  await page.setViewportSize({ width: 720, height: 800 });
  await expect(page.locator('[data-perf="tab-canvas"]')).toBeVisible();
  await expect(page.locator('[data-perf="canvas-toolbar"]')).toBeVisible();
  await expect(page.locator('[data-perf="zoom-bar"]')).toBeVisible();
  await expect(drawer(page)).toHaveCount(0);
  await expect(selOf(page)).toBe("part:crates-server");
  await page.setViewportSize({ width: 719, height: 800 });
  await expect(drawer(page)).toBeVisible();
  await expect(title(page)).toHaveText(nodeOf("crates-server").name);
});
