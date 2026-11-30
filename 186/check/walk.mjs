// The PR view's manual phone checklist (#186, items 1–13) driven in Chromium's device emulation,
// as DevTools' device mode does it: iPhone 13 and Pixel 7 (Playwright's descriptors, Chromium
// engine), each in light and dark, and a 1280×800 touch screen for item 13. Real touch input:
// `touchscreen.tap` for taps, DevTools' Input.dispatchTouchEvent for drags, pinches and long
// presses. Run from web/:  node ../.dev/tmp/phonecheck/walk.mjs [profile…]
// Writes screenshots, videos and results.json next to this file.
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(join(process.cwd(), "package.json"));
const { chromium, devices } = require("playwright");

const OUT = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(OUT, "shots");
const VIDEOS = join(OUT, "videos");
mkdirSync(SHOTS, { recursive: true });
mkdirSync(VIDEOS, { recursive: true });
const BASE = `http://localhost:${process.env.DEV_APP_PORT ?? "25273"}`;
const PR = "/AdvanGrid/beghu/pull/191";
const VIEW = `${PR}/view`;
const CHANGED = "column:changed";
const V2 = JSON.parse(readFileSync(join(process.cwd(), "../fixtures/pr-view/beghu-191/analysis-v2.json"), "utf8"));
const nodeOf = (id) => V2.nodes.find((n) => n.id === id);
const tops = V2.purposes.filter((p) => !p.parent);

// ---------------------------------------------------------------------------------------------
// Checks: a failed expectation throws with its message; `soft` notes go into the item's note.

