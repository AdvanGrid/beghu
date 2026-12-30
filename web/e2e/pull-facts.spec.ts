// The line under a PR's branches (#259): "12 files +340 −58 · 5 commits", from what beghu reads of
// a PR ahead of time; what it says while GitHub hasn't answered, or fails; and what selects a PR.
//
// It pushes to PRs and makes their reads fail, which moves them in every tab's list, so it runs
// on its own after prs.spec.ts (playwright.config.ts). Nothing here depends on what a PR held
// before: a rerun without `./dev-ctl reset` starts from wherever the last one left it.
import { expect, test, type Page } from "@playwright/test";
import { status } from "./stack";

test.describe.configure({ mode: "serial" });

const REPO = "AdvanGrid/beghu";
/** The state PRs with 7 files, and with one commit (`./dev-ctl fake prs`). */
const TYPICAL = 9102;
const ONE_COMMIT = 9103;

/** A push reaches Fake GitHub's webhook a second later, and a loaded machine takes its time. */
const SHOWS = { timeout: 20_000 };

async function fake(path: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${status().urls.control}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok, await res.clone().text()).toBe(true);
  return res.json();
}

const push = (number: number, more: object = {}) => fake("/push", { repo: REPO, number, ...more });
const files = (repo: string, number: number) => `GET /repos/${repo}/pulls/${number}/files`;

type Facts = { files: number; additions: number; deletions: number; commits: number; updating?: true };

async function factsOf(page: Page, repo: string, number: number): Promise<Facts | null> {
  const res = await page.request.get(`/api/at/${repo}/${number}`);
  return ((await res.json()) as { pull: Facts | null }).pull;
}

/** The line, as the facts read. */
function line(f: Facts): string {
  const n = (x: number, one: string) => `${x.toLocaleString("en")} ${one}${x === 1 ? "" : "s"}`;
  return `${n(f.files, "file")} +${f.additions.toLocaleString("en")} −${f.deletions.toLocaleString("en")} · ${n(f.commits, "commit")}`;
}

const totals = (page: Page) => page.locator('[data-perf="pull-totals"]');
const waiting = (page: Page) => page.locator('[data-perf="pull-waiting"]');
const row = (page: Page) => page.locator('[data-perf="pull-facts"]');

async function signIn(page: Page): Promise<void> {
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
}

/** Opens the PR, once what's read of it is up to date. */
async function open(page: Page, number: number): Promise<Facts> {
  await page.goto(`/${REPO}/pull/${number}`);
  await expect(totals(page)).toBeVisible(SHOWS);
  await expect(waiting(page)).toHaveText("", SHOWS);
  return (await factsOf(page, REPO, number))!;
}

/** The PRs the page tells beghu it selected, as `owner/repo#n`. */
function selections(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => {
    const m = /^\/api\/([^/]+\/[^/]+)\/pulls\/(\d+)\/select$/.exec(new URL(r.url()).pathname);
    if (m && r.method() === "POST") seen.push(`${m[1]}#${m[2]}`);
  });
  return seen;
}

test.afterEach(async () => {
  await fetch(`${status().urls.control}/faults`, { method: "DELETE" });
});

test("a PR says what it changes, and a push changes the line without a reload", async ({ page }) => {
  await signIn(page);
  const before = await open(page, TYPICAL);
  await expect(totals(page)).toHaveText(line(before));
  const height = (await row(page).boundingBox())!.height;

  await push(TYPICAL, { changes: [{ path: "docs/pushed.md", text: `${crypto.randomUUID()}\nanother\n` }] });
  await expect(totals(page)).toHaveText(new RegExp(`· ${before.commits + 1} commits$`), SHOWS);
  const after = (await factsOf(page, REPO, TYPICAL))!;
  await expect(totals(page)).toHaveText(line(after));
  await expect(waiting(page)).toHaveText("");
  expect((await row(page).boundingBox())!.height).toBe(height);
});

test("one commit is a commit", async ({ page }) => {
  await signIn(page);
  await push(ONE_COMMIT, { force: true });
  await page.goto(`/${REPO}/pull/${ONE_COMMIT}`);
  await expect(totals(page)).toHaveText(/ · 1 commit$/, SHOWS);
});

test("while a push is read the line is what was there before it, and says how GitHub is failing", async ({ page }) => {
  await signIn(page);
  const before = await open(page, TYPICAL);
  await fake("/faults/fail", { endpoint: files(REPO, TYPICAL), status: 502, count: 2 });
  await push(TYPICAL);
  await expect(waiting(page)).toHaveText(/^GitHub is slow to answer, retrying \([23] of 5\)$/, SHOWS);
  await expect(totals(page)).toHaveText(line(before));
  await expect(totals(page)).toHaveText(new RegExp(`· ${before.commits + 1} commits$`), SHOWS);
  await expect(waiting(page)).toHaveText("");

  // A slow answer, with nothing failing: only that it's on its way.
  await fake("/faults/latency", { endpoint: files(REPO, TYPICAL), ms: 3000, count: 1 });
  await push(TYPICAL);
  await expect(waiting(page)).toHaveText("Updating from GitHub…", SHOWS);
  await expect(waiting(page)).toHaveText("", SHOWS);
});

