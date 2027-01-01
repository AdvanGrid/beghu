// Files, the PR view's first tab (#263): a PR's diffs one file at a time. The way in from the
// panel and back, its keys, the gaps of unchanged lines, a link to a line, the browser's history,
// links to the canvas from before Files was there, what files without rows say, selecting and
// copying past the rows in the page, a slow and a failing file, a push while a file is read, and
// a PR without an analysis or whose code beghu may not read.
//
// It slows and fails GitHub's git for the whole stack, pushes to a PR and takes Contents from
// AdvanGrid's installation and gives it back, so it runs alone after pull-code.spec.ts
// (playwright.config.ts).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { devCtl } from "./stack";

test.describe.configure({ mode: "default" });

const OWNER = "AdvanGrid";
const REPO = `${OWNER}/beghu`;
/** The state PRs (`./dev-ctl fake prs`): 332 files; 7; one of every kind of file; one of 17.6 MB. */
const LARGE = 9101;
const TYPICAL = 9102;
const KINDS = 9107;
const HUGE = 9108;

const SHOWS = { timeout: 20_000 };
/** beghu notices a withdrawal as it next asks git for something: every 25 s, while a tab is open. */
const NOTICED = { timeout: 60_000 };
/** A PR's code read, or five attempts at a file, on a loaded machine. */
const READ = { timeout: 90_000 };

type File = { path: string; status: string; sha?: string; old?: string; previous?: string; modes?: [string, string]; additions: number; deletions: number };
type Diff = { kind: string; blocks?: { at: [number, number] }[]; new_lines?: number };

const by = (page: Page, perf: string) => page.locator(`[data-perf="${perf}"]`);
const view = (number: number, search = "") => `/${REPO}/pull/${number}/view${search}`;
const at = (page: Page) => new URL(page.url()).searchParams;
const open = (page: Page) => by(page, "file-page");
const mark = (page: Page) => page.locator('[data-perf="files-tree"] [aria-selected="true"]');
const line = (page: Page, n: number) => page.locator(`[data-perf="line"]:has([data-line="R${n}"])`);

/** The PR's files, in the list's order. */
async function filesOf(page: Page, number: number): Promise<File[]> {
  const { pull } = (await (await page.request.get(`/api/at/${REPO}/${number}`)).json()) as { pull: { digest: string } };
  const list = (await (await page.request.get(`/api/${REPO}/pulls/${number}/files/${pull.digest}`)).json()) as { folders: { files: File[] }[] };
  return list.folders.flatMap((f) => f.files);
}

/** The open file is `path`, its rows or what it says instead on the page. */
async function shows(page: Page, path: string): Promise<void> {
  await expect(open(page)).toHaveAttribute("data-path", path, SHOWS);
  await expect(open(page)).toHaveAttribute("data-state", /rows|said/, READ);
}

/** Opens Files at `file`. */
async function go(page: Page, number: number, file: string, search = ""): Promise<void> {
  await page.goto(view(number, `?tab=files&file=${file}${search}`));
  await shows(page, file);
}

/** The numbers of the lines in sight, as the new file has them. */
const inSight = (page: Page) =>
  by(page, "file-pane").evaluate((pane) => {
    const box = pane.getBoundingClientRect();
    return [...pane.querySelectorAll<HTMLElement>('[data-perf="line"]')]
      .filter((r) => {
        const b = r.getBoundingClientRect();
        return b.top >= box.top - 1 && b.bottom <= box.bottom + 1;
      })
      .map((r) => Number(r.querySelector<HTMLElement>('[data-line^="R"]')?.dataset.line?.slice(1) ?? 0));
  });

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
});

test("P opens Files from the panel at the list's first file, and back to the panel with the file last read selected", async ({ page }) => {
  const files = await filesOf(page, TYPICAL);
  await page.goto(`/${REPO}/pull/${TYPICAL}`);
  await expect(by(page, "open-pr-view")).toBeVisible(SHOWS);
  await page.keyboard.press("p");
  await shows(page, files[0]!.path);
  await expect(by(page, "file-place")).toHaveText(`1 of ${files.length}`);
  await expect(by(page, "tab-files")).toHaveAttribute("aria-selected", "true");
  // tomsj has no analysis of this PR, and Files says nothing of it.
  await expect(by(page, "view-analysed")).toHaveCount(0);
  await expect(by(page, "no-analysis")).toHaveCount(0);

  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await shows(page, files[2]!.path);
  await expect(by(page, "view-back")).toHaveText(`← beghu#${TYPICAL}`);
  await page.keyboard.press("p");
  await expect(page).toHaveURL(new RegExp(`/pull/${TYPICAL}$`));
  await page.keyboard.press("2");
  await expect(page.locator('[data-perf="file"][aria-selected="true"]')).toHaveAttribute("data-path", files[2]!.path, SHOWS);
  // Enter opens the row selected, and so does o. `P` goes on where the reader was.
  await page.keyboard.press("Enter");
  await shows(page, files[2]!.path);
  await page.keyboard.press("p");
  await expect(by(page, "pull-tabs")).toBeVisible();
  await page.keyboard.press("p");
  await shows(page, files[2]!.path);
});