class Fail extends Error {}
const ok = (cond, msg) => {
  if (!cond) throw new Fail(msg);
};
async function until(fn, msg, timeout = 8000, every = 100) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Fail(`${msg} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
    await new Promise((r) => setTimeout(r, every));
  }
}

// ---------------------------------------------------------------------------------------------
// The page's parts (the e2e specs' selectors).

const sel = {
  viewport: '[data-perf="canvas-viewport"]',
  world: '[data-perf="canvas-world"]',
  drawer: '[data-perf="phone-drawer"]',
  elements: '[data-perf="phone-elements"]',
  title: '[data-perf="phone-title"]',
  back: '[data-perf="phone-back"]',
  grip: '[data-perf="phone-grip"]',
  tabEl: '[data-perf="phone-tab-elements"]',
  tabDe: '[data-perf="phone-tab-details"]',
  panel: '[data-perf="phone-drawer"] [data-perf="view-panel"]',
};
const attr = (id) => id.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const item = (page, id) => page.locator(`[data-item="${attr(id)}"]:not([hidden] *)`);
const closedBlocks = (page) =>
  page.locator(':is([data-perf="block"], [data-perf="group-block"], [data-perf="rest"], [data-perf="outside-block"]):not([hidden] *):not([data-grid])');
const selOf = (page) => new URL(page.url()).searchParams.get("sel");
const titleOf = async (page) => (await page.locator(sel.title).textContent())?.trim();
const height = async (page) => Number(await page.locator(sel.drawer).getAttribute("data-height"));
const tabOf = async (page) => ((await page.locator(sel.tabDe).getAttribute("aria-selected")) === "true" ? "details" : "elements");
const viewOf = (page) =>
  page.locator(sel.world).evaluate((el) => {
    const st = el.style;
    return { x: Math.round(parseFloat(st.getPropertyValue("--tx"))), y: Math.round(parseFloat(st.getPropertyValue("--ty"))), z: Number(Number(st.getPropertyValue("--z")).toFixed(3)) };
  });
const settled = (page) => until(async () => (await page.locator('[data-perf="canvas-lines"]').getAttribute("data-gliding")) === null, "the lines stop gliding");
async function steadyView(page) {
  await page.waitForTimeout(450);
  let last = await viewOf(page);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(200);
    const now = await viewOf(page);
    if (JSON.stringify(now) === JSON.stringify(last)) return now;
    last = now;
  }
  return last;
}
const drawerAtRest = (page) =>
  until(async () => Math.abs((await page.locator(sel.drawer).boundingBox()).height - (await height(page))) <= 1.5, "the drawer stops gliding");
async function noOverflow(page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: innerWidth, bw: document.body.scrollWidth }));
  ok(r.sw <= r.w && r.bw <= r.w, `horizontal overflow: scrollWidth ${r.sw}/${r.bw} > ${r.w}`);
  return r;
}

async function signIn(page) {
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues", { timeout: 30_000 });
}
async function openView(page, search = "") {
  await page.goto(VIEW + search);
  await until(async () => !!(await page.locator(sel.viewport).getAttribute("data-drawn")), "the map is drawn", 30_000);
  await page.locator(sel.drawer).waitFor({ state: "visible" });
  await settled(page);
  await drawerAtRest(page);
  // The start view glides in from the drawing's full size (see results.md, bug 1): wait it out.
  await steadyView(page);
}
async function centreOf(page, id) {
  const box = await item(page, id).boundingBox();
  ok(box, `${id} is drawn`);
  return { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 14) };
}
const unmark = (page) => page.locator(sel.viewport).evaluate((el) => delete el.dataset.tapped);
async function tapMap(page, p) {
  await unmark(page);
  await page.touchscreen.tap(p.x, p.y);
  await until(async () => (await page.locator(sel.viewport).getAttribute("data-tapped")) === "touch", "the map took the tap as a finger's");
}
async function doubleTap(page, p) {
  await unmark(page);
  await page.touchscreen.tap(p.x, p.y);
  await page.touchscreen.tap(p.x, p.y);
  await until(async () => (await page.locator(sel.viewport).getAttribute("data-tapped")) === "touch", "the map took the taps as a finger's");
}
async function tapItem(page, id) {
  await settled(page);
  await steadyView(page);
  await tapMap(page, await centreOf(page, id));
}
/** The map's room above the drawer, on the page. */
async function mapRoom(page) {
  const map = await page.locator(sel.viewport).boundingBox();
  return { x: map.x, y: map.y, width: map.width, height: map.height - (await height(page)) };
}

// Fingers, through DevTools.
const touch = (cdp, type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i })) });
async function drag(page, cdp, from, to, steps = 10) {
  await touch(cdp, "touchStart", [from]);
  for (let i = 1; i <= steps; i++) {
    await touch(cdp, "touchMove", [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }]);
    await page.waitForTimeout(16);
  }
  await touch(cdp, "touchEnd", []);
}
async function pinch(page, cdp, mid, from = 40, step = 10, steps = 6) {
  await touch(cdp, "touchStart", [{ x: mid.x - from, y: mid.y }, { x: mid.x + from, y: mid.y }]);
  for (let k = 1; k <= steps; k++) {
    await touch(cdp, "touchMove", [{ x: mid.x - from - step * k, y: mid.y }, { x: mid.x + from + step * k, y: mid.y }]);
    await page.waitForTimeout(16);
  }
  await touch(cdp, "touchEnd", []);
}
async function press(page, cdp, p, ms) {
  await touch(cdp, "touchStart", [p]);
  await page.waitForTimeout(ms);
  await touch(cdp, "touchEnd", []);
}
/** The drawing's point under `m` (page px). */
const under = (page, m) =>
  page.locator(sel.world).evaluate((el, m) => {
    const st = el.style;
    const vp = el.parentElement.getBoundingClientRect();
    const z = Number(st.getPropertyValue("--z")), tx = parseFloat(st.getPropertyValue("--tx")), ty = parseFloat(st.getPropertyValue("--ty"));
    return { x: (m.x - vp.left - tx) / z, y: (m.y - vp.top - ty) / z };
  }, m);

// ---------------------------------------------------------------------------------------------
// The checklist. Each item gets (page, ctx) and returns a note; it throws `Fail` when it fails.
// Items return { status: "needs-device", note } where part of the check can't be made here.

function phoneItems(P) {
  const shot = async (page, n, name) => {
    const f = `${P}-${String(n).padStart(2, "0")}-${name}.png`;
    await page.screenshot({ path: join(SHOTS, f) });
    return f;
  };
  return [
    {
      n: 1,
      name: "Opens folded to groups, drawer at half, no app chrome; pinch zooms round the fingers, one finger drags",
      async run(page, cdp) {
        await openView(page);
        const groups = await page.locator('[data-perf="group-block"]:not([hidden] *)').count();
        const parts = await page.locator('[data-perf="block"]:not([hidden] *):not([data-grid])').count();
        ok(groups > 0 && parts === 0, `folded to groups: ${groups} group blocks, ${parts} parts drawn`);
        ok((await titleOf(page)) === "Whole system", `title: ${await titleOf(page)}`);
        ok(!(await page.locator('[data-perf="app-header"]').isVisible()), "app header hidden");
        ok(!(await page.locator('[data-perf="app-footer"]').isVisible()), "app footer hidden");
        const vh = page.viewportSize().height;
        const h = await height(page);
        ok(h > vh * 0.35 && h < vh * 0.55, `drawer at half: ${h}px of ${vh}`);
        const phone = await page.locator('[data-perf="phone"]').boundingBox();
        ok(phone.y <= 1 && phone.y + phone.height >= vh - 1, `the phone fills the screen: ${JSON.stringify(phone)}`);
        await noOverflow(page);
        // Every closed block lies above the drawer: fitted.
        const room = await mapRoom(page);
        for (const b of await closedBlocks(page).all()) {
          const r = await b.boundingBox();
          ok(r.x >= room.x - 1 && r.x + r.width <= room.x + room.width + 1 && r.y + r.height <= room.y + room.height + 1, `block within the map above the drawer: ${JSON.stringify(r)}`);
        }
        await shot(page, 1, "start");
        // Pinch round a point in the map's room.
        const mid = { x: room.x + room.width / 2, y: room.y + room.height * 0.55 };
        const v0 = await viewOf(page);
        const a = await under(page, mid);
        await pinch(page, cdp, mid);
        await page.waitForTimeout(200);
        const v1 = await viewOf(page);
        const b = await under(page, mid);
        ok(v1.z > v0.z * 1.4, `pinch zooms: ${v0.z} → ${v1.z}`);
        const drift = Math.hypot(b.x - a.x, b.y - a.y);
        ok(drift < 3, `the point between the fingers stays put: drifted ${drift.toFixed(1)} drawing px`);
        ok(selOf(page) === null, `a pinch selects nothing: sel=${selOf(page)}`);
        const vv = await page.evaluate(() => visualViewport.scale);
        ok(vv === 1, `the page itself didn't zoom: visualViewport.scale ${vv}`);
        await shot(page, 1, "after-pinch");
        // One finger drags the map by as much as it moved.
        const from = { x: mid.x + 30, y: mid.y + 20 };
        await drag(page, cdp, from, { x: from.x - 80, y: from.y - 50 });
        await page.waitForTimeout(200);
        const v2 = await viewOf(page);
        ok(Math.abs(v2.x - v1.x + 80) <= 3 && Math.abs(v2.y - v1.y + 50) <= 3 && v2.z === v1.z, `one finger drags by (-80,-50): view ${JSON.stringify(v1)} → ${JSON.stringify(v2)}`);
        ok(selOf(page) === null, `a drag selects nothing: sel=${selOf(page)}`);
        await shot(page, 1, "after-drag");
        return `${groups} group blocks, drawer ${h}/${vh}px; pinch z ${v0.z}→${v1.z}, drift ${drift.toFixed(1)}px; drag moved (${v2.x - v1.x},${v2.y - v1.y})`;
      },
    },
    {
      n: 2,
      name: "Tap a folded group: it opens, fills the map's width, title names it. Tap a part: to the middle, drawer keeps its tab",
      async run(page) {
        await openView(page);
        await tapItem(page, CHANGED);
        await settled(page);
        ok((await item(page, CHANGED).getAttribute("aria-expanded")) === "true", "Changed opened");
        await until(() => selOf(page) === `group:${CHANGED}`, "Changed picked");
        ok((await titleOf(page)) === "Changed", `title: ${await titleOf(page)}`);
        const v = await steadyView(page);
        const map = await page.locator(sel.viewport).boundingBox();
        const col = await item(page, CHANGED).boundingBox();
        ok(col.width > map.width * 0.8 - 1 && col.width <= map.width + 1, `fills the map's width: ${col.width.toFixed(0)} of ${map.width}`);
        await shot(page, 2, "group-open");
        // A box inside, folded: a tap opens it.
        const box = await page.locator('[data-perf="group-block"][data-item^="box:changed:"]:not([hidden] *)').first().getAttribute("data-item");
        await tapItem(page, box);
        await settled(page);
        ok((await item(page, box).getAttribute("aria-expanded")) === "true", `${box} opened`);
        const partsIn = await item(page, box).evaluate((el) => {
          const f = el.getBoundingClientRect();
          return [...document.querySelectorAll('[data-perf="block"]:not([hidden] *)')]
            .filter((b) => {
              const r = b.getBoundingClientRect();
              return r.left >= f.left && r.right <= f.right && r.top >= f.top && r.bottom <= f.bottom;
            })
            .map((b) => b.dataset.id);
        });
        ok(partsIn.length > 0, "the box has parts");
        // A part, on Elements: picked, in the middle, still Elements.
        const tab0 = await tabOf(page);
        await tapItem(page, partsIn[0]);
        await until(() => selOf(page) === `part:${partsIn[0]}`, `${partsIn[0]} picked`);
        ok((await titleOf(page)) === nodeOf(partsIn[0]).name, `title: ${await titleOf(page)}`);
        const v1 = await steadyView(page);
        const at = await centreOf(page, partsIn[0]);
        const room = await mapRoom(page);
        const dx = at.x - (room.x + room.width / 2);
        ok(Math.abs(dx) < 40, `the part is in the middle: ${dx.toFixed(0)}px off`);
        ok(at.y > room.y && at.y < room.y + room.height, `the part is above the drawer: y ${at.y.toFixed(0)} in ${room.y}–${(room.y + room.height).toFixed(0)}`);
        ok((await tabOf(page)) === tab0, `the drawer kept its tab (${tab0}), now ${await tabOf(page)}`);
        await shot(page, 2, "part-picked-elements");
        // On Details: a second part keeps Details.
        let second = "";
        const other = partsIn[1];
        if (other) {
          await page.locator(sel.tabDe).tap();
          await until(async () => (await tabOf(page)) === "details", "Details shown");
          await page.locator('[data-perf="phone-fit"]').tap();
          await settled(page);
          await tapItem(page, other);
          await until(() => selOf(page) === `part:${other}`, `${other} picked`);
          await steadyView(page);
          ok((await tabOf(page)) === "details", `the drawer kept Details, now ${await tabOf(page)}`);
          const at2 = await centreOf(page, other);
          const room2 = await mapRoom(page);
          ok(Math.abs(at2.x - (room2.x + room2.width / 2)) < 40, `the second part is in the middle: ${(at2.x - (room2.x + room2.width / 2)).toFixed(0)}px off`);
          await shot(page, 2, "part-picked-details");
          second = `; ${other} picked on Details, Details kept`;
        }
        return `Changed z ${v.z}, ${col.width.toFixed(0)}/${map.width}px wide; ${partsIn[0]} at ${dx.toFixed(0)}px from middle (z ${v1.z}), tab kept${second}`;
      },
    },
    {
      n: 3,
      name: 'Double-tap a part with parts inside: "Inside …" and "↑ Up to …". Tap Up',
      async run(page) {
        await openView(page, "?sel=part:crates-analysis");
        await settled(page);
        await steadyView(page);
        await doubleTap(page, await centreOf(page, "crates-analysis"));
        await settled(page);
        await until(async () => (await item(page, "crates-analysis").getAttribute("aria-expanded")) === "true", "crates-analysis opened inside");
        const name = nodeOf("crates-analysis").name;
        await until(async () => (await titleOf(page)) === `Inside ${name}`, "title Inside …");
        const up = page.locator('[data-perf="phone-up"]');
        const upText = (await up.textContent())?.trim();
        ok(/^↑ Up to /.test(upText ?? ""), `Up: ${upText}`);
        ok((await page.locator(sel.elements).getAttribute("data-level")) === "inside", "Elements lists what's inside");
        await steadyView(page);
        await shot(page, 3, "inside-with-up");
        await up.tap();
        await settled(page);
        await until(async () => (await item(page, "crates-analysis").getAttribute("aria-expanded")) === "false", "Up folds it");
        await until(async () => (await titleOf(page)) === name, "title back to the part");
        ok((await up.count()) === 0, "Up gone");
        ok(selOf(page) === "part:crates-analysis", `the part picked: ${selOf(page)}`);
        await steadyView(page);
        await shot(page, 3, "after-up");
        return `"Inside ${name}", "${upText}"; Up folds it and picks it`;
      },
    },
    {
      n: 4,
      name: "In Elements, tap a line's chip: Details shows the line, its route lights. Go back, then tap Go ›",
      async run(page) {
        await openView(page, "?sel=part:crates-server");
        const rows = page.locator(`${sel.elements} [data-perf="phone-row"]:has([data-perf="phone-chip"])`);
        ok((await rows.count()) > 0, "the part has line rows");
        const row = rows.first();
        const far = await row.getAttribute("data-id");
        const members = await row.locator('[data-perf="phone-chip"]').getAttribute("data-line");
        await row.scrollIntoViewIfNeeded();
        await shot(page, 4, "part-rows");
        await row.locator('[data-perf="phone-chip"]').tap();
        await until(() => selOf(page) === `line:${members}`, "the line picked");
        ok((await tabOf(page)) === "details", "Details shown");
        ok(await page.locator(sel.panel).isVisible(), "the panel shows");
        await settled(page);
        const lit = await page.locator("[data-line-drawn][data-lit]").count();
        ok(lit > 0, "the route is lit");
        const dim = await page.locator('[data-item][data-focus="dim"]:not([hidden] *)').count();
        await steadyView(page);
        await shot(page, 4, "line-details-lit");
        // Go back: the phone's Back.
        const hadBack = (await page.locator(sel.back).count()) > 0;
        ok(hadBack, "a chip's pick is a step: Back shows");
        await page.locator(sel.back).tap();
        await until(() => selOf(page) === "part:crates-server", "Back returns to the part");
        await until(async () => (await tabOf(page)) === "elements", "Back returns to Elements");
        await settled(page);
        // Go ›: the far end.
        const go = page.locator(`${sel.elements} [data-perf="phone-row"][data-id="${attr(far)}"] [data-perf="phone-go"]`).first();
        await go.scrollIntoViewIfNeeded();
        await go.tap();
        await until(() => selOf(page) === `part:${far}`, `Go › picks ${far}`);
        await until(async () => (await titleOf(page)) === nodeOf(far).name, "title the far end");
        await settled(page);
        await steadyView(page);
        await shot(page, 4, "go-far-end");
        return `chip → sel=line:${members}, Details, ${lit} lit / ${dim} dimmed; Back → crates-server on Elements; Go › → ${far}`;
      },
    },
    {
      n: 5,
      name: "Drag the drawer by the handle and by the tabs to all three heights; tap the handle to toggle; tap a tab without moving",
      async run(page, cdp) {
        await openView(page);
        const vh = (await page.locator('[data-perf="phone"]').boundingBox()).height;
        const half = await height(page);
        const grip = page.locator(sel.grip);
        const centre = async (loc) => {
          const r = await loc.boundingBox();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        };
        const onDragger = (p) => page.evaluate((p) => !!document.elementFromPoint(p.x, p.y)?.closest('[data-perf="phone-grip"], [role="tablist"]'), p);
        const seen = [];
        // By a tab, up to full.
        let from = await centre(page.locator(sel.tabDe));
        ok(await onDragger(from), "the finger lands on the tabs");
        await drag(page, cdp, from, { x: from.x, y: 40 });
        await until(async () => (await height(page)) >= vh - 44 - 56 - 1, "dragged up by a tab to full");
        ok((await tabOf(page)) === "elements", "a drag by a tab isn't a tab switch");
        await drawerAtRest(page);
        seen.push(`tab↑ ${await height(page)}`);
        ok((await grip.getAttribute("aria-expanded")) === "true", "grip expanded at full");
        await shot(page, 5, "full-by-tab");
        // By the handle, down to 150.
        from = await centre(grip);
        await drag(page, cdp, from, { x: from.x, y: vh - 60 });
        await until(async () => (await height(page)) === 150, "dragged down by the handle to 150");
        await drawerAtRest(page);
        seen.push(`grip↓ ${await height(page)}`);
        ok((await grip.getAttribute("aria-expanded")) === "false", "grip collapsed at 150");
        await shot(page, 5, "peek-by-grip");
        // By the handle, up to half.
        from = await centre(grip);
        await drag(page, cdp, from, { x: from.x, y: vh / 2 });
        await until(async () => (await height(page)) === half, `dragged up by the handle to half (${half})`);
        await drawerAtRest(page);
        seen.push(`grip↑ ${await height(page)}`);
        // By the handle, up to full.
        from = await centre(grip);
        await drag(page, cdp, from, { x: from.x, y: 30 });
        await until(async () => (await height(page)) >= vh - 44 - 56 - 1, "dragged up by the handle to full");
        await drawerAtRest(page);
        seen.push(`grip↑ ${await height(page)}`);
        // By a tab, down to half, then to 150.
        from = await centre(page.locator(sel.tabEl));
        await drag(page, cdp, from, { x: from.x, y: vh / 2 });
        await until(async () => (await height(page)) === half, "dragged down by a tab to half");
        await drawerAtRest(page);
        seen.push(`tab↓ ${await height(page)}`);
        from = await centre(page.locator(sel.tabEl));
        await drag(page, cdp, from, { x: from.x, y: vh - 40 });
        await until(async () => (await height(page)) === 150, "dragged down by a tab to 150");
        await drawerAtRest(page);
        seen.push(`tab↓ ${await height(page)}`);
        ok((await tabOf(page)) === "elements", "no drag switched tabs");
        // The handle's tap: 150 ↔ half.
        await grip.tap();
        await until(async () => (await height(page)) === half, "a tap on the handle opens to half");
        await drawerAtRest(page);
        await shot(page, 5, "half-by-grip-tap");
        await grip.tap();
        await until(async () => (await height(page)) === 150, "a tap on the handle folds to 150");
        await drawerAtRest(page);
        // A still tap on a tab: switches, no step.
        await page.locator(sel.tabDe).tap();
        await until(async () => (await tabOf(page)) === "details", "a still tap switches to Details");
        ok((await page.locator(sel.back).count()) === 0, "a tab switch isn't a step");
        await page.locator(sel.tabEl).tap();
        await until(async () => (await tabOf(page)) === "elements", "a still tap switches back to Elements");
        await drawerAtRest(page);
        await shot(page, 5, "tab-tapped");
        return `heights: start ${half}, ${seen.join(", ")}; grip tap 150↔${half}; still tab taps switch, no step`;
      },
    },
    {
      n: 6,
      name: "The back gesture through each kind of step: zoom and place come back; eventually the PR panel",
      async run(page) {
        // From the PR panel, as a reader comes: its View link.
        await page.goto(PR);
        const link = page.locator(`a[data-perf="analyse-main"][href="${VIEW}"]`);
        let from = "the PR panel's View link";
        try {
          await link.waitFor({ state: "visible", timeout: 15_000 });
          await link.tap();
        } catch {
          from = "a goto from the PR panel (no visible View link)";
          await page.goto(VIEW);
        }
        await page.waitForURL((u) => u.pathname === VIEW);
        await until(async () => !!(await page.locator(sel.viewport).getAttribute("data-drawn")), "the map is drawn", 30_000);
        await settled(page);
        await drawerAtRest(page);
        const len0 = await page.evaluate(() => history.length);
        const seen = async () => {
          await settled(page);
          return {
            sel: selOf(page),
            title: await titleOf(page),
            view: await steadyView(page),
            tab: await tabOf(page),
            open: await item(page, CHANGED).getAttribute("aria-expanded").catch(() => null),
          };
        };
        const trail = [{ kind: "start", s: await seen() }];
        // A tab switch before a step isn't one: the entry being left keeps it, so it's re-read then.
        const step = async (kind, act, wait, prep) => {
          if (prep) {
            await prep();
            trail[trail.length - 1].s = await seen();
          }
          await act();
          await wait();
          trail.push({ kind, s: await seen() });
        };
        await step("open a block (map tap)", () => tapItem(page, CHANGED), () => until(() => selOf(page) === `group:${CHANGED}`, "Changed picked"));
        await step(
          "a pick in the list",
          () => page.locator(`${sel.elements} [data-perf="phone-row"][data-id="crates-analysis"] [data-perf="phone-row-pick"]`).tap(),
          () => until(() => selOf(page) === "part:crates-analysis", "crates-analysis picked"),
        );
        await step("Open inside", () => page.locator(`${sel.elements} [data-perf="phone-open-inside"]`).tap(), () => until(async () => /^Inside /.test(await titleOf(page)), "inside"));
        await step("Up", () => page.locator('[data-perf="phone-up"]').tap(), () => until(async () => (await titleOf(page)) === nodeOf("crates-analysis").name, "up"));
        await step("a line's chip", async () => {
          await page.locator(`${sel.elements} [data-perf="phone-chip"]`).first().tap();
        }, () => until(() => /^line:/.test(selOf(page) ?? ""), "a line picked"));
        const toElements = async () => {
          await page.locator(sel.tabEl).tap();
          await until(async () => (await tabOf(page)) === "elements", "Elements");
        };
        await step("Go ›", () => page.locator(`${sel.elements} [data-perf="phone-go"]`).first().tap(),
          () => until(() => /^part:/.test(selOf(page) ?? "") && selOf(page) !== "part:crates-analysis", "Go › picked the far part"), toElements);
        await step("a jump to Details", () => page.locator(`${sel.elements} [data-perf="phone-details"]`).first().tap(), () => until(async () => (await tabOf(page)) === "details", "Details"));
        await step("a purpose fold", () => page.locator(`${sel.panel} [data-perf="in-purpose"] button`).first().tap(), () => until(() => /^purpose:/.test(selOf(page) ?? ""), "purpose picked"));
        await step("a double tap opening inside (map)", async () => {
          await settled(page);
          await steadyView(page);
          const blk = page.locator('[data-perf="block"][aria-expanded="false"]:not([hidden] *)').first();
          const r = await blk.boundingBox();
          await doubleTap(page, { x: r.x + r.width / 2, y: r.y + Math.min(14, r.height / 2) });
        }, () => until(async () => /^Inside /.test(await titleOf(page)), "inside a part of the fold"));
        await step("a jump to Details (again)", () => page.locator(`${sel.elements} [data-perf="phone-details"]`).first().tap(), () => until(async () => (await tabOf(page)) === "details", "Details"), toElements);
        await step("the purpose again, from Details", () => page.locator(`${sel.panel} [data-perf="in-purpose"] button`).first().tap(), () => until(() => /^purpose:/.test(selOf(page) ?? ""), "purpose picked"));
        await step("Start over", async () => {
          ok(!(await page.locator(`${sel.elements} [data-perf="phone-start-over"]`).isDisabled()), "Start over enabled");
          await page.locator(`${sel.elements} [data-perf="phone-start-over"]`).tap();
        }, () => until(async () => await page.locator(`${sel.elements} [data-perf="phone-start-over"]`).isDisabled(), "started over"), toElements);
        const lenTop = await page.evaluate(() => history.length);
        // Back, by the browser's history (what the phone's back gesture drives), one at a time.
        const mismatches = [];
        for (let i = trail.length - 1; i >= 1; i--) {
          const now = await seen();
          const want = trail[i].s;
          if (JSON.stringify(now) !== JSON.stringify(want)) mismatches.push(`after step ${i} (${trail[i].kind}): want ${JSON.stringify(want)}, got ${JSON.stringify(now)}`);
          await page.goBack();
        }
        const first = await seen();
        if (JSON.stringify(first) !== JSON.stringify(trail[0].s)) mismatches.push(`at the start: want ${JSON.stringify(trail[0].s)}, got ${JSON.stringify(first)}`);
        await shot(page, 6, "back-at-start");
        const noBack = (await page.locator(sel.back).count()) === 0;
        if (!noBack) mismatches.push("← Back still shows at the start");
        // One more: out of the view.
        await page.goBack();
        await page.waitForURL((u) => u.pathname !== VIEW, { timeout: 10_000 }).catch(() => {});
        const landed = new URL(page.url()).pathname;
        await page.waitForTimeout(800);
        await shot(page, 6, "landed-after-view");
        if (landed !== PR) mismatches.push(`landed on ${landed}, not the PR panel ${PR}`);
        ok(mismatches.length === 0, mismatches.join(" | "));
        return `via page.goBack() (the history the back gesture drives); entered by ${from}; ${trail.length - 1} steps (${trail.slice(1).map((t) => t.kind).join(", ")}), history ${len0}→${lenTop}; each restored sel, title, zoom/place, tab, opens; then ${landed}`;
      },
    },
    {
      n: 7,
      name: 'Pick a purpose from Details: fold ≤ 8 blocks, its dot in the strip. Tap "more ▾"',
      async run(page) {
        await openView(page);
        await page.locator(sel.tabDe).tap();
        await until(async () => (await tabOf(page)) === "details", "Details");
        const first = tops[0];
        const row = page.locator(`${sel.panel} [data-perf="walk-next"] [data-perf="next-row"]`).first();
        await row.scrollIntoViewIfNeeded();
        await shot(page, 7, "details-walkthrough");
        await row.tap();
        await until(() => selOf(page) === `purpose:${first.id.replace(/^purpose:/, "")}`, "the purpose picked");
        await settled(page);
        await steadyView(page);
        const n = await closedBlocks(page).count();
        ok(n > 0 && n <= 8, `the fold has ${n} blocks`);
        ok((await page.locator(`[data-perf="key-chip"][data-dot="${attr(first.id)}"]`).count()) > 0, "its dot is in the strip");
        await until(async () => (await titleOf(page)) === first.name, `title ${first.name}`);
        await noOverflow(page);
        await shot(page, 7, "purpose-fold");
        await page.locator('[data-perf="key-more"]').tap();
        const key = page.locator('[data-perf="phone-key"]');
        await key.waitFor({ state: "visible", timeout: 5000 });
        const rows = await key.locator('[data-perf="legend-row"]').count();
        ok(rows > 0, "the whole key has rows");
        const kb = await key.boundingBox();
        const vw = page.viewportSize().width;
        ok(kb.x >= -1 && kb.x + kb.width <= vw + 1, `the key is inside the screen: ${JSON.stringify(kb)}`);
        ok((await page.locator('[data-perf="key-more"]').getAttribute("aria-expanded")) === "true", "more ▾ expanded");
        await shot(page, 7, "key-more");
        await page.locator('[data-perf="key-more"]').tap();
        await until(async () => (await key.count()) === 0, "more ▾ folds the key");
        // Every top-level purpose, by link.
        const counts = [];
        for (const p of tops) {
          await openView(page, `?sel=purpose:${encodeURIComponent(p.id.replace(/^purpose:/, ""))}`);
          const c = await closedBlocks(page).count();
          ok(c > 0 && c <= 8, `${p.id}: ${c} blocks`);
          ok((await page.locator(`[data-perf="key-chip"][data-dot="${attr(p.id)}"]`).count()) > 0, `${p.id}'s dot in the strip`);
          counts.push(c);
        }
        return `"${first.name}": ${n} blocks, dot in strip; key ${rows} rows; all ${tops.length} purposes ${counts.join("/")} blocks`;
      },
    },
    {
      n: 8,
      name: "Change Colour by under View: the strip follows",
      async run(page) {
        await openView(page);
        const chips = page.locator('[data-perf="key-chip"]');
        const before = await chips.evaluateAll((els) => els.map((e) => e.getAttribute("data-row")));
        ok(before.length > 0 && before.every((r) => /^change:/.test(r ?? "")), `chips by change: ${before.join(",")}`);
        const strip = await page.locator('[data-perf="key-strip"]').boundingBox();
        ok(strip.height < 40, `the strip is one line: ${strip.height}px`);
        const picker = page.locator(`${sel.elements} [data-perf="picker-colour"]`);
        await picker.scrollIntoViewIfNeeded();
        await shot(page, 8, "colour-by-change");
        const facet = V2.facets.find((f) => !f.id.startsWith("outside-") && f.values.length > 1);
        await picker.selectOption(facet.id);
        await until(() => new URL(page.url()).searchParams.get("colour") === facet.id, "colour= in the URL");
        await until(async () => /^value:/.test((await chips.first().getAttribute("data-row")) ?? ""), "the strip follows");
        const after = await chips.evaluateAll((els) => els.map((e) => e.textContent.trim()));
        ok((await page.locator(sel.back).count()) === 0, "a setting isn't a step");
        await noOverflow(page);
        await shot(page, 8, `colour-by-${facet.id}`);
        return `change chips → ${facet.name}: ${after.slice(0, 4).join(", ")}${after.length > 4 ? "…" : ""}; not a step`;
      },
    },
    {
      n: 9,
      name: 'Open "Drawn as" at the end of Details',
      async run(page) {
        await openView(page, "?sel=part:crates-server");
        await page.locator(sel.tabDe).tap();
        const fold = page.locator('[data-perf="phone-drawn-as"]');
        await fold.waitFor({ state: "attached" });
        ok((await fold.getAttribute("open")) === null, "starts folded");
        // It ends Details: nothing after it in the panel.
        const last = await page.locator('[data-perf="phone-drawer-body"]').evaluate((b) => {
          const f = b.querySelector('[data-perf="phone-drawn-as"]');
          const all = [...b.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().height > 0 && !f.contains(e) && !e.contains(f));
          return all.filter((e) => f.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING).length;
        });
        await fold.locator("summary").scrollIntoViewIfNeeded();
        await fold.locator("summary").tap();
        await until(async () => await fold.locator('[data-perf="drawn-as"]').isVisible(), "Drawn as opens");
        const rows = await fold.locator('[data-perf="drawn-as-row"]').count();
        ok(rows > 0, "it has rows");
        await fold.locator('[data-perf="drawn-as"]').scrollIntoViewIfNeeded();
        await noOverflow(page);
        await shot(page, 9, "drawn-as-open");
        return `folded at first, last in Details (${last} visible elements after it), opens to ${rows} rows`;
      },
    },
    {
      n: 10,
      name: "Switch to Order of actions: time runs across, nothing overflows the screen",
      async run(page, cdp) {
        await openView(page);
        await page.locator(`${sel.elements} [data-perf="picker-lens"]`).selectOption("order");
        const frame = page.locator('[data-perf="order-drawing"]');
        await until(async () => (await frame.getAttribute("data-dir")) === "across", "time runs across", 30_000);
        ok((await page.locator('[data-perf="time-down"]').count()) === 0, "no time-direction switch");
        const width = page.viewportSize().width;
        const out = [];
        for (const el of await page.locator('[data-perf="order-bar"] > *').all()) {
          const r = await el.boundingBox();
          if (r && (r.x < -1 || r.x + r.width > width + 1)) out.push(`${(await el.textContent())?.slice(0, 30)} ${r.x.toFixed(0)}–${(r.x + r.width).toFixed(0)}`);
        }
        ok(out.length === 0, `the bar's parts overflow: ${out.join("; ")}`);
        await noOverflow(page);
        const fr = await frame.boundingBox();
        ok(fr.x >= -1 && fr.x + fr.width <= width + 1, `the drawing's frame is inside the screen: ${fr.x.toFixed(0)}–${(fr.x + fr.width).toFixed(0)}`);
        await page.waitForTimeout(500);
        await shot(page, 10, "order-lens");
        await page.locator(sel.grip).tap();
        await until(async () => (await height(page)) === 150, "drawer to 150");
        await drawerAtRest(page);
        await noOverflow(page);
        await shot(page, 10, "order-lens-peek");
        await page.locator(sel.grip).tap();
        await until(async () => (await height(page)) > 150, "drawer back up");
        await page.locator(`${sel.elements} [data-perf="picker-lens"]`).selectOption("modules");
        await until(async () => !!(await page.locator(sel.viewport).getAttribute("data-drawn")), "back to the map", 30_000);
        await settled(page);
        await steadyView(page);
        await drawerAtRest(page);
        const room = await mapRoom(page);
        for (const b of await closedBlocks(page).all()) {
          const r = await b.boundingBox();
          ok(r.x >= room.x - 1 && r.x + r.width <= room.x + room.width + 1 && r.y + r.height <= room.y + room.height + 1, `refitted on leaving: ${JSON.stringify(r)}`);
        }
        return `data-dir=across, bar and frame within ${width}px, scrollWidth ≤ width (half and 150 px drawer); map refitted on leaving`;
      },
    },
    {
      n: 11,
      name: "iOS: a long press shows no callout or text selection; no page zoom on a double tap or pinch",
      async run(page, cdp) {
        await openView(page);
        const meta = await page.locator('meta[name="viewport"]').getAttribute("content");
        ok(/width=device-width/.test(meta) && /initial-scale=1/.test(meta), `viewport meta: ${meta}`);
        const styles = await page.evaluate(() => {
          const pick = (q) => {
            const el = document.querySelector(q);
            if (!el) return null;
            const cs = getComputedStyle(el);
            return { touchAction: cs.touchAction, userSelect: cs.userSelect, webkitUserSelect: cs.webkitUserSelect, callout: cs.webkitTouchCallout ?? cs.getPropertyValue("-webkit-touch-callout") };
          };
          return {
            phone: pick('[data-perf="phone"]'),
            viewport: pick('[data-perf="canvas-viewport"]'),
            block: pick('[data-perf="group-block"]'),
            title: pick('[data-perf="group-block"] [data-title]') ?? pick('[data-perf="group-block"]'),
          };
        });
        ok(styles.phone.touchAction === "manipulation", `phone touch-action: ${styles.phone.touchAction}`);
        ok(["none", "pinch-zoom"].includes(styles.viewport.touchAction) || styles.viewport.touchAction === "manipulation", `map touch-action: ${styles.viewport.touchAction}`);
        // gesturestart on the map, prevented.
        const { result } = await cdp.send("Runtime.evaluate", { expression: `document.querySelector('[data-perf="canvas-viewport"]')` });
        const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId });
        const kinds = [...new Set(listeners.map((l) => l.type))];
        ok(kinds.includes("gesturestart"), `a gesturestart listener on the map: ${kinds.join(",")}`);
        // A long press on a block: no selection, and whether a context menu fires unprevented.
        await page.evaluate(() => {
          window.__ctx = [];
          document.addEventListener("contextmenu", (e) => setTimeout(() => window.__ctx.push({ prevented: e.defaultPrevented, on: e.target?.dataset?.perf ?? e.target?.tagName })));
          document.addEventListener("selectstart", (e) => setTimeout(() => window.__ctx.push({ selectstart: true, prevented: e.defaultPrevented })));
        });
        const at = await centreOf(page, CHANGED);
        await press(page, cdp, at, 900);
        await page.waitForTimeout(300);
        const selText = await page.evaluate(() => getSelection()?.toString() ?? "");
        const ctx = await page.evaluate(() => window.__ctx);
        ok(selText === "", `text selected by a long press: "${selText}"`);
        const unprevented = ctx.filter((c) => !c.prevented);
        await shot(page, 11, "after-long-press");
        // A long press on a drawer row's text.
        const rowText = page.locator(`${sel.elements} [data-perf="phone-row"]`).first();
        const rb = await rowText.boundingBox();
        await page.evaluate(() => (window.__ctx = []));
        await press(page, cdp, { x: rb.x + 30, y: rb.y + rb.height / 2 }, 900);
        await page.waitForTimeout(300);
        const rowSel = await page.evaluate(() => getSelection()?.toString() ?? "");
        const rowCtx = await page.evaluate(() => window.__ctx);
        // A double tap and a pinch on the map: the page's scale stays 1.
        await openView(page);
        const room = await mapRoom(page);
        const empty = { x: room.x + room.width - 12, y: room.y + room.height - 12 };
        await page.touchscreen.tap(empty.x, empty.y);
        await page.touchscreen.tap(empty.x, empty.y);
        await page.waitForTimeout(500);
        const s1 = await page.evaluate(() => visualViewport.scale);
        await pinch(page, cdp, { x: room.x + room.width / 2, y: room.y + room.height / 2 });
        await page.waitForTimeout(300);
        const s2 = await page.evaluate(() => visualViewport.scale);
        // A pinch on the drawer (not the map): does the page zoom?
        const db = await page.locator(sel.drawer).boundingBox();
        await pinch(page, cdp, { x: db.x + db.width / 2, y: db.y + db.height / 2 });
        await page.waitForTimeout(300);
        const s3 = await page.evaluate(() => visualViewport.scale);
        await shot(page, 11, "after-drawer-pinch");
        // The same on the phone's bar and the key strip, each from a fresh load.
        const elsewhere = {};
        for (const [k, q] of [["bar", '[data-perf="phone-bar"]'], ["key strip", '[data-perf="key-strip"]'], ["drawer list", '[data-perf="phone-drawer-body"]']]) {
          await openView(page);
          const b = await page.locator(q).boundingBox();
          await pinch(page, cdp, { x: b.x + b.width / 2, y: b.y + Math.min(b.height / 2, 60) }, 30, 8, 6);
          await page.waitForTimeout(300);
          elsewhere[k] = Number((await page.evaluate(() => visualViewport.scale)).toFixed(2));
        }
        await openView(page);
        ok(s1 === 1 && s2 === 1, `the page zoomed: double tap → ${s1}, map pinch → ${s2}`);
        const zoomed = Object.entries({ drawer: Number(s3.toFixed(2)), ...elsewhere }).filter(([, v]) => v !== 1);
        return {
          status: "needs-device",
          note:
            `Checkable here: viewport meta "${meta}"; phone touch-action ${styles.phone.touchAction}, map ${styles.viewport.touchAction}; map user-select ${styles.viewport.userSelect}, block ${styles.block.userSelect}; ` +
            `gesturestart listener on the map; long press on a block: no selection, contextmenu events ${JSON.stringify(ctx)}${unprevented.length ? " (unprevented)" : ""}; on a drawer row: selection "${rowSel}", events ${JSON.stringify(rowCtx)}; ` +
            `visualViewport.scale after a double tap on the map ${s1}, a pinch on the map ${s2}; a pinch elsewhere zooms the page: ${zoomed.map(([k, v]) => `${k} ×${v}`).join(", ") || "none"}. ` +
            `Needs a real iPhone: Safari's callout and selection loupe, and its double-tap/pinch page zoom (Chromium has no -webkit-touch-callout${styles.viewport.callout ? "" : ", computed value unavailable"}, and fires no gesture* events)`,
        };
      },
    },
    {
      n: 12,
      name: "Rotate to landscape (wider than 720 px): the desktop view, opens kept. Rotate back",
      async run(page, cdp, profile) {
        await openView(page);
        await tapItem(page, CHANGED);
        await settled(page);
        ok((await item(page, CHANGED).getAttribute("aria-expanded")) === "true", "Changed open");
        const box = await page.locator('[data-perf="group-block"][data-item^="box:changed:"]:not([hidden] *)').first().getAttribute("data-item");
        await tapItem(page, box);
        await settled(page);
        ok((await item(page, box).getAttribute("aria-expanded")) === "true", `${box} open`);
        const sel0 = selOf(page);
        const portrait = page.viewportSize();
        const land = devices[`${profile.device} landscape`].viewport;
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: land.width, height: land.height, deviceScaleFactor: profile.dsf, mobile: true,
          screenOrientation: { type: "landscapePrimary", angle: 90 },
        });
        await page.setViewportSize(land);
        await page.locator('[data-perf="tab-canvas"]').waitFor({ state: "visible", timeout: 10_000 });
        await settled(page);
        ok((await page.locator(sel.drawer).count()) === 0, "no drawer in landscape");
        ok((await item(page, CHANGED).getAttribute("aria-expanded")) === "true", "Changed kept open in landscape");
        ok((await item(page, box).getAttribute("aria-expanded")) === "true", `${box} kept open in landscape`);
        await until(() => selOf(page) === sel0, `selection kept: ${sel0}`);
        const lo = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: innerWidth }));
        await page.waitForTimeout(400);
        await shot(page, 12, `landscape-${land.width}x${land.height}`);
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: portrait.width, height: portrait.height, deviceScaleFactor: profile.dsf, mobile: true,
          screenOrientation: { type: "portraitPrimary", angle: 0 },
        });
        await page.setViewportSize(portrait);
        await page.locator(sel.drawer).waitFor({ state: "visible", timeout: 10_000 });
        await settled(page);
        ok((await item(page, CHANGED).getAttribute("aria-expanded")) === "true", "Changed kept open back in portrait");
        ok((await item(page, box).getAttribute("aria-expanded")) === "true", `${box} kept open back in portrait`);
        ok(selOf(page) === sel0, `selection kept: ${selOf(page)}`);
        ok((await page.locator(sel.back).count()) > 0, "Back still has its steps");
        await drawerAtRest(page);
        await steadyView(page);
        await noOverflow(page);
        await shot(page, 12, "portrait-again");
        return `${land.width}×${land.height}: desktop view, Changed and ${box} kept open, sel=${sel0}, scrollWidth ${lo.sw}/${lo.w}; back to ${portrait.width}×${portrait.height}: same opens, Back kept`;
      },
    },
  ];
}

