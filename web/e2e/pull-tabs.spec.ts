// A PR panel's five tabs (#260): Brief, Files, Checks, Commits and Discussion, each with its keys,
// from the list and from the panel; what each shows of a PR, how a push reaches it, and what the
// panel loads for it. An issue's panel has none of them.
//
// It pushes to the state PRs and edits one's description, so it runs on its own after
// pull-facts.spec.ts (playwright.config.ts). Nothing here depends on what a PR held before.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { status } from "./stack";
import { issueUrl, type Where } from "./urls";

// One after the other, and each on its own: one that fails skips none of the rest.
test.describe.configure({ mode: "default" });

const REPO = "AdvanGrid/beghu";
/** The state PRs (`./dev-ctl fake prs`): 332 files in 289 commits; 7 files; 6 files; 3,120 files. */
const LARGE = 9101;
const TYPICAL = 9102;
const SMALL = 9103;
const TOO_MANY = 9104;

/** A push reaches Fake GitHub's webhook a second later, and a loaded machine takes its time. */
const SHOWS = { timeout: 20_000 };

const TABS = ["brief", "files", "checks", "commits", "discussion"] as const;
type Tab = (typeof TABS)[number];

async function fake<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${status().urls.control}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok, await res.clone().text()).toBe(true);
  return (await res.json()) as T;
}

const push = (number: number, more: object = {}) => fake("/push", { repo: REPO, number, ...more });

type Detail = {
  id: number;
  comments: { comments: { id: number }[] };
  pull: {
    files: number;
    commits: number;
    digest: string;
    commits_digest: string;
    busiest: { path: string; files: number }[];
    last_commits: { sha: string; title: string }[];
  };
};
type Files = { folders: { path: string; files: { path: string }[] }[] };
type Commits = { commits: { sha: string; message: string }[] };

const get = async <T>(page: Page, path: string) => (await (await page.request.get(path)).json()) as T;
const detailOf = (page: Page, number: number) => get<Detail>(page, `/api/at/${REPO}/${number}`);
const filesOf = async (page: Page, number: number) => (await get<Files>(page, `/api/${REPO}/pulls/${number}/files/${(await detailOf(page, number)).pull.digest}`)).folders;
const commitsOf = async (page: Page, number: number) =>
  (await get<Commits>(page, `/api/${REPO}/pulls/${number}/commits/${(await detailOf(page, number)).pull.commits_digest}`)).commits;

const by = (page: Page, perf: string) => page.locator(`[data-perf="${perf}"]`);
const rows = (page: Page) => by(page, "row");
const hints = (page: Page) => by(page, "hints");
const chosen = (page: Page) => page.locator('[data-perf="pull-tab"][aria-selected="true"]');
const tab = (page: Page, t: Tab) => page.locator(`[data-perf="pull-tab"][data-tab="${t}"]`);
const folder = (page: Page, path: string) => page.locator(`[data-perf="folder"][data-path="${path}"]`);
const file = (page: Page, path: string) => page.locator(`[data-perf="file"][data-path="${path}"]`);
/** The tree's selected row. */
const selected = (page: Page) => by(page, "file-tree").locator('[aria-selected="true"]');

/** The tab is chosen, and what shows is its own. */
async function showsTab(page: Page, t: Tab): Promise<void> {
  await expect(chosen(page)).toHaveCount(1);
  await expect(chosen(page)).toHaveAttribute("data-tab", t);
  await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", `pull-tab-${t}`);
  const what = { brief: "description", files: "file-tree", checks: "checks-elsewhere", commits: "commit-list", discussion: "closes" }[t];
  await expect(by(page, what)).toBeVisible(SHOWS);
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
}

/** Opens the PR on its Brief, once what's read of it is up to date. */
async function open(page: Page, number: number): Promise<Detail> {
  await page.goto(`/${REPO}/pull/${number}`);
  await expect(by(page, "pull-totals")).toBeVisible(SHOWS);
  await expect(by(page, "pull-waiting")).toHaveText("", SHOWS);
  return detailOf(page, number);
}

/** The repo's open PRs in the list, none of them selected. */
async function openList(page: Page): Promise<void> {
  await page.goto(`/issues?q=${encodeURIComponent(`is:pr is:open repo:${REPO}`)}`);
  await expect(rows(page).nth(3)).toBeVisible();
}

/** Puts the focus in the panel, on the panel itself. */
const intoPanel = (page: Page) => by(page, "detail").focus();

/** Replaces a PR's description, until the result is called. */
async function describe(page: Page, number: number, body: string): Promise<() => Promise<void>> {
  const was = (await fake<{ issue: { body: string | null } }>("/edit", { repo: REPO, number })).issue.body;
  const put = (text: string) => fake("/edit", { repo: REPO, number, body: text });
  await put(body);
  await expect.poll(async () => JSON.stringify(await detailOf(page, number)), SHOWS).toContain(body.slice(0, 20));
  return async () => void (await put(was ?? ""));
}

