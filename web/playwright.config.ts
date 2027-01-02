// The browser suite: full Chromium (new headless mode) against a running `./dev-ctl` stack in
// fixture mode, and WebKit for the phone specs (`phone-webkit`, iOS Safari's stand-in).
// Start it first (`./dev-ctl start --scale 1k`); BEGHU_APP_URL points at its app
// (default http://localhost:5173, or set DEV_APP_PORT as for ./dev-ctl).
import { defineConfig, devices, type PlaywrightTestOptions, type PlaywrightWorkerOptions, type Project } from "@playwright/test";

const app = process.env.BEGHU_APP_URL ?? `http://localhost:${process.env.DEV_APP_PORT ?? 5173}`;
/** The same app over https, for WebKit to sign in to (e2e/https-front.ts): on a port of its own beside the app's. */
const frontPort = Number(process.env.DEV_FRONT_PORT ?? Number(new URL(app).port || 80) + 270);
const front = `https://localhost:${frontPort}`;

/** The projects, each on full Chromium's channel unless it runs on `other`'s engine. */
function chromiumBut(other: string, projects: Project<PlaywrightTestOptions, PlaywrightWorkerOptions>[]): Project<PlaywrightTestOptions, PlaywrightWorkerOptions>[] {
  return projects.map((p) => (p.use?.browserName === other ? p : { ...p, use: { channel: "chromium", ...p.use } }));
}

