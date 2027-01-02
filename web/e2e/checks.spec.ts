// A PR's checks (#265) in its panel: the Checks tab, the Brief's counts and bar and each commit's,
// while a run goes from queued to failed; the list walked with Checks open; the state PRs; the
// missing state; and both themes.
//
// It moves PRs' checks and takes Checks and Commit statuses from AdvanGrid's installation for a
// while, which every tab on its repos sees, so it runs on its own after pull-code.spec.ts
// (playwright.config.ts).
import { expect, type Page } from "@playwright/test";
import { control, devCtl } from "./stack";
import { test } from "./test";

test.describe.configure({ mode: "default" });

const REPO = "AdvanGrid/beghu";
/** The state PRs (`./dev-ctl fake prs`). */
const TYPICAL = 9102;
const CHECKS_RUNNING = 9113;
const REQUIRED_FAILING = 9114;
const OPTIONAL_FAILING = 9115;
const NO_CHECKS = 9116;
const THIRTY_JOBS = 9117;
const OTHER_CI = 9118;

const SHOWS = { timeout: 20_000 };
/** beghu asks GitHub again what the installation grants at most once a minute. */
const NOTICED = { timeout: 90_000 };

type Check = { name: string; workflow?: string; state: string; required?: boolean; url?: string };
type Checks = { head: string; read: boolean; missing?: unknown[]; checks: Check[]; commits: Record<string, { total: number; run: number; failed: number }> };

const by = (page: Page, perf: string) => page.locator(`[data-perf="${perf}"]`);
const check = (page: Page, name: string) => page.locator(`[data-perf="check"][data-name="${name}"]`);
const states = (page: Page) => by(page, "check").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.state));
const names = (page: Page) => by(page, "check").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.name));
const segments = (page: Page) => page.locator('[data-perf="checks-bar"] [data-state]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.state));
const checksOf = async (page: Page, number: number) => (await (await page.request.get(`/api/${REPO}/pulls/${number}/checks`)).json()) as Checks;
/** Has one check of the PR's head go to `state`, as its CI would. */
const move = (number: number, name: string, state: string, more: object = {}) => control("POST", "/checks/check", { repo: REPO, number, name, state, ...more });
/** What the page asks beghu for of any PR's checks or detail. */
function asks(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    const checks = /\/pulls\/(\d+)\/checks$/.exec(pathname);
    if (checks) seen.push(`checks ${checks[1]}`);
    else if (/^\/api\/(at\/[^/]+\/[^/]+|issues)\/\d+$/.test(pathname)) seen.push("detail");
  });
  return seen;
}

async function open(page: Page, number: number, tab?: string): Promise<void> {
  await page.goto(`/${REPO}/pull/${number}`);
  await expect(by(page, "pull-totals")).toBeVisible(SHOWS);
  await expect(by(page, "pull-waiting")).toHaveText("", SHOWS);
  if (tab) await page.keyboard.press(tab);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
});

test("a run goes from queued to failed in the Brief, in Checks and in Commits, with no reload, and its time counts up without a request", async ({ page }) => {
  // A PR of its own: a push's head has no checks until something runs.
  await open(page, TYPICAL);
  await control("POST", "/push", { repo: REPO, number: TYPICAL });
  await expect(by(page, "checks-none")).toHaveText("No checks ran on the newest commit", SHOWS);
  await expect(by(page, "last-commit").first()).toContainText("no checks", SHOWS);
  await page.evaluate(() => void ((window as unknown as { still: boolean }).still = true));

  await move(TYPICAL, "CI / server", "queued");
  await move(TYPICAL, "CI / web", "queued");
  await expect(by(page, "checks-head")).toContainText("2 checks", SHOWS);
  await expect(by(page, "checks-count")).toHaveText([/2 queued/], SHOWS);
  expect(await segments(page)).toEqual(["queued", "queued"]);
  await expect(by(page, "last-commit").first()).toContainText("0/2 run");

  await move(TYPICAL, "CI / web", "success");
  await expect(by(page, "checks-count")).toHaveText([/1 queued/, /1 passed/], SHOWS);
  expect(await segments(page)).toEqual(["queued", "passed"]);
  await expect(by(page, "last-commit").first()).toContainText("1/2 run");

  // Its tab, from the Brief's button.
  await by(page, "all-checks").click();
  await expect(by(page, "pull-panel")).toHaveAttribute("data-tab", "checks");
  await expect(check(page, "server")).toContainText("CI / server");
  await expect(check(page, "server")).toContainText("waiting for a runner");
  await move(TYPICAL, "CI / server", "in_progress");
  const ran = check(page, "server").locator('[data-perf="check-says"]');
  await expect(ran).toHaveText(/^\d+s so far$/, SHOWS);
  const seen = asks(page);
  const first = (await ran.textContent())!;
  await expect.poll(() => ran.textContent(), { intervals: [300] }).not.toBe(first);
  await expect.poll(async () => parseInt((await ran.textContent())!)).toBeGreaterThan(parseInt(first) + 2);
  expect(seen).toEqual([]);

  // Off the panel, so the list is put in order at once.
  await page.mouse.move(5, 5);
  await move(TYPICAL, "CI / server", "failure", { title: "2 tests failed" });
  await expect(check(page, "server")).toHaveAttribute("data-state", "failed", SHOWS);
  await expect(ran).toHaveText(/^\d+s · 2 tests failed$/);
  await expect(by(page, "checks-count")).toHaveText([/1 failed/, /1 passed/]);
  await expect.poll(() => states(page), SHOWS).toEqual(["failed", "passed"]);
  // While it ran, no detail was read for a tab that doesn't show it.
  expect(seen).not.toContain("detail");

  await page.keyboard.press("4");
  const newest = page.locator('[data-perf="commit-list"] [role="listitem"]').first();
  await expect(newest.locator('[data-perf="commit-checks"]')).toHaveText(/^1 failed\s*2\/2 run/, SHOWS);
  await page.keyboard.press("1");
  await expect(by(page, "checks-count")).toHaveText([/1 failed/, /1 passed/], SHOWS);
  await expect(by(page, "last-commit").first()).toContainText("1 failed");
  expect(await page.evaluate(() => (window as unknown as { still?: boolean }).still)).toBe(true);
});