/** What the page asks beghu for of any PR, as `files 9101`, `commits 9101`, `detail 9101`. */
function reads(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    const list = /\/pulls\/(\d+)\/(files|commits)\//.exec(pathname);
    const at = /^\/api\/at\/[^/]+\/[^/]+\/(\d+)$/.exec(pathname) ?? /^\/api\/issues\/(\d+)$/.exec(pathname);
    if (list) seen.push(`${list[2]} ${list[1]}`);
    else if (at) seen.push(`detail ${at[1]}`);
  });
  return seen;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  // What opens on GitHub opens nowhere.
  await page.context().route("https://github.com/**", (route) => route.fulfill({ contentType: "text/html", body: "GitHub" }));
  await signIn(page);
});

test("a PR opens on its Brief: its size, description, busiest folders and last commits, all from its detail", async ({ page }) => {
  const seen = reads(page);
  const d = await open(page, LARGE);
  await showsTab(page, "brief");
  await expect(by(page, "pull-tab")).toHaveText([/^Brief/, /^Files/, /^Checks/, /^Commits/, /^Discussion/]);
  await expect(by(page, "pull-totals")).toHaveText(new RegExp(`^${d.pull.files} files .* · ${d.pull.commits} commits$`));
  // The five folders with the most hand-written changes, as the server has them.
  expect(d.pull.busiest).toHaveLength(5);
  expect(await by(page, "busy-folder").evaluateAll((els) => els.map((el) => el.getAttribute("data-path")))).toEqual(d.pull.busiest.map((f) => f.path));
  await expect(by(page, "busy-folder").first()).toContainText(`${d.pull.busiest[0]!.files} files`);
  // The last three commits, the newest first: the end of what Commits lists.
  const commits = await commitsOf(page, LARGE);
  const last = commits.slice(-3).reverse();
  await expect(by(page, "last-commit")).toHaveCount(3);
  for (const [i, c] of last.entries()) {
    await expect(by(page, "last-commit").nth(i)).toHaveAttribute("data-sha", c.sha);
    await expect(by(page, "last-commit").nth(i)).toContainText(c.message.split("\n")[0]!);
    await expect(by(page, "last-commit").nth(i)).toHaveAttribute("href", `https://github.com/${REPO}/pull/${LARGE}/commits/${c.sha}`);
  }
  expect(seen.filter((r) => r.startsWith("commits"))).toEqual([]);
  await by(page, "all-commits").click();
  await showsTab(page, "commits");
});

test("beghu's PR 191 has all five tabs filled", async ({ page }) => {
  await open(page, 191);
  await expect(by(page, "busy-folder").first()).toBeVisible();
  await expect(by(page, "last-commit").first()).toBeVisible();
  for (const [i, t] of TABS.entries()) {
    await page.keyboard.press(String(i + 1));
    await showsTab(page, t);
  }
});

