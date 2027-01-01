// Path (#184), the PR view's second explorer, in a real browser on the recorded analysis of
// AdvanGrid/beghu#191 (v2, which `./dev-ctl start` and `reset` upload for tomsj): picks adding
// columns, cutting back by an earlier pick and by the trail, the staircase and ✓; a part's
// responsibility to the parts that use it, and the panel's "used by" lighting them; tab switches
// both ways with a selection (Path keeping its trail and offering "Start Path here", #219; the
// canvas opening down to it); `path=`
// restored from a link, and Back and Forward; the Lines menu hiding lines, with the column's
// note; a purpose as the root (its stops in walk order, then the rest folded, dots, the parts that
// don't serve it faded and last, its lines in its colour); the unclaimed parts; a partly drawn
// part's rest row; the PR's top-level parts without purposes; the key; and both themes. And the
// review's (#203): a setting's change keeping the URL's trail; users counted by the line's owner,
// as the column lists them under the Lines menu; the columns as named groups, focus after a pick;
// stepping through the panel's "used by" users (one Back leaves them); layout A's order whatever the canvas draws; old
// IDs forwarded on the trail (a cold link, Show it); `path=` typed and encoded for any ID; a
// hover a cut took away; the Lines menu's counts by what the current column hangs on; `path=`
// only when worth restoring; the tabs' panel and arrow keys, Order the third. And an old link to
// Path under the order of actions lens (#185, a tab of its own since #219): the lens dropped,
// Path lists what it lists under Modules, with its own Lines menu.
//
// v2 has no written stops, and no partly drawn part: those come from v2 edited on the way in, or
// a hand-written case, served as #191's graph (analyses.ts).
//
// It only reads tomsj's analysis, and runs after purposes.spec.ts in a project of its own
// (playwright.config.ts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { committed, GRAPH, serve, serveNewer } from "./analyses";
import { test } from "./test";

type Json = Record<string, any>;
const V2 = committed("v2");
const VIEW = "/AdvanGrid/beghu/pull/191/view";
/** The view on its canvas: a bare link opens Files. */
const CANVAS = `${VIEW}?tab=canvas`;

const tops = V2.purposes.filter((p: Json) => !p.parent);
const nodeOf = (a: Json, id: string): Json => a.nodes.find((n: Json) => n.id === id);
const purposeOf = (a: Json, id: string): Json => a.purposes.find((p: Json) => p.id === id);
const param = (page: Page, k: string) => new URL(page.url()).searchParams.get(k);
const panel = (page: Page) => page.locator('[data-perf="view-panel"]');
const viewport = (page: Page) => page.locator('[data-perf="canvas-viewport"]');
/** An ID as a CSS attribute value. */
const attr = (id: string) => id.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const stage = (page: Page) => page.locator('[data-perf="path-stage"]');
const cards = (page: Page, col: number) => stage(page).locator(`[data-perf="path-card"][data-col="${col}"]`);
const card = (page: Page, col: number, node: string) => stage(page).locator(`[data-perf="path-card"][data-col="${col}"][data-node="${attr(node)}"]`);
const purposeCard = (page: Page, col: number, id: string) => stage(page).locator(`[data-perf="path-card"][data-col="${col}"][data-purpose="${attr(id)}"]`);
const face = (l: Locator) => l.locator('[data-perf="path-face"]');
const lines = (page: Page, col: number) => stage(page).locator(`[data-perf="path-line"][data-col="${col}"]`);
const lineTo = (page: Page, col: number, node: string) => stage(page).locator(`[data-perf="path-line"][data-col="${col}"][data-to="${attr(node)}"]`);
const columns = async (page: Page) => Number(await stage(page).getAttribute("data-columns"));
const nodesIn = (page: Page, col: number) => cards(page, col).evaluateAll((els) => els.filter((e) => (e as HTMLElement).dataset.kind === "part").map((e) => (e as HTMLElement).dataset.node!));
const yOf = async (l: Locator) => Number(await l.getAttribute("data-y"));
const crumbs = (page: Page) => page.locator('[data-perf="path-crumb"]');

/** Every string in `a` that's exactly `from` (but a `kind`'s), as `to`: an ID renamed throughout. */
function rename(a: Json, from: string, to: string): void {
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === "object") {
      for (const [k, v] of Object.entries(x)) (x as Json)[k] = k === "kind" ? v : walk(v);
      return x;
    }
    return x === from ? to : x;
  };
  walk(a);
}

/** A line like `like` (an existing one's shape), from `from` to `to`, using `uses`. */
function addLine(a: Json, like: string, from: string, to: string, uses: string, when = "runtime"): Json {
  const e = { ...structuredClone(a.edges.find((x: Json) => x.id === like)), id: `e2e:${from}->${to}:${uses}:${when}`, from, to, uses, when };
  a.edges.push(e);
  return e;
}

