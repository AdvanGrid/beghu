// Pages (#261): below 900 px, and on a phone on its side, an issue, a PR and the New issue form each
// cover the list; at 900 px and wider they sit beside it. What opens, what closes, what a swipe
// does to a PR's tabs, which keys and hints there are, and that a window crossing from one layout
// to the other loses nothing.
//
// The projects run it at a phone's size with touch, in Chromium and in WebKit (iOS Safari's
// engine); the tests that need a mouse and a keyboard say so. It writes nothing to the stack.
import { expect, type Locator, type Page } from "@playwright/test";
import { press, swipe } from "./swipe";
import { test } from "./test";

/** The state PRs (`./dev-ctl fake prs`): 332 files in 289 commits; and 7 files. */
const LARGE = "/AdvanGrid/beghu/pull/9101";
const TYPICAL = "/AdvanGrid/beghu/pull/9102";
/** A matrix of 30 checks, one failed. */
const THIRTY_JOBS = "/AdvanGrid/beghu/pull/9117";
/** A PR whose description has a line of code wider than a phone. */
const CODE = "/acme/infra/pull/28";
/** The PR with an analysis. */
const VIEW = "/AdvanGrid/beghu/pull/191/view";
/** The view on its canvas: a bare link opens Files. */
const CANVAS = `${VIEW}?tab=canvas`;

const by = (page: Page | Locator, perf: string) => page.locator(`[data-perf="${perf}"]`);
const detail = (page: Page) => by(page, "detail");
const issues = (page: Page) => page.locator('[data-perf="row"]:not(:has([data-pr-status]))');
const tab = (page: Page, t: string) => page.locator(`[data-perf="pull-tab"][data-tab="${t}"]`);
const chosen = (page: Page) => page.locator('[data-perf="pull-tab"][aria-selected="true"]');
const composer = (page: Page) => by(page, "composer").locator("textarea");
const scrollTop = (of: Locator) => of.evaluate((el) => el.scrollTop);
const size = (page: Page, width: number, height = 800) => page.setViewportSize({ width, height });
const entries = (page: Page) => page.evaluate(() => history.length);
/** The list's own scroller. */
const list = (page: Page) => by(page, "list-pane").getByRole("listbox");

/** A row opens where its title is: its number, a finger's width along, copies itself. */
const openRow = (row: Locator) => row.click({ position: { x: 80, y: 12 } });

async function openList(page: Page, q = "is:open"): Promise<void> {
  await page.goto(`/issues?q=${encodeURIComponent(q)}`);
  await expect(by(page, "row").nth(3)).toBeVisible();
}

async function openPr(page: Page, path: string, t = "brief"): Promise<void> {
  await page.goto(path);
  await expect(tab(page, "brief")).toBeVisible();
  if (t !== "brief") await tab(page, t).click();
  await showsTab(page, t);
}

/** The tab is chosen, it's all that's drawn, and it's still. */
async function showsTab(page: Page, t: string): Promise<void> {
  await expect(chosen(page)).toHaveAttribute("data-tab", t);
  await expect(page.getByRole("tabpanel")).toHaveAttribute("data-tab", t);
  await expect(by(page, "pull-beside")).toHaveCount(0);
  await expect.poll(async () => (await page.getByRole("tabpanel").boundingBox())!.x).toBe(0);
}

/** The bottom bar's height. */
const BAR = 25;

/**
 * `el` covers the window from its top to its foot, or to the bottom bar while that shows: with a
 * mouse, and otherwise as its status says something (after sync.spec.ts it does: "sync degraded").
 */
async function covers(page: Page, el: Locator, { mouse = false } = {}): Promise<void> {
  const { width, height } = page.viewportSize()!;
  await expect
    .poll(async () => {
      const bar = mouse || (await by(page, "status").textContent()) !== "" ? BAR : 0;
      const box = await el.boundingBox();
      return box && { ...box, foot: box.y + box.height + bar };
    })
    .toMatchObject({ x: 0, y: 0, width, foot: height });
}

/** What the page threw that nothing caught. */
let thrown: Error[];
/** WebKit says this of a fetch the page left behind by going elsewhere, whether or not it's caught. */
const LEFT_BEHIND = /due to access control checks\.$/;