export default defineConfig({
  testDir: "e2e",
  // Waits for the stack, and has Vite compile the app before the first test (e2e/global-setup.ts).
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["./e2e/webkit-ran.ts"], ...(process.env.CI ? [["html", { open: "never" }] as const] : [])],
  webServer: { command: `node e2e/https-front.ts ${frontPort}`, url: `${front}/__front`, ignoreHTTPSErrors: true, stdout: "ignore", stderr: "pipe" },
  use: {
    baseURL: app,
    trace: "retain-on-failure",
  },
  // Full Chromium rather than the headless shell, in every project but WebKit's: a project's
  // `channel: undefined` doesn't undo a shared one, so it's set per project.
  projects: chromiumBut("webkit", [
    { name: "browser", testIgnore: /(live|held|held-restore|held-detail|relationships|relationship-writes|tree|focus|writes|edits|markdown-style|media|diff|pickers|repos|sync|prs|pull-facts|pull-tabs|pull-code|checks|files|colours|analyse|pr-view|canvas|purposes|path|order|phone|pages|touch|lost-access|moves|create|roles|prefs|deploy)\.spec\.ts$/ },
    // The specs that edit (live.spec.ts with held.spec.ts, held-restore.spec.ts and held-detail.spec.ts,
    // relationships.spec.ts with relationship-writes.spec.ts, tree.spec.ts and focus.spec.ts, writes.spec.ts with
    // markdown-style.spec.ts, edits.spec.ts, media.spec.ts and diff.spec.ts, pickers.spec.ts, repos.spec.ts,
    // sync.spec.ts, prs.spec.ts, lost-access.spec.ts, moves.spec.ts and create.spec.ts): their
    // edits reach every signed-in tab, push refetches and reorder the list; writes.spec.ts sets
    // faults for the whole stack, and repos.spec.ts slows GraphQL (the read-backs' too) and
    // installs the App, which has every account re-read its repos; sync.spec.ts marks accounts for
    // a resync and sweeps their repos; prs.spec.ts edits PRs and links them to issues;
    // lost-access.spec.ts revokes and disconnects an account; moves.spec.ts deletes and transfers
    // issues; create.spec.ts makes issues and archives a repo. So they run once the rest are done,
    // one after the other, never beside anything else.
    //
    // Their tests wait on outside edits (Fake GitHub's webhook, then the server's mirror write) on
    // top of their own steps, and a test's cleanup waits for its close to land: one delivery's
    // apply took 11 s while the disk was stalled. So they get 60 s rather than 30.
    //
    // live (with held, held-restore and held-detail), relationships and repos watch what every tab shares (the
    // list's order, its top rows) and so run on one worker, `--repeat-each` copies included.
    // writes.spec.ts is safe side by side, and so are markdown-style.spec.ts, edits.spec.ts,
    // media.spec.ts, diff.spec.ts and pickers.spec.ts: their tests claim their own issues and take a lock for
    // stack-wide state (claims.ts).
    { name: "live", testMatch: /\/(live|held|held-restore|held-detail)\.spec\.ts$/, dependencies: ["browser"], timeout: 60_000, workers: 1 },
    { name: "relationships", testMatch: /\/(relationships|relationship-writes|tree|focus)\.spec\.ts$/, dependencies: ["live"], timeout: 60_000, workers: 1 },
    { name: "writes", testMatch: /\/(writes|markdown-style|edits|media|diff)\.spec\.ts$/, dependencies: ["relationships"], timeout: 60_000 },
    { name: "pickers", testMatch: /pickers\.spec\.ts$/, dependencies: ["writes"], timeout: 60_000 },
    { name: "repos", testMatch: /repos\.spec\.ts$/, dependencies: ["pickers"], workers: 1 },
    { name: "sync", testMatch: /sync\.spec\.ts$/, dependencies: ["repos"], timeout: 60_000 },
    // prs.spec.ts edits PRs and links them to issues, whose panels other specs read.
    { name: "prs", testMatch: /prs\.spec\.ts$/, dependencies: ["sync"], timeout: 60_000, workers: 1 },
    // pull-facts.spec.ts pushes to PRs of AdvanGrid/beghu, and has Fake GitHub fail their reads.
    { name: "pull-facts", testMatch: /pull-facts\.spec\.ts$/, dependencies: ["prs"], timeout: 90_000, workers: 1 },
    // pull-tabs.spec.ts pushes to the same PRs, and edits their descriptions.
    { name: "pull-tabs", testMatch: /pull-tabs\.spec\.ts$/, dependencies: ["pull-facts"], timeout: 90_000, workers: 1 },
    // pull-code.spec.ts has AdvanGrid withhold Contents, which takes the repo's code out of every
    // tab, and grant it again.
    { name: "pull-code", testMatch: /pull-code\.spec\.ts$/, dependencies: ["pull-tabs"], timeout: 180_000, workers: 1 },
    // checks.spec.ts moves PRs' checks, pushes to one, and has AdvanGrid withhold Checks and Commit
    // statuses, and grant them again.
    { name: "checks", testMatch: /\/checks\.spec\.ts$/, dependencies: ["pull-code"], timeout: 90_000, workers: 1 },
    // files.spec.ts slows and fails GitHub's git for every tab, pushes to a PR, and withholds
    // Contents as pull-code.spec.ts does; colours.spec.ts reads the same PRs.
    { name: "files", testMatch: /\/(files|colours)\.spec\.ts$/, dependencies: ["checks"], timeout: 180_000, workers: 1 },
    // analyse.spec.ts edits PRs' bodies and pushes to them, which moves them in every tab's list.
    { name: "analyse", testMatch: /analyse\.spec\.ts$/, dependencies: ["files"], timeout: 60_000, workers: 1 },
    // pr-view.spec.ts uploads analyses of AdvanGrid/beghu#191 through ./dev-ctl, which moves the PR
    // between its recorded heads on Fake GitHub, to the top of every tab's list; and uses up
    // ilze-k's first analysis of it.
    { name: "pr-view", testMatch: /pr-view\.spec\.ts$/, dependencies: ["analyse"], timeout: 90_000, workers: 1 },
    // canvas.spec.ts reads tomsj's analysis of #191, which pr-view.spec.ts's uploads move to the
    // top of every tab's list; it changes nothing of the stack's.
    { name: "canvas", testMatch: /canvas\.spec\.ts$/, dependencies: ["pr-view"], timeout: 60_000, workers: 1 },
    // purposes.spec.ts reads tomsj's analysis of #191 (cases served on the way in) and uploads the
    // 3× tile for tomsj (#9003), which moves that PR to the top of every tab's list.
    { name: "purposes", testMatch: /purposes\.spec\.ts$/, dependencies: ["canvas"], timeout: 60_000, workers: 1 },
    // path.spec.ts reads tomsj's analysis of #191 (cases served on the way in), and order.spec.ts
    // the same (v1 served on the way in); neither changes anything of the stack's, so they run
    // beside each other, the phone's and lost-access, and moves waits for them all.
    { name: "path", testMatch: /\/path\.spec\.ts$/, dependencies: ["purposes"], timeout: 60_000, workers: 1 },
    { name: "order", testMatch: /\/order\.spec\.ts$/, dependencies: ["purposes"], timeout: 60_000, workers: 1 },
    { name: "lost-access", testMatch: /lost-access\.spec\.ts$/, dependencies: ["purposes"], timeout: 60_000 },
    // Pages (#261) and the PR view on a phone (#186), at iPhone 13's size with touch: pages.spec.ts
    // and phone.spec.ts in Chromium's mobile emulation, and again in WebKit (iOS Safari's engine),
    // on the stack's https front: WebKit sends the session's Secure cookies to nothing less. And
    // touch at desktop width, touch.spec.ts, in Chromium (its touch events are DevTools'). Each
    // only reads the stack's data, beside path and order.
    { name: "phone", testMatch: /\/(phone|pages)\.spec\.ts$/, dependencies: ["purposes"], timeout: 60_000, workers: 1, use: { viewport: devices["iPhone 13"].viewport, isMobile: true, hasTouch: true } },
    { name: "phone-webkit", testMatch: /\/(phone|pages)\.spec\.ts$/, dependencies: ["purposes"], timeout: 60_000, workers: 1, use: { ...devices["iPhone 13"], browserName: "webkit", baseURL: front, ignoreHTTPSErrors: true } },
    { name: "touch", testMatch: /\/touch\.spec\.ts$/, dependencies: ["purposes"], timeout: 60_000, workers: 1, use: { hasTouch: true } },
    // Deletes and transfers fixture issues for good (until `./dev-ctl reset`), and renames a
    // label every tab shows: alone, after the rest but create and prefs.
    { name: "moves", testMatch: /moves\.spec\.ts$/, dependencies: ["lost-access", "path", "order", "phone", "phone-webkit", "touch"], timeout: 60_000, workers: 1 },
    // Makes new issues, which every tab's lists take in, and archives a repo, which changes what
    // every tab's create form offers: after the rest but prefs, alone.
    { name: "create", testMatch: /create\.spec\.ts$/, dependencies: ["moves"], timeout: 60_000, workers: 1 },
    // Changes ilze-k's roles, archives a repo and locks issues, which every tab of hers, and every
    // tab on that repo, sees: after create, alone.
    { name: "roles", testMatch: /roles\.spec\.ts$/, dependencies: ["create"], timeout: 60_000, workers: 1 },
    // Changes tomsj's keymap and comment order, which every other spec relies on: after the
    // others, alone.
    { name: "prefs", testMatch: /prefs\.spec\.ts$/, dependencies: ["roles"], workers: 1 },
    // Deploys new builds (./dev-ctl deploy), restarting the server every other spec's tabs use:
    // last, alone. It puts the server back on build `dev` when it's done.
    { name: "deploy", testMatch: /deploy\.spec\.ts$/, dependencies: ["prefs"], workers: 1 },
  ]),
});