function tabletItem(P) {
  const shot = async (page, name) => {
    const f = `${P}-13-${name}.png`;
    await page.screenshot({ path: join(SHOTS, f) });
    return f;
  };
  const card = (page) => page.locator('[data-perf="hover-card"]');
  const chooser = (page) => page.locator('[data-perf="line-chooser"]');
  async function open(page) {
    await page.goto(VIEW);
    await until(async () => !!(await page.locator(sel.viewport).getAttribute("data-drawn")), "drawn", 30_000);
    await settled(page);
  }
  async function blockAt(page) {
    const b = page.locator('[data-perf="block"]:not([hidden] *):not([data-grid])').first();
    const r = await b.boundingBox();
    return { id: await b.getAttribute("data-id"), at: { x: r.x + r.width / 2, y: r.y + Math.min(14, r.height / 2) } };
  }
  async function amongLines(page) {
    return page.locator(sel.viewport).evaluate((vp) => {
      const box = vp.getBoundingClientRect();
      const paths = [...vp.querySelectorAll('[data-perf="canvas-line"]')];
      const onScreen = (path, q) => {
        const m = path.getScreenCTM();
        return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f };
      };
      const pts = paths.map((path) => {
        const len = path.getTotalLength();
        const out = [];
        for (let t = 0; t <= len; t += 3) out.push(onScreen(path, path.getPointAtLength(t)));
        return { id: path.dataset.line, out };
      });
      for (const a of pts)
        for (const p of a.out) {
          // The canvas at 1280×800 is ~765 px wide (the panel beside it): search all of it but its edges.
          if (p.x < box.left + 40 || p.x > box.right - 40 || p.y < box.top + 40 || p.y > box.bottom - 40) continue;
          const at = document.elementFromPoint(p.x, p.y);
          if (!at || !vp.contains(at) || at.closest('[data-perf="block"], [data-perf="group-block"], [data-chrome], [data-perf="legend"], [data-perf="zoom-bar"]')) continue;
          const near = pts.filter((b) => b.id !== a.id && b.out.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 8));
          if (near.length >= 1) return p;
        }
      return null;
    });
  }
  return {
    n: 13,
    name: 'Tablet / touch laptop (1280×800, touch): a long press shows the hover card, a tap among lines asks "Which line?", pinch zooms',
    async run(page, cdp) {
      await open(page);
      const header = await page.locator('[data-perf="tab-canvas"]').isVisible();
      ok(header, "the desktop view at 1280");
      ok((await page.locator(sel.drawer).count()) === 0, "no drawer");
      await shot(page, "start");
      // Long press: the hover card, kept once lifted, nothing picked.
      const c = await blockAt(page);
      await press(page, cdp, c.at, 800);
      await until(async () => await card(page).isVisible(), "the hover card shows");
      ok(await card(page).locator('[data-perf="drawn-as"]').isVisible(), "the card has Drawn as");
      await page.waitForTimeout(500);
      ok(await card(page).isVisible(), "the card stays once the finger lifts");
      ok(selOf(page) !== `part:${c.id}`, "a long press picks nothing");
      const selText = await page.evaluate(() => getSelection()?.toString() ?? "");
      ok(selText === "", `no text selected: "${selText}"`);
      await shot(page, "long-press-card");
      // The next touch, on an empty spot of the drawing (the corner is the zoom bar's at this size).
      const empty = await page.locator(sel.viewport).evaluate((vp) => {
        const r = vp.getBoundingClientRect();
        for (let y = r.top + 20; y < r.bottom - 20; y += 13)
          for (let x = r.left + 20; x < r.right - 20; x += 13) {
            // Bare canvas for 30 px round: Chromium's touch adjustment snaps a tap onto a tap target near it.
            const bare = (px, py) => {
              const at = document.elementFromPoint(px, py);
              return at === vp || (at?.dataset.perf === "frame" && vp.contains(at));
            };
            if ([[0, 0], [30, 0], [-30, 0], [0, 30], [0, -30], [30, 30], [-30, -30], [30, -30], [-30, 30]].every(([dx, dy]) => bare(x + dx, y + dy))) return { x, y };
          }
        return null;
      });
      ok(empty, "an empty spot on the drawing");
      await press(page, cdp, empty, 40);
      await until(async () => (await card(page).count()) === 0, "the next touch puts the card away");
      // A tap among lines: Which line? (Afresh, as touch.spec does: the tap above may have picked a frame.)
      await open(page);
      const at = await amongLines(page);
      ok(at, "lines running together in view");
      await press(page, cdp, at, 40);
      await until(async () => await chooser(page).isVisible(), "the chooser shows");
      const rows = await chooser(page).locator('[data-perf="line-choice"]').count();
      ok(rows >= 2, `${rows} lines offered`);
      const ct = (await chooser(page).textContent()) ?? "";
      await shot(page, "which-line");
      await chooser(page).locator('[data-perf="line-choice-pick"]').nth(1).tap();
      await until(() => /^line:/.test(selOf(page) ?? ""), "a pick selects the line");
      await until(async () => (await chooser(page).count()) === 0, "the chooser goes");
      await settled(page);
      await shot(page, "line-picked");
      // Pinch.
      await open(page);
      const vp = await page.locator(sel.viewport).boundingBox();
      const mid = { x: vp.x + vp.width / 2, y: vp.y + vp.height / 2 };
      const z0 = (await viewOf(page)).z;
      const a = await under(page, mid);
      await pinch(page, cdp, mid);
      await page.waitForTimeout(200);
      const z1 = (await viewOf(page)).z;
      const b = await under(page, mid);
      const drift = Math.hypot(b.x - a.x, b.y - a.y);
      ok(z1 > z0 * 1.4, `pinch zooms: ${z0} → ${z1}`);
      ok(drift < 3, `round the fingers' midpoint: drift ${drift.toFixed(1)}`);
      ok(selOf(page) === null, "a pinch picks nothing");
      await shot(page, "after-pinch");
      return `card on long press, kept after lift; chooser "${/which line/i.test(ct) ? "Which line?" : ct.slice(0, 20)}" with ${rows} lines, pick selects; pinch z ${z0}→${z1}, drift ${drift.toFixed(1)}px`;
    },
  };
}