test.beforeEach(async ({ page }) => {
  thrown = [];
  page.on("pageerror", (e) => LEFT_BEHIND.test(e.message) || thrown.push(e));
  await page.context().route("https://github.com/**", (route) => route.fulfill({ contentType: "text/html", body: "GitHub" }));
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
});

test.afterEach(() => expect(thrown).toEqual([]));

for (const width of [390, 884, 1000]) {
  for (const kind of ["issue", "PR"] as const) {
    test(`at ${width} px ${kind === "PR" ? "a PR" : "an issue"} opens from the list, reads, and closes to the list as it was`, async ({ page }) => {
      await size(page, width);
      await openList(page, kind === "PR" ? "is:open is:pr" : "is:open is:issue");
      await list(page).evaluate((el) => (el.scrollTop = 680));
      await expect.poll(() => scrollTop(list(page))).toBeGreaterThan(600);
      // The rows around the scrolled place are drawn: the one near the list's middle, by its id.
      const middle = () =>
        page.evaluate(() => {
          const box = document.querySelector('[data-perf="list-pane"] [role="listbox"]')!.getBoundingClientRect();
          return document.elementFromPoint(box.x + 80, box.y + 300)?.closest<HTMLElement>('[data-perf="row"]')?.dataset.id;
        });
      await expect.poll(middle).toBeTruthy();
      const id = await middle();
      const row = page.locator(`[data-perf="row"][data-id="${id}"]`);
      // Where it is on the screen, not how far the list is scrolled: an issue another spec closes
      // meanwhile takes its row out above, and the list keeps the rows in view where they are.
      const place = async () => (await row.boundingBox())?.y;
      const at = await place();
      const before = await entries(page);
      await openRow(row);
      await expect(detail(page)).toHaveAttribute("data-id", id!);
      const paged = width < 900;
      if (paged) {
        await covers(page, by(page, "page"));
        await expect(by(page, "page-title")).toHaveText(new RegExp(`#\\d+ ${(await by(page, "title").innerText()).slice(0, 12).replace(/\W/g, ".")}`));
        // The list is out of reach under it.
        await expect(by(page, "list-pane")).toHaveAttribute("inert", "");
      } else {
        await expect(by(page, "page-bar")).toHaveCount(0);
        await expect(by(page, "divider")).toBeVisible();
      }
      // It reads: down, and back up.
      if (kind === "issue") {
        await detail(page).evaluate((el) => (el.scrollTop = 200));
        await expect.poll(() => scrollTop(detail(page))).toBe(200);
      }
      await (paged ? by(page, "page-back") : page.getByRole("link", { name: /^Close the/ })).click();
      await expect(page).toHaveURL(/\/issues\?/);
      await expect(detail(page)).toHaveCount(0);
      await expect(by(page, "list-pane")).not.toHaveAttribute("inert", "");
      expect(await place()).toBe(at);
      // A page closes back to the entry it was opened from, so another Back leaves the list.
      if (paged) {
        await expect(page.locator(`[data-perf="row"][data-id="${id}"]`)).toBeFocused();
        expect(await entries(page)).toBe(before + 1);
        await page.goForward();
        await expect(detail(page)).toHaveAttribute("data-id", id!);
        // The phone's Back does the same.
        await page.goBack();
        await expect(detail(page)).toHaveCount(0);
        expect(await place()).toBe(at);
      }
    });
  }
}

test("a page opened by its own URL closes to the list too", async ({ page }) => {
  await openPr(page, TYPICAL);
  await by(page, "page-back").click();
  await expect(page).toHaveURL(/\/issues$/);
  await expect(by(page, "row").first()).toBeVisible();
});

test("a page whose code doesn't load still has its way back", async ({ page }) => {
  await openList(page);
  await page.route("**/IssuePanel*", (route) => route.abort());
  await openRow(issues(page).first());
  // The URL reloads once, then the failure shows.
  await expect(page.getByRole("alert").filter({ hasText: "Couldn't load this issue" })).toBeVisible({ timeout: 20_000 });
  await by(page, "page-back").click();
  await expect(by(page, "row").first()).toBeVisible();
});

test("a touch screen of 932 × 430 gets pages", async ({ page }) => {
  await size(page, 932, 430);
  await openPr(page, TYPICAL);
  await covers(page, by(page, "page"));
  await page.goto(CANVAS);
  await expect(by(page, "phone")).toBeVisible({ timeout: 30_000 });
  // Turned upright, it's the same page.
  await size(page, 430, 932);
  await expect(by(page, "phone")).toBeVisible();
});

