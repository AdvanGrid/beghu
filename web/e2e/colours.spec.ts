// Code in its colours, in Files (#264): each run's kind worked out by the server from the whole
// file, both themes, every kind's contrast on every row, the function a gap leads to, why a file is
// plain, and a file that comes plain first and takes its colours where it is. What the kinds are is
// the server's affair (crates/code-kinds, crates/server/tests/kinds.rs).
//
// It changes nothing of the stack's, and runs beside files.spec.ts (playwright.config.ts), which
// slows GitHub's git for every tab.
import { expect, type Page } from "@playwright/test";
import { test } from "./test";

const REPO = "AdvanGrid/beghu";
/** The state PRs (`./dev-ctl fake prs`): a file per language, two at the size limit, and ones the parser gives up on. */
const LANGUAGES = 9109;
const SIZES = 9110;
const SLOW = 9111;

/** A file fetched, parsed for all of its time, and drawn, on a loaded machine. */
const READ = { timeout: 90_000 };

/** The kinds' colours in each theme, as a code block has them (src/md/tokens.stylex.ts). */
const COLOURS = {
  light: { keyword: "#cf222e", string: "#0a3069", number: "#0550ae", title: "#8250df", type: "#953800", comment: "#6e7781" },
  dark: { keyword: "#ff7b72", string: "#a5d6ff", number: "#79c0ff", title: "#d2a8ff", type: "#ffa657", comment: "#8b949e" },
};
type Theme = keyof typeof COLOURS;
const THEMES: Theme[] = ["light", "dark"];

const by = (page: Page, perf: string) => page.locator(`[data-perf="${perf}"]`);
const line = (page: Page, n: number) => page.locator(`[data-perf="line"]:has([data-line="R${n}"])`);

async function go(page: Page, number: number, file: string): Promise<void> {
  await page.goto(`/${REPO}/pull/${number}/view?tab=files&file=${file}`);
  await expect(by(page, "file-page")).toHaveAttribute("data-path", file, { timeout: 20_000 });
  await expect(by(page, "file-page")).toHaveAttribute("data-state", "rows", READ);
}

/** The theme the page takes, as if it was the one picked. */
async function inTheme(page: Page, theme: Theme): Promise<void> {
  await page.evaluate((t) => document.documentElement.style.setProperty("color-scheme", t), theme);
}

const hex = (rgb: string) => `#${(rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map((x) => Number(x).toString(16).padStart(2, "0")).join("")}`;

/** What line `n` says, a run at a time: its text and its colour, no colour for what has none. */
async function runs(page: Page, n: number): Promise<[string, string | undefined][]> {
  const all = await line(page, n)
    .locator("[data-text]")
    .evaluate((text) => [...text.childNodes].filter((c) => c.textContent).map((c): [string, string | undefined] => [c.textContent!, c instanceof Element ? getComputedStyle(c).color : undefined]));
  return all.map(([text, colour]) => [text, colour && hex(colour)]);
}

/** The colours of the runs in the page, and each sort of row's behind them: an unchanged one's is opaque. */
const onPage = (page: Page) =>
  page.evaluate(() => {
    const colour = (e: Element) => getComputedStyle(e).color;
    const rows = [...document.querySelectorAll<HTMLElement>('[data-perf="line"]')];
    return {
      runs: [...new Set([...document.querySelectorAll('[data-perf="line"] [data-text] > span')].map(colour))],
      rows: Object.fromEntries(rows.map((r) => [r.dataset.kind!, getComputedStyle(r).backgroundColor])),
    };
  });

type Rgb = [number, number, number];
/** A colour over `under`, as it's drawn. */
function over(css: string, under: Rgb): Rgb {
  const [r, g, b, a = 1] = (css.match(/[\d.]+/g) ?? []).map(Number) as [number, number, number, number?];
  return [r, g, b].map((x, i) => x * a + under[i]! * (1 - a)) as Rgb;
}
/** WCAG's contrast of two colours. */
function contrast(a: Rgb, b: Rgb): number {
  const light = (c: Rgb) => {
    const [r, g, bl] = c.map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [most, least] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
  return (most + 0.05) / (least + 0.05);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
});