test("o in the panel's Files opens that file, and one Back leaves Files however many were read", async ({ page }) => {
  const files = await filesOf(page, TYPICAL);
  await page.goto(`/${REPO}/pull/${TYPICAL}`);
  await expect(by(page, "pull-totals")).toBeVisible(SHOWS);
  await page.keyboard.press("2");
  await expect(by(page, "folder").first()).toBeVisible(SHOWS);
  await page.keyboard.press("Shift+E");
  for (const f of files.slice(0, 2)) {
    await page.keyboard.press("Shift+J");
    await expect(page.locator('[data-perf="file"][aria-selected="true"]')).toHaveAttribute("data-path", f.path);
  }
  // The first o moves the focus from the list to the selected file.
  await page.keyboard.press("o");
  await expect(page.locator('[data-perf="file"][aria-selected="true"]')).toBeFocused();
  await page.keyboard.press("o");
  await shows(page, files[1]!.path);
  for (const f of files.slice(2, 5)) {
    await page.keyboard.press("j");
    await shows(page, f.path);
  }
  // The address follows, in the same entry.
  await expect.poll(() => at(page).get("file")).toBe(files[4]!.path);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/pull/${TYPICAL}$`));
  await page.goForward();
  await shows(page, files[4]!.path);
});

test("J and K go through every file, the bar and the list with them; the last file has no next", async ({ page }) => {
  const files = await filesOf(page, TYPICAL);
  await page.goto(view(TYPICAL));
  await shows(page, files[0]!.path);
  await expect(by(page, "file-previous")).toBeDisabled();
  for (const [i, f] of files.entries()) {
    if (i > 0) await page.keyboard.press("j");
    await shows(page, f.path);
    await expect(by(page, "file-place")).toHaveText(`${i + 1} of ${files.length}`);
    await expect(mark(page)).toHaveAttribute("data-path", f.path);
    await expect(by(page, "file-path")).toHaveText(f.path);
    // Its diff at its place on GitHub.
    await expect(by(page, "file-on-github")).toHaveAttribute("href", `https://github.com/${REPO}/pull/${TYPICAL}/files#diff-${createHash("sha256").update(f.path).digest("hex")}`);
  }
  await expect(by(page, "file-next")).toBeDisabled();
  await page.keyboard.press("j");
  await expect(by(page, "files-said")).toHaveText("The last file");
  await page.keyboard.press("k");
  await shows(page, files.at(-2)!.path);
  // The end of the file has the way on too.
  await by(page, "end-next").click();
  await shows(page, files.at(-1)!.path);
  await by(page, "end-previous").click();
  await by(page, "file-previous").click();
  await shows(page, files.at(-3)!.path);
});

test("a held J marks every file it passes and shows the one it stops on", async ({ page }) => {
  const files = await filesOf(page, LARGE);
  await page.goto(view(LARGE));
  await shows(page, files[0]!.path);
  await page.keyboard.down("j");
  for (let i = 1; i < 40; i++) await page.keyboard.down("j");
  await expect(mark(page)).toHaveAttribute("data-path", files[40]!.path, { timeout: 1_000 });
  await page.keyboard.up("j");
  await shows(page, files[40]!.path);
  await expect(mark(page)).toBeInViewport();
});

test("N and Shift+N go change to change, and on into the next file and the last; each is said", async ({ page }) => {
  const files = await filesOf(page, KINDS);
  await go(page, KINDS, "src/settings.ts");
  const here = page.locator('[data-perf="line"][data-here]');
  const said = by(page, "files-said");
  await expect(by(page, "gap").first()).toBeVisible();
  await page.keyboard.press("n");
  await expect(here).toBeInViewport();
  await expect(said).toHaveText(/^Change 1 of \d+, (added|removed), line \d+$/);
  const of = Number(/of (\d+)/.exec((await said.textContent())!)![1]);
  expect(of).toBeGreaterThan(1);
  for (let i = 2; i <= of; i++) {
    await page.keyboard.press("n");
    await expect(said).toHaveText(new RegExp(`^Change ${i} of ${of}, `));
    await expect(here).toBeInViewport();
  }
  await page.keyboard.press("Shift+N");
  await expect(said).toHaveText(new RegExp(`^Change ${of - 1} of ${of}, `));
  await page.keyboard.press("n");
  // Past the last: the next file's first change. Before its first: this file's last.
  const next = files[files.findIndex((f) => f.path === "src/settings.ts") + 1]!;
  await page.keyboard.press("n");
  await shows(page, next.path);
  await page.keyboard.press("Shift+N");
  await shows(page, "src/settings.ts");
  await expect(said).toHaveText(new RegExp(`^Change ${of} of ${of}, `));
  await expect(here).toBeInViewport();
});

