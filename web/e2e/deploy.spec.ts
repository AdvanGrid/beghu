// A tab open across a deploy, in a real browser with its back-forward cache on, against the
// ./dev-ctl stack: `./dev-ctl deploy` builds the web app as a build of its own and restarts the
// server on it, as a production deploy stops one build and starts the next (docs/deploy.md). A
// tab still running the old build opens an issue on the new one, whether the old build's assets
// are still on the volume or pruned; and the full document load that takes waits while the tab
// holds unsaved text (spec #86). In the PR view, whose every pick, open and fold is an entry of the
// same page (only the search changes), the tab stays on the old build until it leaves the page;
// and a PR's claims, which the browser keeps with the old build's header, don't keep a tab on the
// new build loading at every navigation.
//
// Each deploy restarts the stack's server, which every other spec's tabs talk to: the `deploy`
// project runs after all the others, alone, and puts the server back on `dev` when it's done.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { bfcache } from "./bfcache";
import { APP, status } from "./stack";
import { test } from "./test";

test.use(bfcache);
// A deploy builds the web app (about 10 s the first time for each build id) and restarts the server.
test.setTimeout(180_000);

const run = promisify(execFile);
const ROOT = new URL("../..", import.meta.url).pathname;

/** `./dev-ctl deploy …`: once it returns, the server answers as that build. */
async function deploy(...args: string[]): Promise<void> {
  await run(`${ROOT}dev-ctl`, ["deploy", ...args], { env: { ...process.env, DEV_APP_PORT: new URL(APP).port }, timeout: 150_000 });
}

test.afterAll(async () => {
  await deploy("dev");
});

// Issue rows: the list shows PRs beside them (a PR row's icon carries data-pr-status), and
// this spec works on issues.
const rows = (page: Page) => page.locator('[data-perf="row"]:not(:has([data-pr-status]))');
const detail = (page: Page) => page.locator('[data-perf="detail"]');
const composer = (page: Page) => page.locator('[data-perf="composer"]');

/** The build the page's shell names. */
const build = (page: Page) => page.locator('meta[name="beghu-build"]').getAttribute("content");

async function signIn(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
  return page;
}

/** Marks the page's document: gone once it's loaded afresh. */
async function mark(page: Page): Promise<void> {
  await page.evaluate(() => ((window as unknown as { beghuTestOld: boolean }).beghuTestOld = true));
}
const marked = (page: Page) => page.evaluate(() => (window as unknown as { beghuTestOld?: boolean }).beghuTestOld === true);

/** Resolves once the page's stream has opened again: on the new build, after a deploy. */
function reconnected(page: Page): Promise<unknown> {
  return page.waitForResponse((r) => new URL(r.url()).pathname === "/api/stream" && r.status() === 200, { timeout: 150_000 });
}

/**
 * A tab on build A (the app as the server serves it, at the server's URL), then a deploy of B
 * (`prune`: with A's assets gone from the volume). Returns the old tab, its stream back up.
 */
async function oldTab(context: BrowserContext, prune: boolean): Promise<Page> {
  await deploy("A");
  const page = await signIn(context);
  await page.goto(`${status().urls.server}/issues`);
  await expect(rows(page).first()).toBeVisible();
  expect(await build(page)).toBe("A");
  await mark(page);
  const back = reconnected(page);
  await deploy("B", ...(prune ? ["--prune"] : []));
  await back;
  return page;
}

/** In the old tab, opens the second row's issue: it lands on build B. */
async function opensOnTheNewBuild(page: Page): Promise<void> {
  const row = rows(page).nth(1);
  const id = await row.getAttribute("data-id");
  const path = new URL((await row.getAttribute("href"))!, page.url()).pathname;
  await row.click();
  await expect(detail(page)).toHaveAttribute("data-id", id!);
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  // Loaded afresh, as the new build.
  expect(await marked(page)).toBe(false);
  expect(await build(page)).toBe("B");
}

test("a tab on the old build opens an issue after a deploy, the old build's assets kept", async ({ context }) => {
  const page = await oldTab(context, false);
  await opensOnTheNewBuild(page);
});

test("a tab on the old build opens an issue after a deploy, the old build's assets pruned", async ({ context }) => {
  const page = await oldTab(context, true);
  // Hovering a row preloads the panel's code, which is gone: that fails without a word.
  const panel = page.waitForResponse((r) => /\/assets\/IssuePanel-[\w-]+\.js$/.test(new URL(r.url()).pathname));
  await rows(page).nth(1).hover();
  expect((await panel).status()).toBe(404);
  expect(await marked(page)).toBe(true);
  await opensOnTheNewBuild(page);
});

test("after a deploy, navigating loads the new build only once no comment draft is left", async ({ context }) => {
  // Vite's tab, on build dev: the deploy names another build.
  await deploy("dev");
  const page = await signIn(context);
  const first = rows(page).first();
  const firstId = await first.getAttribute("data-id");
  await first.click();
  const box = composer(page).locator("textarea");
  await box.fill("not sent yet");
  await mark(page);
  const back = reconnected(page);
  await deploy("B");
  await back;

  // With the draft, the navigation stays in the page.
  const second = rows(page).nth(1);
  const secondId = await second.getAttribute("data-id");
  await second.click();
  await expect(detail(page)).toHaveAttribute("data-id", secondId!);
  expect(await marked(page)).toBe(true);

  // Back to the draft, then without it: the next navigation loads the document.
  await first.click();
  await expect(detail(page)).toHaveAttribute("data-id", firstId!);
  expect(await marked(page)).toBe(true);
  await expect(box).toHaveValue("not sent yet");
  await box.fill("");
  await second.click();
  await expect(detail(page)).toHaveAttribute("data-id", secondId!);
  await expect.poll(() => marked(page)).toBe(false);
});

