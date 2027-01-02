# AGENTS.md

beghu v1 is being built to the spec in issue #86, the PR view to the spec in issue #174 and
its sub-issues, and the PR controls to the spec in issue #226 and its sub-issues. Read
`CONTEXT.md` for the glossary and use its terms.

## Running the app

Run `./dev-ctl help` to learn how to start, stop and inspect the dev stack. `./dev-ctl start` runs
Fake GitHub, the server and Vite in the background in fixture mode (50k issues by default), with
no GitHub account. Read the logs with `./dev-ctl logs` and `./dev-ctl grep`; avoid `logs -f`,
which never exits. `./dev-ctl` is TypeScript run directly by Node (23.6 or newer).

The server's crate and binary are `beghu-server` (`cargo test -p beghu-server`). `beghu` is the
CLI (`crates/cli`): `./dev-ctl cli <args…>` runs it against the stack, and `./dev-ctl login
<user>` signs it in as well as printing the browser's sign-in URL.

## Checks

CI runs all of these; run them before you commit:

- `cargo fmt --all --check` (fix with `cargo fmt --all`)
- `cargo build --workspace --all-targets --locked`, which also runs the build-time SQL check
- `cargo clippy --workspace --all-targets --locked -- -D warnings -D clippy::disallowed_methods`
- `cargo test --workspace --locked`
- `npm --prefix tools/dev-ctl ci --ignore-scripts && npm --prefix tools/dev-ctl run typecheck` after
  changing `./dev-ctl`
- `npm --prefix perf/harness ci --ignore-scripts && npm --prefix perf/harness run typecheck && npm --prefix perf/harness test`
  after changing the perf harness