test("a gap opens whole and is still open when the reader comes back; U opens every gap and closes them", async ({ page }) => {
  await go(page, KINDS, "src/settings.ts");
  const rows = by(page, "file-rows");
  const count = async () => Number(await rows.getAttribute("data-rows"));
  const before = await count();
  const gap = by(page, "gap").first();
  const n = Number(/▾ ([\d,]+) unchanged lines?/.exec((await gap.textContent())!)![1]!.replace(",", ""));
  await gap.getByRole("button").click();
  // Its row becomes the way to hide it, over all of its lines.
  await expect.poll(count).toBe(before + n);
  await expect(by(page, "hide").first()).toHaveText(`▴ Hide these ${n.toLocaleString("en")} unchanged lines`);
  // Every line in sight has its text, or is an empty line the file has.
  const file = (await filesOf(page, KINDS)).find((f) => f.path === "src/settings.ts")!;
  const first = (await inSight(page)).filter((x) => x > 0);
  const text = (await (await page.request.get(`/api/${REPO}/pulls/${KINDS}/blobs/${file.sha}/lines/${first[0]}-${first.at(-1)}`)).json()) as { lines: string[] };
  await expect(line(page, first[0]!).locator("[data-text]")).toHaveText(text.lines[0]!);
  await expect(line(page, first.at(-1)!).locator("[data-text]")).toHaveText(text.lines.at(-1)!);

  await page.keyboard.press("j");
  await expect(open(page)).not.toHaveAttribute("data-path", "src/settings.ts");
  await page.keyboard.press("k");
  await shows(page, "src/settings.ts");
  expect(await count()).toBe(before + n);

  await page.keyboard.press("u");
  await expect(by(page, "whole-file")).toHaveAttribute("aria-pressed", "true");
  await expect(by(page, "gap")).toHaveCount(0);
  await page.keyboard.press("u");
  await expect(by(page, "whole-file")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(count).toBe(before);
});

test("a gap opened from the keyboard leaves the focus on the button that hides it again, and back", async ({ page }) => {
  await go(page, KINDS, "src/settings.ts");
  const gap = by(page, "gap").first().getByRole("button");
  const words = (await gap.textContent())!;
  await gap.focus();
  await page.keyboard.press("Enter");
  const hide = by(page, "hide").first().getByRole("button");
  await expect(hide).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(gap).toHaveText(words);
  await expect(gap).toBeFocused();
});

test("a line picked is in the address, and a link to one in a gap opens the gap", async ({ page }) => {
  await go(page, KINDS, "src/settings.ts", "&line=R500");
  await expect(line(page, 500)).toHaveAttribute("data-marked", "");
  await expect(line(page, 500)).toBeInViewport();
  await expect(line(page, 500).locator("[data-text]")).not.toHaveText("", SHOWS);
  // Another picked, in the same entry.
  const entries = await page.evaluate(() => history.length);
  await line(page, 503).locator('[data-line="R503"]').click();
  await expect(line(page, 503)).toHaveAttribute("data-marked", "");
  await expect(line(page, 500)).not.toHaveAttribute("data-marked");
  expect(at(page).get("line")).toBe("R503");
  expect(await page.evaluate(() => history.length)).toBe(entries);
  // An old line's number is the old file's.
  await line(page, 503).locator('[data-line^="L"]').click();
  expect(at(page).get("line")).toMatch(/^L\d+$/);
  await page.reload();
  await expect(page.locator('[data-perf="line"][data-marked]')).toBeInViewport(SHOWS);
});

test("links from before Files open the canvas; a tab is an entry of its own, and the canvas is where it was left", async ({ page }) => {
  const canvas = by(page, "canvas-viewport");
  const drawn = () => expect(canvas).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  await page.goto(`/${REPO}/pull/191/view?sel=part:crates-server`);
  await drawn();
  await expect(by(page, "tab-canvas")).toHaveAttribute("aria-selected", "true");
  await page.goto(`/${REPO}/pull/191/view`);
  await expect(by(page, "tab-files")).toHaveAttribute("aria-selected", "true");
  await expect(open(page)).toBeVisible(SHOWS);
  await expect(canvas).toHaveCount(0);

  await page.goto(`/${REPO}/pull/191/view?tab=canvas&sel=part:crates-server`);
  await drawn();
  await page.keyboard.press("1");
  await expect(open(page)).toBeVisible(SHOWS);
  await expect(canvas).toBeHidden();
  await expect.poll(() => [at(page).get("tab"), at(page).get("sel")]).toEqual(["files", "part:crates-server"]);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  const file = (await filesOf(page, 191))[2]!.path;
  await shows(page, file);
  await expect.poll(() => at(page).get("file")).toBe(file);
  await page.keyboard.press("2");
  await expect(canvas).toBeVisible();
  expect(at(page).get("sel")).toBe("part:crates-server");
  await page.goBack();
  await expect(open(page)).toHaveAttribute("data-path", file);
  await page.goBack();
  await expect(canvas).toBeVisible();
  await expect(by(page, "tab-canvas")).toHaveAttribute("aria-selected", "true");
});

test("Canvas, Path and Order are where the reader left them when Files was on in between", async ({ page }) => {
  const canvas = by(page, "canvas-viewport");
  /** Where a part of the drawing is, in whole pixels, once it has stopped moving. */
  const placeOf = async (item: string) => {
    const el = canvas.locator(`[data-item="${item}"]`);
    let was = "";
    const now = async () => {
      const b = (await el.boundingBox())!;
      return JSON.stringify({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width) });
    };
    await expect.poll(async () => was === (was = await now())).toBe(true);
    return JSON.parse(was) as { x: number; y: number; width: number };
  };
  const pan = async (x: number, y: number) => {
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(x, y);
    await page.mouse.move(2, 2);
  };
  const thereAndBack = async (key: string) => {
    await page.keyboard.press("1");
    await expect(open(page)).toBeVisible(SHOWS);
    await page.keyboard.press(key);
    await expect(open(page)).toBeHidden();
  };

  await page.goto(`/${REPO}/pull/191/view?tab=canvas`);
  await expect(canvas).toHaveAttribute("data-drawn", /.+/, { timeout: 30_000 });
  const start = await placeOf("column:changed");
  await pan(300, 80);
  await expect.poll(async () => (await placeOf("column:changed")).x).toBeLessThan(start.x - 200);
  const panned = await placeOf("column:changed");
  await thereAndBack("2");
  await expect(canvas).toBeVisible();
  expect(await placeOf("column:changed")).toEqual(panned);
  // With a part selected and panned half out of sight: not brought back into it either.
  await canvas.locator('[data-perf="block"][data-id="crates-server.src"]').click();
  await expect.poll(() => at(page).get("sel")).toBe("part:crates-server.src");
  const [part, room] = [await placeOf("crates-server.src"), (await canvas.boundingBox())!];
  await pan(part.x + part.width / 2 - room.x, 0);
  await expect.poll(async () => (await placeOf("crates-server.src")).x).toBeLessThan(room.x);
  const half = await placeOf("crates-server.src");
  await thereAndBack("2");
  await expect(canvas).toBeVisible();
  expect(await placeOf("crates-server.src")).toEqual(half);

  for (const [key, search, scroller] of [
    ["3", "tab=path&sel=part:crates-analysis-db.src&path=pr,purpose:analysis-run,part:crates-analysis-db.src", "path-scroller"],
    ["4", "tab=order", "order-drawing"],
  ] as const) {
    await page.goto(`/${REPO}/pull/191/view?${search}`);
    const box = by(page, scroller);
    await expect(box).toBeVisible({ timeout: 30_000 });
    const scroll = () => box.evaluate((el) => [el.scrollLeft, el.scrollTop]);
    // Path brings its last column into view first.
    let was = "";
    await expect.poll(async () => was === (was = String(await scroll())), { intervals: [300] }).toBe(true);
    await box.evaluate((el) => el.scrollTo({ left: 60, top: 90, behavior: "instant" }));
    const left = await scroll();
    expect(Math.max(...left), scroller).toBeGreaterThan(0);
    await thereAndBack(key);
    await expect(box).toBeVisible();
    await page.waitForTimeout(500);
    expect(await scroll(), scroller).toEqual(left);
  }
});