// ---------------------------------------------------------------------------------------------

const PROFILES = [
  { key: "iphone-light", device: "iPhone 13", scheme: "light", video: true },
  { key: "iphone-dark", device: "iPhone 13", scheme: "dark" },
  { key: "pixel-light", device: "Pixel 7", scheme: "light" },
  { key: "pixel-dark", device: "Pixel 7", scheme: "dark", video: true },
  { key: "tablet-light", device: null, scheme: "light" },
  { key: "tablet-dark", device: null, scheme: "dark" },
];

const only = process.argv.slice(2);
const results = existsJson(join(OUT, "results.json")) ?? {};
function existsJson(f) {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

const browser = await chromium.launch();
for (const profile of PROFILES) {
  if (only.length && !only.includes(profile.key)) continue;
  const d = profile.device ? { ...devices[profile.device] } : { viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: false, deviceScaleFactor: 1 };
  delete d.defaultBrowserType;
  profile.dsf = d.deviceScaleFactor;
  const vdir = join(VIDEOS, profile.key);
  rmSync(vdir, { recursive: true, force: true });
  const ctx = await browser.newContext({
    ...d,
    colorScheme: profile.scheme,
    baseURL: BASE,
    ...(profile.video ? { recordVideo: { dir: vdir, size: d.viewport } } : {}),
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const cdp = await ctx.newCDPSession(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
  await signIn(page);
  const items = profile.device ? phoneItems(profile.key) : [tabletItem(profile.key)];
  results[profile.key] = {};
  for (const it of items) {
    const t0 = Date.now();
    let r;
    try {
      const out = await it.run(page, cdp, profile);
      r = typeof out === "string" ? { status: "pass", note: out } : out;
    } catch (e) {
      r = { status: "fail", note: e instanceof Fail ? e.message : `error: ${e.stack?.split("\n").slice(0, 3).join(" ")}` };
      await page.screenshot({ path: join(SHOTS, `${profile.key}-${String(it.n).padStart(2, "0")}-FAIL.png`) }).catch(() => {});
    }
    r.ms = Date.now() - t0;
    r.name = it.name;
    results[profile.key][it.n] = r;
    console.log(`${profile.key} #${it.n} ${r.status} (${(r.ms / 1000).toFixed(1)}s): ${r.note}`);
  }
  results[profile.key].errors = [...new Set(errors)].slice(0, 20);
  if (errors.length) console.log(`${profile.key} page errors:`, [...new Set(errors)].slice(0, 5));
  const video = page.video();
  await ctx.close();
  if (video) {
    const p = await video.path();
    const to = join(VIDEOS, `${profile.key}.webm`);
    renameSync(p, to);
    rmSync(vdir, { recursive: true, force: true });
    console.log(`video: ${to}`);
  }
  writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
}
await browser.close();