test("the bottom bar shows on a page only while it says something, over nothing of the page", async ({ page }) => {
  // A healthy account's stream, whatever the other specs did to this one's sync.
  const quiet = `event: reset\ndata: {"build":"dev"}\n\nevent: status\ndata: {"import":null,"sync":null}\n\n`;
  await page.route("**/api/stream*", (route) => route.fulfill({ contentType: "text/event-stream", body: quiet }));
  await openPr(page, TYPICAL);
  await expect(by(page, "status")).toHaveText("");
  await expect(by(page, "status")).toBeHidden();
  await covers(page, by(page, "page"));
  // A stream that's down for 3 s says so.
  await page.unroute("**/api/stream*");
  await page.route("**/api/stream*", (route) => route.abort());
  await expect(by(page, "status")).toHaveText(/reconnecting/, { timeout: 20_000 });
  await expect(by(page, "status")).toBeInViewport({ ratio: 1 });
  await covers(page, by(page, "page"));
});

test("the app's other panels are pages too, from edge to edge", async ({ page }) => {
  for (const [path, perf] of [["/repos", "repo-picker"], ["/prefs", "prefs"], ["/cli/login", "cli-login"], ["/new", "create"]] as const) {
    await page.goto(path);
    await expect(by(page, perf).getByRole("heading").first()).toBeVisible();
    await covers(page, by(page, "page"));
    // No line down its side, as there is beside the list.
    expect(await by(page, perf).evaluate((el) => el.clientWidth), path).toBe(page.viewportSize()!.width);
  }
});