test("each tab has its digit and its letter, from the list and from the panel, and a click", async ({ page }) => {
  await openList(page);
  await page.keyboard.press("j");
  await expect(by(page, "pull-tabs")).toBeVisible(SHOWS);
  const keys: [string, Tab][] = [["2", "files"], ["3", "checks"], ["4", "commits"], ["5", "discussion"], ["1", "brief"], ["g", "files"], ["x", "checks"], ["h", "commits"], ["v", "brief"]]; // prettier-ignore
  for (const [where, area] of [
    ["the list", "list"],
    ["the panel", "panel"],
  ] as const) {
    await test.step(`from ${where}`, async () => {
      if (area === "list") await rows(page).first().focus();
      else await intoPanel(page);
      for (const [key, t] of keys) {
        await page.keyboard.press(key);
        await showsTab(page, t);
        await expect(hints(page)).toHaveAttribute("data-area", area);
      }
    });
  }
  for (const t of TABS) {
    await tab(page, t).click();
    await showsTab(page, t);
  }
  // As ARIA's tabs: one tab stop, and the arrows between them.
  await expect(page.locator('[data-perf="pull-tab"][tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await showsTab(page, "brief");
  await expect(tab(page, "brief")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await showsTab(page, "discussion");
  await expect(by(page, "checks-elsewhere")).toHaveCount(0);
});

test("Shift+O opens the PR on GitHub, and Checks links to its checks there", async ({ page }) => {
  await open(page, SMALL);
  const opened = page.context().waitForEvent("page");
  await page.keyboard.press("Shift+O");
  expect((await opened).url()).toBe(`https://github.com/${REPO}/pull/${SMALL}`);
  await page.bringToFront();
  await page.keyboard.press("x");
  await expect(by(page, "checks-elsewhere")).toHaveText("Checks on GitHub ↗");
  await expect(by(page, "checks-elsewhere")).toHaveAttribute("href", `https://github.com/${REPO}/pull/${SMALL}/checks`);
});

test("a long description is cut until it's asked for; a short one shows whole", async ({ page }) => {
  const lines = Array.from({ length: 40 }, (_, i) => `- Line ${i} of what this changes`);
  const back = await describe(page, TYPICAL, `Cut ${crypto.randomUUID()}\n\n${lines.join("\n")}`);
  try {
    await open(page, TYPICAL);
    const box = by(page, "description");
    const all = by(page, "whole-description");
    const last = box.getByText("Line 39 of what this changes");
    await expect(box).toHaveAttribute("data-cut", "true");
    await expect(all).toHaveText(/^Read all of it/);
    await expect(last).not.toBeInViewport();
    // About 15 lines of it, with its byline and the button under it.
    const cut = (await box.boundingBox())!.height;
    expect(cut).toBeLessThan(450);
    expect(cut).toBeGreaterThan(300);

    await all.click();
    await expect(box).not.toHaveAttribute("data-cut", "true");
    await expect(all).toHaveText(/^Show less/);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await page.keyboard.press("v");
    await expect(box).toHaveAttribute("data-cut", "true");
    // From another tab, `v` is to read it.
    await page.keyboard.press("g");
    await page.keyboard.press("v");
    await showsTab(page, "brief");
    await expect(box).not.toHaveAttribute("data-cut", "true");
    // Another PR's is cut again, and so is this one on the way back.
    await openIn(page, SMALL);
    await openIn(page, TYPICAL);
    await expect(box).toHaveAttribute("data-cut", "true");
  } finally {
    await back();
  }

  const short = await describe(page, SMALL, `Short ${crypto.randomUUID()}\n\nTwo lines.`);
  try {
    await open(page, SMALL);
    await expect(by(page, "description")).toContainText("Two lines.");
    await expect(by(page, "description")).not.toHaveAttribute("data-cut", "true");
    await expect(by(page, "whole-description")).toHaveCount(0);
  } finally {
    await short();
  }
});

/** Goes to another PR within the page, as a link does. */
async function openIn(page: Page, number: number): Promise<void> {
  const { id } = await detailOf(page, number);
  await page.evaluate((href) => {
    const a = document.createElement("a");
    a.href = href;
    document.body.append(a);
    a.click();
    a.remove();
  }, `/${REPO}/pull/${number}`);
  await expect(by(page, "detail")).toHaveAttribute("data-id", String(id));
}

test("a folder on the Brief opens in Files, open and selected", async ({ page }) => {
  const d = await open(page, LARGE);
  const { path } = d.pull.busiest[2]!;
  await page.locator(`[data-perf="busy-folder"][data-path="${path}"]`).click();
  await showsTab(page, "files");
  await expect(folder(page, path)).toHaveAttribute("aria-expanded", "true");
  await expect(folder(page, path)).toHaveAttribute("aria-selected", "true");
  await expect(folder(page, path)).toBeInViewport();
  await expect(page.locator('[data-perf="folder"][aria-expanded="true"]')).toHaveCount(1);
  const first = (await filesOf(page, LARGE)).find((f) => f.path === path)!.files[0]!;
  await expect(file(page, first.path)).toBeVisible();
});

test("Files is a tree: walked, opened and closed with the keys, from the list and in the panel", async ({ page }) => {
  await openList(page);
  await page.locator(`[data-perf="row"][href*="/pull/${SMALL}"]`).click();
  await expect(by(page, "pull-tabs")).toBeVisible(SHOWS);
  await expect(by(page, "pull-waiting")).toHaveText("", SHOWS);
  const folders = await filesOf(page, SMALL);
  expect(folders.length).toBeGreaterThan(1);
  await page.keyboard.press("g");
  await showsTab(page, "files");
  await expect(page.getByRole("tree", { name: "Files by folder" })).toBeVisible();
  expect(await by(page, "folder").evaluateAll((els) => els.map((el) => el.getAttribute("data-path")))).toEqual(folders.map((f) => f.path));
  await expect(by(page, "file")).toHaveCount(0);

  // From the list, Shift+J and Shift+K move the selection, and the focus stays on the list.
  await expect(selected(page)).toHaveAttribute("data-path", folders[0]!.path);
  await page.keyboard.press("Shift+J");
  await expect(selected(page)).toHaveAttribute("data-path", folders[1]!.path);
  await page.keyboard.press("Shift+K");
  await expect(selected(page)).toHaveAttribute("data-path", folders[0]!.path);
  await expect(hints(page)).toHaveAttribute("data-area", "list");

  // `o` in the list goes into the panel, to the selected folder; there it opens it.
  await page.keyboard.press("o");
  await expect(folder(page, folders[0]!.path)).toBeFocused();
  await expect(folder(page, folders[0]!.path)).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("o");
  await expect(folder(page, folders[0]!.path)).toHaveAttribute("aria-expanded", "true");
  await expect(by(page, "file")).toHaveCount(folders[0]!.files.length);
  // Enter on it closes it, and opens it again.
  await page.keyboard.press("Enter");
  await expect(folder(page, folders[0]!.path)).toHaveAttribute("aria-expanded", "false");
  await expect(by(page, "file")).toHaveCount(0);
  await page.keyboard.press("Enter");

  // Into its files: one tab stop, wherever the selection is.
  const { path } = folders[0]!.files[0]!;
  await page.keyboard.press("Shift+J");
  await expect(file(page, path)).toBeFocused();
  await expect(by(page, "file-tree").locator('[tabindex="0"]')).toHaveCount(1);
  // A file's diff is on GitHub, at its place there.
  const at = `https://github.com/${REPO}/pull/${SMALL}/files#diff-${createHash("sha256").update(path).digest("hex")}`;
  await expect(file(page, path)).toHaveAttribute("href", at);
  for (const key of ["o", "Enter"]) {
    const opened = page.context().waitForEvent("page");
    await page.keyboard.press(key);
    expect((await opened).url()).toBe(at);
    await page.bringToFront();
  }
  // ARIA's keys: ← to the folder, and again to close it; End and Home.
  await page.keyboard.press("ArrowLeft");
  await expect(folder(page, folders[0]!.path)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(folder(page, folders[0]!.path)).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("End");
  await expect(folder(page, folders.at(-1)!.path)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(folder(page, folders[0]!.path)).toBeFocused();
});

test("Shift+E opens all folders, and closes them; the button does the same", async ({ page }) => {
  await open(page, SMALL);
  await page.keyboard.press("g");
  await showsTab(page, "files");
  const folders = await filesOf(page, SMALL);
  const files = folders.reduce((n, f) => n + f.files.length, 0);
  const openOnes = page.locator('[data-perf="folder"][aria-expanded="true"]');
  await page.keyboard.press("Shift+E");
  await expect(openOnes).toHaveCount(folders.length);
  await expect(by(page, "file")).toHaveCount(files);
  await page.keyboard.press("Shift+E");
  await expect(openOnes).toHaveCount(0);
  await expect(by(page, "file")).toHaveCount(0);
  await expect(by(page, "all-folders")).toHaveText(/^Open all/);
  await by(page, "all-folders").click();
  await expect(openOnes).toHaveCount(folders.length);
  await by(page, "all-folders").click();
  await expect(openOnes).toHaveCount(0);
});

test("the tab stays from PR to PR, and another PR starts with its folders closed", async ({ page }) => {
  await open(page, SMALL);
  await page.keyboard.press("2");
  await expect(by(page, "folder").first()).toBeVisible();
  await page.keyboard.press("Shift+E");
  await expect(by(page, "file").first()).toBeVisible();
  // Another tab and back finds it as it was.
  await page.keyboard.press("4");
  await page.keyboard.press("2");
  await expect(by(page, "file").first()).toBeVisible();
  await openIn(page, TYPICAL);
  await showsTab(page, "files");
  await expect(by(page, "folder").first()).toHaveAttribute("aria-expanded", "false");
  await expect(by(page, "file")).toHaveCount(0);
  await openIn(page, SMALL);
  await expect(by(page, "folder").first()).toBeVisible();
  await expect(by(page, "file")).toHaveCount(0);
});

test("coming back to Files finds it where it was left; a folder opened from Brief is at its top", async ({ page }) => {
  const d = await open(page, LARGE);
  await intoPanel(page);
  await page.keyboard.press("g");
  await showsTab(page, "files");
  await page.keyboard.press("Shift+E");
  await expect(by(page, "file").first()).toBeVisible();
  await page.keyboard.press("Shift+J");
  const row = (await selected(page).getAttribute("data-row"))!;
  const top = () => by(page, "detail").evaluate((el) => el.scrollTop);
  /** Two frames on: whatever the tab does as it opens is done. */
  const settled = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await by(page, "detail").evaluate((el) => (el.scrollTop = 5000));
  await expect.poll(top).toBe(5000);
  await settled();
  await page.keyboard.press("4");
  await showsTab(page, "commits");
  await page.keyboard.press("2");
  await showsTab(page, "files");
  await settled();
  expect(await top()).toBe(5000);
  // The selected row has the focus again, out of view as it was.
  await expect(selected(page)).toHaveAttribute("data-row", row);
  await expect(selected(page)).toBeFocused();
  await expect(selected(page)).not.toBeInViewport();

  // With the focus on the tabs, it stays there.
  await tab(page, "brief").click();
  await page.keyboard.press("ArrowRight");
  await showsTab(page, "files");
  await settled();
  await expect(tab(page, "files")).toBeFocused();
  expect(await top()).toBe(5000);

  await page.keyboard.press("1");
  const { path } = d.pull.busiest[1]!;
  await page.locator(`[data-perf="busy-folder"][data-path="${path}"]`).click();
  await expect(folder(page, path)).toBeFocused();
  await expect(folder(page, path)).toBeInViewport();
});

test("`j` with the focus in a tab keeps it in the panel, on each tab", async ({ page }) => {
  await openList(page);
  for (const [key, inIt] of [["2", "folder"], ["4", "commit"], ["1", "last-commit"]] as const) {
    await test.step(inIt, async () => {
      await page.locator(`[data-perf="row"][href*="/pull/${LARGE}"]`).click();
      await expect(by(page, "pull-tabs")).toBeVisible(SHOWS);
      await page.keyboard.press(key);
      await by(page, inIt).first().focus();
      const id = (await by(page, "detail").getAttribute("data-id"))!;
      // Whichever way the list has another PR.
      const at = await rows(page).evaluateAll((els, n) => [els.findIndex((el) => el.getAttribute("href")!.includes(`/pull/${n}`)), els.length], LARGE);
      await page.keyboard.press(at[0]! < at[1]! - 1 ? "j" : "k");
      await expect(by(page, "detail")).not.toHaveAttribute("data-id", id);
      await expect(by(page, "detail")).toBeFocused();
      await expect(hints(page)).toHaveAttribute("data-area", "panel");
    });
  }
});

test("a push that takes the row with the focus leaves it on the one in its place", async ({ page }) => {
  const dir = `taken-${crypto.randomUUID().slice(0, 8)}`;
  const [a, b, c] = ["a.md", "b.md", "c.md"].map((f) => `${dir}/${f}`) as [string, string, string];
  await push(TYPICAL, { changes: [a, b, c].map((path) => ({ path, text: "one\n" })) });
  await open(page, TYPICAL);
  await intoPanel(page);
  await page.keyboard.press("g");
  await expect(folder(page, dir)).toBeVisible(SHOWS);
  await folder(page, dir).click();
  await page.keyboard.press("Shift+J");
  await page.keyboard.press("Shift+J");
  await expect(file(page, b)).toBeFocused();
  await push(TYPICAL, { changes: [{ path: b, remove: true }] });
  await expect(file(page, b)).toHaveCount(0, SHOWS);
  await expect(file(page, c)).toBeFocused();
  await expect(selected(page)).toHaveAttribute("data-path", c);
  await expect(hints(page)).toHaveAttribute("data-area", "panel");
  // Back again, it's a row like any other: the selection stays with the focus.
  await push(TYPICAL, { changes: [{ path: b, text: "one\n" }] });
  await expect(file(page, b)).toBeVisible(SHOWS);
  await expect(file(page, c)).toBeFocused();
  await expect(selected(page)).toHaveAttribute("data-path", c);

  // A force push takes the newest commit.
  await page.keyboard.press("4");
  await showsTab(page, "commits");
  const [first, second] = await by(page, "commit").evaluateAll((els) => els.map((el) => el.getAttribute("href")!));
  await by(page, "commit").first().focus();
  await push(TYPICAL, { undo: true, force: true });
  await expect(page.locator(`[data-perf="commit"][href="${first}"]`)).toHaveCount(0, SHOWS);
  await expect(page.locator(`[data-perf="commit"][href="${second}"]`)).toBeFocused();
});

test("a commit with the focus keeps it however far the panel scrolls", async ({ page }) => {
  await open(page, LARGE);
  await page.keyboard.press("4");
  const first = by(page, "commit").first();
  await first.focus();
  const href = (await first.getAttribute("href"))!;
  await by(page, "detail").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(page.locator('[data-perf="commit-list"] [aria-posinset="250"]')).toBeInViewport();
  await expect(page.locator('[data-perf="commit-list"] [aria-posinset="100"]')).toHaveCount(0);
  await expect(page.locator(`[data-perf="commit"][href="${href}"]`)).toBeFocused();
});

test("a PR that changes no files says so, and `o` goes into its panel", async ({ page }) => {
  await push(SMALL, { files: [] });
  try {
    await expect.poll(async () => (await detailOf(page, SMALL)).pull.files, SHOWS).toBe(0);
    await openList(page);
    await page.locator(`[data-perf="row"][href*="/pull/${SMALL}"]`).click();
    await expect(by(page, "pull-waiting")).toHaveText("", SHOWS);
    await page.keyboard.press("g");
    await expect(by(page, "nothing")).toHaveText("No files changed");
    await expect(by(page, "all-folders")).toHaveCount(0);
    await expect(page.getByRole("tree")).toHaveCount(0);
    await page.keyboard.press("o");
    await expect(by(page, "detail")).toBeFocused();
    await expect(hints(page)).toHaveAttribute("data-area", "panel");
  } finally {
    await push(SMALL, { undo: true, force: true });
    await expect.poll(async () => (await detailOf(page, SMALL)).pull.files, SHOWS).toBeGreaterThan(0);
  }
});

test("a push reaches each tab while it's open, and the rows under a pointer wait behind a line", async ({ page }) => {
  await open(page, TYPICAL);
  const total = async () => (await detailOf(page, TYPICAL)).pull;
  const pushed = (dir: string) => ({ changes: [{ path: `${dir}/new.md`, text: "one\ntwo\n" }] });
  const newDir = () => `pushed-${crypto.randomUUID().slice(0, 8)}`;

  await test.step("Brief", async () => {
    const was = await total();
    const [first] = was.last_commits;
    await push(TYPICAL, pushed(newDir()));
    await expect(by(page, "pull-totals")).toHaveText(new RegExp(`^${was.files + 1} files .* · ${was.commits + 1} commits$`), SHOWS);
    await expect(by(page, "last-commit").first()).not.toHaveAttribute("data-sha", first!.sha, SHOWS);
    await expect(by(page, "last-commit").nth(1)).toHaveAttribute("data-sha", first!.sha);
  });

  await test.step("Files", async () => {
    await page.keyboard.press("2");
    await showsTab(page, "files");
    const dir = newDir();
    await push(TYPICAL, pushed(dir));
    await expect(folder(page, dir)).toBeVisible(SHOWS);
    // With a hand on the mouse over the list, the next push's folder waits, though its totals show;
    // once the hand rests it opens behind a line.
    const box = (await by(page, "file-tree").boundingBox())!;
    let on = true;
    const hand = (async () => {
      for (let i = 0; on; i++) {
        await page.mouse.move(box.x + 60 + (i % 2) * 7, box.y + 10);
        await page.waitForTimeout(150);
      }
    })();
    const { commits } = await total();
    const held = newDir();
    try {
      await push(TYPICAL, pushed(held));
      await expect(by(page, "pull-totals")).toHaveText(new RegExp(` · ${commits + 1} commits$`), SHOWS);
      await page.waitForTimeout(1_000);
      await expect(folder(page, held)).toHaveCount(0);
    } finally {
      on = false;
      await hand;
    }
    // Looked for on every frame: the line shows for 0.7 s.
    await page.waitForFunction(() => document.querySelector('[data-perf="file-tree"] [data-perf="cue-line"]'), null, SHOWS);
    await expect(folder(page, held)).toBeVisible(SHOWS);
    await page.mouse.move(5, 5);
  });

  await test.step("Checks", async () => {
    await page.keyboard.press("3");
    const { commits } = await total();
    await push(TYPICAL);
    await expect.poll(async () => (await total()).commits, SHOWS).toBe(commits + 1);
    await showsTab(page, "checks");
  });

  await test.step("Commits", async () => {
    await page.keyboard.press("4");
    await showsTab(page, "commits");
    const was = Number(await by(page, "commit-list").getAttribute("data-rows"));
    await push(TYPICAL);
    await expect(by(page, "commit-list")).toHaveAttribute("data-rows", String(was + 1), SHOWS);
    const newest = (await commitsOf(page, TYPICAL)).at(-1)!;
    await expect(by(page, "commit").first()).toHaveAttribute("href", `https://github.com/${REPO}/pull/${TYPICAL}/commits/${newest.sha}`);
  });

  await test.step("Discussion", async () => {
    await page.keyboard.press("5");
    await showsTab(page, "discussion");
    const { commits } = await total();
    await push(TYPICAL);
    await expect.poll(async () => (await total()).commits, SHOWS).toBe(commits + 1);
    await showsTab(page, "discussion");
    // What it brought is on the Brief.
    await page.keyboard.press("1");
    await expect(by(page, "pull-totals")).toHaveText(new RegExp(` · ${commits + 1} commits$`), SHOWS);
  });
});

test("commits that don't load say so in their tab, with Retry, and the other tabs are as ever", async ({ page }) => {
  const at = `**/api/${REPO}/pulls/${SMALL}/commits/**`;
  await page.route(at, (route) => route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"internal","message":"no"}' }));
  await open(page, SMALL);
  await page.keyboard.press("4");
  await expect(by(page, "tab-failed")).toHaveText(/^Couldn't load the commits: beghu failed/);
  for (const t of ["brief", "files", "checks", "discussion"] as const) {
    await tab(page, t).click();
    await showsTab(page, t);
    await expect(by(page, "tab-failed")).toHaveCount(0);
  }
  await tab(page, "commits").click();
  await expect(by(page, "tab-failed")).toBeVisible();
  await page.unroute(at);
  await by(page, "tab-retry").click();
  await showsTab(page, "commits");
  await expect(by(page, "commit").first()).toBeVisible();
});

test("the hint line follows the tab, and the overlay has the PR's keys", async ({ page }) => {
  await open(page, SMALL);
  await intoPanel(page);
  const move = "jNext issuekPrevious issue";
  const scroll = "Shift+JScroll the issue downShift+KScroll the issue up";
  const help = "?Ctrl+?All keys";
  const squeezed = async () => (await hints(page).innerText()).replace(/\s+/g, "");
  const say = (s: string) => s.replace(/\s+/g, "");
  for (const [key, line] of [
    ["1", `${move}${scroll}1–5TabsvWhole description${help}`],
    ["2", `${move}Shift+JNext folder or fileShift+KPrevious folder or fileoOpenShift+EAll folders${help}`],
    ["3", `${move}${scroll}${help}`],
    ["4", `${move}${scroll}${help}`],
  ] as const) {
    await page.keyboard.press(key);
    await expect.poll(squeezed, `tab ${key}`).toBe(say(line));
  }
  // Discussion's is what a PR's panel had.
  await page.keyboard.press("5");
  await expect(hints(page)).toContainText("Diff");
  await expect(hints(page)).toContainText("Back to the list");
  await expect(hints(page)).not.toContainText("Tabs");

  await page.keyboard.press("2");
  await page.keyboard.press("?");
  const overlay = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  for (const words of ["PR's first tab: Brief", "PR's fifth tab: Discussion", "Whole description", "Open on GitHub", "Next folder or file", "All folders"]) {
    await expect(overlay.getByRole("row").filter({ hasText: words }).first()).toBeVisible();
  }
  await expect(overlay.getByText("PR", { exact: true })).toHaveCount(1);
  await expect(overlay.getByText("PR's files", { exact: true })).toHaveCount(1);
  // On Files the scroll keys are the tree's, so the Issue section leaves them out; on the Brief they scroll.
  const section = (name: string) => overlay.locator("section").filter({ has: page.getByRole("heading", { name, exact: true }) });
  await expect(section("PR's files").getByText("Next folder or file")).toHaveCount(1);
  await expect(section("Issue").getByText(/folder or file|Scroll the issue/)).toHaveCount(0);
  await expect(section("Issue").getByText("Assignees")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("1");
  await page.keyboard.press("?");
  await expect(section("Issue").getByText(/Scroll the issue/)).toHaveCount(2);
  await page.keyboard.press("Escape");
  // And the setup page has a row for each.
  await page.goto("/prefs");
  for (const action of ["prTab1", "prTab2", "prTab3", "prTab4", "prTab5", "filesTab", "checksTab", "commitsTab", "wholeDescription", "openOnGitHub", "openFolder", "allFolders"]) {
    await expect(page.locator(`[data-perf="key-row"][data-action="${action}"]`)).toHaveCount(1);
  }
});

test("an issue's panel has no tabs, none of their keys, and loads none of their code", async ({ page }) => {
  const code: string[] = [];
  page.on("request", (r) => /\/src\/(Pull\.tsx|pull\/)/.test(r.url()) && code.push(r.url()));
  const [issue] = (await get<{ rows: Where[] }>(page, `/api/issues?q=${encodeURIComponent("is:issue is:open")}`)).rows;
  await page.goto(issueUrl(issue!));
  await expect(by(page, "detail")).toBeVisible();
  await expect(by(page, "body")).toBeVisible();
  await expect(by(page, "linked-prs")).toBeVisible();
  await expect(by(page, "composer")).toBeVisible();
  await intoPanel(page);
  for (const key of ["1", "2", "3", "4", "5", "g", "x", "h", "v", "Shift+E"]) await page.keyboard.press(key);
  await expect(by(page, "detail")).toBeFocused();
  await expect(by(page, "pull-tabs")).toHaveCount(0);
  await expect(page.getByRole("tabpanel")).toHaveCount(0);
  await expect(by(page, "body")).toBeVisible();
  await expect(hints(page)).toContainText("Comment");
  await expect(hints(page)).not.toContainText("Tabs");
  expect(code).toEqual([]);
});

test("past what GitHub lists, Files and Commits say so and link there", async ({ page }) => {
  test.slow();
  const d = await open(page, TOO_MANY);
  await page.keyboard.press("2");
  await expect(by(page, "folder").first()).toBeVisible(SHOWS);
  const note = by(page, "listed-only");
  await expect(note).toHaveText(`GitHub lists only 3,000 of the ${d.pull.files.toLocaleString("en")} files · See them on GitHub ↗`);
  await expect(note.getByRole("link")).toHaveAttribute("href", `https://github.com/${REPO}/pull/${TOO_MANY}/files`);
  // All 3,000 open, only those near the view are in the page, and the last can be reached.
  await page.keyboard.press("Shift+E");
  const folders = await filesOf(page, TOO_MANY);
  await expect(by(page, "file-tree")).toHaveAttribute("data-rows", String(folders.length + 3000));
  expect(await by(page, "file").count()).toBeLessThan(200);
  await page.keyboard.press("o");
  await expect(folder(page, folders[0]!.path)).toBeFocused();
  await page.keyboard.press("End");
  await expect(file(page, folders.at(-1)!.files.at(-1)!.path)).toBeFocused();
  await page.keyboard.press("Shift+J");
  await expect(note).toBeInViewport();

  const large = await open(page, LARGE);
  await page.keyboard.press("4");
  await expect(by(page, "commit-list")).toHaveAttribute("data-rows", "250");
  await expect(note).toHaveText(`GitHub lists only the newest 250 of the ${large.pull.commits} commits · See them on GitHub ↗`);
});

test("a keyboard neighbour loads its detail alone; the PR opened loads its files, and its commits once asked for", async ({ page }) => {
  await openList(page);
  const numbers = await rows(page).evaluateAll((els) => els.map((el) => /\/pull\/(\d+)/.exec(el.getAttribute("href")!)![1]!));
  const seen = reads(page);
  await rows(page).nth(0).click();
  await expect.poll(() => seen.filter((r) => r.startsWith("files"))).toEqual([`files ${numbers[0]}`]);
  await expect(by(page, "description")).toBeVisible(SHOWS);
  // The next row is read ahead: its detail, and no list of its.
  await page.mouse.move(5, 5);
  await page.keyboard.press("j");
  await expect.poll(() => seen.filter((r) => r.startsWith("files"))).toEqual([`files ${numbers[0]}`, `files ${numbers[1]}`]);
  await page.waitForTimeout(500);
  expect(seen.filter((r) => r.startsWith("files"))).toHaveLength(2);
  expect(seen.filter((r) => r.startsWith("commits"))).toEqual([]);
  await page.keyboard.press("h");
  await showsTab(page, "commits");
  expect(seen.filter((r) => r.startsWith("commits"))).toEqual([`commits ${numbers[1]}`]);
});

test("holding J keeps the open tab filled, and asks GitHub for nothing", async ({ page }) => {
  // The state PRs, all read ahead of time.
  for (const n of [LARGE, TYPICAL, SMALL, TOO_MANY]) await open(page, n);
  await openList(page);
  await expect(rows(page).nth(3)).toBeVisible();
  const count = async () => {
    const { calls } = (await (await fetch(`${status().urls.control}/state`)).json()) as { calls: Record<string, Record<string, number>> };
    return Object.values(calls).reduce((n, by) => n + Object.entries(by).reduce((m, [at, x]) => m + (/\/pulls\/\{number\}\//.test(at) ? x : 0), 0), 0);
  };
  await page.keyboard.press("j");
  await expect(by(page, "pull-tabs")).toBeVisible(SHOWS);
  await page.keyboard.press("2");
  await showsTab(page, "files");
  const before = await count();
  const refs = await rows(page).evaluateAll((els) => els.map((el) => Number(/\/pull\/(\d+)/.exec(el.getAttribute("href")!)![1])));
  const upTo = refs.indexOf(TOO_MANY) + 1 || refs.length;
  for (let i = 1; i < upTo; i++) {
    await page.keyboard.press("j");
    await expect(chosen(page)).toHaveAttribute("data-tab", "files");
    await expect(by(page, "file-tree")).toBeVisible();
  }
  await expect(page).toHaveURL(new RegExp(`/pull/${refs[upTo - 1]}`));
  await expect(by(page, "folder").first()).toBeVisible();
  expect(await count()).toBe(before);
});

test("a link to a PR's comment opens Discussion at the comment", async ({ page }) => {
  await fake("/edit", { repo: REPO, number: TYPICAL, comment: `The one to see ${crypto.randomUUID()}` });
  const last = async () => (await detailOf(page, TYPICAL)).comments.comments;
  await expect.poll(async () => (await last()).length, SHOWS).toBeGreaterThan(0);
  const { id } = (await last()).at(-1)!;
  const back = await describe(page, TYPICAL, `Linked ${crypto.randomUUID()}: [that comment](https://github.com/${REPO}/pull/${TYPICAL}#issuecomment-${id})`);
  try {
    await open(page, TYPICAL);
    await page.getByRole("link", { name: "that comment" }).click();
    await showsTab(page, "discussion");
    await expect(page.locator(`[data-comment-id="${id}"]`)).toBeInViewport();
    await expect(page).toHaveURL(new RegExp(`/pull/${TYPICAL}$`));
  } finally {
    await back();
  }
});

test("Both themes: the tabs, the bars and the lines take their tokens' light and dark halves", async ({ page }) => {
  const tokens = readFileSync(fileURLToPath(new URL("../src/tokens.stylex.ts", import.meta.url)), "utf8");
  const halves = (name: string) => new RegExp(`\\n  ${name}: "light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)"`).exec(tokens.slice(tokens.indexOf("export const colors =")))!.slice(1);
  const rgb = (hex: string) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
  for (const [i, scheme] of (["light", "dark"] as const).entries()) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, LARGE);
    const is = (name: string) => rgb(halves(name)[i]!);
    await expect(tab(page, "brief")).toHaveCSS("border-bottom-color", is("accent"));
    await expect(tab(page, "brief")).toHaveCSS("color", is("fg"));
    await expect(tab(page, "files")).toHaveCSS("color", is("muted"));
    await expect(by(page, "pull-tabs")).toHaveCSS("background-color", is("bg"));
    await expect(by(page, "description")).toHaveCSS("border-top-color", is("line"));
    await page.keyboard.press("2");
    await expect(selected(page)).toHaveCSS("background-color", is("selected"));
  }
});