test("after a deploy, typing in the filter box changes the list in place; the next navigation loads the new build", async ({ context }) => {
  await deploy("dev");
  const page = await signIn(context);
  await expect(rows(page).first()).toBeVisible();
  await mark(page);
  const back = reconnected(page);
  await deploy("B");
  await back;

  // Enter applies the query as a new history entry: a push, but with the focus in the box, so
  // no reload.
  const box = page.getByRole("combobox", { name: "Filter issues" });
  await box.click();
  await box.press("End");
  await box.pressSequentially(" is:closed");
  await box.press("Enter");
  await expect(page).toHaveURL(/closed/);
  await expect(rows(page).first()).toBeVisible();
  expect(await marked(page)).toBe(true);
  await expect(box).toBeFocused();
  // Each finished token changes the URL in place as it's typed: no reload either.
  const before = page.url();
  await box.pressSequentially(" sort:comments ");
  await expect(page).not.toHaveURL(before);
  expect(await marked(page)).toBe(true);
  await expect(box).toBeFocused();

  // Opening an issue (a new history entry, the focus on its row) loads the document.
  const row = rows(page).first();
  const id = await row.getAttribute("data-id");
  await row.click();
  await expect(detail(page)).toHaveAttribute("data-id", id!);
  await expect.poll(() => marked(page)).toBe(false);
  await expect(page).toHaveURL(/closed/);
});

test("after a deploy, the PR view's picks, opens and Back stay in the page; leaving it loads the new build", async ({ context }) => {
  await deploy("A");
  const page = await signIn(context);
  // tomsj's analysis of AdvanGrid/beghu#191, which ./dev-ctl start uploads, served without its
  // purposes so the canvas starts with the system's top parts (layout A, as canvas.spec.ts does).
  await page.route("**/api/AdvanGrid/beghu/pulls/191/analysis", async (route) => {
    const res = await route.fetch();
    const g = (await res.json()) as { analysis: Record<string, unknown> };
    Object.assign(g.analysis, { purposes: [], conflicts: [], causes: [], unbacked: "Served without its purposes." });
    await route.fulfill({ response: res, json: g });
  });
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(`${status().urls.server}/AdvanGrid/beghu/pull/191/view?tab=canvas`);
  const viewport = page.locator('[data-perf="canvas-viewport"]');
  await expect(viewport).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  expect(await build(page)).toBe("A");
  await mark(page);
  const back = reconnected(page);
  await deploy("B");
  await back;

  // A click picks the block: a new entry of the same page, no load.
  const server = page.locator('[data-perf="block"][data-id="crates-server"]:not([hidden] *)');
  await server.click();
  await expect.poll(() => new URL(page.url()).searchParams.get("sel")).toBe("part:crates-server");
  expect(await marked(page)).toBe(true);
  // A double-click opens it, its pick and open one entry, still no load.
  await server.dblclick();
  const frame = page.locator('[data-perf="frame"][data-id="crates-server"]');
  await expect(frame).toBeVisible();
  // Back between the page's own entries: no load either.
  await page.goBack();
  await expect(frame).toHaveCount(0);
  expect(await marked(page)).toBe(true);
  expect(await build(page)).toBe("A");

  // Leaving the page (the view's ← to the PR) loads the document, as the new build.
  await page.locator('[data-perf="view-back"]').click();
  await expect(page).toHaveURL(/\/AdvanGrid\/beghu\/pull\/191$/);
  await expect.poll(() => marked(page)).toBe(false);
  expect(await build(page)).toBe("B");
});

test("after a deploy, a PR's claims kept in the HTTP cache from the old build don't make every navigation load again", async ({ context }) => {
  await deploy("A");
  const page = await signIn(context);
  // No request routing here: it would turn the HTTP cache off.
  const claims = () => page.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/claims"), { timeout: 60_000 });
  const first = claims();
  await page.goto(`${status().urls.server}/AdvanGrid/beghu/pull/191/view?tab=canvas`);
  // The claims are kept for a year (`immutable`), with the build that served them.
  expect((await first).headers()["x-beghu-build"]).toBe("A");
  await mark(page);
  const back = reconnected(page);
  await deploy("B");
  await back;

  // Leaving the view loads the new build.
  await page.locator('[data-perf="view-back"]').click();
  await expect(page).toHaveURL(/\/AdvanGrid\/beghu\/pull\/191$/);
  await expect.poll(() => marked(page)).toBe(false);
  expect(await build(page)).toBe("B");
  await mark(page);

  // Back into the view on B: its claims come from the cache, still naming A.
  const again = claims();
  await page.locator('[data-perf="open-pr-view"]').click();
  await page.locator('[data-perf="tab-canvas"]').click();
  expect((await again).headers()["x-beghu-build"]).toBe("A");
  await expect(page.locator('[data-perf="view-panel"]')).toBeVisible();
  // The tab runs B, as beghu does: leaving the view again stays in the page.
  await page.locator('[data-perf="view-back"]').click();
  await expect(page).toHaveURL(/\/AdvanGrid\/beghu\/pull\/191$/);
  await expect(page.locator('[data-perf="analyse-main"]')).toBeVisible();
  expect(await marked(page)).toBe(true);
});