test("code has the colours a code block's has, each run one element, and a gap says which function is next", async ({ page }) => {
  await go(page, LANGUAGES, "src/samples/sample.rs");
  const gap = by(page, "gap").first();
  await expect(gap).toHaveText(/^▾ \d+ unchanged lines · a_point_has_its_label$/);
  await gap.getByRole("button").click();
  await expect(line(page, 1).locator("[data-text] span").first()).toBeAttached();
  for (const theme of THEMES) {
    await inTheme(page, theme);
    const { comment, number, keyword, type } = COLOURS[theme];
    expect(await runs(page, 1)).toEqual([["//! Points on a map.", comment]]);
    expect(await runs(page, 7)).toEqual([
      ["const", keyword],
      [" ", undefined],
      ["MOST_POINTS", number],
      [": ", undefined],
      ["usize", type],
      [" = ", undefined],
      ["1_000", number],
      [";", undefined],
    ]);
  }
  await by(page, "hide").getByRole("button").click();
  await expect(gap).toHaveText(/a_point_has_its_label$/);
});

test("both sides of a change inside a string that starts far above it are string", async ({ page }) => {
  for (const ext of ["rs", "py", "ts", "go", "sh"]) {
    await go(page, LANGUAGES, `src/strings/report.${ext}`);
    for (const kind of ["removed", "added"]) {
      const text = page.locator(`[data-perf="line"][data-kind="${kind}"] [data-text]`).first();
      await expect(text.locator("span")).toHaveCount(1);
      expect(await text.locator("span").textContent()).toBe(await text.textContent());
      expect(hex(await text.locator("span").evaluate((e) => getComputedStyle(e).color))).toBe(COLOURS.light.string);
    }
  }
});