test("the filter narrows the list by path and what J goes through; no match says so; Escape clears it", async ({ page }) => {
  const files = await filesOf(page, LARGE);
  await page.goto(view(LARGE));
  await shows(page, files[0]!.path);
  await page.keyboard.press("/");
  await expect(by(page, "files-filter")).toBeFocused();
  await page.keyboard.type("server TEST");
  const found = files.filter((f) => /server/i.test(f.path) && /test/i.test(f.path));
  await expect(by(page, "files-count")).toHaveText(`${found.length} of ${files.length}`);
  await page.keyboard.press("Enter");
  await shows(page, found[0]!.path);
  await page.keyboard.press("j");
  await shows(page, found[1]!.path);
  // Where it is among all of the PR's files.
  await expect(by(page, "file-place")).toHaveText(`${files.indexOf(found[1]!) + 1} of ${files.length}`);

  await page.keyboard.press("/");
  await page.keyboard.type("no such file");
  await expect(by(page, "files-none")).toHaveText("No file matches “no such file”");
  await expect(by(page, "files-count")).toHaveText(`0 of ${files.length}`);
  await shows(page, found[1]!.path);
  await page.keyboard.press("Escape");
  await expect(by(page, "files-count")).toHaveText(`${files.length} files`);
  await page.keyboard.press("Escape");
  await expect(by(page, "files-filter")).not.toBeFocused();
  await expect(open(page)).toBeVisible();
});