- `./dev-ctl perf` after changing the server or the web app (about a minute once main is built,
  longer on a busy host:
  this tree against local `main`, failing at more than 10% slower), and `./dev-ctl perf --full`
  (CI's five suites at their absolute limits) before a PR. CI's `perf` check runs the suites on
  every PR that touches them and comments the table. The `sync` suite counts what a push, a
  run of 30 checks and a selected PR ask of GitHub, and what reading PRs costs in disk, memory and other users' time
- In `web/`: `npm ci --ignore-scripts`, then `npm run typecheck`, `npm run lint` (StyleX's rules and the colour,
  `class`/`style` and CSS-import rules in `eslint-rules.js`), `npm run test:lint` (those rules',
  the highlight.js output reader's and our layout's rules' Node tests) and
  `npx vite build` (which also prerenders the public site, `web/site/`, in its own Node process)
- `cargo test` regenerates `web/src/bindings/` (the server's wire types, through ts-rs): commit it
  with the Rust change
- `cargo run -p fixture --bin pr-fixtures -- layout` after changing the tiler or the recorded
  analysis: it rewrites the layout suite's committed graphs (`fixtures/pr-view/layout/`), which
  `cargo test -p fixture` holds to the tiler's output
- `cargo run -p analysis-fixtures -- check` after changing the analysis crate or anything in
  `fixtures/pr-view/` (CI's `pr-view-fixtures` job): the full validator, snippet check included,
  on every committed recording and case against the real commits, read by SHA from this clone.
  The recordings (`fixtures/pr-view/beghu-<n>/`) are written by `./dev-ctl analysis record` and
  never edited by hand; `cargo test -p analysis-fixtures` (the coverage test) says which feature
  needs a hand-written case in `fixtures/pr-view/cases/`, and which case a recording now covers
- npm installs run no install scripts: always `npm ci --ignore-scripts` (CI, the `Dockerfile`
  and `./dev-ctl` do). After changing a lockfile, `npm audit signatures` in that directory checks
  the packages' registry signatures, as CI does. A new package that needs its install script is
  a decision for the owner, not a dropped flag
- After adding or updating a Rust dependency (`cargo install --locked cargo-deny cargo-vet` once):
  `cargo deny --locked check` (`deny.toml`: RustSec advisories, the licence allowlist, crates.io
  only) and `cargo vet --locked`. A crate or version cargo-vet hasn't seen needs an audit
  (`cargo vet certify`) or an exemption (`cargo vet add-exemption`) in `supply-chain/`; try
  `cargo vet suggest` first, and never `cargo vet regenerate` to make the check pass
- After changing a workflow: `uvx zizmor --min-severity medium .github/workflows` (CI's `zizmor`
  job) and `actionlint`. Pin every `uses:` to a full commit SHA with its version in a comment
  (`uses: owner/action@<40-hex sha> # v1.2.3`), and give each checkout
  `persist-credentials: false`. `publish.yml`'s file name and its push-to-`main` trigger are what
  deployers verify the image against (`docs/deploy.md`, "The published image"): don't rename it
  or add a trigger
- The browser suite, against a running stack: `./dev-ctl start --scale 1k`, then
  `npm --prefix web run e2e` (set `DEV_APP_PORT` as for `./dev-ctl` if you changed it). It runs in
  Chromium, and the specs of the pages below 900 px (`pages.spec.ts`) and of the PR view on a phone
  (`phone.spec.ts`) also in WebKit (`phone-webkit`, iOS Safari's stand-in):
  `npx playwright install --with-deps chromium webkit` in `web/`, as CI does. WebKit sends the
  session's Secure cookies to https only, so Playwright starts an HTTPS front to the stack for it
  (`web/e2e/https-front.ts`, with `openssl`), on the app's port + 270 or `DEV_FRONT_PORT`. The
  run's last lines say how many of its specs WebKit ran; in CI, none passing fails the job. A host
  without WebKit's system libraries runs these specs in Chromium's mobile emulation (`phone`) and
  leaves `phone-webkit` to CI. A real iPhone (Safari) and Android phone, in both themes, stay a
  manual check: on the PR view's build checklist (#186), and for the pages (#261) opening and
  closing an issue and a PR (the button, the phone's Back), swiping between a PR's tabs, a comment
  typed with the on-screen keyboard up, and a turn of the phone with it half-written

## Rules

- **SQL lives only in the database crates**: `crates/sqlcheck`, `crates/dbrt`, `crates/mirror-db`,
  `crates/control-db`, `crates/repo-db` (each repo's store of its PRs' code), `crates/fake-db`
  (Fake GitHub's truth) and `crates/analysis-db` (each
  account's analysis runs and analyses, migrated in place only). Add a named query to a schema
  crate's `queries/` (or a migration to its `migrations/`) and call the function the build
  generates for it. Clippy fails on rusqlite `prepare`/`execute`/`query_*`/`pragma*` anywhere
  else.
- **`crates/git-fetch` is beghu's git client** (protocol v2 over HTTP/2, no SQL, no files). It reads
  bytes a server sends, so every size, count, depth and wait in it is bounded and a pack's own
  numbers are never trusted: keep it so, and give a new limit a hostile test. What it brings goes
  out only through `RepoStore::read` (`crates/server/src/repo_store/`), which checks that the
  account syncs the repo, may read it, and that the installation grants Contents now.
- **Colours come only from the token modules** (`web/src/tokens.stylex.ts`, and
  `web/src/md/tokens.stylex.ts` for posts' Markdown and code highlighting, kept apart so its JS
  stays out of first-load JS; its CSS still goes in the app's one stylesheet, so nothing splits
  the app's CSS; the public site has its own, below).
  Every page supports
  light and dark mode: each token is a `light-dark()` pair, and `web/theme.js` sets
  `color-scheme` on `<html>`. Style elements with `{...stylex.attrs(…)}`, or with `class={…}`
  bound to a class string StyleX made once: a module-level constant from a `web/src/cx.ts`
  function (`cx`, `cxTable`, `cxMap`), an entry of one, or a choice of two such, never a
  hand-written class. The lint allows that constant on any element; use it where elements are
  built by the thousand (the list's and Tree mode's rows, and the parts they share such as
  avatars, review chips and label dots), where a spread costs, and the spread elsewhere. `style`
  may only set CSS custom properties (`style={{ "--row-y": … }}`), read by a static style. No
  `className`, `classList` or other `style`. The only CSS file is `web/src/escape.css`, one
  comment per rule. The lint enforces all of these. A width a row's styles draw with and its
  code measures by (a slot, an avatar) is one constant in `web/src/layout.stylex.ts`, read by
  both. The public site follows these rules too. The server's and Fake GitHub's other plain HTML pages use system colours (`Canvas`,
  `CanvasText`, `GrayText`, `LinkText`) under `color-scheme: light dark`, never literals. GitHub
  label colours are data, not design: they come from GitHub per label and are exempt from the
  token rule (passed into a dynamic style, as the detail's label dots do, or a custom property,
  as the list's do).
- **The public site is prerendered Solid.** The landing page (`/`), `/pricing`, `/privacy` and
  the other marketing pages live in `web/site/`: Solid components with StyleX and the same
  tokens, rendered to static HTML at build time (`renderToString`, compiled with
  `generate: "ssr"` and `hydratable: false`), never hydrated. They ship no JS but the inline
  `web/theme.js`, so they stay out of the app's first-load JS and its perf gates, and search
  engines get the whole page in the first response. They have their own small stylesheet,
  so a visit to the site doesn't load the app's CSS. Each page sets its own `<title>`, meta
  description and canonical URL, and the same build writes `robots.txt` and `sitemap.xml`
  from the page list. The server serves the prerendered files at their paths, with
  `public` caching; the app's shell is never served for them. The app's list is at `/issues`, not
  `/`, and `/` is the landing page for everyone, signed in or not, with no redirect.
- **Check UI changes in fixture mode.** Start the stack, sign in as a fixture user
  (`./dev-ctl login <user>`), and drive the failure states with `./dev-ctl fake …` (latency,
  failing calls, down). Look at the change in both themes. `./dev-ctl reset` puts the mirrors and
  the fake back to pristine afterwards.
- **Review rules** (borrowed from solid-yield): a named error class per failure kind, thrown from
  the API layer; an `Errored` boundary above every async read, root included; writes absorb their
  own failure and roll back.
- **Tests go through public seams** (spec, "Testing Decisions"): the server's HTTP surface with
  Fake GitHub behind it (`crates/server/tests/`, whose `common` harness starts both on a fresh
  data dir with the 1k fixture), Fake GitHub's own HTTP and control surfaces, and the browser
  (`web/e2e/`, Playwright against the `./dev-ctl` stack). Set state up through Fake GitHub or the
  fixture, never by writing to a mirror directly. An analysis reaches a stack only through an
  analysis run (`Stack::upload_recorded` in the harness, `./dev-ctl analyse`), never by seeding an
  `analyses.db`; every account's starts empty. The beghu CLI is a seam too: `crates/cli/tests/`
  runs the built `beghu` binary as a subprocess against the same `common` harness, checking its
  stdout, stderr, exit codes and the files it writes (in a temporary folder, with its own
  `BEGHU_CREDENTIALS`), and its self-update replaces a temporary copy of the binary, never
  `target/`'s.
- **The allowed exceptions**, each saying why in its file: md-ast's GFM spec conformance run
  (`crates/md-ast/src/gfm_spec.rs`, 670 examples scored on comrak's HTML), md-ast's work counts
  (`crates/md-ast/src/scaling.rs`), the server's render cache tests (the `tests` module of
  `crates/server/src/markdown.rs`), which count renders no HTTP answer shows, the code tests
  (`crates/server/tests/code.rs`), which read the repo store on the disk beside the server (which
  files it keeps, for how long, and what a crash leaves; they never write to a database), the git
  client's own tests (`crates/git-fetch/tests/`), which feed it the packs no honest server sends
  (wrong sizes, a delta to a missing base, a bad checksum) and compare it with git, the diff's
  tests (`crates/diff/src/tests.rs`), which check that every diff turns the old file into the new
  one, that its first step is what GitHub shows of real files (`crates/diff/tests/github.json`,
  recorded by `record-github.mjs`), that the changes its design was judged by keep their cuts, and
  that no file costs more than its bound (no HTTP answer shows that a diff is right), the kinds' own
  tests (`crates/code-kinds/tests/`), which hold each language's sample to its committed kinds and
  definitions, have files made to hurt the parser end in their time, and measure that as many of them
  as the server marks at once stay under the 512 MB `docs/deploy.md` asks for, and that dense honest
  files keep their colours within that (no HTTP answer shows
  that a query is right, which limit a file ran into, or what it took), and the one write a server test makes to a store
  (`crates/server/tests/kinds.rs`), a row as an older version would have left it, the
  web's highlight.js output reader under hostile input (`web/src/md/hljs.test.ts`), which only
  ever sees highlight.js's own escaped output through the app, and its `splitLines`, which cuts
  that output into a snippet's numbered lines (a multi-line string, comment or template literal
  split and reopened on each line, every line's text exactly the source's), and the keys module's unit test
  (`web/src/keys.test.ts`), which covers what the browser suite can't drive: a Mac's Cmd and Alt,
  AltGr, non-Latin layouts and input-method composition (the suite runs one platform and layout),
  what the setup page records for a Mac's Cmd and Option keys (dead keys included) and a non-Latin
  layout's letters, and the areas of touchpoints no view offers yet. Rebinding itself (swaps,
  refusals, sequences, other tabs) goes through the setup page (`web/e2e/prefs.spec.ts`). And
  our layout's rules test (`web/src/pr-view/layout/layout.test.ts`), which checks the engine's
  rules (no overlaps, groups packed from the top, every line routed once and laid one way, no
  line through a part, trunks exactly where lines share a stretch, an open or fold moving only
  what it pushes, anchors that hold through a fold) on the committed synthetic graph, a dense
  scope and random graphs: they're geometry no HTTP answer or page shows. And the order of
  actions lens's drawing rules (`web/src/pr-view/order/sequence.test.ts`), which check its pure
  layout (every step drawn once with its own number, shown rows never overlapping, hidden rows
  waiting where they grow out of, every row kept in one fixed order whatever is open, lifelines
  rolled up to the zoom level and a split one's children side by side, every label inside its
  row) on every committed scenario, at every zoom level and both directions: geometry too. The
  four web tests run under `npm run test:lint`.
- **Perf budgets are owner-reviewed.** `perf-budgets.toml` holds every gate's limit with a reason
  (CODEOWNERS). A new gate gets its budget in the same change, calibrated from a measured run
  (+15% for timings, +5% for bytes, exact for counts); a limit never moves just to pass a PR.
  A gate with a `target` (#245) must come in under it: `calibrate` never writes a limit past it,
  and one past it needs the owner's acceptance beside it (`accepted`).
  `BEGHU_SCAN_STEPS=1` makes each API answer report its own full-scan steps
  (`x-beghu-scan-steps`) and log the statements, for the "no full scans" gates.
- **The fixture's PRs are real code**: beghu's own merged commits, read from this clone, so a
  shallow one can't make a fixture (`git fetch --unshallow`; a CI job that makes one needs
  `fetch-depth: 0`). `./dev-ctl fake prs` lists the state PRs, each the same at every scale (a
  large one, a typical one, …), `./dev-ctl fake push` pushes real commits to a PR, and `./dev-ctl fake check` and
  `fake checks run` move a PR's checks. In dev a push starts a run of about 30 s; the browser suite
  and the server's tests turn that off, so nothing moves unless a test says so. The repo
  stores are synced from a new fixture once, through the real server, and kept in `perf/data/`.
- **Only `repo_store` reads a repo store**, through the function that checks the account's access
  first (`RepoStore::read`): the store is shared by accounts that may see different repos.
- **Code's kinds come from `crates/code-kinds`**: which pieces of a file are keywords, strings and so
  on, and where its functions are, from a parse by Mesquite (tree-sitter in safe Rust: no C, no build
  scripts). It has no I/O, and runs on threads with its `STACK` and nowhere else
  (`crates/server/src/repo_store/kinds.rs`). The files are anyone's: what one may take of time and
  memory is its `Limits`, and the crate has the process's global allocator, which counts what each
  thread holds (`src/meter.rs`). To add a language: its `mesquite_*` crate in the crate's
  `Cargo.toml`, pinned like the others, with an exemption in `supply-chain/config.toml`; its line and
  its file names in `src/languages.rs`; a query, `queries/<name>.scm`, started from its grammar's own
  MIT `highlights.scm` (never Helix's, which are MPL-2.0), that also captures its definitions; and a
  sample, `samples/sample.<ext>`, whose expected kinds `UPDATE_SAMPLES=1 cargo test -p code-kinds`
  writes beside it, for you to read through. `cargo run -p code-kinds --example show -- --tree <file>`
  shows what the parser and the query make of a file. Fixture PR #9109 (`perf/fixture/src/colours.rs`)
  changes every sample. After any change to what a file's kinds come out as, raise `VERSION`: stored
  kinds of another version are worked out again when they're next needed.
- **Fake GitHub models GitHub, it doesn't invent.** Response shapes follow GitHub's; when the fake
  learns an endpoint, match GitHub's documented or recorded shape and status codes.
  Exception: `crates/fake-github/src/web_hosts.rs` (`/ext/…`) stands in for the arbitrary web
  hosts a post's images name, not GitHub.

## What only real GitHub can show

Fake GitHub can't tell you these. Check them against your own dev App (see `github-app/`) before
relying on them: GraphQL validity and point cost, real webhook timing, the install and permission
screens, SAML, hidden issues, real rate limits, payload drift, and the relationship limits beghu
assumes (how deep sub-issues nest, and whether a dependency loop through other issues is refused:
`docs/research/github-relationship-apis.md`, "Open questions").