async function signIn(context: BrowserContext, login = "tomsj"): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/auth/login?login=${login}`);
  await page.waitForURL((u) => u.pathname === "/issues");
  return page;
}

/** Opens the view at `search`, once Path (or the canvas) has drawn. */
async function open(page: Page, search: string): Promise<void> {
  await page.goto(search ? VIEW + search : CANVAS);
  if (new URLSearchParams(search).get("tab") === "path") await expect(stage(page)).toBeVisible({ timeout: 30_000 });
  else await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
}

/** The parts and lines the modules lens draws: code at both ends. */
const isCode = (a: Json, id: string) => !["actor", "external", "store"].includes(nodeOf(a, id)?.kind);
const subtree = (a: Json, id: string): Set<string> => {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const n of a.nodes) if (n.parent && out.has(n.parent) && !out.has(n.id)) (out.add(n.id), (grew = true));
  }
  return out;
};

test("A link to Path or to Order loads none of the canvas's drawing; it comes the first time its tab is on", async ({ context }) => {
  for (const tab of ["path", "order"]) {
    const page = await signIn(context);
    const drawing: string[] = [];
    page.on("request", (r) => r.url().includes("/src/pr-view/canvas/Canvas.tsx") && drawing.push(r.url()));
    await page.goto(`${VIEW}?tab=${tab}`);
    await expect(page.locator(tab === "path" ? '[data-perf="path-stage"]' : '[data-perf="order-drawing"]')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500);
    expect(drawing).toEqual([]);
    await page.locator('[data-perf="tab-canvas"]').click();
    await expect(viewport(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
    expect(drawing).not.toEqual([]);
    await page.close();
  }
});

test("A link to Path or to Order loads its own code beside what it shares with the canvas, not after it", async ({ context }) => {
  for (const code of ["path/Path", "order/Order"]) {
    const page = await signIn(context);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/src/pr-view/Explorers.tsx*", async (route) => (await held, await route.continue()));
    const own = page.waitForRequest((r) => r.url().includes(`/src/pr-view/${code}.tsx`), { timeout: 15_000 });
    await page.goto(`${VIEW}?tab=${code.split("/")[0]}`, { waitUntil: "commit" });
    await own;
    release();
    await expect(page.locator(code === "path/Path" ? '[data-perf="path-stage"]' : '[data-perf="order-drawing"]')).toBeVisible({ timeout: 30_000 });
    await page.close();
  }
});

test("Picks add columns beside each other, each starting level with the card it came from; ✓ stays; an earlier pick and the trail cut back", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path");
  await expect(page.locator('[data-perf="tab-path"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-perf="tab-canvas"]')).toHaveAttribute("aria-selected", "false");
  await expect(viewport(page)).toBeHidden();
  // At the PR: its top-level purposes in reading order, each with its dot, then the unclaimed
  // parts, then the whole system.
  await expect(cards(page, 0)).toHaveCount(tops.length + 2);
  for (let i = 0; i < tops.length; i++) {
    await expect(cards(page, 0).nth(i)).toHaveAttribute("data-purpose", tops[i].id);
    await expect(cards(page, 0).nth(i).locator('[data-perf="dot"]')).toHaveAttribute("data-purpose", tops[i].id);
  }
  await expect(cards(page, 0).nth(tops.length)).toHaveAttribute("data-kind", "unclaimed");
  await expect(cards(page, 0).nth(tops.length)).toContainText(`${V2.unclaimed.length} changed parts serve no purpose`);
  await expect(cards(page, 0).last()).toHaveAttribute("data-kind", "system");
  await expect(page.locator('[data-perf="path-crumb"]')).toHaveText(["All purposes"]);

  // A purpose: the next column lists what serves it (no journey was written), and it's selected.
  await face(purposeCard(page, 0, "purpose:analysis-run")).click();
  await expect.poll(() => param(page, "path")).toBe("pr,purpose:analysis-run");
  expect(param(page, "sel")).toBe("purpose:analysis-run");
  await expect(panel(page).locator('[data-perf="walk-purpose"]')).toHaveAttribute("data-id", "purpose:analysis-run");
  const run = purposeOf(V2, "purpose:analysis-run");
  expect((await nodesIn(page, 1)).sort()).toEqual(run.serves.map((s: Json) => s.node).sort());
  await expect(purposeCard(page, 0, "purpose:analysis-run")).toHaveAttribute("data-picked", "");
  await expect(purposeCard(page, 0, "purpose:analysis-run")).toHaveAttribute("data-seen", "");

  // A part: the next column, its lines' far ends (crates-server's eight calls as one card, a
  // count of 8), starting level with it: the staircase.
  const src = card(page, 1, "crates-analysis-db.src");
  await face(src).click();
  await expect.poll(() => param(page, "path")).toBe("pr,purpose:analysis-run,part:crates-analysis-db.src");
  expect(param(page, "sel")).toBe("part:crates-analysis-db.src");
  expect(await columns(page)).toBe(3);
  // The way back is the browser's Back (#219): the panel has no came-from link of its own.
  const came = panel(page).locator('[data-perf="came-from"]');
  await expect(came).toHaveCount(0);
  await expect(src).toHaveAttribute("data-picked", "");
  await expect(src.locator('[data-perf="path-seen"]')).toHaveText("✓");
  const first = cards(page, 2).first();
  expect(await yOf(first)).toBe(await yOf(src));
  await expect(lineTo(page, 2, "crates-server")).toHaveAttribute("data-count", "8");
  expect(await lines(page, 2).count()).toBe(await cards(page, 2).count());
  // The line starts at the picked card's right and ends at its card's left.
  const box = (await src.boundingBox())!, end = (await card(page, 2, "crates-server").boundingBox())!;
  const d = (await lineTo(page, 2, "crates-server").getAttribute("d"))!;
  const [x0, y0] = /^M([\d.]+),([\d.]+)/.exec(d)!.slice(1).map(Number);
  const stageBox = (await stage(page).boundingBox())!;
  expect(Math.abs(stageBox.x + x0! - (box.x + box.width))).toBeLessThan(3);
  expect(Math.abs(stageBox.y + y0! - (box.y + 74 / 2))).toBeLessThan(3);
  expect(end.x).toBeGreaterThan(box.x + box.width + 40);

  // Another: a fourth column, beside the third.
  await face(card(page, 2, "crates-server")).click();
  expect(await columns(page)).toBe(4);
  const crumbs = page.locator('[data-perf="path-crumb"]');
  await expect(crumbs).toHaveCount(4);
  await expect(crumbs.nth(1)).toHaveText(run.name);
  await expect(crumbs.nth(2)).toHaveText(`${nodeOf(V2, "crates-analysis-db").name} › ${nodeOf(V2, "crates-analysis-db.src").name}`);
  await expect(crumbs.nth(3)).toHaveText(nodeOf(V2, "crates-server").name);
  await expect(crumbs.nth(3)).toHaveAttribute("aria-current", "step");

  // An earlier pick cuts back to there: the columns before it stay where they were (the picked
  // card grows by its responsibilities, the one picked before shrinks back).
  const top = await yOf(cards(page, 1).first());
  const xOf = (l: Locator) => l.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--x"));
  const x1 = await xOf(cards(page, 1).first());
  await face(card(page, 1, "crates-server.src.analyses.runs")).click();
  await expect.poll(() => param(page, "path")).toBe("pr,purpose:analysis-run,part:crates-server.src.analyses.runs");
  expect(await columns(page)).toBe(3);
  expect(await yOf(cards(page, 1).first())).toBe(top);
  expect(await xOf(cards(page, 1).first())).toBe(x1);
  expect(await yOf(card(page, 2, (await nodesIn(page, 2))[0]!))).toBe(await yOf(card(page, 1, "crates-server.src.analyses.runs")));
  await expect(card(page, 1, "crates-analysis-db.src")).not.toHaveAttribute("data-picked", "");
  // Explored cards keep their ✓.
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-seen", "");

  // The trail: its first crumb goes back to the PR, with nothing picked: no `path` at all, as
  // that's where Path starts with none.
  await page.locator('[data-perf="path-crumb"][data-crumb="0"]').click();
  await expect.poll(() => param(page, "path")).toBeNull();
  expect(param(page, "sel")).toBeNull();
  expect(await columns(page)).toBe(1);
  await expect(purposeCard(page, 0, "purpose:analysis-run")).toHaveAttribute("data-seen", "");
  // Back walks the picks, as the panel's trail does.
  await page.goBack();
  await expect.poll(() => param(page, "path")).toBe("pr,purpose:analysis-run,part:crates-server.src.analyses.runs");
  expect(await columns(page)).toBe(3);
  expect(param(page, "sel")).toBe("part:crates-server.src.analyses.runs");
});

test("From the PR to any part: the whole system's top-level parts, then each one's inside, down to a module", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path");
  await face(stage(page).locator('[data-perf="path-card"][data-col="0"][data-kind="system"]')).click();
  await expect.poll(() => param(page, "path")).toBe("pr,system");
  expect(param(page, "sel")).toBeNull();
  // Code parts only, at the top level (the modules lens): those with no line shown wait behind their row.
  const codeTops = V2.nodes.filter((n: Json) => n.parent === "system" && isCode(V2, n.id)).map((n: Json) => n.id);
  const listed = await nodesIn(page, 1);
  for (const id of listed) expect(codeTops).toContain(id);
  const chain = ["crates-server", "crates-server.src", "crates-server.src.analyses", "crates-server.src.analyses.runs"];
  for (let k = 0; k < chain.length; k++) {
    await face(card(page, k + 1, chain[k]!)).click();
    await expect.poll(() => param(page, "sel")).toBe(`part:${chain[k]}`);
    if (k < chain.length - 1) await expect(stage(page).locator(`[data-perf="path-head"][data-col="${k + 2}"]`).first()).toHaveText(new RegExp(`^Inside ${nodeOf(V2, chain[k]!).name}`, "i"));
  }
  expect(param(page, "path")).toBe(`pr,system,${chain.map((c) => `part:${c}`).join(",")}`);
  expect(await columns(page)).toBe(chain.length + 2);
  await expect(panel(page).locator("h2").first()).toHaveText(nodeOf(V2, chain.at(-1)!).name);
});

test("A part's card lists its responsibilities; picking one gives a column of the parts that use it; the panel's used-by row lights them", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis-db.src");
  // Started at the selection: its one card.
  await expect(cards(page, 0)).toHaveCount(1);
  expect(param(page, "path")).toBeNull();
  await face(card(page, 0, "crates-analysis-db.src")).click();
  await expect.poll(() => param(page, "path")).toBe("part:crates-analysis-db.src,part:crates-analysis-db.src");

  // The panel's "used by N parts": hovering the row lights the users' cards in the current
  // column (crates-server holds them all), and fades the rest.
  const users = V2.edges.filter((e: Json) => e.uses === "store" && e.to === "crates-analysis-db.src").map((e: Json) => e.from);
  // What it does is on the panel's Overview, the tab it opens on.
  await expect(panel(page).locator('[data-perf="panel-tab"][data-tab="overview"]')).toHaveAttribute("aria-selected", "true");
  const store = nodeOf(V2, "crates-analysis-db.src").responsibilities.find((r: Json) => r.id === "store").text;
  const row = panel(page).locator('[data-perf="responsibility"]', { hasText: store });
  await expect(row.locator('[data-perf="used-by"]')).toHaveText(`used by ${users.length} parts`);
  await row.hover();
  await expect(card(page, 1, "crates-server")).toHaveAttribute("data-lit", "");
  await expect(card(page, 1, "crates-dbrt")).not.toHaveAttribute("data-lit", "");
  await expect(page.locator('[data-perf="path"]')).toHaveAttribute("style", /--fade: 0\.2/);
  await page.mouse.move(5, 5);
  await expect(card(page, 1, "crates-server")).not.toHaveAttribute("data-lit", "");

  // The picked card lists what it does, with how many parts use each.
  const resp = card(page, 0, "crates-analysis-db.src").locator('[data-perf="path-resp"][data-resp="store"]');
  await expect(resp).toContainText(`${users.length} users ›`);
  await resp.click();
  await expect.poll(() => param(page, "path")).toBe("part:crates-analysis-db.src,uses:crates-analysis-db.src/store");
  expect(param(page, "sel")).toBe("part:crates-analysis-db.src");
  await expect(resp).toHaveAttribute("aria-pressed", "true");
  expect((await nodesIn(page, 1)).sort()).toEqual([...new Set<string>(users)].sort());
  // Each user's line runs into the part: its arrowhead at the picked card.
  await expect(lines(page, 1)).toHaveCount(new Set(users).size);
  for (const h of await lines(page, 1).evaluateAll((els) => els.map((e) => (e as SVGElement).dataset.heads))) expect(h).toBe("from");
  await expect(page.locator('[data-perf="path-crumb"]').last()).toContainText(`${nodeOf(V2, "crates-analysis-db").name} › ${nodeOf(V2, "crates-analysis-db.src").name}: `);
  // Its first user's card starts level with the responsibility's row.
  const r = (await resp.boundingBox())!, u = (await cards(page, 1).first().boundingBox())!;
  expect(Math.abs(r.y + r.height / 2 - (u.y + 74 / 2))).toBeLessThan(3);
});

test("Tab switches keep the selection: Path starts at it with no trail, keeps a trail that doesn't show it; the canvas opens down to one inside a folded block", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?sel=part:crates-server.src.analyses.runs");
  const title = await panel(page).locator("h2").first().textContent();
  await page.locator('[data-perf="tab-path"]').click();
  await expect.poll(() => param(page, "tab")).toBe("path");
  // Path restarts with the selection as its first column; the panel never changes.
  expect(param(page, "path")).toBeNull();
  await expect(cards(page, 0)).toHaveCount(1);
  await expect(card(page, 0, "crates-server.src.analyses.runs")).toHaveAttribute("data-selected", "");
  await expect(panel(page).locator("h2").first()).toHaveText(title!);

  // Down to a part the canvas has folded away, then back to the canvas: it opens down to it,
  // one Back step, and selects it.
  await face(card(page, 0, "crates-server.src.analyses.runs")).click();
  await face(card(page, 1, "crates-mirror-db")).click();
  await face(card(page, 2, "crates-mirror-db.queries")).click();
  await expect.poll(() => param(page, "sel")).toBe("part:crates-mirror-db.queries");
  const trail = param(page, "path");
  await page.locator('[data-perf="tab-canvas"]').click();
  await expect.poll(() => param(page, "tab")).toBe("canvas");
  await expect(viewport(page)).toBeVisible();
  const it = viewport(page).locator(`[data-item="crates-mirror-db.queries"]:not([hidden] *)`);
  await expect(it).toBeVisible();
  await expect(it).toHaveAttribute("data-selected", "");
  // Brought into view once its glide lands.
  await expect
    .poll(async () => {
      const vb = (await viewport(page).boundingBox())!, ib = (await it.boundingBox())!;
      return ib.x >= vb.x - 1 && ib.x + ib.width <= vb.x + vb.width + 1 && ib.y >= vb.y - 1 && ib.y + ib.height <= vb.y + vb.height + 1;
    })
    .toBe(true);
  expect(param(page, "path")).toBe(trail);

  // Back to Path with a selection it shows: its columns as they were.
  await page.locator('[data-perf="tab-path"]').click();
  await expect.poll(() => param(page, "tab")).toBe("path");
  expect(param(page, "path")).toBe(trail);
  expect(await columns(page)).toBe(4);
  // Browser back: the canvas again, then Path's earlier pick.
  await page.goBack();
  await expect.poll(() => param(page, "tab")).toBe("canvas");
  await page.goBack();
  await expect.poll(() => param(page, "tab")).toBe("path");
  await expect.poll(() => param(page, "sel")).toBe("part:crates-mirror-db.queries");

  // A selection Path doesn't show, picked while Path is on (the whole PR, from the view's crumb,
  // which sits above Path's own; Path's root is runs.rs): Path keeps its trail (#219), and offers
  // to start there.
  await page.locator('[data-perf="crumbs"] button', { hasText: "All purposes" }).click();
  await expect.poll(() => param(page, "sel")).toBeNull();
  expect(param(page, "path")).toBe(trail);
  expect(await columns(page)).toBe(4);
  await expect(page.locator('[data-perf="path-off"]')).toContainText("The whole PR isn't on this path");
  await page.locator('[data-perf="path-start-here"]').click();
  await expect.poll(() => param(page, "path")).toBeNull();
  expect(await columns(page)).toBe(1);
  await expect(cards(page, 0).first()).toHaveAttribute("data-kind", "purpose");
  await expect(page.locator('[data-perf="path-off"]')).toHaveCount(0);
});

test("A focus set outside Path that its trail doesn't show keeps the trail: the bar offers Start Path here, one entry; a trail with no picks is written out rather than re-rooted", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis-db.src");
  // Path rooted at the focus, nothing picked: no `path=` yet.
  await expect(card(page, 0, "crates-analysis-db.src")).toHaveAttribute("data-selected", "");
  expect(param(page, "path")).toBeNull();
  // A pick off the trail (the part's parent, up the view's crumb): the trail's root is written
  // out, so the trail stays as it was, and the bar names the focus.
  const parent = nodeOf(V2, "crates-analysis-db");
  await expect(page.locator('[data-perf="crumbs"]')).toHaveText(`All purposes › ${parent.name} › ${nodeOf(V2, "crates-analysis-db.src").name}`);
  await page.locator('[data-perf="crumbs"] button', { hasText: parent.name }).click();
  await expect.poll(() => param(page, "sel")).toBe("part:crates-analysis-db");
  expect(param(page, "path")).toBe("part:crates-analysis-db.src");
  await expect(card(page, 0, "crates-analysis-db.src")).toBeVisible();
  const off = page.locator('[data-perf="path-off"]');
  await expect(off).toHaveText(`${parent.name} isn't on this path · Start Path here`);
  // The same from the canvas's tab: back on Path, the trail and the bar are as they were.
  await page.locator('[data-perf="tab-canvas"]').click();
  await expect.poll(() => param(page, "tab")).toBe("canvas");
  await page.locator('[data-perf="tab-path"]').click();
  await expect.poll(() => param(page, "tab")).toBe("path");
  expect(param(page, "path")).toBe("part:crates-analysis-db.src");
  await expect(off).toBeVisible();
  // Start Path here: the trail at the focus, as one entry, which Back undoes.
  await page.locator('[data-perf="path-start-here"]').click();
  await expect.poll(() => param(page, "path")).toBeNull();
  await expect(card(page, 0, "crates-analysis-db")).toHaveAttribute("data-selected", "");
  await expect(off).toHaveCount(0);
  await page.goBack();
  await expect.poll(() => param(page, "path")).toBe("part:crates-analysis-db.src");
  expect(param(page, "sel")).toBe("part:crates-analysis-db");
  await expect(off).toBeVisible();
});