test("the first check shows at once in the Brief with someone at it, and moves nothing", async ({ page }) => {
  await open(page, TYPICAL);
  await control("POST", "/push", { repo: REPO, number: TYPICAL });
  const none = by(page, "checks-none");
  await expect(none).toBeVisible(SHOWS);
  await expect(by(page, "last-commit").first()).toContainText("no checks", SHOWS);
  // At the panel, from here on.
  const box = (await by(page, "last-commit").first().boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  const below = (await none.boundingBox())!;
  await move(TYPICAL, "CI / server", "in_progress");
  for (const until = Date.now() + 20_000; !(await by(page, "checks-count").count()); await page.waitForTimeout(100)) {
    expect(Date.now()).toBeLessThan(until);
    // Never the sentence beside a commit that has a check.
    const says = await page.evaluate(() => [document.querySelector('[data-perf="checks-none"]') !== null, document.querySelector('[data-perf="last-commit"]')?.textContent ?? ""] as const);
    expect(says[0] && says[1].includes("0/1 run"), says.join()).toBe(false);
    await page.mouse.move(at.x, at.y + (Date.now() % 2));
  }
  await expect(by(page, "checks-head")).toContainText("1 check", SHOWS);
  expect((await by(page, "last-commit").first().boundingBox())!.y).toBe(box.y);
  expect((await page.locator('[data-perf="brief-checks"]').boundingBox())!.height).toBe(below.height);
  await move(TYPICAL, "CI / server", "success");
});

test("the tab tells beghu which PR it shows: as it opens and closes, goes to the background and has a new stream, and not for a hover", async ({ page }) => {
  await page.addInitScript(() => {
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        (window as unknown as { stream: EventSource }).stream = this;
      }
    };
  });
  const said: { tab: string; pull: number | null }[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname !== "/api/open") return;
    const { tab, pull } = r.postDataJSON() as { tab: string; pull: { number: number } | null };
    said.push({ tab, pull: pull?.number ?? null });
  });
  const pulls = () => said.map((x) => x.pull);
  await page.goto(`/issues?q=${encodeURIComponent(`is:pr is:open repo:${REPO}`)}`);
  const rows = by(page, "row");
  await expect(rows.nth(3)).toBeVisible(SHOWS);
  const selected = page.waitForRequest((r) => r.url().endsWith("/select"));
  await rows.nth(1).hover();
  await selected;
  expect(pulls()).toEqual([]);
  await rows.nth(2).click();
  await expect(by(page, "pull-tabs")).toBeVisible(SHOWS);
  const number = Number(/\/pull\/(\d+)/.exec(page.url())![1]);
  await expect.poll(pulls).toEqual([number]);
  // The stream drops, and the next has another name.
  await page.evaluate(() => (window as unknown as { stream: EventSource }).stream.dispatchEvent(new Event("error")));
  await expect.poll(pulls, SHOWS).toEqual([number, number]);
  expect(said[1]!.tab).not.toBe(said[0]!.tab);
  // In the background, and in front again.
  const inFront = (front: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, !front);
  await inFront(false);
  await expect.poll(pulls).toEqual([number, number, null]);
  await inFront(true);
  await expect.poll(pulls).toEqual([number, number, null, number]);
  await page.getByRole("link", { name: "Close the PR panel" }).click();
  await expect(by(page, "pull-tabs")).toHaveCount(0);
  await expect.poll(pulls).toEqual([number, number, null, number, null]);
});

