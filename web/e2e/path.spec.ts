// Path (#184), the PR view's second explorer, in a real browser on the recorded analysis of
// AdvanGrid/beghu#191 (v2, which `./dev-ctl start` and `reset` upload for tomsj): picks adding
// columns, cutting back by an earlier pick and by the trail, the staircase and ✓; a part's
// responsibility to the parts that use it, and the panel's "used by" lighting them; tab switches
// both ways with a selection (Path restarting at it, the canvas opening down to it); `path=`
// restored from a link, and Back and Forward; the Lines menu hiding lines, with the column's
// note; a purpose as the root (its stops in walk order, then the rest folded, dots, the parts that
// don't serve it faded and last, its lines in its colour); the unclaimed parts; a partly drawn
// part's rest row; the PR's top-level parts without purposes; the key; and both themes.
//
// v2 has no written stops, and no partly drawn part: those come from v2 edited on the way in, or
// a hand-written case, served as #191's graph (analyses.ts).
//
// It only reads tomsj's analysis, and runs after purposes.spec.ts in a project of its own
// (playwright.config.ts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { committed, serve } from "./analyses";

type Json = Record<string, any>;
const V2 = committed("v2");
const VIEW = "/AdvanGrid/beghu/pull/191/view";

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

async function signIn(context: BrowserContext, login = "tomsj"): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/auth/login?login=${login}`);
  await page.waitForURL((u) => u.pathname === "/issues");
  return page;
}

/** Opens the view at `search`, once Path (or the canvas) has drawn. */
async function open(page: Page, search: string): Promise<void> {
  await page.goto(VIEW + search);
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
  await expect.poll(() => param(page, "path")).toBe("pr,purpose:analysis-run,crates-analysis-db.src");
  expect(param(page, "sel")).toBe("part:crates-analysis-db.src");
  expect(await columns(page)).toBe(3);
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
  await expect.poll(() => param(page, "path")).toBe("pr,purpose:analysis-run,crates-server.src.analyses.runs");
  expect(await columns(page)).toBe(3);
  expect(await yOf(cards(page, 1).first())).toBe(top);
  expect(await xOf(cards(page, 1).first())).toBe(x1);
  expect(await yOf(card(page, 2, (await nodesIn(page, 2))[0]!))).toBe(await yOf(card(page, 1, "crates-server.src.analyses.runs")));
  await expect(card(page, 1, "crates-analysis-db.src")).not.toHaveAttribute("data-picked", "");
  // Explored cards keep their ✓.
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-seen", "");

  // The trail: its first crumb goes back to the PR, with nothing picked.
  await page.locator('[data-perf="path-crumb"][data-crumb="0"]').click();
  await expect.poll(() => param(page, "path")).toBe("pr");
  expect(param(page, "sel")).toBeNull();
  expect(await columns(page)).toBe(1);
  await expect(purposeCard(page, 0, "purpose:analysis-run")).toHaveAttribute("data-seen", "");
  // Back walks the picks, as the panel's trail does.
  await page.goBack();
  await expect.poll(() => param(page, "path")).toBe("pr,purpose:analysis-run,crates-server.src.analyses.runs");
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
  expect(param(page, "path")).toBe(`pr,system,${chain.join(",")}`);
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
  await expect.poll(() => param(page, "path")).toBe("part:crates-analysis-db.src,crates-analysis-db.src");

  // The panel's "used by N parts": hovering the row lights the users' cards in the current
  // column (crates-server holds them all), and fades the rest.
  const users = V2.edges.filter((e: Json) => e.uses === "store" && e.to === "crates-analysis-db.src").map((e: Json) => e.from);
  const ref = panel(page).locator('[data-perf="walk-reference"] details').first();
  if ((await ref.getAttribute("open")) === null) await ref.locator("> summary").click();
  const store = nodeOf(V2, "crates-analysis-db.src").responsibilities.find((r: Json) => r.id === "store").text;
  const row = panel(page).locator('[data-perf="responsibility"]', { hasText: store });
  await expect(row.locator('[data-perf="used-by"]')).toHaveText(`· used by ${users.length} parts`);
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

test("Tab switches keep the selection: Path restarts at one it doesn't show; the canvas opens down to one inside a folded block", async ({ context }) => {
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
  await expect.poll(() => param(page, "tab")).toBeNull();
  await expect(viewport(page)).toBeVisible();
  const it = viewport(page).locator(`[data-item="crates-mirror-db.queries"]:not([hidden] *)`);
  await expect(it).toBeVisible();
  await expect(it).toHaveAttribute("data-selected", "");
  await expect(page.locator('[data-perf="canvas-undoes"]')).toContainText("opened down to");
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
  await expect.poll(() => param(page, "tab")).toBeNull();
  await page.goBack();
  await expect.poll(() => param(page, "tab")).toBe("path");
  await expect.poll(() => param(page, "sel")).toBe("part:crates-mirror-db.queries");

  // A selection Path doesn't show, picked in the panel while Path is on (the whole PR, from its
  // trail; Path's root is runs.rs): Path restarts there.
  await panel(page).locator('[data-perf="walk-trail"] [data-perf="crumb"]').first().click();
  await expect.poll(() => param(page, "sel")).toBeNull();
  await expect.poll(() => param(page, "path")).toBeNull();
  expect(await columns(page)).toBe(1);
  await expect(cards(page, 0).first()).toHaveAttribute("data-kind", "purpose");
});

test("path= from a link restores the trail, its picks and its ✓; a pick the analysis doesn't have cuts it there", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=pr,purpose:analysis-run,crates-analysis-db.src");
  expect(await columns(page)).toBe(3);
  await expect(purposeCard(page, 0, "purpose:analysis-run")).toHaveAttribute("data-picked", "");
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-picked", "");
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-selected", "");
  await expect(card(page, 1, "crates-analysis-db.src")).toHaveAttribute("data-seen", "");
  await expect(page.locator('[data-perf="path-crumb"]')).toHaveCount(3);
  // The last column is in view.
  await expect(cards(page, 2).first()).toBeInViewport();

  await open(page, "?tab=path&path=pr,purpose:analysis-run,no-such-part");
  expect(await columns(page)).toBe(2);
  await expect(page.locator('[data-perf="path-crumb"]')).toHaveCount(2);
});

test("The Lines menu: Path leaves hidden lines out, and the column ends with how many, which opens the menu", async ({ context }) => {
  const page = await signIn(context);
  await open(page, "?tab=path&sel=part:crates-analysis&path=part:crates-analysis,crates-analysis");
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
  await expect.poll(() => param(page, "path")).toBe("purpose:analysis-run,crates-server.src.analyses.upload");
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
  await open(page, "?tab=path&sel=part:crates-server&path=part:crates-server,crates-server");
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
  await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=pr,purpose:analysis-run,crates-analysis-db.src");
  const legend = page.locator('[data-perf="path"] [data-perf="legend"]');
  await expect(legend).toBeVisible();
  const ids = await legend.locator('[data-perf="legend-row"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.row!));
  expect(ids).toContain("seen");
  expect(ids).toContain("dots");
  expect(ids).toContain("line:serves");
  expect(ids).not.toContain("trunk");
  expect(ids.some((x) => x.startsWith("column:"))).toBe(false);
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
    await open(page, "?tab=path&sel=part:crates-analysis-db.src&path=part:crates-analysis-db.src,crates-analysis-db.src");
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
