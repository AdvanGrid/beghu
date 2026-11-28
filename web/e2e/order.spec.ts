// The order of actions lens (#185) in a real browser, on the recorded analyses of
// AdvanGrid/beghu#191: v2 (the stack's own, which `./dev-ctl start` and `reset` upload for tomsj:
// two scenarios) and v1 (four, one a deploy's, served through `serve`): the lens picked from the
// toolbar loading its own chunk; the scenario picker and the URL (`scenario`, `chapter`); a flow
// folded to its chapters, opened and folded, with its steps' numbers the scenario's own; the
// lifelines' zoom levels and a lifeline split by a double-click on its head and joined back; a
// pill opened in place; both directions (remembered); the hover cards; the legend; the Lines menu
// following the steps' `when`; a step's panel, and a step picked from it or a cold URL opening
// down to itself; the keys; reduced motion; and both themes.
//
// It only reads tomsj's analysis, and runs after purposes.spec.ts in a project of its own
// (playwright.config.ts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { serve } from "./analyses";

type Json = Record<string, any>;
const read = (v: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../fixtures/pr-view/beghu-191/analysis-${v}.json`, import.meta.url)), "utf8")) as Json;
const V1 = read("v1");
const V2 = read("v2");
const VIEW = "/AdvanGrid/beghu/pull/191/view";

const drawing = (page: Page) => page.locator('[data-perf="order-drawing"]');
const panel = (page: Page) => page.locator('[data-perf="view-panel"]');
const param = (page: Page, k: string) => new URL(page.url()).searchParams.get(k);
/** The drawn (not hidden) things of a kind: `step`, `lane`, `pill`, `chapter`. */
const shown = (page: Page, kind: string) => page.locator(`[data-perf="order-${kind}"]:not([aria-hidden] *)`);
const step = (page: Page, i: number) => page.locator(`[data-perf="order-step"][data-id="${i}"]`);
const lanes = async (page: Page) => (await shown(page, "lane").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id!)));
const bare = (id: string) => id.slice("scenario:".length);

/** A node's chain from its top-level part down to itself, the system left out. */
function chainOf(a: Json, id: string): string[] {
  const out: string[] = [];
  for (let n = a.nodes.find((x: Json) => x.id === id); n && n.kind !== "system"; n = a.nodes.find((x: Json) => x.id === n.parent)) out.unshift(n.id);
  return out;
}
/** The lane a node is drawn on at a zoom level (1, 2, 3; 0 as written). */
const laneAt = (a: Json, id: string, level: number) => {
  const ch = chainOf(a, id);
  return ch[level === 0 ? ch.length - 1 : Math.min(ch.length - 1, level - 1)]!;
};
/** A scenario's lanes at a level, in order of first appearance. */
const lanesAt = (a: Json, sc: Json, level: number) => [...new Set(sc.steps.flatMap((s: Json) => [laneAt(a, s.from, level), laneAt(a, s.to, level)]))] as string[];
/** Each chapter's steps (0-based). */
const chaptersOf = (sc: Json) => sc.chapters.map((c: Json, k: number) => Array.from({ length: (sc.chapters[k + 1]?.from ?? sc.steps.length) - c.from }, (_, i) => c.from + i)) as number[][];

async function signIn(context: BrowserContext, login = "tomsj"): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto(`/auth/login?login=${login}`);
  await page.waitForURL((u) => u.pathname === "/issues");
  return page;
}

/** Opens the view at `search` under the order lens, once its drawing is in. */
async function open(page: Page, search = ""): Promise<void> {
  await page.goto(`${VIEW}?lens=order${search ? `&${search.replace(/^\?/, "")}` : ""}`);
  await expect(drawing(page)).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
}

/** Waits for opening and closing to settle (320 ms, with room). */
const settle = (page: Page) => page.waitForTimeout(450);

test.beforeEach(async ({ page }) => {
  // Each test starts with time running down: the direction is remembered per browser.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("order-test")) {
      localStorage.removeItem("beghu.pr-view-order-dir");
      sessionStorage.setItem("order-test", "1");
    }
  });
});

test("the lens picker loads the order of actions in the canvas's place: its own chunk, the scenario picker and the URL", async ({ context }) => {
  const page = await signIn(context);
  const chunks: string[] = [];
  page.on("request", (r) => {
    if (/order\/Order|Order-[\w-]+\.js/.test(r.url())) chunks.push(r.url());
  });
  await page.goto(VIEW);
  await expect(page.locator('[data-perf="canvas-viewport"]')).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  // Not loaded until it's picked.
  expect(chunks).toEqual([]);
  await page.locator('[data-perf="picker-lens"]').selectOption("order");
  await expect.poll(() => param(page, "lens")).toBe("order");
  await expect(drawing(page)).toHaveAttribute("data-drawn", V2.scenarios[0].id);
  expect(chunks.length).toBeGreaterThan(0);
  await expect(page.locator('[data-perf="canvas-viewport"]')).toHaveCount(0);
  // The canvas's own settings don't apply: greyed, saying why.
  for (const p of ["show", "colour", "boxes-own", "boxes-outside", "outlines"]) await expect(page.locator(`[data-perf="picker-${p}"]`)).toBeDisabled();

  // The picker lists every scenario by its title, with its trigger; the first is the default.
  const picker = page.locator('[data-perf="scenario-picker"]');
  const options = await picker.locator("option").allTextContents();
  expect(options).toEqual(V2.scenarios.map((s: Json) => `${s.title} · starts when ${s.trigger}`));
  expect(param(page, "scenario")).toBeNull();
  await expect(page.locator('[data-perf="order-trigger"]')).toContainText(`Starts when ${V2.scenarios[0].trigger}`);
  const second = V2.scenarios[1];
  await picker.selectOption(second.id);
  await expect.poll(() => param(page, "scenario")).toBe(bare(second.id));
  await expect(drawing(page)).toHaveAttribute("data-drawn", second.id);
  await expect(page.locator('[data-perf="order-trigger"]')).toContainText(`Starts when ${second.trigger}`);
  // A scenario and chapters are the order lens's: another lens drops them from the URL.
  await page.locator('[data-perf="picker-lens"]').selectOption("modules");
  await expect.poll(() => param(page, "lens")).toBeNull();
  expect(param(page, "scenario")).toBeNull();
  await expect(page.locator('[data-perf="canvas-viewport"]')).toHaveAttribute("data-drawn", /.+/);
  // A cold URL names the scenario.
  await open(page, `scenario=${bare(second.id)}`);
  await expect(drawing(page)).toHaveAttribute("data-drawn", second.id);
});

test("a flow opens folded to its chapters; opening one shows its steps, numbered as the scenario numbers them", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  const sc = V1.scenarios.find((s: Json) => s.chapters.length >= 3)!;
  const chs = chaptersOf(sc);
  await open(page, `scenario=${bare(sc.id)}`);
  // Folded: only the chapters, each with its title and step count.
  await expect(shown(page, "chapter")).toHaveCount(chs.length);
  await expect(shown(page, "step")).toHaveCount(0);
  for (const [k, c] of sc.chapters.entries()) {
    const band = shown(page, "chapter").nth(k);
    await expect(band).toContainText(`${k + 1}. ${c.title}`);
    await expect(band).toContainText(chs[k]!.length === 1 ? `step ${chs[k]![0]! + 1}` : `steps ${chs[k]![0]! + 1}–${chs[k]!.at(-1)! + 1}`);
    await expect(band).toHaveAttribute("aria-expanded", "false");
  }
  await expect(page.locator('[data-perf="legend-row"][data-row="chapter"]')).toContainText("Chapter: one moment of the flow, folded");
  await expect(page.locator('[data-perf="legend-row"][data-row="chapter"] [data-perf="legend-count"]')).toHaveText(String(chs.length));

  // Opening the second shows its steps, with their numbers in the whole flow.
  await shown(page, "chapter").nth(1).click();
  await expect.poll(() => param(page, "chapter")).toBe("2");
  await settle(page);
  const drawn = await page.locator('[data-perf="order-step"]:not([aria-hidden] *), [data-perf="order-pill"]:not([aria-hidden] *)').evaluateAll((els) => els.length);
  expect(drawn).toBeGreaterThan(0);
  for (const i of chs[1]!) {
    const el = step(page, i);
    // A step folded into a pill is there, hidden, in its place.
    if ((await el.locator("xpath=ancestor-or-self::*[@aria-hidden]").count()) === 0) await expect(el).toContainText(`${i + 1}. `);
  }
  // The other chapters' steps stay folded, mounted in place.
  await expect(step(page, chs[0]![0]!)).toHaveCount(1);
  await expect(step(page, chs[0]![0]!).locator("xpath=ancestor::*[@aria-hidden='true']")).toHaveCount(1);

  // Open all, and fold all.
  await page.locator('[data-perf="open-chapters"]').click();
  await expect.poll(() => param(page, "chapter")).toBe(chs.map((_, k) => k + 1).join(","));
  await page.locator('[data-perf="fold-chapters"]').click();
  await expect.poll(() => param(page, "chapter")).toBeNull();
  await expect(shown(page, "step")).toHaveCount(0);
  // The chapters stay in one fixed order, mounted: the same elements before and after.
  const before = await page.locator("[data-perf^='order-']").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.key));
  await shown(page, "chapter").first().click();
  await settle(page);
  const after = await page.locator("[data-perf^='order-']").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.key));
  expect(after).toEqual(before);
});

test("lifelines roll up to a zoom level; a double-click on a head splits it, and its chip joins it back", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  const sc = V1.scenarios.find((s: Json) => s.id === "scenario:agent-upload")!;
  await open(page, `scenario=${bare(sc.id)}`);
  const level = page.locator('[data-perf="order-level"]');
  await expect(level).toHaveValue("1");
  for (const l of [1, 2, 3, 0]) {
    await level.selectOption(String(l));
    await expect.poll(() => lanes(page)).toEqual(lanesAt(V1, sc, l));
  }
  // At the top level every lifeline is a top-level part.
  await level.selectOption("1");
  for (const id of await lanes(page)) expect(chainOf(V1, id)).toHaveLength(1);
  await expect(page.locator('[data-perf="legend-row"][data-row="lifeline"]')).toContainText("Lifeline: a part (or a group of parts at this zoom)");

  // The server's lifeline splits into its children, in its place.
  const server = "crates-server";
  const before = await lanes(page);
  const at = before.indexOf(server);
  expect(at).toBeGreaterThanOrEqual(0);
  const head = page.locator(`[data-perf="order-lane"][data-id="${server}"]`);
  await head.dblclick();
  await expect(page.locator(`[data-perf="split-chip"][data-id="${server}"]`)).toBeVisible();
  const split = await lanes(page);
  expect(split).not.toContain(server);
  const inside = split.filter((id) => chainOf(V1, id).includes(server));
  expect(inside.length).toBeGreaterThan(0);
  // Side by side, where it was.
  expect(split.slice(at, at + inside.length)).toEqual(inside);
  expect(split.filter((id) => !inside.includes(id))).toEqual(before.filter((id) => id !== server));
  // Its chip joins it back.
  await page.locator(`[data-perf="split-chip"][data-id="${server}"]`).click();
  await expect.poll(() => lanes(page)).toEqual(before);
  // A head selects its part: the panel shows it.
  await head.click();
  await expect.poll(() => param(page, "sel")).toBe(`part:${server}`);
  await expect(head).toHaveAttribute("aria-current", "true");
});

test("steps inside one lifeline fold into a pill that opens in place", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  // A run of two or more steps inside one top-level part.
  const pick = (() => {
    for (const sc of V1.scenarios as Json[])
      for (const [k, steps] of chaptersOf(sc).entries())
        for (let i = 0; i + 1 < steps.length; i++) {
          const a = sc.steps[steps[i]!], b = sc.steps[steps[i + 1]!];
          const lane = laneAt(V1, a.from, 1);
          if (laneAt(V1, a.to, 1) === lane && laneAt(V1, b.from, 1) === lane && laneAt(V1, b.to, 1) === lane) return { sc, k, first: steps[i]!, lane };
        }
    throw new Error("no pill in v1");
  })();
  await open(page, `scenario=${bare(pick.sc.id)}&chapter=${pick.k + 1}`);
  const pill = shown(page, "pill").first();
  await expect(pill).toContainText("steps inside");
  await expect(pill).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator('[data-perf="legend-row"][data-row="pill"]')).toContainText("N steps inside: steps within one part, folded");
  // Its card lists the steps inside.
  await pill.hover();
  const card = page.locator('[data-perf="hover-card"] [data-perf="pill-card"]');
  await expect(card).toBeVisible();
  await expect(card.locator('[data-perf="pill-step"]').first()).toContainText(`${pick.first + 1}. `);
  await expect(card.locator('[data-perf="pill-step"]').first()).toContainText(pick.sc.steps[pick.first].action);
  // The step waits, hidden, in the pill; opening it grows the steps out of it.
  await expect(step(page, pick.first).locator("xpath=ancestor::*[@aria-hidden='true']")).toHaveCount(1);
  await pill.click();
  await expect(pill).toHaveAttribute("aria-expanded", "true");
  await settle(page);
  await expect(step(page, pick.first)).toBeVisible();
  await expect(step(page, pick.first)).toContainText(`${pick.first + 1}. ${pick.sc.steps[pick.first].action}`);
  await expect(page.locator('[data-perf="legend-row"][data-row="loop"]')).toBeVisible();
  await pill.click();
  await settle(page);
  await expect(step(page, pick.first).locator("xpath=ancestor::*[@aria-hidden='true']")).toHaveCount(1);
});

test("time runs down or across, with a switch, remembered by the browser", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  for (const sc of V1.scenarios as Json[]) {
    await open(page, `scenario=${bare(sc.id)}&chapter=${sc.chapters.map((_: Json, k: number) => k + 1).join(",")}`);
    for (const dir of ["down", "across"] as const) {
      await page.locator(`[data-perf="time-${dir}"]`).click();
      await expect(drawing(page)).toHaveAttribute("data-dir", dir);
      await expect(page.locator(`[data-perf="time-${dir}"]`)).toHaveAttribute("aria-pressed", "true");
      await settle(page);
      // Every step reads: drawn, numbered, in its place along time.
      const pos = await page.locator('[data-perf="order-step"]').evaluateAll((els, d) =>
        els.map((e) => {
          const r = e.getBoundingClientRect();
          return { i: Number((e as HTMLElement).dataset.id), at: d === "down" ? r.top : r.left, hidden: !!e.closest("[aria-hidden]") };
        }), dir);
      expect(pos.length).toBe(sc.steps.length);
      const drawn = pos.filter((p) => !p.hidden).sort((a, b) => a.i - b.i);
      for (let k = 1; k < drawn.length; k++) expect(drawn[k]!.at, `${sc.id} ${dir}: step ${drawn[k]!.i + 1} after ${drawn[k - 1]!.i + 1}`).toBeGreaterThanOrEqual(drawn[k - 1]!.at - 1);
      // The lifelines' heads stay put while the rest scrolls.
      const heads = page.locator('[data-perf="order-heads"]');
      await expect(heads).toHaveCSS("position", "sticky");
      const before = await heads.boundingBox();
      await drawing(page).evaluate((el, d) => (d === "down" ? el.scrollBy(0, 200) : el.scrollBy(300, 0)), dir);
      await page.waitForTimeout(100);
      const after = await heads.boundingBox();
      if (dir === "down") expect(after!.y).toBeCloseTo(before!.y, 0);
      else expect(after!.x).toBeCloseTo(before!.x, 0);
    }
  }
  // Remembered: a reload keeps time running across.
  await page.reload();
  await expect(drawing(page)).toHaveAttribute("data-dir", "across");
  // Folded, a chapter is a column of its own; open, its title runs over its columns.
  await open(page, `scenario=${bare(V1.scenarios[2].id)}&chapter=1`);
  await expect(page.locator('[data-perf="order-chapter"][data-key="h:0"]')).toBeVisible();
  await expect(page.locator('[data-perf="order-chapter"][data-key="c:1"]:not([aria-hidden] *)')).toBeVisible();
});

test("hover cards: a step's from → to, action, what it carries, change, when and line; a lifeline's part; Drawn as", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  const sc = V1.scenarios.find((s: Json) => s.id === "scenario:agent-upload")!;
  await open(page, `scenario=${bare(sc.id)}&chapter=1`);
  const i = sc.steps.findIndex((s: Json) => s.data && s.edge);
  const st = sc.steps[i];
  const e = V1.edges.find((x: Json) => x.id === st.edge);
  const nameOf = (id: string) => V1.nodes.find((n: Json) => n.id === id).name;
  await open(page, `scenario=${bare(sc.id)}&chapter=${chaptersOf(sc).findIndex((c) => c.includes(i)) + 1}`);
  await step(page, i).hover();
  const card = page.locator('[data-perf="hover-card"] [data-perf="step-card"]');
  await expect(card).toBeVisible();
  await expect(card).toContainText(`Step ${i + 1} of ${sc.steps.length}`);
  await expect(card).toContainText(nameOf(st.from));
  await expect(card).toContainText(nameOf(st.to));
  await expect(card).toContainText(st.action);
  await expect(card.locator('[data-perf="card-carries"]')).toContainText(st.data);
  await expect(card).toContainText({ added: "added", modified: "changed", removed: "removed", unchanged: "unchanged" }[st.change as string]!);
  await expect(card.locator('[data-perf="card-when"]')).toHaveText(`when: ${{ runtime: "run time", build: "build", test: "tests" }[e.when as string]}`);
  await expect(card.locator('[data-perf="card-line"]')).toContainText(e.label);
  await expect(card.locator('[data-perf="drawn-as-row"]').first()).toBeVisible();
  // Styled, never a native tooltip.
  expect(await page.locator("[data-perf='order-drawing'] title").count()).toBe(0);
  // A lifeline's card is its part's.
  const lane = laneAt(V1, st.to, 1);
  await page.locator(`[data-perf="order-lane"][data-id="${lane}"]`).hover();
  const lc = page.locator('[data-perf="hover-card"] [data-perf="lane-card"]');
  await expect(lc).toContainText(V1.nodes.find((n: Json) => n.id === lane).summary);
  await expect(lc.locator('[data-perf="lane-holds"]')).toBeVisible();
  // A chapter's card says its moment.
  await shown(page, "chapter").first().hover();
  await expect(page.locator('[data-perf="hover-card"] [data-perf="chapter-card"]')).toContainText(sc.chapters[0].title);
});

test("the legend lists only what's drawn, and a row fades the rest", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  const sc = V1.scenarios.find((s: Json) => s.id === "scenario:start-run")!;
  await open(page, `scenario=${bare(sc.id)}`);
  const rows = page.locator('[data-perf="legend-row"]');
  // Folded: lifelines, the split mark and chapters; no step yet, so no colour.
  await expect(rows.locator("xpath=self::*[@data-row='arrow' or starts-with(@data-row, 'change:')]")).toHaveCount(0);
  await expect(page.locator('[data-perf="legend-row"][data-row="lifeline"] [data-perf="legend-count"]')).toHaveText(String(lanesAt(V1, sc, 1).length));
  await page.locator('[data-perf="open-chapters"]').click();
  await settle(page);
  // Colour: a row per change among the drawn steps, with their counts.
  const drawnChanges = new Map<string, number>();
  for (const id of await shown(page, "step").evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.id)))) drawnChanges.set(sc.steps[id].change, (drawnChanges.get(sc.steps[id].change) ?? 0) + 1);
  for (const [ch, n] of drawnChanges) await expect(page.locator(`[data-perf="legend-row"][data-row="change:${ch}"] [data-perf="legend-count"]`)).toHaveText(String(n));
  await expect(page.locator('[data-perf="legend-row"][data-row="arrow"]')).toContainText("Arrow: a step, coloured by its change");
  // A row hovered fades what isn't drawn in its style.
  await page.locator('[data-perf="legend-row"][data-row="lifeline"]').hover();
  const op = await shown(page, "step").first().evaluate((e) => getComputedStyle(e).opacity);
  expect(Number(op)).toBeLessThan(0.5);
  const lop = await shown(page, "lane").first().evaluate((e) => getComputedStyle(e).opacity);
  expect(Number(lop)).toBe(1);
});

test("the Lines menu follows the scenario's steps: run time, or build for a deploy's flow", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  const build = V1.scenarios.find((s: Json) => s.id === "scenario:tools-build")!;
  const whenOf = (s: Json) => (s.edge ? V1.edges.find((e: Json) => e.id === s.edge).when : "build");
  await open(page, `scenario=${bare(build.id)}`);
  await page.locator('[data-perf="lines-menu"]').click();
  await expect(page.locator('[data-perf="lines-fixed"]')).toContainText("A deploy starts this flow");
  for (const w of ["runtime", "build", "test"]) {
    const n = build.steps.filter((s: Json) => whenOf(s) === w).length;
    const opt = page.locator(`[data-perf="lines-option"][data-value="${w}"]`);
    await expect(opt.locator("input")).toBeDisabled();
    await expect(opt.locator("input")).toBeChecked({ checked: n > 0 });
    await expect(opt.locator('[data-perf="lines-count"]')).toHaveText(String(n));
  }
  // A flow at run time.
  await page.keyboard.press("Escape");
  await open(page, `scenario=${bare(V1.scenarios[0].id)}`);
  await page.locator('[data-perf="lines-menu"]').click();
  await expect(page.locator('[data-perf="lines-fixed"]')).toContainText("at run time");
  await expect(page.locator('[data-perf="lines-option"][data-value="build"] input')).not.toBeChecked();
});

test("a step is a selection: its panel, and a step picked anywhere opens down to itself", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  const sc = V1.scenarios.find((s: Json) => s.id === "scenario:agent-upload")!;
  const chs = chaptersOf(sc);
  await open(page, `scenario=${bare(sc.id)}&chapter=1`);
  const i = chs[0]![0]!;
  await step(page, i).click();
  await expect.poll(() => param(page, "sel")).toBe(`step:${bare(sc.id)}/${i + 1}`);
  await expect(panel(page).locator('[data-perf="step-panel"]')).toContainText(sc.steps[i].action);
  await expect(step(page, i)).toHaveAttribute("aria-current", "true");
  // The panel's flow picks a step in a folded chapter: it opens, in place of the entry.
  const last = sc.steps.length - 1;
  await panel(page).locator('[data-perf="flow"] li button').nth(last).click();
  await expect.poll(() => param(page, "sel")).toBe(`step:${bare(sc.id)}/${last + 1}`);
  await expect.poll(() => param(page, "chapter")).toBe(`1,${chs.length}`);
  await settle(page);
  await expect(step(page, last)).toBeVisible();
  await expect(step(page, last)).toHaveAttribute("aria-current", "true");
  // Back returns to the step before, the chapters as they are.
  await page.goBack();
  await expect.poll(() => param(page, "sel")).toBe(`step:${bare(sc.id)}/${i + 1}`);
  // A cold URL naming another scenario's step shows that scenario, its chapter open.
  const other = V1.scenarios.find((s: Json) => s.id === "scenario:tools-build")!;
  const j = other.steps.length - 1;
  await page.goto(`${VIEW}?lens=order&sel=step:${bare(other.id)}/${j + 1}`);
  await expect(drawing(page)).toHaveAttribute("data-drawn", other.id, { timeout: 30_000 });
  await expect.poll(() => param(page, "scenario")).toBe(bare(other.id));
  await expect.poll(() => param(page, "chapter")).toBe(String(chaptersOf(other).length));
  await settle(page);
  await expect(step(page, j)).toBeVisible();
  // A click on the background clears the selection.
  const box = (await drawing(page).boundingBox())!;
  await page.mouse.click(box.x + box.width - 20, box.y + box.height - 20);
  await expect.poll(() => param(page, "sel")).toBeNull();
});

test("keys: j and k step through the flow, Enter opens a chapter or splits a lifeline, Backspace folds round the step, Escape clears", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  const sc = V1.scenarios.find((s: Json) => s.id === "scenario:start-run")!;
  const chs = chaptersOf(sc);
  await open(page, `scenario=${bare(sc.id)}`);
  // Tab reaches the drawing's things; Enter on a chapter opens it.
  await shown(page, "chapter").first().focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => param(page, "chapter")).toBe("1");
  // j selects the first step, then the next; past the chapter's end it opens the next chapter.
  await page.keyboard.press("j");
  await expect.poll(() => param(page, "sel")).toBe(`step:${bare(sc.id)}/1`);
  for (let n = 2; n <= chs[0]!.length + 1; n++) await page.keyboard.press("j");
  await expect.poll(() => param(page, "sel")).toBe(`step:${bare(sc.id)}/${chs[0]!.length + 1}`);
  await expect.poll(() => param(page, "chapter")).toBe("1,2");
  await page.keyboard.press("k");
  await expect.poll(() => param(page, "sel")).toBe(`step:${bare(sc.id)}/${chs[0]!.length}`);
  // The focus follows the selected step.
  await expect(step(page, chs[0]!.length - 1)).toBeFocused();
  // Backspace folds the chapter round it.
  await page.keyboard.press("Backspace");
  await expect.poll(() => param(page, "chapter")).toBe("2");
  // Enter on a lifeline's head splits it.
  const lane = (await lanes(page)).find((id) => V1.nodes.some((n: Json) => n.parent === id) && sc.steps.some((s: Json) => s.from !== id && chainOf(V1, s.from).includes(id)))!;
  await page.locator(`[data-perf="order-lane"][data-id="${lane}"]`).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(`[data-perf="split-chip"][data-id="${lane}"]`)).toBeVisible();
  // Escape clears the selection.
  await drawing(page).focus();
  await page.keyboard.press("Escape");
  await expect.poll(() => param(page, "sel")).toBeNull();
  // The hint bar names the keys.
  await shown(page, "chapter").first().focus();
  await expect(page.locator('[data-perf="hints"]').getByText("Select the next step")).toBeVisible();
});

test("opening and closing animate, and snap under reduced motion", async ({ context }) => {
  const page = await signIn(context);
  await serve(page, "v1");
  await open(page, `scenario=${bare(V1.scenarios[0].id)}`);
  const row = page.locator('[data-perf="order-body"] > g').nth(1);
  expect(await row.evaluate((e) => getComputedStyle(e).transitionDuration)).toContain("0.32s");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await row.evaluate((e) => getComputedStyle(e).transitionDuration)).not.toContain("0.32s");
});

for (const scheme of ["light", "dark"] as const) {
  test(`steps are coloured by their change, in the ${scheme} theme`, async ({ context }) => {
    const page = await signIn(context);
    await page.emulateMedia({ colorScheme: scheme });
    await serve(page, "v1");
    const sc = V1.scenarios.find((s: Json) => s.id === "scenario:start-run")!;
    await open(page, `scenario=${bare(sc.id)}&chapter=1,2`);
    await settle(page);
    const added = sc.steps.findIndex((s: Json) => s.change === "added");
    const changed = sc.steps.findIndex((s: Json) => s.change === "modified");
    const strokeOf = async (l: Locator) => l.locator("line, path").first().evaluate((e) => getComputedStyle(e).stroke);
    const want = scheme === "light" ? { added: "rgb(26, 127, 55)", changed: "rgb(138, 92, 0)" } : { added: "rgb(63, 185, 80)", changed: "rgb(210, 153, 34)" };
    expect(await strokeOf(step(page, added))).toBe(want.added);
    if (changed >= 0) expect(await strokeOf(step(page, changed))).toBe(want.changed);
    // Text is the theme's, never a literal.
    const bg = await page.locator('[data-perf="order"]').evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(bg).toBe(scheme === "light" ? "rgb(251, 251, 252)" : "rgb(12, 12, 15)");
  });
}