test("Start Path here keeps the scope: in the code view with no focus, the bar names the whole system, and Path starts there without leaving the code view", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?at=code&tab=path&sel=part:crates-analysis-db.src");
  await expect(card(page, 0, "crates-analysis-db.src")).toHaveAttribute("data-selected", "");
  // The focus back to the code view's own, nothing (its crumb): the trail stays, the bar names the
  // whole system, not the PR.
  await page.locator('[data-perf="crumbs"] button', { hasText: "Code view" }).click();
  await expect.poll(() => param(page, "sel")).toBeNull();
  expect(param(page, "at")).toBe("code");
  const off = page.locator('[data-perf="path-off"]');
  await expect(off).toHaveText("The whole system isn't on this path · Start Path here");
  // Start Path here: one entry, still in the code view.
  await page.locator('[data-perf="path-start-here"]').click();
  await expect.poll(() => param(page, "path")).toBeNull();
  expect(param(page, "at")).toBe("code");
  expect(param(page, "sel")).toBeNull();
  await expect(off).toHaveCount(0);
  await expect(page.locator('[data-perf="crumbs"]')).toHaveText("All purposes › Code view");
  await page.goBack();
  await expect.poll(() => param(page, "path")).toBe("part:crates-analysis-db.src");
  expect(param(page, "at")).toBe("code");
  await expect(off).toBeVisible();
});