test("a wait GitHub asked for counts down", async ({ page }) => {
  await signIn(page);
  await open(page, TYPICAL);
  await fake("/faults/fail", { endpoint: files(REPO, TYPICAL), status: 403, limit: "secondary", retry_after: 12 });
  await push(TYPICAL);
  await expect(waiting(page)).toHaveText(/^GitHub asked beghu to slow down, retrying in 1[012] s$/, SHOWS);
  await expect(waiting(page)).toHaveText("GitHub asked beghu to slow down, retrying in 5 s", SHOWS);
  await expect(waiting(page)).toHaveText("", SHOWS);
});

/** Closed PRs of acme/web that beghu has read nothing of: a closed PR isn't read until someone looks. */
async function unread(page: Page, n: number): Promise<number[]> {
  const res = await page.request.get(`/api/issues?q=${encodeURIComponent("is:pr is:closed repo:acme/web")}`);
  const out: number[] = [];
  for (const r of ((await res.json()) as { rows: { number: number }[] }).rows) {
    if (out.length < n && (await factsOf(page, "acme/web", r.number)) === null) out.push(r.number);
  }
  expect(out, "closed PRs nobody selected in the last day").toHaveLength(n);
  return out;
}

test("a wait before the first attempt is one GitHub asked for, however short", async ({ page }) => {
  await signIn(page);
  const [one, other] = await unread(page, 2);
  const to = (number: number) =>
    page.evaluate((href) => {
      const a = document.createElement("a");
      a.href = href;
      document.body.append(a);
      a.click();
      a.remove();
    }, `/acme/web/pull/${number}`);
  // GitHub tells beghu to slow down over one PR, and another's read then waits before it has asked
  // for anything: for less than the 8 s of beghu's own longest wait.
  await fake("/faults/fail", { endpoint: `GET /repos/acme/web/pulls/${one}`, status: 403, limit: "secondary", retry_after: 14 });
  await to(one!);
  await expect(waiting(page)).toHaveText(/^GitHub asked beghu to slow down, retrying in [4-7] s$/, SHOWS);
  await to(other!);
  await expect(page).toHaveURL(new RegExp(`/pull/${other}$`));
  await expect(waiting(page)).toHaveText(/^GitHub asked beghu to slow down, retrying/);
  await expect(totals(page)).toBeVisible(SHOWS);
});

test("a PR nothing is read of yet says it's being read, and offers Retry once beghu gave up", async ({ page }) => {
  await signIn(page);
  const [number] = await unread(page, 1);
  // Its first request takes longer than the page's own loading.
  await fake("/faults/latency", { endpoint: `GET /repos/acme/web/pulls/${number}`, ms: 8000, count: 1 });
  await fake("/faults/fail", { endpoint: `GET /repos/acme/web/pulls/${number}/commits`, status: 500, count: 5 });
  await page.goto(`/acme/web/pull/${number}`);
  await expect(waiting(page)).toHaveText("Reading from GitHub…");
  await expect(page.locator('[data-perf="detail"]')).toBeVisible();
  await expect(waiting(page)).toHaveText("GitHub is slow to answer, retrying (2 of 5)", SHOWS);
  // 1, 2, 4 and 8 s.
  await expect(waiting(page)).toHaveText("Couldn't read it from GitHub", { timeout: 40_000 });
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(totals(page)).toHaveText(/^[\d,]+ files? \+[\d,]+ −[\d,]+ · [\d,]+ commits?$/, SHOWS);
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
});

test("a click selects a PR at once, a rested pointer or key once, and passing by not at all", async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  await page.goto(`/issues?q=${encodeURIComponent(`is:pr is:open repo:${REPO}`)}`);
  const rows = page.locator('[data-perf="row"]');
  await expect(rows.nth(3)).toBeVisible();
  const refs = await rows.evaluateAll((els) => els.map((el) => el.getAttribute("href")!.replace("/pull/", "#").replace(/^\//, "").replace(/\?.*/, "")));
  const seen = selections(page);

  // The pointer over the rows and off them within the rest: in one task, since a loaded machine
  // would leave a real one resting on each.
  await rows.evaluateAll((els) => {
    for (const el of [...els.slice(0, 4), document.body]) {
      el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    }
  });
  await page.waitForTimeout(300);
  expect(seen).toEqual([]);

  // The pointer rests, and the click that follows is the same selection.
  await rows.nth(0).hover();
  await expect.poll(() => seen).toEqual([refs[0]]);
  await rows.nth(0).click();
  await expect(row(page)).toBeVisible();
  await page.mouse.move(0, 0);
  expect(seen).toEqual([refs[0]]);

  // Keys passing over a PR select only the one they rest on; the neighbours they preload aren't
  // selected. The page's clock stands still meanwhile, a few ms let through at a time: on a loaded
  // machine a step takes longer than the rest does.
  seen.length = 0;
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 200));
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(async () => {
    await page.clock.runFor(2);
    expect(decodeURIComponent(new URL(page.url()).pathname).replace("/pull/", "#").slice(1)).toBe(refs[2]);
  }).toPass({ intervals: [50] });
  expect(seen).toEqual([]);
  await page.clock.runFor(160);
  await expect.poll(() => seen).toEqual([refs[2]]);
  await page.clock.runFor(500);
  expect(seen).toEqual([refs[2]]);
});