test("C folds the open file's folder and Shift+E every one; J still goes through the files in them", async ({ page }) => {
  const files = await filesOf(page, LARGE);
  await page.goto(view(LARGE));
  await shows(page, files[0]!.path);
  await expect(by(page, "files-folder").first()).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("c");
  await expect(by(page, "files-folder").first()).toHaveAttribute("aria-expanded", "false");
  await expect(mark(page)).toHaveAttribute("data-perf", "files-folder");
  await page.keyboard.press("c");
  await expect(mark(page)).toHaveAttribute("data-path", files[0]!.path);
  await page.keyboard.press("Shift+E");
  await expect(by(page, "files-file")).toHaveCount(0);
  await page.keyboard.press("j");
  await shows(page, files[1]!.path);
  await expect(mark(page)).toHaveAttribute("data-perf", "files-folder");
  await page.keyboard.press("Shift+E");
  await expect(mark(page)).toHaveAttribute("data-path", files[1]!.path);
});

test("files without rows say what they are, and a moved one shows itself when asked", async ({ page }) => {
  for (const [file, text] of [
    ["img/logo.png", /^Binary file, [\d.]+ (KB|bytes) → [\d.]+ (KB|bytes)$/],
    ["data/prices/prices.csv", "61,000 changed lines, too many to show"],
    ["assets/film.mp4", /^Stored in Git LFS, [\d.]+ .B → [\d.]+ .B$/],
    ["vendor/theme", /^Submodule [0-9a-f]{7} → [0-9a-f]{7}$/],
    ["scripts/build.sh", "Mode 100644 → 100755"],
  ] as const) {
    await go(page, KINDS, file);
    await expect(by(page, "file-said")).toHaveText(text);
    await expect(by(page, "file-rows")).toHaveCount(0);
  }
  // Where GitHub counts no lines, neither the bar nor the list says "+0".
  for (const file of ["img/logo.png", "scripts/build.sh", "docs/moved/guide.md"]) {
    await go(page, KINDS, file);
    await expect(mark(page)).toHaveAttribute("data-path", file);
    await expect(mark(page)).not.toContainText("+");
    await expect(by(page, "file-bar")).not.toContainText("+");
  }
  await go(page, KINDS, "docs/moved/guide.md");
  await expect(by(page, "file-said")).toHaveText("This file moved. Nothing in it changed. Show it");
  const moved = (await filesOf(page, KINDS)).find((f) => f.path === "docs/moved/guide.md")!;
  await expect(by(page, "file-path")).toHaveText(`${moved.previous} → ${moved.path}`);
  await by(page, "show-moved").click();
  await expect(open(page)).toHaveAttribute("data-state", "rows", READ);
  await expect(line(page, 1)).toBeInViewport();
  // A file with no newline at its end says so.
  await go(page, KINDS, "src/bare.txt");
  await expect(by(page, "bare").first()).toContainText("No newline at end of file");
});

test("a line over 2,000 characters is cut, and the rest comes when asked for", async ({ page }) => {
  await go(page, KINDS, "src/lib/words.json");
  const more = by(page, "line-more").first();
  await expect(more).toHaveText(/^⋯ [\d,]+ more characters$/);
  const row = page.locator('[data-perf="line"]').filter({ has: by(page, "line-more") }).first();
  const key = await row.getAttribute("data-key");
  const text = page.locator(`[data-perf="line"][data-key="${key}"] [data-text]`);
  const before = (await text.textContent())!.length;
  expect(before).toBe(2_000);
  const rest = Number(/⋯ ([\d,]+)/.exec((await more.textContent())!)![1]!.replaceAll(",", ""));
  await more.click();
  await expect.poll(async () => (await text.textContent())!.length).toBe(before + rest);
});

test("the way to a cut line's rest is in sight on both sides, and stays while there's more", async ({ page }) => {
  // The server gives a very long line's rest in pieces: this line's comes in two.
  const pieces = [{ text: "one", more: 5 }, { text: "piece", more: 0 }];
  await page.route("**/blobs/*/line/*/*", (route) => route.fulfill({ json: pieces.shift() }));
  await go(page, KINDS, "src/lib/words.json");
  for (const kind of ["removed", "added"]) {
    const more = page.locator(`[data-perf="line"][data-kind="${kind}"]`).filter({ has: by(page, "line-more") }).first().locator('[data-perf="line-more"]');
    await expect(more).toBeInViewport({ ratio: 1 });
  }
  const row = page.locator('[data-perf="line"]').filter({ has: by(page, "line-more") }).first();
  const line = page.locator(`[data-perf="line"][data-key="${await row.getAttribute("data-key")}"]`);
  const more = line.locator('[data-perf="line-more"]');
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(more).toHaveText("⋯ 5 more characters");
  await expect(more).toBeEnabled();
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(line.locator("[data-text]")).toHaveText(/onepiece$/);
  await expect(more).toHaveCount(0);
  // Nothing takes its place: the keys scroll the diff again.
  await expect(by(page, "file-pane")).toBeFocused();
});