test.describe("a PR's tabs", () => {
  test("are a strip that sticks to the page's top, with no key caps, and the description is cut at 4 lines", async ({ page }) => {
    // Read by its number, then by its id.
    await page.route(/\/api\/(at\/AdvanGrid\/beghu\/9102|issues\/\d+)(\?|$)/, async (route) => {
      const res = await route.fetch();
      const d = await res.json();
      d.body = Array.from({ length: 12 }, (_, i) => ["p", 0, `Paragraph ${i + 1}.`]);
      await route.fulfill({ response: res, json: d });
    });
    await openPr(page, TYPICAL);
    await expect(by(page, "pull-tabs").locator("kbd").first()).toBeHidden();
    // Four lines of it: the fifth is cut off.
    const box = by(page, "description");
    await expect(box).toHaveAttribute("data-cut", "true");
    const from = (await box.getByText("Paragraph 1.").boundingBox())!;
    const all = (await by(page, "whole-description").boundingBox())!;
    const line = await box.getByText("Paragraph 1.").evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect((all.y - from.y) / line).toBeGreaterThan(3.5);
    expect((all.y - from.y) / line).toBeLessThan(5.5);
    await by(page, "whole-description").click();
    await expect(page.getByText("Paragraph 12.")).toBeVisible();
    await detail(page).evaluate((el) => (el.scrollTop = 400));
    const bar = (await by(page, "page-bar").boundingBox())!;
    await expect.poll(async () => (await by(page, "pull-tabs").boundingBox())!.y).toBe(bar.y + bar.height);
    // Another tab from there starts under the strip, however short it is.
    await tab(page, "checks").click();
    await showsTab(page, "checks");
    expect((await by(page, "pull-tabs").boundingBox())!.y).toBe(bar.y + bar.height);
    await expect(by(page, "checks-head")).toBeInViewport({ ratio: 1 });
  });

  test("fit the window, however wide a line of code or a count is", async ({ page }) => {
    for (const path of [LARGE, CODE]) {
      await openPr(page, path);
      for (const t of ["brief", "files", "checks", "commits", "discussion"]) {
        await tab(page, t).click();
        await showsTab(page, t);
        if (t === "files") await expect(by(page, "folder").first()).toBeVisible();
        expect(await detail(page).evaluate((el) => el.scrollWidth - el.clientWidth), `${path}, ${t}`).toBe(0);
      }
    }
  });

  test("the checks take a thumb: each a row 44 px tall, its failures beside a commit, and no run count there", async ({ page }) => {
    await openPr(page, THIRTY_JOBS);
    await expect(by(page, "checks-head")).toContainText("30 checks");
    await expect(by(page, "last-commit").first().locator('[data-perf="commit-checks"]')).toContainText("1 failed");
    await expect(by(page, "last-commit").first().getByText("30/30 run")).toBeHidden();
    await tab(page, "checks").click();
    const row = by(page, "check-list").getByRole("link").first();
    await expect(row).toContainText("Matrix / test (17)");
    expect((await row.boundingBox())!.height).toBe(44);
    expect(await detail(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });

  test("a swipe past a third of the width opens the next, which follows the finger beside it; the last gives a little", async ({ page }) => {
    await openPr(page, TYPICAL);
    const finger = await press(page, { x: 330, y: 500 });
    await finger.move({ x: 230, y: 506 });
    const beside = by(page, "pull-beside");
    await expect(beside).toHaveAttribute("data-tab", "files");
    // It makes nothing to scroll to sideways.
    expect(await detail(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    // Edge to edge with it, as far as the finger went once it was sideways.
    const [here, there] = [(await page.getByRole("tabpanel").boundingBox())!, (await beside.boundingBox())!];
    expect(here.x).toBeLessThan(-70);
    expect(here.x).toBeGreaterThanOrEqual(-100);
    expect(there.x - here.x).toBeCloseTo(390, 0);
    expect(there.y).toBeCloseTo(here.y, 0);
    await expect(chosen(page)).toHaveAttribute("data-tab", "brief");
    await finger.move({ x: 150, y: 506 });
    finger.rest(400);
    await finger.lift();
    await showsTab(page, "files");
    await expect(by(page, "folder").first()).toBeVisible();
    // Back the other way.
    await swipe(page, { x: 60, y: 500 }, { x: 260, y: 500 }, { rest: 400 });
    await showsTab(page, "brief");
    // Nothing is before the first.
    const held = await press(page, { x: 60, y: 500 });
    await held.move({ x: 260, y: 500 });
    await expect(beside).toHaveCount(0);
    const gave = (await page.getByRole("tabpanel").boundingBox())!.x;
    expect(gave).toBeGreaterThan(10);
    expect(gave).toBeLessThan(80);
    await held.lift();
    await showsTab(page, "brief");
  });

  test("a swipe from a tab that has the focus takes the focus along, as a key does", async ({ page }) => {
    await openPr(page, TYPICAL);
    await tab(page, "brief").focus();
    await swipe(page, { x: 330, y: 500 }, { x: 100, y: 500 }, { rest: 400 });
    await showsTab(page, "files");
    await expect(tab(page, "files")).toBeFocused();
    await page.keyboard.press("3");
    await showsTab(page, "checks");
    await expect(tab(page, "checks")).toBeFocused();
    // From there, the arrows go on.
    await page.keyboard.press("ArrowRight");
    await expect(tab(page, "commits")).toBeFocused();
  });

  test("a window that gets wide in the middle of a swipe shows the tab in the panel, where it was", async ({ page }) => {
    await openPr(page, TYPICAL);
    const finger = await press(page, { x: 330, y: 500 });
    await finger.move({ x: 200, y: 500 });
    await expect(by(page, "pull-beside")).toHaveCount(1);
    await size(page, 1000, 844);
    await expect(by(page, "divider")).toBeVisible();
    const still = async () => {
      await expect(by(page, "pull-beside")).toHaveCount(0);
      await expect.poll(async () => (await page.getByRole("tabpanel").boundingBox())!.x).toBe((await detail(page).boundingBox())!.x);
    };
    await still();
    await expect(chosen(page)).toHaveAttribute("data-tab", "brief");
    await finger.lift();
    await size(page, 390, 844);
    await showsTab(page, "brief");
    // The next swipe is as any.
    await swipe(page, { x: 330, y: 500 }, { x: 100, y: 500 }, { rest: 400 });
    await showsTab(page, "files");
  });

  test("a swipe let go short comes back, and a flick as short switches", async ({ page }) => {
    await openPr(page, TYPICAL, "files");
    await swipe(page, { x: 300, y: 500 }, { x: 210, y: 500 }, { ms: 300, rest: 400 });
    await showsTab(page, "files");
    await swipe(page, { x: 300, y: 500 }, { x: 210, y: 500 }, { ms: 80 });
    await showsTab(page, "checks");
    // Past a third, but flicked back.
    const finger = await press(page, { x: 330, y: 500 });
    await finger.move({ x: 100, y: 500 }, 300);
    await finger.move({ x: 150, y: 500 }, 60);
    await finger.lift();
    await showsTab(page, "checks");
  });

  test("a swipe from what its tab had while it loaded ends as any, though that's gone by then", async ({ page }) => {
    let answer!: () => void;
    const held = new Promise<void>((done) => (answer = done));
    await page.route("**/pulls/9117/checks", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(THIRTY_JOBS);
    await expect(tab(page, "brief")).toBeVisible();
    await tab(page, "checks").click();
    await expect(by(page, "tab-loading")).toHaveCount(1);
    // The finger comes down in the empty tab, on what the list takes the place of.
    const at = (await by(page, "tab-loading").boundingBox())!;
    await by(page, "tab-loading").evaluate((el) => ((el as HTMLElement).style.height = "200px"));
    const finger = await press(page, { x: 330, y: at.y + 50 });
    answer();
    await expect(by(page, "check-list")).toBeVisible();
    await finger.move({ x: 100, y: at.y + 50 });
    await expect(by(page, "pull-beside")).toHaveAttribute("data-tab", "commits");
    finger.rest(400);
    await finger.lift();
    await showsTab(page, "commits");
  });

  test("a swipe keeps each tab's place once the title has scrolled away", async ({ page }) => {
    await openPr(page, LARGE, "commits");
    await expect(by(page, "commit").first()).toBeVisible();
    await detail(page).evaluate((el) => (el.scrollTop = 3000));
    await expect(by(page, "commit").first()).not.toBeInViewport();
    await swipe(page, { x: 60, y: 400 }, { x: 260, y: 400 }, { rest: 400 });
    await showsTab(page, "checks");
    await expect(by(page, "checks-head")).toBeInViewport({ ratio: 1 });
    const finger = await press(page, { x: 330, y: 400 });
    await finger.move({ x: 100, y: 400 });
    // It's drawn where it was left, before it's opened.
    const row = by(page, "pull-beside").locator('[data-perf="commit"]').nth(20);
    await expect(row).toBeVisible();
    const seen = { at: (await row.boundingBox())!.y, which: await row.getAttribute("href") };
    await finger.lift();
    await showsTab(page, "commits");
    expect(await scrollTop(detail(page))).toBe(3000);
    expect((await page.locator(`[href="${seen.which}"]`).boundingBox())!.y).toBeCloseTo(seen.at, 0);
  });

  test("a swipe that starts in a code block, or on the strip, is theirs", async ({ page }) => {
    await openPr(page, CODE, "discussion");
    const code = page.getByRole("tabpanel").locator("pre").first();
    await code.scrollIntoViewIfNeeded();
    const box = (await code.boundingBox())!;
    expect(await code.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(20);
    const y = box.y + box.height / 2;
    const finger = await press(page, { x: box.x + 60, y });
    await finger.move({ x: box.x + 300, y });
    await expect(by(page, "pull-beside")).toHaveCount(0);
    expect((await page.getByRole("tabpanel").boundingBox())!.x).toBe(0);
    await finger.lift();
    // Nor is it the browser's Back, with the code at its start.
    await expect(page).toHaveURL(new RegExp(CODE));
    await showsTab(page, "discussion");
    // Beside it, it's the tabs'.
    await by(page, "comment-total").scrollIntoViewIfNeeded();
    const head = (await by(page, "comment-total").boundingBox())!;
    await swipe(page, { x: 60, y: head.y + 5 }, { x: 260, y: head.y + 5 }, { rest: 400 });
    await showsTab(page, "commits");
    // The strip, where its names don't all fit.
    await size(page, 320, 664);
    const strip = (await by(page, "pull-tabs").boundingBox())!;
    await swipe(page, { x: 60, y: strip.y + 20 }, { x: 260, y: strip.y + 20 }, { rest: 400 });
    await showsTab(page, "commits");
  });

  test("a drag that starts down the page scrolls it, however it wanders", async ({ page, browserName }) => {
    // The browser's own scroll: DevTools' touches make one, WebKit has none to send.
    test.skip(browserName === "webkit", "only Chromium's test touches scroll");
    await openPr(page, LARGE, "files");
    await expect(by(page, "folder").nth(8)).toBeVisible();
    const finger = await press(page, { x: 200, y: 560 });
    await finger.move({ x: 206, y: 440 });
    await finger.move({ x: 60, y: 380 });
    await expect(by(page, "pull-beside")).toHaveCount(0);
    await finger.lift();
    await showsTab(page, "files");
    expect(await scrollTop(detail(page))).toBeGreaterThan(100);
  });
});

test("the New issue form is a page, and closing it keeps what's typed", async ({ page }) => {
  await openList(page);
  await page.getByRole("link", { name: "New issue" }).click();
  await covers(page, by(page, "page"));
  await expect(by(page, "page-title")).toHaveText("New issue");
  const title = by(page, "create").getByRole("textbox").first();
  await title.fill("Half a title");
  await by(page, "page-back").click();
  await expect(by(page, "create")).toHaveCount(0);
  await expect(by(page, "row").first()).toBeVisible();
  await page.getByRole("link", { name: "New issue" }).click();
  await expect(title).toHaveValue("Half a title");
  // Escape leaves the field, then the form.
  await title.focus();
  await page.keyboard.press("Escape");
  await expect(title).not.toBeFocused();
  await expect(by(page, "create")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(by(page, "create")).toHaveCount(0);
  await expect(page).toHaveURL(/\/issues\?/);
});

test("without a mouse there's no hint line, on the list or on a page", async ({ page }) => {
  await openList(page);
  // The bar's code has loaded: the hints are there, and hidden.
  await expect(by(page, "hints")).toBeAttached();
  await expect(by(page, "hints")).toBeHidden();
  await openPr(page, TYPICAL, "files");
  await expect(by(page, "hints")).toBeHidden();
  await expect(by(page, "all-folders").locator("kbd")).toBeHidden();
});

test.describe("with a mouse and a keyboard", () => {
  test.use({ isMobile: false, hasTouch: false, viewport: { width: 860, height: 800 } });

  test("j opens the page, j again the next in its place, and one Back returns to the list", async ({ page }) => {
    await openList(page, "is:open is:issue");
    const ids = await by(page, "row").evaluateAll((rows) => rows.slice(0, 3).map((r) => (r as HTMLElement).dataset.id!));
    const before = await entries(page);
    await page.keyboard.press("j");
    await expect(detail(page)).toHaveAttribute("data-id", ids[0]!);
    // The focus is the page's: its own keys work, and the arrows scroll it.
    await expect(detail(page)).toBeFocused();
    await page.keyboard.press("j");
    await expect(detail(page)).toHaveAttribute("data-id", ids[1]!);
    await page.keyboard.press("k");
    await expect(detail(page)).toHaveAttribute("data-id", ids[0]!);
    await page.keyboard.press("j");
    await expect(detail(page)).toHaveAttribute("data-id", ids[1]!);
    expect(await entries(page)).toBe(before + 1);
    await page.goBack();
    await expect(detail(page)).toHaveCount(0);
    await expect(page.locator(`[data-perf="row"][data-id="${ids[1]}"]`)).toBeFocused();
    // From there, the next.
    await page.keyboard.press("j");
    await expect(detail(page)).toHaveAttribute("data-id", ids[2]!);
    await page.keyboard.press("Escape");
    await expect(detail(page)).toHaveCount(0);
    expect(await entries(page)).toBe(before + 1);
  });

  test("j from an issue to a PR and back keeps the keys in the page", async ({ page }) => {
    await openList(page);
    const kinds = await by(page, "row").evaluateAll((rows) => rows.slice(0, 40).map((r) => ({ id: (r as HTMLElement).dataset.id!, pr: r.querySelector("[data-pr-status]") !== null })));
    const at = kinds.findIndex((k, i) => i > 0 && k.pr && !kinds[i - 1]!.pr);
    expect(at).toBeGreaterThan(0);
    await page.locator(`[data-perf="row"][data-id="${kinds[at - 1]!.id}"]`).click({ position: { x: 80, y: 12 } });
    await expect(composer(page)).toBeVisible();
    await page.keyboard.press("j");
    await expect(detail(page)).toHaveAttribute("data-id", kinds[at]!.id);
    await expect(detail(page)).toBeFocused();
    await page.keyboard.press("2");
    await expect(chosen(page)).toHaveAttribute("data-tab", "files");
    await page.keyboard.press("k");
    await expect(composer(page)).toBeVisible();
    // An issue's write keys work in its page, as in its panel.
    await page.keyboard.press("r");
    await expect(composer(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(detail(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(detail(page)).toHaveCount(0);
  });

  test("/ closes the page for the filter", async ({ page }) => {
    await openList(page);
    await page.keyboard.press("j");
    await expect(detail(page)).toBeFocused();
    await page.keyboard.press("/");
    await expect(detail(page)).toHaveCount(0);
    await expect(by(page, "filter")).toBeFocused();
  });

  test("the hint line and the key caps show, on pages too, and say what the PR view's keys do", async ({ page }) => {
    await openPr(page, TYPICAL, "files");
    await covers(page, by(page, "page"), { mouse: true });
    await expect(by(page, "hints")).toBeInViewport({ ratio: 1 });
    await expect(by(page, "all-folders").locator("kbd")).toBeVisible();
    await page.goto(CANVAS);
    await expect(by(page, "canvas-viewport")).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
    await expect(by(page, "app-header")).toBeHidden();
    await expect(by(page, "hints")).toBeInViewport({ ratio: 1 });
    await expect(by(page, "hints")).toContainText(/2 Map as blocks\s*3 Elements\s*4 Map as order of actions/);
    const pressed = (map: string) => expect(by(page, `phone-map-${map}`)).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("4");
    await pressed("order");
    await expect(page).toHaveURL(/tab=order/);
    await page.keyboard.press("2");
    await pressed("blocks");
    await by(page, "phone-tab-details").click();
    await expect(by(page, "phone-elements")).toHaveCount(0);
    await page.keyboard.press("3");
    await expect(by(page, "phone-elements")).toBeVisible();
    // From the canvas as well. Files has no page yet, so 1 does nothing.
    await by(page, "canvas-viewport").focus();
    await page.keyboard.press("1");
    await page.keyboard.press("4");
    await pressed("order");
  });

  test("a mouse's window of 932 × 430 keeps the panel beside the list", async ({ page }) => {
    await size(page, 932, 430);
    await page.goto(TYPICAL);
    await expect(by(page, "divider")).toBeVisible();
    await expect(by(page, "page-bar")).toHaveCount(0);
    await page.goto(CANVAS);
    await expect(by(page, "view-bar")).toBeVisible({ timeout: 30_000 });
  });

  test("a window dragged across 900 px and back redraws: a half-written comment, its caret, the place and the history stay", async ({ page }) => {
    await size(page, 1300);
    await openList(page, "is:open is:issue comments:>20");
    await openRow(by(page, "row").first());
    await expect(composer(page)).toBeVisible();
    await composer(page).fill("Half a comment, not ");
    await detail(page).evaluate((el) => (el.scrollTop = 900));
    // The paragraph at the top of the view, wherever the lines fall.
    await page.waitForTimeout(300);
    const top = async () => {
      const box = (await detail(page).boundingBox())!;
      return page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.textContent?.slice(0, 60), { x: box.x + 40, y: box.y + ((await by(page, "page-bar").count()) ? 4 : 38) });
    };
    const reading = await top();
    const [url, before] = [page.url(), await entries(page)];
    for (const width of [800, 390, 1300]) {
      await size(page, width);
      await expect(by(page, "page-bar")).toHaveCount(width < 900 ? 1 : 0);
      await expect(composer(page)).toHaveValue("Half a comment, not ");
      await expect(composer(page)).toBeFocused();
      await expect.poll(top).toBe(reading);
    }
    await page.keyboard.type("lost");
    await expect(composer(page)).toHaveValue("Half a comment, not lost");
    expect(page.url()).toBe(url);
    expect(await entries(page)).toBe(before);
    await composer(page).fill("");
  });

  test("a PR's open folders, chosen row and tab stay across 900 px", async ({ page }) => {
    await size(page, 1300);
    await page.goto(LARGE);
    await tab(page, "files").click();
    await by(page, "all-folders").click();
    await expect(by(page, "file").first()).toBeVisible();
    await page.keyboard.press("Shift+J");
    await page.keyboard.press("Shift+J");
    const row = by(page, "file-tree").locator('[aria-selected="true"]');
    const key = await row.getAttribute("data-row");
    const count = await by(page, "file-tree").getAttribute("data-rows");
    await size(page, 700);
    await expect(by(page, "page-bar")).toBeVisible();
    await expect(chosen(page)).toHaveAttribute("data-tab", "files");
    await expect(by(page, "file-tree")).toHaveAttribute("data-rows", count!);
    await expect(row).toHaveAttribute("data-row", key!);
  });
});
