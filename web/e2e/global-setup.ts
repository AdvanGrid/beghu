// Before any test: the stack is up, and Vite has compiled the app once.
//
// Vite compiles each module on its first request, and only then. On a fresh `./dev-ctl start`
// every worker's first page load waited on the same compiles (17 s for one load on a loaded
// machine, the panel's code later still), so the first tests to run failed on budgets meant for
// the app, not for the compiler. Loading the list, an issue and every lazily loaded module here
// leaves only warm loads for the tests.
import { chromium, type Page } from "@playwright/test";
import { resetClaims } from "./claims";
import { APP, control, status } from "./stack";

const READY_WITHIN_MS = 120_000;

/** Waits for the stack to be ready and every process to answer; throws if it isn't running. */
async function ready(): Promise<void> {
  const deadline = Date.now() + READY_WITHIN_MS;
  for (;;) {
    let s;
    try {
      s = status();
    } catch {
      throw new Error("the ./dev-ctl stack isn't running: start it with ./dev-ctl start --scale 1k");
    }
    if (s.phase === "ready" && s.up.app && s.up.server && s.up.fake) return;
    if (Date.now() > deadline) throw new Error(`the ./dev-ctl stack isn't ready: ${JSON.stringify(s)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Follows `page`, to say where it stopped: its address, what it's still waiting for, and what it said. */
function follow(page: Page): () => string {
  const waiting = new Map<object, string>();
  const said: string[] = [];
  page.on("request", (r) => waiting.set(r, `${r.method()} ${r.url()} (${r.resourceType()}, sent ${new Date().toISOString()})`));
  page.on("requestfinished", (r) => waiting.delete(r));
  page.on("requestfailed", (r) => {
    waiting.delete(r);
    said.push(`failed: ${r.method()} ${r.url()}: ${r.failure()?.errorText}`);
  });
  page.on("console", (m) => said.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => said.push(`thrown: ${e.stack ?? e.message}`));
  return () => [`the page is at ${page.url()}`, "waiting for:", ...waiting.values(), "it said:", ...said.slice(-50)].join("\n  ");
}

export default async function globalSetup(): Promise<void> {
  // No test is running yet: last run's claims and locks are gone with it.
  resetClaims();
  await ready();
  // A push runs no checks here: a PR's move only when a test moves them.
  await control("PUT", "/checks", { auto: false, hold: false });
  const browser = await chromium.launch({ channel: "chromium" });
  const page = await browser.newPage({ baseURL: APP });
  const stopped = follow(page);
  try {
    page.setDefaultTimeout(READY_WITHIN_MS);
    await page.goto("/auth/login?login=tomsj");
    await page.waitForURL((u) => u.pathname === "/issues");
    // The first issue row (a PR's icon carries data-pr-status): a PR has no composer.
    const row = page.locator('[data-perf="row"]:not(:has([data-pr-status]))').first();
    const href = new URL((await row.getAttribute("href"))!, APP).pathname;
    // An issue, with its panel and the composer, both loaded lazily.
    await page.goto(href);
    await page.locator('[data-perf="detail"]').waitFor();
    await page.locator('[data-perf="composer"] textarea').waitFor();
    // The other lazily loaded modules, with everything they import.
    await page.evaluate(() =>
      Promise.all(["/src/ListCard.tsx", "/src/Suggestions.tsx", "/src/RepoPicker.tsx", "/src/Importing.tsx", "/src/Pickers.tsx", "/src/Prefs.tsx"].map((m) => import(m))),
    );
  } catch (e) {
    console.error(`the setup stopped: ${stopped()}`);
    throw e;
  } finally {
    await browser.close();
  }
}