test("a selection kept while its rows scroll away is copied whole, from the file and not the page", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await go(page, KINDS, "src/settings.ts");
  await page.keyboard.press("u");
  await expect(by(page, "gap")).toHaveCount(0);
  const file = (await filesOf(page, KINDS)).find((f) => f.path === "src/settings.ts")!;
  const { new_lines } = (await (await page.request.get(`/api/${REPO}/pulls/${KINDS}/diffs/${file.old}/${file.sha}/1`)).json()) as Diff;
  const { lines } = (await (await page.request.get(`/api/${REPO}/pulls/${KINDS}/blobs/${file.sha}/lines/1-${Math.min(new_lines!, 400)}`)).json()) as { lines: string[] };

  // From the third character of a line to the far side of the window, a wheel's worth at a time.
  const start = line(page, 5).locator("[data-text]");
  await expect(start).toHaveText(lines[4]!);
  const box = (await start.boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 200, { steps: 4 });
  await by(page, "file-pane").evaluate((p) => (p.scrollTop = 4_000));
  await expect(line(page, 210)).toBeInViewport();
  const end = line(page, 210).locator("[data-text]");
  await expect(end).toHaveText(lines[209]!, SHOWS);
  const to = (await end.boundingBox())!;
  await page.mouse.move(to.x + to.width + 40, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
  // The row it started in is still in the page, so the selection is.
  await expect(line(page, 5)).toHaveCount(1);
  await expect(line(page, 60)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+c");
  // The new file's lines as they are, and the old ones' the diff shows among them.
  await expect.poll(async () => (await clipboard(page)).split("\n").length).toBeGreaterThanOrEqual(206);
  const copied = (await clipboard(page)).split("\n");
  expect(copied[0]).toBe(lines[4]);
  expect(copied.at(-1)).toBe(lines[209]);
  let i = 4;
  for (const l of copied) if (l === lines[i]) i++;
  expect(i, "every line of the new file, in order").toBe(210);
});

test("copying a line whose rest wasn't loaded says how many were cut", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await go(page, KINDS, "src/lib/words.json");
  await expect(by(page, "line-more").first()).toBeVisible();
  await page.evaluate(() => {
    const rows = document.querySelector('[data-perf="file-rows"]')!;
    getSelection()!.selectAllChildren(rows);
  });
  await page.keyboard.press("ControlOrMeta+c");
  await expect(by(page, "copy-note")).toHaveText(/^\d+ copied lines? (is|are) cut: (it's|they're) longer than what's here$/);
});

test("copying a whole file of a million lines asks for a few pages at once, and for none after one that fails", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await go(page, HUGE, "data/readings/readings.json");
  await page.keyboard.press("u");
  await expect(by(page, "gap")).toHaveCount(0);
  let asked = 0, now = 0, most = 0;
  await page.route("**/blobs/*/lines/*", async (route) => {
    asked++;
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 50));
    now--;
    const [from, to] = /(\d+)-(\d+)$/.exec(route.request().url())!.slice(1).map(Number) as [number, number];
    if (asked > 20) await route.fulfill({ status: 404, json: {} });
    else await route.fulfill({ json: { lines: Array.from({ length: to - from + 1 }, () => "0") } });
  });
  await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('[data-perf="file-rows"]')!));
  await page.keyboard.press("ControlOrMeta+c");
  await expect(by(page, "copy-note")).toHaveText(/^Couldn't copy/, SHOWS);
  expect(most).toBe(4);
  const last = asked;
  await page.waitForTimeout(500);
  expect(asked).toBe(last);
  expect(asked).toBeLessThan(30);
});

