// What beghu reads of a repo's code (#262), as a PR's panel shows it: every commit with its lines,
// however many GitHub lists, and what stands in their place while the installation doesn't let
// beghu read code, from the withdrawal to the approval, without a reload.
//
// It takes Contents from AdvanGrid's installation and gives it back, which every tab on its repos
// sees, so it runs on its own after pull-tabs.spec.ts (playwright.config.ts).
import { expect, type Page } from "@playwright/test";
import { devCtl } from "./stack";
import { test } from "./test";

test.describe.configure({ mode: "default" });

const OWNER = "AdvanGrid";
const REPO = `${OWNER}/beghu`;
/** The state PRs (`./dev-ctl fake prs`): 332 files in 289 commits; and 7 files. */
const LARGE = 9101;
const TYPICAL = 9102;

const SHOWS = { timeout: 20_000 };
/** beghu notices a withdrawal as it next asks git for something: every 25 s, while a tab is open. */
const NOTICED = { timeout: 60_000 };
/** The repo's history and its open PRs' code, read again on a loaded machine. */
const READ = { timeout: 90_000 };

type Pull = { commits: number; commits_digest: string; missing?: unknown; reading?: string; last_commits: { additions?: number; deletions?: number }[] };
type Commit = { sha: string; additions?: number; deletions?: number };

const by = (page: Page, perf: string) => page.locator(`[data-perf="${perf}"]`);
const pullOf = async (page: Page, number: number) => ((await (await page.request.get(`/api/at/${REPO}/${number}`)).json()) as { pull: Pull }).pull;
const commitsOf = async (page: Page, number: number) =>
  ((await (await page.request.get(`/api/${REPO}/pulls/${number}/commits/${(await pullOf(page, number)).commits_digest}`)).json()) as { commits: Commit[] }).commits;

/** "+12 −3", as a commit's lines read. */
const lines = (c: { additions?: number; deletions?: number }) =>
  [c.additions || !c.deletions ? `+${c.additions!.toLocaleString("en")}` : "", c.deletions ? `−${c.deletions.toLocaleString("en")}` : ""].filter(Boolean).join(" ");

const permission = (what: "withhold" | "grant" | "pending") => devCtl(["fake", "permission", OWNER, what, "contents"]);

async function open(page: Page, number: number): Promise<void> {
  await page.goto(`/${REPO}/pull/${number}`);
  await expect(by(page, "pull-totals")).toBeVisible(SHOWS);
  await expect(by(page, "pull-waiting")).toHaveText("", SHOWS);
}

/** The history and every commit's lines are read. */
const read = (page: Page, number: number) =>
  expect
    .poll(async () => {
      const p = await pullOf(page, number);
      return p.missing === undefined && p.reading === undefined && p.last_commits.every((c) => c.additions !== undefined);
    }, READ)
    .toBe(true);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/auth/login?login=tomsj");
  await page.waitForURL((u) => u.pathname === "/issues");
});

test("every commit of PR 191 is listed with its lines, the newest first", async ({ page }) => {
  await read(page, LARGE);
  await open(page, LARGE);
  const newest = (await commitsOf(page, LARGE)).reverse();
  expect(newest.length).toBeGreaterThanOrEqual(289);
  // The Brief's last three have them too.
  for (const i of [0, 1, 2]) await expect(by(page, "last-commit").nth(i)).toContainText(lines(newest[i]!));
  await page.keyboard.press("4");
  await expect(by(page, "commit-list")).toHaveAttribute("data-rows", String(newest.length), SHOWS);
  const row = (c: Commit) => page.locator(`[data-perf="commit-list"] [data-row="${c.sha}"]`);
  for (const c of newest.slice(0, 5)) await expect(row(c)).toContainText(lines(c));
  // The last one is the PR's first commit, past what GitHub lists, and nothing says there's more.
  await by(page, "detail").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(row(newest.at(-1)!)).toBeInViewport();
  await expect(row(newest.at(-1)!)).toContainText(lines(newest.at(-1)!));
  await expect(by(page, "listed-only")).toHaveCount(0);
});