test("path= from a link restores the trail, its picks and its ✓; a pick the analysis doesn't have cuts it there", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=pr,purpose:analysis-run,part:crates-analysis-db.src");
  expect(await columns(page)).toBe(3);
  await expect(purposeCard(page, 0, "purpose:analysis-run")).toHaveAttribute("data-picked", "");
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-picked", "");
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-selected", "");
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-seen", "");
  await expect(page.locator('[data-perf="path-crumb"]')).toHaveCount(3);
  // The last column is in view.
  await expect(cards(page, 2).first()).toBeInViewport();

  await open(page, "?tab=path&path=pr,purpose:analysis-run,part:no-such-part");
  expect(await columns(page)).toBe(2);
  await expect(page.locator('[data-perf="path-crumb"]')).toHaveCount(2);
});

test("The Lines menu: Path leaves hidden lines out, and the column ends with how many, which opens the menu", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis&path=part:crates-analysis,part:crates-analysis");
  const w = subtree(V2, "crates-analysis");
  const crossing = V2.edges.filter((e: Json) => w.has(e.from) !== w.has(e.to) && isCode(V2, e.from) && isCode(V2, e.to));
  const hidden = (on: string[]) => crossing.filter((e: Json) => !on.includes(e.when)).length;
  const shownMembers = async () => (await lines(page, 1).evaluateAll((els) => els.flatMap((e) => (e as SVGElement).dataset.members!.split(" ")))).sort();
  const note = stage(page).locator('[data-perf="path-hidden"][data-col="1"]');
  await expect(note).toHaveText(`${hidden(["runtime"])} lines hidden by Lines ›`);
  expect(await shownMembers()).toEqual(crossing.filter((e: Json) => e.when === "runtime").map((e: Json) => e.id).sort());
  // The note opens the Lines menu, which counts the lines this column hangs on.
  await note.click();
  const menu = page.locator('[data-perf="path"] [data-perf="lines-when"]');
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-perf="lines-option"][data-value="test"] [data-perf="lines-count"]')).toHaveText(String(crossing.filter((e: Json) => e.when === "test").length));
  await menu.locator('[data-perf="lines-option"][data-value="test"] input').check();
  await expect.poll(() => param(page, "lines")).toContain("test");
  await expect(note).toHaveText(`${hidden(["runtime", "test"])} ${hidden(["runtime", "test"]) === 1 ? "line" : "lines"} hidden by Lines ›`);
  expect(await shownMembers()).toEqual(crossing.filter((e: Json) => e.when !== "build").map((e: Json) => e.id).sort());
  // The canvas's menu is the same value.
  await page.keyboard.press("Escape");
  await page.locator('[data-perf="tab-canvas"]').click();
  await page.locator('[data-perf="canvas"] [data-perf="lines-menu"]').click();
  await expect(page.locator('[data-perf="canvas"] [data-perf="lines-option"][data-value="test"] input')).toBeChecked();
});

test("A purpose as the root: its stops in walk order, then the rest folded; dots; parts that don't serve it faded and last, their lines faint", async ({ context }) => {
  const page = await signIn(context);
  const edge = "e.crate-server.src.analyses.upload.to.crate-analysis-db";
  const a = await serve(page, "v2", (x) => {
    purposeOf(x, "purpose:analysis-run").stops = [
      { ref: "crates-server.src.analyses.upload", line: "An upload comes in." },
      { ref: edge, line: "It's stored." },
      { ref: "web.src.runs", line: "The browser follows the run." },
    ];
  });
  await open(page, "?tab=path&sel=purpose:analysis-run");
  const to = a.edges.find((e: Json) => e.id === edge).to;
  await expect(stage(page).locator('[data-perf="path-head"][data-col="0"]').first()).toHaveText(/its stops, in walk order/i);
  const listed = ["crates-server.src.analyses.upload", to, "web.src.runs"];
  expect((await nodesIn(page, 0)).slice(0, 3)).toEqual(listed);
  const run = purposeOf(a, "purpose:analysis-run");
  const rest = run.serves.map((s: Json) => s.node).filter((n: string) => !listed.includes(n));
  const more = stage(page).locator('[data-perf="path-card"][data-col="0"][data-kind="more"]');
  await expect(more).toContainText(`${rest.length} more parts serve it`);
  expect((await nodesIn(page, 0)).length).toBe(3);
  await face(more).click();
  await expect(face(more)).toHaveAttribute("aria-expanded", "true");
  expect((await nodesIn(page, 0)).length).toBe(3 + rest.length);
  // Its cards carry the purposes they serve as dots, the root's larger.
  const upload = card(page, 0, "crates-server.src.analyses.upload");
  await expect(upload).toHaveAttribute("data-dots", /purpose:analysis-run/);
  await expect(upload.locator('[data-perf="dot"][data-purpose="purpose:analysis-run"]')).toHaveAttribute("data-big", "");

  // A pick keeps the purpose as the root: the parts that serve it first, the rest faded and last
  // in each section, their lines faint; the others' lines take its colour.
  await face(upload).click();
  await expect.poll(() => param(page, "path")).toBe("purpose:analysis-run,part:crates-server.src.analyses.upload");
  expect(param(page, "sel")).toBe("part:crates-server.src.analyses.upload");
  const faded = card(page, 1, "crates-analysis");
  await expect(faded).toHaveAttribute("data-faded", "");
  await expect(lineTo(page, 1, "crates-analysis")).toHaveAttribute("data-tone", "faint");
  await expect(card(page, 1, "crates-analysis-db")).not.toHaveAttribute("data-faded", "");
  await expect(lineTo(page, 1, "crates-analysis-db")).toHaveAttribute("data-tone", "purpose");
  const order = await cards(page, 1).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.faded !== undefined));
  expect(order.indexOf(true)).toBe(order.length - 1);
  await expect(card(page, 1, "crates-analysis-db")).toHaveAttribute("data-dots", /purpose:analysis-run/);
  // The purpose's colour: the line's stroke is its dot's.
  const stroke = await lineTo(page, 1, "crates-analysis-db").evaluate((el) => getComputedStyle(el.parentElement!.querySelector("path")!).stroke);
  const dot = await upload.locator('[data-perf="dot"][data-purpose="purpose:analysis-run"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(stroke).toBe(dot);
});