test("a copy that waits for its lines says so until it's done, on the next file too; a newer copy takes its place", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  // No line of an opened gap comes until `release`.
  let release = () => {};
  const hold = async () => {
    const held = new Promise<void>((r) => (release = r));
    await page.unrouteAll();
    await page.route("**/blobs/*/lines/*", async (route) => (await held, await route.continue()));
    await go(page, KINDS, "src/settings.ts");
    await page.evaluate(() => navigator.clipboard.writeText("what was there before"));
    await page.keyboard.press("u");
    await expect(by(page, "gap")).toHaveCount(0);
  };
  const copyAll = async () => {
    await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('[data-perf="file-rows"]')!));
    await page.keyboard.press("ControlOrMeta+c");
  };
  const note = by(page, "copy-note");

  await hold();
  await copyAll();
  await expect(note).toHaveText(/^Copying [\d,]+ lines…$/);
  const n = /[\d,]+/.exec((await note.textContent())!)![0];
  expect(await clipboard(page)).toBe("what was there before");
  await page.keyboard.press("j");
  await expect(open(page)).not.toHaveAttribute("data-path", "src/settings.ts");
  await expect(note).toHaveText(`Copying ${n} lines…`);
  release();
  await expect(note).toHaveText(`Copied ${n} lines`, SHOWS);
  expect((await clipboard(page)).split("\n").length.toLocaleString("en")).toBe(n);

  await hold();
  await copyAll();
  await expect(note).toHaveText(`Copying ${n} lines…`);
  // Two lines that are here: they're what the clipboard has, whatever comes after.
  await page.keyboard.press("n");
  await page.evaluate(() => {
    const texts = [...document.querySelectorAll('[data-perf="line"]:is([data-kind="added"], [data-kind="removed"]) [data-text]')].filter((t) => t.textContent !== "");
    getSelection()!.setBaseAndExtent(texts[0]!, 0, texts[1]!, texts[1]!.childNodes.length);
  });
  await page.keyboard.press("ControlOrMeta+c");
  await expect(note).toHaveCount(0);
  const newer = await clipboard(page);
  expect(newer).not.toBe("what was there before");
  const came = page.waitForResponse((r) => /\/blobs\/.+\/lines\//.test(r.url()));
  release();
  await came;
  await page.waitForTimeout(1_000);
  expect(await clipboard(page)).toBe(newer);
  await expect(note).toHaveCount(0);

  // One under way as the reader leaves the view ends with it: what's copied elsewhere stays.
  await hold();
  await copyAll();
  await expect(note).toHaveText(`Copying ${n} lines…`);
  await page.keyboard.press("p");
  await expect(by(page, "pull-tabs")).toBeVisible();
  await page.evaluate(() => navigator.clipboard.writeText("copied in the panel"));
  const late = page.waitForEvent("requestfinished", (r) => /\/blobs\/.+\/lines\//.test(r.url()));
  release();
  await late;
  await page.waitForTimeout(1_000);
  expect(await clipboard(page)).toBe("copied in the panel");
});

test("the diff is a table that says how many rows it has and what each row is", async ({ page }) => {
  await go(page, KINDS, "src/settings.ts");
  const table = page.getByRole("table", { name: "Diff of src/settings.ts" });
  await expect(table).toHaveAttribute("aria-rowcount", (await by(page, "file-rows").getAttribute("data-rows"))!);
  const added = page.locator('[data-perf="line"][data-kind="added"]').first();
  const n = (await added.locator('[data-line^="R"]').textContent())!.trim();
  await expect(added.getByRole("rowheader")).toHaveAccessibleName(`added, line ${n}`);
  await expect(added).toHaveAttribute("aria-rowindex", /^\d+$/);
  await expect(page.locator('[data-perf="line"][data-kind="removed"]').first().getByRole("rowheader")).toHaveAccessibleName(/^removed, line \d+$/);
  await expect(page.getByRole("tree", { name: "Files by folder" })).toBeVisible();
});

test("a file of a million lines scrolls to its end, and N reaches its changes", async ({ page }) => {
  test.setTimeout(240_000);
  await go(page, HUGE, "data/readings/readings.json");
  await page.keyboard.press("n");
  await expect(page.locator('[data-perf="line"][data-here]')).toBeInViewport();
  await page.keyboard.press("u");
  await expect(by(page, "gap")).toHaveCount(0);
  await page.keyboard.press("End");
  await expect(line(page, 1_012_002)).toBeInViewport(SHOWS);
  await expect(line(page, 1_012_002).locator("[data-text]")).toHaveText("]", SHOWS);
  await page.keyboard.press("Shift+N");
  await expect(page.locator('[data-perf="line"][data-here]')).toBeInViewport();
  expect(await page.locator('[data-perf="line"]').count()).toBeLessThan(200);
});

/** Takes Contents from AdvanGrid's installation, or gives it back. */
const permission = (what: "withhold" | "grant") => devCtl(["fake", "permission", OWNER, what, "contents"]);

test("a failing file says so after its retries, with Retry; a slow one says what it waits for in a block as tall as its rows, and comes", async ({ page }) => {
  // A moved file nothing changed in: beghu reads it only when it's asked for, and forgets it with
  // the rest of the code when Contents goes.
  const file = "docs/moved/guide.md";
  await go(page, KINDS, file);
  try {
    permission("withhold");
    await expect(by(page, "missing")).toBeVisible(NOTICED);
    permission("grant");
    await expect(by(page, "missing")).toHaveCount(0, READ);
    await go(page, KINDS, "src/settings.ts");
    await go(page, KINDS, file);
    await expect(by(page, "show-moved")).toBeVisible(READ);
    devCtl(["fake", "git", "fail", "1000"]);
    await by(page, "show-moved").click();
    await expect(by(page, "file-waits")).toHaveText(/^GitHub is slow to send this file, retrying \([2-5] of 5\)$/, SHOWS);
    await expect(by(page, "file-said").filter({ hasText: "Couldn't" })).toHaveText(/^Couldn't load this file's diff: .+ · Retry$/, READ);
    // The rest of the page is there to go on with.
    await expect(by(page, "files-count")).toBeVisible();
    await expect(by(page, "end-next")).toBeVisible();

    devCtl(["fake", "clear"]);
    devCtl(["fake", "git", "latency", "3000"]);
    await by(page, "file-retry").click();
    await expect(by(page, "file-waits")).toHaveText("Loading from GitHub…", SHOWS);
    expect((await by(page, "file-blank").boundingBox())!.height).toBeGreaterThan(100);
    await expect(open(page)).toHaveAttribute("data-state", "rows", READ);
    await expect(by(page, "file-waits")).toHaveCount(0);
  } finally {
    devCtl(["fake", "clear"]);
    permission("grant");
  }
});