test("Contents withheld takes the panel through its missing state, and an approval brings the commits back, without a reload", async ({ page, context }) => {
  const missing = by(page, "missing");
  const settings = new RegExp(`/organizations/${OWNER}/settings/installations/\\d+$`);
  await read(page, LARGE);
  await open(page, LARGE);
  await page.keyboard.press("4");
  const { commits } = await pullOf(page, LARGE);
  await expect(by(page, "commit-list")).toHaveAttribute("data-rows", String(commits), SHOWS);
  // Gone if the page loads again.
  await page.evaluate(() => void ((window as unknown as { still: boolean }).still = true));
  const picker = await context.newPage();
  await picker.goto("/repos");
  await expect(by(picker, "pick-repo").first()).toBeVisible();
  await expect(by(picker, "owner-waiting")).toHaveCount(0);
  try {
    permission("withhold");
    await expect(missing).toHaveText("beghu can't read this repo's code yet. An owner of AdvanGrid approves it on GitHub ↗", NOTICED);
    await expect(missing.getByRole("link")).toHaveAttribute("href", settings);
    // The commits are GitHub's own list now.
    await expect(by(page, "commit-list")).toHaveAttribute("data-rows", "250", SHOWS);
    await expect(by(page, "listed-only")).toHaveText(`GitHub lists only the newest 250 of the ${commits} commits · See them on GitHub ↗`);
    await expect(by(page, "commit").first()).not.toContainText("+");
    // Files says the same over its list, which GitHub's API still gives.
    await page.keyboard.press("2");
    await expect(missing).toBeVisible();
    await expect(by(page, "folder").first()).toBeVisible(SHOWS);
    // The picker marks the owner, and no other.
    await expect(by(picker, "owner-waiting")).toHaveText("Waiting for approval of beghu's new permissions ↗", SHOWS);
    await expect(by(picker, "owner-waiting")).toHaveAttribute("href", settings);
    await expect(by(picker, "owner-waiting")).toHaveAttribute("data-owner", OWNER);

    await page.keyboard.press("4");
    await expect(by(page, "commit-list")).toBeVisible();
    // Slow enough to see the code being read.
    devCtl(["fake", "git", "latency", "1500"]);
    permission("grant");
    await expect(by(page, "reading-code")).toHaveText("Reading this repo's code for the first time…", SHOWS);
    await expect(missing).toHaveCount(0);
    await expect(by(page, "commit-list")).toBeVisible();
    devCtl(["fake", "git", "latency", "0"]);
    await expect(by(page, "commit-list")).toHaveAttribute("data-rows", String(commits), READ);
    await expect(by(page, "reading-code")).toHaveCount(0, READ);
    await expect(by(page, "commit").first()).toContainText(/[+−]\d/, READ);
    await expect(by(page, "listed-only")).toHaveCount(0);
    await expect(by(picker, "owner-waiting")).toHaveCount(0, SHOWS);
    expect(await page.evaluate(() => (window as unknown as { still?: boolean }).still)).toBe(true);
  } finally {
    devCtl(["fake", "git", "latency", "0"]);
    permission("grant");
    await read(page, LARGE);
  }
});

// The server says an App doesn't ask only of its own App, which takes a restart or a withdrawal
// from every installation, and nothing says a role is too low until the merge controls: the answer
// is given its cause on the way in.
for (const [who, cause, text] of [
  ["app", { permission: "Contents", cause: { who: "app" } }, "This beghu's GitHub App doesn't ask for Contents. Whoever runs this beghu adds it."],
  ["person", { permission: "Contents", cause: { who: "installation", owner: "tomsj", personal: true, url: "https://github.com/settings/installations/1" } }, "beghu can't read this repo's code yet. tomsj approves it on GitHub ↗"],
  ["role", { cause: { who: "role", says: "You can't merge in this repo" } }, "You can't merge in this repo"],
] as const) {
  test(`the missing state says who can change it: ${who}`, async ({ page }) => {
    await page.route("**/api/{at/**,issues/*}", async (route) => {
      const res = await route.fetch();
      const detail = (await res.json()) as { pull?: object | null };
      if (detail.pull) Object.assign(detail.pull, { missing: cause });
      await route.fulfill({ response: res, json: detail });
    });
    await open(page, TYPICAL);
    // The Brief is about the PR: nothing's missing from it.
    await expect(by(page, "missing")).toHaveCount(0);
    for (const key of ["2", "4"]) {
      await page.keyboard.press(key);
      await expect(by(page, "missing")).toHaveText(text);
    }
  });
}