test("The unclaimed parts: Path's first column lists them, each with its reason; from the PR, a pick of their row", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=unclaimed");
  const us = V2.unclaimed.map((u: Json) => u.node);
  expect(await nodesIn(page, 0)).toEqual(us);
  await expect(card(page, 0, us[0])).toHaveAttribute("title", V2.unclaimed[0].reason);
  // Not only in a tooltip: its bottom line and its name for a screen reader.
  await expect(card(page, 0, us[0])).toContainText(V2.unclaimed[0].reason);
  await expect(face(card(page, 0, us[0]))).toHaveAttribute("aria-label", new RegExp(`serves no purpose: ${V2.unclaimed[0].reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  await expect(page.locator('[data-perf="path-crumb"]')).toHaveText([`${us.length} changed parts serve no purpose`]);

  await open(page, "?tab=path");
  await face(stage(page).locator('[data-perf="path-card"][data-col="0"][data-kind="unclaimed"]')).click();
  await expect.poll(() => param(page, "sel")).toBe("unclaimed");
  expect(param(page, "path")).toBe("pr,unclaimed");
  expect(await nodesIn(page, 1)).toEqual(us);
  await expect(cards(page, 1).first().locator('[data-perf="dot"]')).toHaveCount(0);
});

test("A partly drawn part: inside it, its modules, then a rest row, 'N folders not drawn'", async ({ context }) => {
  const page = await signIn(context);
  // No recording has a partly drawn part at v2: crates-server made so on the way in, of 40 folders.
  const a = await serve(page, "v2", (x) => {
    nodeOf(x, "crates-server").drawn = { partial: true, folders: 40 };
  });
  const n = nodeOf(a, "crates-server");
  await open(page, "?tab=path&sel=part:crates-server&path=part:crates-server,part:crates-server");
  const kids = a.nodes.filter((x: Json) => x.parent === "crates-server").map((x: Json) => x.id);
  await expect(stage(page).locator('[data-perf="path-head"][data-col="1"]').first()).toHaveText(new RegExp(`Inside ${n.name} \\(${kids.length}\\)`, "i"));
  const rest = stage(page).locator('[data-perf="path-card"][data-col="1"][data-kind="rest"]');
  await expect(rest).toHaveCount(1);
  await expect(rest).toContainText(/\d+ folders? not drawn/);
  await expect(rest).toContainText("no line, step, purpose or conflict in this PR reaches them");
  expect(await face(rest).getAttribute("aria-expanded")).toBeNull();
  // Its card says it's partly drawn.
  await expect(card(page, 0, "crates-server")).toContainText("partly drawn");
  // A click on it selects the part it stands in.
  await face(rest).click();
  await expect.poll(() => param(page, "sel")).toBe("part:crates-server");
});

test("With no purposes, the PR's first column is its top-level parts in layout A's order; parts with no lines shown are left out until shown", async ({ context }) => {
  const page = await signIn(context);
  const a = await serve(page, "unbacked");
  await open(page, "?tab=path");
  const heads = await stage(page).locator('[data-perf="path-head"][data-col="0"]').allTextContents();
  const order = ["people and callers", "changed", "unchanged", "outside"];
  const at = heads.map((h) => order.findIndex((o) => h.toLowerCase().startsWith(o)));
  expect(at.every((x) => x >= 0)).toBe(true);
  expect([...at].sort((x, y) => x - y)).toEqual(at);
  // The modules lens: code parts only.
  for (const id of await nodesIn(page, 0)) expect(isCode(a, id)).toBe(true);
  const lonely = stage(page).locator('[data-perf="path-lonely"]');
  if ((await lonely.count()) > 0) {
    const before = (await nodesIn(page, 0)).length;
    const n = Number(/(\d+)/.exec((await lonely.textContent())!)![1]);
    await lonely.click();
    await expect.poll(async () => (await nodesIn(page, 0)).length).toBe(before + n);
  }
  await expect(page.locator('[data-perf="path-crumb"]')).toHaveText(["The whole system"]);
});

test("The key lists only what Path draws, and hovering a row fades the rest", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=pr,purpose:analysis-run,part:crates-analysis-db.src");
  const legend = page.locator('[data-perf="path"] [data-perf="legend"]');
  await expect(legend).toBeVisible();
  const ids = await legend.locator('[data-perf="legend-row"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.row!));
  expect(ids).toContain("seen");
  expect(ids).toContain("dots");
  expect(ids).toContain("line:serves");
  expect(ids).not.toContain("trunk");
  expect(ids.some((x) => x.startsWith("column:"))).toBe(false);
  // Path shows no labels on hover: a line's are the panel's, once selected.
  await expect(legend.locator('[data-perf="legend-row"][data-row="line:labels"]')).toContainText("No labels: select a line");
  await legend.locator('[data-perf="legend-row"][data-row="seen"]').hover();
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-lit", "");
  await expect(card(page, 2, "crates-server")).not.toHaveAttribute("data-lit", "");
});

test("Both themes: Path's ground, cards, lines and trail take their tokens' light and dark halves", async ({ context }) => {
  const page = await signIn(context);
  const tokens = readFileSync(fileURLToPath(new URL("../src/tokens.stylex.ts", import.meta.url)), "utf8");
  /** A token's light and dark halves, from its group (`colors`, `graph`) in tokens.stylex.ts. */
  const halves = (group: string, name: string) => {
    const from = tokens.slice(tokens.indexOf(`export const ${group} =`));
    return new RegExp(`\\n  ${name}: "light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)"`).exec(from)!.slice(1);
  };
  const rgb = (hex: string) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
  for (const [i, scheme] of (["light", "dark"] as const).entries()) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=part:crates-analysis-db.src,part:crates-analysis-db.src");
    expect(await page.locator('[data-perf="path"]').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(rgb(halves("graph", "canvas")[i]!));
    // An added part's card: the added edge.
    expect(await card(page, 0, "crates-analysis-db.src").evaluate((el) => getComputedStyle(el).borderTopColor)).toBe(rgb(halves("colors", "open")[i]!));
    // Its selection's outline: the accent.
    expect(await card(page, 0, "crates-analysis-db.src").evaluate((el) => getComputedStyle(el).outlineColor)).toBe(rgb(halves("colors", "accent")[i]!));
    // A changed line: strong purple; an unchanged one quiet.
    const strokes = await stage(page).locator("svg > g > path:first-child").evaluateAll((els) => els.map((e) => getComputedStyle(e).stroke));
    for (const st of strokes) expect([rgb(halves("graph", "line")[i]!), rgb(halves("graph", "lineQuiet")[i]!)]).toContain(st);
    expect(await page.locator('[data-perf="path-crumb"]').last().evaluate((el) => getComputedStyle(el).color)).toBe(rgb(halves("colors", "fg")[i]!));
  }
});

test("A setting's change keeps the URL's trail: a line kind turned off cuts the columns there, and turned back on brings them back", async ({ context }) => {
  const page = await signIn(context);
  // crates-server is one of crates-analysis-db.src's far ends by calls alone.
  const trail = "part:crates-analysis-db.src,part:crates-analysis-db.src,part:crates-server";
  await open(page, `?tab=path&sel=part:crates-server&path=${trail}`);
  expect(await columns(page)).toBe(3);
  await page.locator('[data-perf="path"] [data-perf="lines-menu"]').click();
  const calls = page.locator('[data-perf="path"] [data-perf="lines-option"][data-value="call"] input');
  await calls.uncheck();
  await expect.poll(() => param(page, "lines")).not.toBeNull();
  await expect.poll(() => columns(page)).toBe(2);
  await expect(card(page, 1, "crates-server")).toHaveCount(0);
  // The URL keeps the trail and the selection: Path didn't restart.
  expect(param(page, "path")).toBe(trail);
  expect(param(page, "sel")).toBe("part:crates-server");
  await calls.check();
  await expect.poll(() => columns(page)).toBe(3);
  await expect(card(page, 1, "crates-server")).toHaveAttribute("data-picked", "");
  expect(param(page, "path")).toBe(trail);
  // So does the lens: Data flow and back.
  await page.keyboard.press("Escape");
  await page.locator('[data-perf="path"] [data-perf="picker-lens"]').selectOption("data");
  await expect.poll(() => param(page, "lens")).toBe("data");
  expect(param(page, "path")).toBe(trail);
  await page.locator('[data-perf="path"] [data-perf="picker-lens"]').selectOption("modules");
  await expect.poll(() => columns(page)).toBe(3);
});

test("A responsibility's users are counted by the line's owner, as the panel counts them: a parent and its child sharing an ID each keep their own; the count is what the column lists under Lines", async ({ context }) => {
  const page = await signIn(context);
  // crates-analysis-db and its src both have a responsibility `store`; every recorded line names
  // src's. Two more name the crate's own, one a test line the Lines menu hides by default.
  const like = "e.crate-server.src.analyses.runs.to.crate-analysis-db";
  await serve(page, "v2", (x) => {
    addLine(x, like, "crates-server.src.accounts", "crates-analysis-db", "store");
    addLine(x, like, "crates-server.src.auth", "crates-analysis-db", "store", "test");
  });
  await open(page, "?tab=path&sel=part:crates-analysis-db&path=part:crates-analysis-db,part:crates-analysis-db");
  const own = card(page, 0, "crates-analysis-db").locator('[data-perf="path-resp"][data-resp="store"]');
  // Its own two, not src's eight under it: one listed, one line hidden by Lines.
  await expect(own).toContainText("1 user · 1 hidden ›");
  // What it does is on the panel's Overview, the tab it opens on.
  await expect(panel(page).locator('[data-perf="panel-tab"][data-tab="overview"]')).toHaveAttribute("aria-selected", "true");
  await expect(panel(page).locator('[data-perf="responsibility"] [data-perf="used-by"]')).toHaveText("used by 2 parts");
  await own.click();
  await expect.poll(() => param(page, "path")).toBe("part:crates-analysis-db,uses:crates-analysis-db/store");
  expect(await nodesIn(page, 1)).toEqual(["crates-server.src.accounts"]);
  await expect(stage(page).locator('[data-perf="path-hidden"][data-col="1"]')).toHaveText("1 line hidden by Lines ›");
  // Tests shown: both, the count with them.
  await stage(page).locator('[data-perf="path-hidden"][data-col="1"]').click();
  await page.locator('[data-perf="path"] [data-perf="lines-option"][data-value="test"] input').check();
  await expect(own).toContainText("2 users ›");
  expect((await nodesIn(page, 1)).sort()).toEqual(["crates-server.src.accounts", "crates-server.src.auth"]);
  await expect(stage(page).locator('[data-perf="path-hidden"][data-col="1"]')).toHaveCount(0);

  // src's `store` keeps its eight, as the panel says.
  await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=part:crates-analysis-db.src,part:crates-analysis-db.src");
  await expect(card(page, 0, "crates-analysis-db.src").locator('[data-perf="path-resp"][data-resp="store"]')).toContainText("8 users ›");
});

test("Each column is a group named by its headings and what it hangs off; headings are headings; after a pick, focus moves to the new column's first card", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path");
  const run = purposeOf(V2, "purpose:analysis-run");
  // A column's group is a zero-size frame its rows are placed from: there, if not "visible".
  await expect(page.getByRole("group", { name: `Column 1: Purposes (${tops.length}), at All purposes` })).toBeAttached();
  await expect(page.getByRole("heading", { level: 3, name: `Purposes (${tops.length})` })).toBeVisible();
  // By keyboard: the purpose's card, Enter.
  await face(purposeCard(page, 0, "purpose:analysis-run")).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => param(page, "path")).toBe("pr,purpose:analysis-run");
  await expect(face(cards(page, 1).first())).toBeFocused();
  await expect(page.getByRole("group", { name: new RegExp(`^Column 2: .*, from ${run.name}$`) })).toBeAttached();
  // And again, from another card: the next column's first card has focus.
  await face(card(page, 1, "crates-analysis-db.src")).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => columns(page)).toBe(3);
  await expect(face(cards(page, 2).first())).toBeFocused();
  await expect(face(cards(page, 2).first())).toBeInViewport();
  const name = `${nodeOf(V2, "crates-analysis-db").name} › ${nodeOf(V2, "crates-analysis-db.src").name}`;
  await expect(page.getByRole("group", { name: new RegExp(`^Column 3: Lines from ${nodeOf(V2, "crates-analysis-db.src").name} \\(\\d+\\).*, from ${name}$`) })).toBeAttached();
  // A pick by pointer moves it too: into the new column.
  await card(page, 2, "crates-server").locator('[data-perf="path-face"]').click();
  await expect.poll(() => columns(page)).toBe(4);
  await expect(page.locator('[data-perf="path-column"][data-col="3"] :focus')).toHaveCount(1);
});

test("The panel's used by: a click selects the first user and keeps the row lit; the row and ‹ › step through the users, wrapping; × or another pick ends it", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=part:crates-analysis-db.src,uses:crates-analysis-db.src/store");
  // The users in the panel's order (the lines' order).
  const users = [...new Set<string>(V2.edges.filter((e: Json) => e.uses === "store" && e.to === "crates-analysis-db.src").map((e: Json) => e.from))];
  // What it does is on the panel's Overview, the tab it opens on.
  await expect(panel(page).locator('[data-perf="panel-tab"][data-tab="overview"]')).toHaveAttribute("aria-selected", "true");
  const row = panel(page).locator('[data-perf="responsibility"]', { hasText: nodeOf(V2, "crates-analysis-db.src").responsibilities.find((r: Json) => r.id === "store").text });
  await row.locator('[data-perf="used-by"]').click();
  await expect.poll(() => param(page, "sel")).toBe(`part:${users[0]}`);
  // The row, lit above the user's panel; Path keeps its trail (the users are its column), all of them lit.
  const step = panel(page).locator('[data-perf="used-by-step"]');
  await expect(step.locator('[data-perf="used-by-row"]')).toContainText(`used by ${users.length} parts`);
  await expect(step.locator('[data-perf="used-by-at"]')).toHaveText(`1 of ${users.length}`);
  await expect(panel(page).locator("h2").first()).toHaveText(nodeOf(V2, users[0]!).name);
  expect(param(page, "path")).toBe("part:crates-analysis-db.src,uses:crates-analysis-db.src/store");
  for (const u of users) await expect(card(page, 1, u)).toHaveAttribute("data-lit", "");
  // A click on the row: the next; ›, the next again; ‹ back; ‹ from the first wraps to the last.
  await step.locator('[data-perf="used-by-row"]').click();
  await expect.poll(() => param(page, "sel")).toBe(`part:${users[1]}`);
  await expect(step.locator('[data-perf="used-by-at"]')).toHaveText(`2 of ${users.length}`);
  await step.locator('[data-perf="used-by-next"]').click();
  await expect.poll(() => param(page, "sel")).toBe(`part:${users[2]}`);
  await step.locator('[data-perf="used-by-prev"]').click();
  await step.locator('[data-perf="used-by-prev"]').click();
  await step.locator('[data-perf="used-by-prev"]').click();
  await expect.poll(() => param(page, "sel")).toBe(`part:${users.at(-1)}`);
  await expect(step.locator('[data-perf="used-by-at"]')).toHaveText(`${users.length} of ${users.length}`);
  // ×: it ends, the selection stays, nothing's lit.
  await step.locator('[data-perf="used-by-stop"]').click();
  await expect(step).toHaveCount(0);
  expect(param(page, "sel")).toBe(`part:${users.at(-1)}`);
  await expect(card(page, 1, users[0]!)).not.toHaveAttribute("data-lit", "");
  // The stepping was one history entry (its first step; the rest replaced it): one Back leaves it.
  await page.goBack();
  await expect.poll(() => param(page, "sel")).toBe("part:crates-analysis-db.src");
  // Another pick ends it too.
  await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=part:crates-analysis-db.src,uses:crates-analysis-db.src/store");
  await row.locator('[data-perf="used-by"]').click();
  await expect(step).toBeVisible();
  await face(card(page, 1, users[3]!)).click();
  await expect(step).toHaveCount(0);
});

test("Layout A's order: the whole system's column lists each heading's parts as layout A draws them, whatever the canvas draws now; its card counts what it lists", async ({ context }) => {
  const page = await signIn(context);
  // v2 without purposes: the canvas draws layout A, and Path's first column is its parts.
  await serve(page, "v2", (x) => {
    x.purposes = [];
    x.unclaimed = [];
  });
  await open(page, "");
  const plain = async () => {
    const out: Record<string, string[]> = {};
    let head = "";
    for (const el of await stage(page).locator('[data-col="0"]:is([data-perf="path-head"], [data-perf="path-card"][data-kind="part"])').all()) {
      if ((await el.getAttribute("data-perf")) === "path-head") out[(head = (await el.textContent())!.replace(/ \(\d+\)$/, ""))] = [];
      else out[head]!.push((await el.getAttribute("data-node"))!);
    }
    return out;
  };
  // The canvas's top-level blocks, top to bottom then left to right.
  const drawn: { id: string; x: number; y: number }[] = [];
  for (const el of await viewport(page).locator("[data-item]").all()) {
    const id = (await el.getAttribute("data-item"))!;
    if (nodeOf(V2, id)?.parent !== "system") continue;
    const b = (await el.boundingBox())!;
    drawn.push({ id, x: b.x, y: b.y });
  }
  drawn.sort((a, b) => a.y - b.y || a.x - b.x);
  await page.locator('[data-perf="tab-path"]').click();
  await expect(stage(page)).toBeVisible();
  const asA = await plain();
  expect(Object.keys(asA).length).toBeGreaterThan(1);
  for (const ids of Object.values(asA)) expect(ids).toEqual(drawn.map((d) => d.id).filter((id) => ids.includes(id)));

  // v2 itself: the canvas draws the fold, and the whole system's column keeps layout A's order.
  await page.unroute(GRAPH);
  await open(page, "?tab=path");
  const sys = stage(page).locator('[data-perf="path-card"][data-col="0"][data-kind="system"]');
  await face(sys).click();
  await expect.poll(() => columns(page)).toBe(2);
  const listed = await nodesIn(page, 1);
  await expect(sys).toContainText(`${listed.length} top-level parts, as the canvas lays them out`);
  const order = Object.values(asA).flat();
  const byHead: Record<string, string[]> = {};
  let head = "";
  for (const el of await stage(page).locator('[data-col="1"]:is([data-perf="path-head"], [data-perf="path-card"][data-kind="part"])').all()) {
    if ((await el.getAttribute("data-perf")) === "path-head") byHead[(head = (await el.textContent())!)] = [];
    else byHead[head]!.push((await el.getAttribute("data-node"))!);
  }
  for (const ids of Object.values(byHead)) expect(ids.filter((id) => order.includes(id))).toEqual(order.filter((id) => ids.includes(id)));
});

test("Old IDs on the trail go where the analysis carried them, one step: a cold link's, and across Show it", async ({ context }) => {
  const page = await signIn(context);
  // v2 merged crates-server.src.media into crates-server.src.
  const merged = V2.carried.find((c: Json) => c.was === "crates-server.src.media");
  expect(merged.now).toEqual(["crates-server.src"]);
  await open(page, "?tab=path&sel=part:crates-server.src.media&path=pr,system,part:crates-server,part:crates-server.src.media");
  expect(await columns(page)).toBe(4);
  await expect(card(page, 2, "crates-server.src")).toHaveAttribute("data-picked", "");
  await expect.poll(() => param(page, "sel")).toBe("part:crates-server.src");
  await expect(crumbs(page).last()).toHaveText(`${nodeOf(V2, "crates-server").name} › ${nodeOf(V2, "crates-server.src").name}`);
  // The next pick writes the new ID.
  await face(card(page, 3, "crates-server.src.analyses")).click();
  await expect.poll(() => param(page, "path")).toBe("pr,system,part:crates-server,part:crates-server.src,part:crates-server.src.analyses");
  // As a root too.
  await open(page, "?tab=path&sel=part:crates-server.src.media&path=part:crates-server.src.media,part:crates-server.src.media");
  expect(await columns(page)).toBe(2);
  await expect(card(page, 0, "crates-server.src")).toHaveAttribute("data-picked", "");

  // Show it: a newer analysis that renamed the picked part.
  const page2 = await context.newPage();
  await page2.setViewportSize({ width: 1500, height: 950 });
  await serveNewer(page2, "v2", (x) => {
    rename(x, "crates-analysis-db.src", "crates-analysis-db.lib");
    x.carried.push({ kind: "renamed", was: "crates-analysis-db.src", now: ["crates-analysis-db.lib"], cause: "correction", reason: "test rename", claims: [] });
  });
  await open(page2, "?tab=path&sel=part:crates-analysis-db.src&path=pr,purpose:analysis-run,part:crates-analysis-db.src");
  expect(await columns(page2)).toBe(3);
  const pill = page2.locator('[data-perf="newer"]');
  await expect(pill).toBeVisible({ timeout: 20_000 });
  await pill.getByRole("button", { name: "Show it" }).click();
  await expect.poll(() => param(page2, "sel")).toBe("part:crates-analysis-db.lib");
  await expect(card(page2, 1, "crates-analysis-db.lib")).toHaveAttribute("data-picked", "");
  expect(await columns(page2)).toBe(3);
  expect(param(page2, "path")).toBe("pr,purpose:analysis-run,part:crates-analysis-db.src");
});

test("path= is typed and encoded: parts named system, unclaimed, purpose:… and uses:…, and IDs with , ~ / %, all read back as themselves", async ({ context }) => {
  const page = await signIn(context);
  const odd = "odd~id/with%2C";
  const resp = "keep,it~safe/100%";
  await serve(page, "v2", (x) => {
    rename(x, "system", "root");
    rename(x, "crates-dbrt", "system");
    rename(x, "crates-sqlcheck", "unclaimed");
    rename(x, "crates-contract", "purpose:not-one");
    rename(x, "crates-md-ast", "uses:a/b");
    rename(x, "crates-control-db", odd);
    nodeOf(x, odd).responsibilities.push({ ...nodeOf(x, odd).responsibilities[0], id: resp, text: "Keeps it safe" });
    addLine(x, "e.crate-server.src.analyses.runs.to.crate-analysis-db", "crates-server.src.accounts", odd, resp);
  });
  for (const id of ["system", "unclaimed", "purpose:not-one", "uses:a/b", odd]) {
    await open(page, "?tab=path");
    await face(stage(page).locator('[data-perf="path-card"][data-col="0"][data-kind="system"]')).click();
    const lonely = stage(page).locator('[data-perf="path-lonely"][data-col="1"]');
    if ((await card(page, 1, id).count()) === 0) await lonely.click();
    await face(card(page, 1, id)).click();
    // `sel` percent-encodes a part's `%` and `,`.
    await expect.poll(() => param(page, "sel")).toBe(`part:${id.replace(/%/g, "%25")}`);
    const path = param(page, "path")!;
    // A cold link of it: the same columns, the part picked.
    await page.reload();
    await expect(stage(page)).toBeVisible();
    expect(await columns(page)).toBe(3);
    await expect(card(page, 1, id)).toHaveAttribute("data-picked", "");
    expect(param(page, "path")).toBe(path);
  }
  // Spelled out for the odd one and its responsibility.
  await card(page, 1, odd).locator(`[data-perf="path-resp"][data-resp="${attr(resp)}"]`).click();
  // A responsibility's pick stands in its part's place on the trail.
  await expect.poll(() => param(page, "path")).toBe("pr,system,uses:odd%7Eid%2Fwith%252C/keep%2Cit%7Esafe%2F100%25");
  await page.reload();
  await expect(stage(page)).toBeVisible();
  expect(await columns(page)).toBe(3);
  expect(await nodesIn(page, 2)).toEqual(["crates-server.src.accounts"]);
  // Malformed entries end the trail where they start, and nothing throws.
  for (const bad of ["pr,system,uses:a,part:", "pr,system,%E0%A4%A,part:%ZZ", "pr,,system", "nonsense,system"]) {
    await page.goto(`${VIEW}?tab=path&path=${encodeURIComponent(bad)}`);
    await expect(stage(page)).toBeVisible();
    expect(await columns(page)).toBeLessThanOrEqual(2);
  }
});

test("A hovered card a cut takes away leaves nothing faded", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=part:crates-analysis-db.src,part:crates-analysis-db.src");
  await card(page, 1, "crates-server").hover();
  await expect(page.locator('[data-perf="path"]')).toHaveAttribute("style", /--fade: 0\.2/);
  // The trail's first crumb, by keyboard, with the pointer still where the card was.
  await page.locator('[data-perf="path-crumb"][data-crumb="0"]').focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => columns(page)).toBe(1);
  await expect(page.locator('[data-perf="path"]')).toHaveAttribute("style", /--fade: 1/);
  await expect(stage(page).locator('[data-perf="path-card"][data-lit]')).toHaveCount(0);
});

test("The Lines menu counts what the current column hangs on: nothing at a purpose, the unclaimed parts or the start; the lines between top-level parts at the whole system", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path");
  const menu = page.locator('[data-perf="path"] [data-perf="lines-menu"]');
  const counts = () => page.locator('[data-perf="path"] [data-perf="lines-count"]').allTextContents();
  await menu.click();
  expect((await counts()).every((n) => n === "0")).toBe(true);
  await menu.click();
  await face(purposeCard(page, 0, "purpose:analysis-run")).click();
  await menu.click();
  expect((await counts()).every((n) => n === "0")).toBe(true);
  await menu.click();
  await face(stage(page).locator('[data-perf="path-card"][data-col="0"][data-kind="unclaimed"]')).click();
  await menu.click();
  expect((await counts()).every((n) => n === "0")).toBe(true);
  await menu.click();
  await face(stage(page).locator('[data-perf="path-card"][data-col="0"][data-kind="system"]')).click();
  await menu.click();
  expect(Number(await page.locator('[data-perf="path"] [data-perf="lines-option"][data-value="runtime"] [data-perf="lines-count"]').textContent())).toBeGreaterThan(0);
  // No column hangs a note on the first: it lists without lines.
  await expect(stage(page).locator('[data-perf="path-hidden"][data-col="0"]')).toHaveCount(0);
});

test("path= rides into the canvas's entries only when it's worth restoring; the tabs control real panels and switch with the arrow keys", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?sel=part:crates-analysis-db.src");
  // Path not shown yet: its panel's there for the tab's aria-controls.
  await expect(page.locator('[data-perf="tab-path"]')).toHaveAttribute("aria-controls", "pr-view-panel-path");
  await expect(page.locator("#pr-view-panel-path")).toHaveCount(1);
  await expect(page.locator("#pr-view-panel-canvas")).toHaveCount(1);
  await expect(page.locator('[data-perf="tab-path"]')).toHaveAttribute("tabindex", "-1");
  // The arrow keys, Home and End, from the canvas's tab.
  await page.locator('[data-perf="tab-canvas"]').focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => param(page, "tab")).toBe("path");
  await expect(page.locator('[data-perf="tab-path"]')).toBeFocused();
  await expect(page.locator('[data-perf="tab-path"]')).toHaveAttribute("tabindex", "0");
  await expect(stage(page)).toBeVisible();
  // Started at the selection: no trail to keep, so back on the canvas, no `path`.
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => param(page, "tab")).toBe("canvas");
  await expect(page.locator('[data-perf="tab-canvas"]')).toBeFocused();
  expect(param(page, "path")).toBeNull();
  // End: the last tab, Order; ← from it, Path.
  await page.keyboard.press("End");
  await expect.poll(() => param(page, "tab")).toBe("order");
  await expect(page.locator('[data-perf="tab-order"]')).toBeFocused();
  await expect(page.locator('[data-perf="tab-order"]')).toHaveAttribute("aria-controls", "pr-view-panel-order");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => param(page, "tab")).toBe("path");
  // A pick: a trail worth restoring, which the canvas's entries keep.
  await face(card(page, 0, "crates-analysis-db.src")).click();
  await expect.poll(() => param(page, "path")).toBe("part:crates-analysis-db.src,part:crates-analysis-db.src");
  await page.locator('[data-perf="tab-path"]').focus();
  // Home: the first tab, Files; → from it, the canvas.
  await page.keyboard.press("Home");
  await expect.poll(() => param(page, "tab")).toBe("files");
  await expect(page.locator('[data-perf="tab-files"]')).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => param(page, "tab")).toBe("canvas");
  expect(param(page, "path")).toBe("part:crates-analysis-db.src,part:crates-analysis-db.src");
});

test("An old link to Path under the order of actions lens: the lens is dropped, Path lists what it lists under Modules, its Lines menu its own", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&lens=order&sel=part:crates-analysis&path=part:crates-analysis,part:crates-analysis");
  // The order of actions is a tab now (#219): beside Path, `lens=order` goes, from the URL too.
  await expect.poll(() => param(page, "lens")).toBeNull();
  expect(param(page, "tab")).toBe("path");
  expect(param(page, "path")).toBe("part:crates-analysis,part:crates-analysis");
  const bar = page.locator('[data-perf="path"] [data-perf="path-toolbar"]');
  const picker = (perf: string) => bar.locator(`[data-perf="picker-${perf}"]`);
  await expect(picker("lens")).toHaveValue("modules");
  await expect(bar.locator("[title*='order of actions']")).toHaveCount(0);
  // Show, Colour by and Outlines apply to Path's cards; Boxes is greyed for Path's reason.
  for (const perf of ["show", "colour", "outlines"]) await expect(picker(perf)).toBeEnabled();
  await expect(picker("boxes-own")).toBeDisabled();
  await expect(bar.locator('label:has([data-perf="picker-boxes-own"])')).toHaveAttribute("title", /Path draws no boxes/);
  // The modules lens's lines, as the Lines menu shows them, and its note.
  const w = subtree(V2, "crates-analysis");
  const crossing = V2.edges.filter((e: Json) => w.has(e.from) !== w.has(e.to) && isCode(V2, e.from) && isCode(V2, e.to));
  const note = stage(page).locator('[data-perf="path-hidden"][data-col="1"]');
  await expect(note).toHaveText(`${crossing.filter((e: Json) => e.when !== "runtime").length} lines hidden by Lines ›`);
  await note.click();
  const menu = page.locator('[data-perf="path"] [data-perf="lines-when"]');
  await expect(menu.locator('[data-perf="lines-fixed"]')).toHaveCount(0);
  await expect(menu.locator('[data-perf="lines-option"][data-value="test"] input')).toBeEnabled();
  await page.keyboard.press("Escape");
  // The Canvas tab draws its drawing, under Modules.
  await page.locator('[data-perf="tab-canvas"]').click();
  await expect(page.locator('[data-perf="canvas-viewport"]')).toHaveAttribute("data-drawn", /.+/);
  await expect(page.locator('[data-perf="canvas-toolbar"] [data-perf="picker-lens"]')).toHaveValue("modules");
});