test("a push while a file is read leaves the page as it was and says the file changed; the list follows", async ({ page }) => {
  const before = await filesOf(page, TYPICAL);
  await page.goto(view(TYPICAL));
  await shows(page, before[0]!.path);
  devCtl(["fake", "push", `${REPO}#${TYPICAL}`, "--files", String(before.length)]);
  const changed = by(page, "file-changed");
  await expect(changed).toHaveText("This file changed · Reload it", READ);
  const reloaded = page.waitForResponse((r) => r.url().includes("/diffs/") && r.ok());
  await changed.getByRole("button").click();
  await expect(changed).toHaveCount(0);
  await reloaded.catch(() => undefined);
  await shows(page, before[0]!.path);
  const now = (await filesOf(page, TYPICAL)).find((f) => f.path === before[0]!.path)!;
  expect(now.sha).not.toBe(before[0]!.sha);
});

test("without Contents the list stays and says why there are no diffs, each file leading to its diff on GitHub; an approval brings them back, or says GitHub fails", async ({ page }) => {
  const files = await filesOf(page, TYPICAL);
  await page.goto(view(TYPICAL));
  await shows(page, files[0]!.path);
  try {
    // The list comes again, without the old files' names.
    const again = page.waitForResponse((r) => new RegExp(`/pulls/${TYPICAL}/files/`).test(r.url()) && r.ok(), NOTICED);
    permission("withhold");
    await expect(by(page, "missing")).toHaveText("beghu can't read this repo's code yet. An owner of AdvanGrid approves it on GitHub ↗", NOTICED);
    expect(JSON.stringify(await (await again).json())).not.toContain('"old":');
    // The open file is as it was, and nothing says it changed.
    await page.waitForTimeout(500);
    await expect(by(page, "file-rows")).toBeVisible();
    await expect(by(page, "file-changed")).toHaveCount(0);
    const row = by(page, "files-file").nth(1);
    await expect(row).toHaveAttribute("href", new RegExp(`^https://github.com/${REPO}/pull/${TYPICAL}/files#diff-[0-9a-f]{64}$`));
    await page.keyboard.press("j");
    await expect(open(page)).toHaveAttribute("data-path", files[1]!.path);
    await expect(by(page, "diff-on-github")).toHaveText("See this file's diff on GitHub ↗");
    await expect(by(page, "diff-on-github")).toHaveAttribute("href", (await row.getAttribute("href"))!);
    // GitHub fails as beghu reads the code again: one error over the list, which stays.
    devCtl(["fake", "git", "fail", "1000"]);
    permission("grant");
    await expect(by(page, "trees-failed")).toHaveText("Couldn't read these files from GitHub · Retry", READ);
    await expect(by(page, "missing")).toHaveCount(0);
    await expect(by(page, "files-file").first()).toBeVisible();
    devCtl(["fake", "clear"]);
    await by(page, "trees-failed").getByRole("button").click();
    await expect(open(page)).toHaveAttribute("data-state", "rows", READ);
    await expect(by(page, "trees-failed")).toHaveCount(0);
  } finally {
    devCtl(["fake", "clear"]);
    permission("grant");
  }
});

test("both themes: a diff's added and removed lines take their tokens' halves", async ({ page }) => {
  const tokens = readFileSync(fileURLToPath(new URL("../src/tokens.stylex.ts", import.meta.url)), "utf8");
  /** A token's half as the browser writes it: `rgba(207, 34, 46, 0.08)`. */
  const half = (name: string, i: number) => {
    const [r, g, b, a] = new RegExp(`\\n  ${name}: "light-dark\\(rgb\\((.+?)\\), rgb\\((.+?)\\)\\)"`).exec(tokens)!.slice(1)[i]!.match(/[\d.]+/g)!.map(Number);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  };
  for (const [i, scheme] of (["light", "dark"] as const).entries()) {
    await page.emulateMedia({ colorScheme: scheme });
    await go(page, KINDS, "src/settings.ts");
    await expect(page.locator('[data-perf="line"][data-kind="added"]').first()).toHaveCSS("background-color", half("diffAddBg", i));
    await expect(page.locator('[data-perf="line"][data-kind="removed"]').first()).toHaveCSS("background-color", half("diffDelBg", i));
  }
});