test("a row stays where it is while someone is at the panel, whatever its check does", async ({ page }) => {
  await open(page, OPTIONAL_FAILING, "x");
  await expect(by(page, "check").first()).toBeVisible(SHOWS);
  const order = await names(page);
  const last = (await checksOf(page, OPTIONAL_FAILING)).checks.filter((c) => c.state === "passed").at(-1)!;
  const was = `${last.workflow} / ${last.name}`;
  // Keys count as being at the panel, for 5 s.
  const going = setInterval(() => void page.keyboard.press("Shift").catch(() => undefined), 1000);
  try {
    await page.mouse.move(1000, 400);
    await page.mouse.move(1000, 420);
    await move(OPTIONAL_FAILING, was, "failure");
    for (let i = 0; i < 4; i++) {
      await page.mouse.move(1000, 400 + i * 5);
      await page.waitForTimeout(400);
    }
    await page.mouse.move(1000, 440);
    await expect(check(page, last.name)).toHaveAttribute("data-state", "failed", SHOWS);
    expect(await names(page)).toEqual(order);
  } finally {
    clearInterval(going);
  }
  await page.mouse.move(5, 5);
  await expect.poll(() => names(page), SHOWS).not.toEqual(order);
  expect((await states(page)).filter((s) => s === "failed").length).toBe((await states(page)).lastIndexOf("failed") + 1);
  await move(OPTIONAL_FAILING, was, "success");
  await expect(check(page, last.name)).toHaveAttribute("data-state", "passed", SHOWS);
});

test("walking the list with Checks open shows each PR's own, in one request a PR", async ({ page }) => {
  await page.goto(`/issues?q=${encodeURIComponent(`is:pr is:open repo:${REPO}`)}`);
  await expect(by(page, "row").nth(5)).toBeVisible(SHOWS);
  await page.keyboard.press("j");
  await expect(by(page, "pull-tabs")).toBeVisible(SHOWS);
  await page.keyboard.press("x");
  const seen = asks(page);
  const shownNow = () => Number(/\/pull\/(\d+)/.exec(page.url())![1]);
  const walked: number[] = [];
  for (let i = 0; i < 4; i++) {
    const was = shownNow();
    await page.keyboard.press("j");
    await expect.poll(shownNow).not.toBe(was);
    const number = shownNow();
    walked.push(number);
    await expect(by(page, "pull-panel")).toHaveAttribute("data-tab", "checks");
    // The ones in view: a long list draws no more.
    const all = (await checksOf(page, number)).checks.map((c) => c.name);
    await expect.poll(async () => all.length === 0 || (await by(page, "check-list").getAttribute("data-rows")) === String(all.length), SHOWS).toBe(true);
    const shown = await names(page);
    expect(shown.length).toBeGreaterThanOrEqual(Math.min(all.length, 5));
    expect(shown).toEqual(all.slice(0, shown.length));
  }
  expect(new Set(walked).size).toBe(4);
  for (const n of walked) expect(seen.filter((s) => s === `checks ${n}`).length, `#${n}`).toBe(1);
});

for (const [number, what, counts] of [
  [CHECKS_RUNNING, "checks running", [/2 running/, /2 queued/, /3 passed/, /1 skipped/]],
  [REQUIRED_FAILING, "a required one failing", [/1 failed/, /6 passed/]],
  [NO_CHECKS, "none", []],
  [THIRTY_JOBS, "a matrix of thirty", [/1 failed/, /29 passed/]],
  [OTHER_CI, "other CI's", [/3 passed/]],
] as const) {
  test(`state PR #${number}, ${what}, as its checks have it`, async ({ page }) => {
    await open(page, number);
    const now = await checksOf(page, number);
    if (counts.length === 0) await expect(by(page, "checks-none")).toBeVisible();
    else {
      await expect(by(page, "checks-count")).toHaveText([...counts]);
      expect(await segments(page)).toEqual(now.checks.map((c) => c.state));
    }
    await page.keyboard.press("x");
    if (counts.length === 0) {
      await expect(by(page, "nothing")).toHaveText("No checks ran on the newest commit", SHOWS);
      await expect(page.getByRole("link", { name: "Checks on GitHub ↗" })).toHaveAttribute("href", `https://github.com/${REPO}/pull/${number}/checks`);
      return;
    }
    await expect(by(page, "check-list")).toHaveAttribute("data-rows", String(now.checks.length), SHOWS);
    // Each links to its own page, and says whether the PR needs it.
    for (const [i, c] of now.checks.slice(0, 8).entries()) {
      const row = page.locator('[data-perf="check-list"] [role="listitem"]').nth(i);
      await expect(row.locator('[data-perf="check"]')).toHaveAttribute("data-state", c.state);
      await expect(row).toContainText(c.workflow ? `${c.workflow} / ${c.name}` : c.name);
      if (c.url) await expect(row.locator("a")).toHaveAttribute("href", c.url);
      await expect(row.locator('[data-perf="check-required"]')).toHaveCount(c.required ? 1 : 0);
    }
  });
}