test("every kind is at least 4.5:1 on every row, in both themes", async ({ page }) => {
  // A line of each kind, on each sort of row: the tints' contrast is the tokens', not these files'.
  const seen = { light: new Set<string>(), dark: new Set<string>() };
  const rows = { light: new Map<string, Rgb>(), dark: new Map<string, Rgb>() };
  for (const file of ["src/samples/sample.rs", "src/samples/sample.tsx", "src/samples/sample.html"]) {
    await go(page, LANGUAGES, file);
    await by(page, "whole-file").click();
    await expect(line(page, 1).locator("[data-text] span").first()).toBeAttached();
    for (const theme of THEMES) {
      await inTheme(page, theme);
      const now = await onPage(page);
      for (const c of now.runs) seen[theme].add(hex(c));
      for (const [kind, c] of Object.entries(now.rows)) rows[theme].set(kind, over(c, over(now.rows.same!, [255, 255, 255])));
    }
  }
  for (const theme of THEMES) {
    expect([...seen[theme]].sort()).toEqual(Object.values(COLOURS[theme]).sort());
    expect([...rows[theme].keys()].sort()).toEqual(["added", "removed", "same"]);
    for (const [kind, colour] of Object.entries(COLOURS[theme])) {
      const c = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)) as Rgb;
      for (const [row, under] of rows[theme]) expect(contrast(c, under), `${theme} ${kind} on ${row}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("the numbers and the sign tell an added row from a removed one at a glance, in both themes", async ({ page }) => {
  await go(page, LANGUAGES, "src/strings/report.rs");
  for (const theme of THEMES) {
    await inTheme(page, theme);
    const heads = await page.evaluate(() => {
      const of = (kind: string) => {
        const head = document.querySelector(`[data-perf="line"][data-kind="${kind}"] [role="rowheader"]`)!;
        return { under: getComputedStyle(head).backgroundColor, text: [...head.children].map((e) => getComputedStyle(e).color) };
      };
      return { same: of("same"), added: of("added"), removed: of("removed") };
    });
    const under = (kind: keyof typeof heads) => over(heads[kind].under, [255, 255, 255]);
    // How far apart two colours are, a channel at the most. The code's own light tints are 4 from
    // white, and the tints of the numbers were 25 once: neither is seen without looking for it.
    const apart = (a: Rgb, b: Rgb) => Math.max(...a.map((x, i) => Math.abs(x - b[i]!)));
    const [same, added, removed] = [under("same"), under("added"), under("removed")];
    for (const [a, b] of [[same, added], [same, removed], [added, removed]] as const) expect(apart(a, b), theme).toBeGreaterThanOrEqual(45);
    for (const kind of ["same", "added", "removed"] as const) {
      for (const text of heads[kind].text) expect(contrast(over(text, [0, 0, 0]), under(kind)), `${theme} ${kind}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("a file that's plain for its size, or the time or memory it took, says so, and one beghu doesn't colour doesn't", async ({ page }) => {
  await go(page, SIZES, "db/seeds/stations.sql");
  await expect(by(page, "file-plain")).toHaveText("No colours: over 4 MB", READ);
  await expect(page.locator('[data-perf="line"] [data-text] > span')).toHaveCount(0);
  await expect(by(page, "gap").first()).toHaveText(/^▾ [\d,]+ unchanged lines$/);

  await go(page, SLOW, "src/generated/nest.lua");
  await expect(by(page, "file-plain")).toHaveText("No colours: they took too long", READ);

  await go(page, SLOW, "src/generated/deep.ts");
  await expect(by(page, "file-plain")).toHaveText("No colours: they took too much memory", READ);

  await go(page, LANGUAGES, "Dockerfile");
  await expect(by(page, "line").first()).toBeVisible();
  await expect(page.locator('[data-perf="line"] [data-text] > span')).toHaveCount(0);
  await expect(by(page, "file-plain")).toHaveCount(0);
});

test("a file sent before its colours takes them where it is", async ({ page }) => {
  const file = "src/strings/report.rs";
  const list = `**/api/${REPO}/pulls/${LANGUAGES}/`;
  let asked = 0;
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  // What a file over 1 MB gets when its colours take longer than a second: as it is, without them.
  const bare = (d: { parts: Record<string, unknown>[]; pending?: boolean }) => {
    d.pending = true;
    for (const p of d.parts) for (const key of ["kinds", "removed_kinds", "added_kinds", "name"]) delete p[key];
    return d;
  };
  await page.route(`${list}diffs/**`, async (route) => {
    const res = await route.fetch();
    if (!route.request().url().includes("lang=rust")) return route.fulfill({ response: res });
    if (asked++ > 0) return held.then(() => route.fulfill({ response: res }));
    return route.fulfill({ response: res, json: bare(await res.json()), headers: { ...res.headers(), "cache-control": "no-store" } });
  });
  // The page asks for the file itself: nothing of it comes with the list.
  await page.route(`${list}opening**`, async (route) => {
    const res = await route.fetch();
    const { open: _, ...rest } = (await res.json()) as { open?: unknown };
    await route.fulfill({ response: res, json: rest });
  });
  await go(page, LANGUAGES, file);
  const code = page.locator('[data-perf="line"] [data-text] > span');
  const gap = by(page, "gap").first();
  await expect(gap).toHaveText(/unchanged lines$/);
  await expect(code).toHaveCount(0);
  // A gap is open, text is selected and a row is known: none of it goes as the colours come.
  await by(page, "gap").last().getByRole("button").click();
  const opened = page.locator(`[data-perf="hide"] + [data-perf="line"]`);
  await expect(opened).toHaveText(/\S/);
  const row = page.locator('[data-perf="line"][data-kind="added"]').first();
  await row.evaluate((e) => {
    (e as HTMLElement & { same?: boolean }).same = true;
    getSelection()!.selectAllChildren(e.querySelector("[data-text]")!);
  });
  const text = await row.locator("[data-text]").textContent();
  release();
  await expect(code.first()).toBeAttached();
  await expect(gap).toHaveText(/· report$/);
  expect(await row.evaluate((e) => (e as HTMLElement & { same?: boolean }).same)).toBe(true);
  expect(await row.locator("[data-text]").textContent()).toBe(text);
  await expect(opened.locator("[data-text] > span").first()).toBeAttached();
  await expect(by(page, "hide")).toHaveCount(1);
  expect(asked).toBe(2);
});