test("checks that don't load say so in the tab, and Retry reads them; ones that go stale stay", async ({ page }) => {
  await page.route(`**/api/${REPO}/pulls/*/checks`, (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  await open(page, REQUIRED_FAILING, "x");
  await expect(by(page, "tab-failed")).toContainText("Couldn't load the checks: beghu failed", SHOWS);
  await page.unroute(`**/api/${REPO}/pulls/*/checks`);
  await by(page, "tab-retry").click();
  await expect(check(page, "server")).toHaveAttribute("data-state", "failed", SHOWS);
  // The next read fails: what's there stays, and the tab says it's behind.
  await page.route(`**/api/${REPO}/pulls/*/checks`, (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  await move(REQUIRED_FAILING, "CI / lint", "failure");
  await expect(by(page, "checks-behind")).toBeVisible(SHOWS);
  await expect(check(page, "lint")).toHaveAttribute("data-state", "passed");
  await page.unroute(`**/api/${REPO}/pulls/*/checks`);
  await by(page, "checks-behind").getByRole("button", { name: "Retry" }).click();
  await expect(check(page, "lint")).toHaveAttribute("data-state", "failed", SHOWS);
  await expect(by(page, "checks-behind")).toHaveCount(0);
  await move(REQUIRED_FAILING, "CI / lint", "success");
  await expect(check(page, "lint")).toHaveAttribute("data-state", "passed", SHOWS);
});

test("without Checks and Commit statuses the tab and the Brief say so, with the way to GitHub, until they're approved", async ({ page }) => {
  test.slow();
  const permission = (what: "withhold" | "grant") => devCtl(["fake", "permission", "AdvanGrid", what, "checks", "statuses"]);
  try {
    permission("withhold");
    // It's read as the PR opens, and refused.
    await open(page, CHECKS_RUNNING);
    const missing = by(page, "checks-missing");
    await expect(missing).toContainText("beghu can't read this repo's checks yet. An owner of AdvanGrid approves it on GitHub ↗", NOTICED);
    const elsewhere = missing.getByRole("link", { name: "Checks on GitHub ↗" });
    await expect(elsewhere).toHaveAttribute("href", `https://github.com/${REPO}/pull/${CHECKS_RUNNING}/checks`);
    await expect(by(page, "last-commit").first()).toBeVisible();
    await page.keyboard.press("x");
    await expect(missing).toBeVisible(SHOWS);
    await expect(elsewhere).toBeVisible();
    await expect(by(page, "nothing")).toHaveCount(0);
  } finally {
    permission("grant");
  }
  await expect(by(page, "checks-missing")).toHaveCount(0, NOTICED);
  await expect(check(page, "server")).toHaveAttribute("data-state", "running", NOTICED);
});

type Rgb = [number, number, number];
/** WCAG's contrast of two colours. */
function contrast(a: Rgb, b: Rgb): number {
  const light = (c: Rgb) => {
    const [r, g, bl] = c.map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [most, least] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
  return (most + 0.05) / (least + 0.05);
}

test("both themes: what a check says reads on the page, and the bar's states show on it", async ({ page }) => {
  await open(page, REQUIRED_FAILING, "x");
  await expect(check(page, "server")).toBeVisible(SHOWS);
  const grounds: string[] = [];
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const drawn = await page.evaluate(() => {
      const of = (sel: string, what: "color" | "backgroundColor") => [...document.querySelectorAll(sel)].map((el) => getComputedStyle(el)[what]);
      return {
        ground: getComputedStyle(document.querySelector('[data-perf="pull-tabs"]')!).backgroundColor,
        text: [...of('[data-perf="check-says"]', "color"), ...of('[data-perf="check"] > span', "color"), ...of('[data-perf="checks-count"]', "color"), ...of('[data-perf="check-required"]', "color")],
        bar: of('[data-perf="checks-bar"] [data-state="failed"], [data-perf="checks-bar"] [data-state="passed"]', "backgroundColor"),
      };
    });
    const rgb = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number) as Rgb;
    grounds.push(drawn.ground);
    expect(drawn.text.length).toBeGreaterThan(10);
    for (const c of drawn.text) expect(contrast(rgb(c), rgb(drawn.ground)), `${scheme} ${c}`).toBeGreaterThanOrEqual(4.5);
    for (const c of drawn.bar) expect(contrast(rgb(c), rgb(drawn.ground)), `${scheme} bar ${c}`).toBeGreaterThanOrEqual(3);
  }
  expect(new Set(grounds).size).toBe(2);
});
