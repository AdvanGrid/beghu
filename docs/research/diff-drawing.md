# What makes very large diffs fast to draw and highlight

Research date: 2026-12-11 and 12, for wayfinder ticket #230. It follows
[`github-pr-reads.md`](github-pr-reads.md) (#228) and [`diff-sources.md`](diff-sources.md) (#229),
which found that beghu will get whole files over git's protocol v2. The answers feed #241,
"Prototype the Files scroll at PR 191's size". The design of Files is settled in #226.

Sources: the published engineering notes and source code of GitHub, VS Code, CodeMirror, Pierre
and GitLab, the CSS specs, and measurements of PR 191's complete diff in Chromium. Code links are
pinned to the commits read: vscode `594bc341`, codemirror/view `fbff59ba`, codemirror/language
`8e970001`, codemirror/merge `3bc26933`, pierrecomputer/pierre `466c22c0`. "Measured" means
observed here, "documented" means the source says it, and "inferred" is our own reasoning.

**The host was heavily loaded**: a load average of 75 to 120 on 32 cores throughout. highlight.js
ran at 0.4 to 1.9 MB/s here, against 3.2 MB/s in [`markdown-rendering.md`](markdown-rendering.md).
Read absolute times as 3 to 8 times what a quiet laptop would take. The ratios between approaches,
the DOM counts, the memory and the yes/no checks are what count. Every table is the median of 3
runs unless it says otherwise.

## Answers

1. **Window by row, with fixed row heights.** PR 191's complete diff is 194,962 rows. Drawn
   whole, it is 780,854 elements, 1.6 GB of renderer memory and a 40 s first frame. With
   `content-visibility: auto` on each file it is the same 780,854 elements, 403 MB and 5.5 s.
   Windowed by row with virtual-core, it is 216 elements, 183 MB (most of it the data) and 0.6 s.
   This is GitHub's own answer for its largest PRs, and what VS Code, the Copilot app and Pierre
   do.
2. **Windowing loses the browser's find, select-all and part of the screen reader's view.**
   Every windowed diff view either builds its own find (VS Code, CodeMirror, Pierre) or warns
   that find won't work (GitHub's large-PR mode). `content-visibility` keeps all three: our far
   row was found, selected and in the accessibility tree. But select-all then froze the page for
   31 to 49 s, against 1 to 3 s with everything drawn.
3. **Heights are known before drawing.** Without wrapping, a file is a header plus 20 px a row,
   so a jump to file 300 landed at exactly 0 px every time. With wrapping, a monospace character
   count predicted the wrapped height of 99.1% of rows at 600 px wide and 99.8% at 1,000 px, in
   0.6 s for all rows. Measuring them took 12 to 13 s. virtual-core measures the rows it draws
   and corrects the rest.
4. **Highlight in a worker, whole files, and send back colours, not HTML.** On the main thread,
   highlight.js held single frames for up to 3.4 s on PR 191, all on its JSON fixtures. With
   workers, the slowest frame was 137 ms, the same as an idle page on this host. The main thread
   spent 33 to 43 ms in total taking the results.
5. **Hunks alone colour 1.6% of rows wrongly.** That is 163 of the 9,949 rows in PR 191's 119
   modified files, in 15 of those files, where a hunk starts inside a string, list or template.
   Whole files fix this. They cost time in proportion to the file, not the diff: one 375 KB test
   file with 737 diff rows took 1.5 s whole against 49 ms as hunks.
6. **On the wire, colours cost about 20% more after gzip in either form.** PR 191's row text is
   1.64 MB gzipped. As HTML spans it is 1.96 MB, and as per-line runs of (kind, length) the
   colours alone are 0.32 MB. Server-side highlighting is affordable on bytes. What argues
   against it is a second highlighter in Rust, whose colours wouldn't match the posts' code
   blocks.
7. **Reuse `web/src/md/hljs.ts` as it is.** `pieces`, `splitLines` and `kindOf` have no DOM and
   run unchanged in a worker. The language table in `code.ts` needs to move out of that module,
   which loads StyleX and builds DOM.

## Prior art

### GitHub's Files changed

- **Most PRs aren't windowed.** GitHub keeps the whole diff in the DOM and made each line cheaper.
  - v1 drew about 10 elements a line in one column and 15 side by side. v2 cut components and
    event handlers per line and dropped two elements from the line-number cells.
  - On a 10,000-line split diff, INP fell from about 450 ms to 100 ms and DOM nodes from 200k to
    180k. GitHub says this keeps "native find-in-page"
    ([GitHub blog, 2026-04-03](https://github.blog/engineering/architecture-optimization/the-uphill-climb-of-making-diff-lines-performant/)).
- **PRs over 10,000 diff lines (p95+) are virtualized with TanStack Virtual**: "only the visible
  portion of the diff list is present in the DOM". This cut heap and DOM nodes tenfold, and INP
  fell from 275–700+ ms to 40–80 ms (same post).
- **Find is the known cost.** The large-PR mode is opt-in, and GitHub warns that browser functions
  such as finding diff content may not work
  ([changelog 2026-01-22](https://github.blog/changelog/2026-01-22-improved-pull-request-files-changed-page-on-by-default/)).
  PRs with many changes open in a one-file-at-a-time mode
  ([changelog 2025-09-11](https://github.blog/changelog/2025-09-11-pull-request-files-changed-public-preview-experience-september-11-updates/)).
- **Limits** ([docs](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits)):
  400 lines or 20 KB of a file load automatically, and the rest waits for "Load diff".
- **Where GitHub highlights isn't published.** The post only says spans "drive the DOM count even
  higher".
- **The Copilot app** (desktop, [GitHub blog, 2026-09-23](https://github.blog/engineering/user-experience/rendering-huge-pull-requests-in-the-github-copilot-app/))
  is the most detailed account published anywhere.
  - On a PR of 2,200 files and over a million lines, "only about 100 rows are ever real at once".
  - Code rows have a fixed height, and their positions are typed-array prefix sums drawn by an
    imperative renderer, with no component per row.
  - Comments are estimated first, then measured when the browser is idle and scrolling has
    stopped. The measurements are cached by content and width.
  - The scroll is anchored on a row's identity plus an offset.
  - Highlighting runs off the main thread, with plain text first.

### VS Code and Monaco

- **Only the lines in view are drawn**
  ([`viewLayer.ts#L357-L375`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/browser/view/viewLayer.ts#L357-L375)).
  Lines stop drawing after 10,000 characters
  ([`stopRenderingLineAfter`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/common/config/editorOptions.ts#L6954-L6956)).
- **Wrapping is computed without the DOM by default.** The `simple` strategy "assumes that all
  characters are of the same width"
  ([`monospaceLineBreaksComputer.ts`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/common/viewModel/monospaceLineBreaksComputer.ts#L15-L29)).
  The DOM-measuring `advanced` strategy "might cause freezes for large files"
  ([`editorOptions.ts#L3220-L3231`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/common/config/editorOptions.ts#L3220-L3231)).
- **Tokenization**:
  - VS Code runs TextMate in a worker (`editor.experimental.asyncTokenization`, default true:
    [`editorConfigurationSchema.ts#L108-L111`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/common/config/editorConfigurationSchema.ts#L108-L111)).
  - Its main-thread fallback yields every 1–2 ms in idle callbacks
    ([`textModelTokens.ts#L476-L527`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/common/model/textModelTokens.ts#L476-L527)).
  - Long lines are skipped (`maxTokenizationLineLength`), and files over 20 MB or 300k lines go
    uncoloured
    ([`textModel.ts#L188-L190`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/common/model/textModel.ts#L188-L190)).
- **Below 900 px, side by side becomes one column**
  ([`diffEditor.ts#L11-L38`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/common/config/diffEditor.ts#L11-L38)).
- **Screen readers get a separate surface.** It is a hidden text node of up to 500 lines, plus
  an [`AccessibleDiffViewer`](https://github.com/microsoft/vscode/blob/594bc3413c79b7665a9b41bb539cf8b050a5bbad/src/vs/editor/browser/widget/diffEditor/components/accessibleDiffViewer.ts#L447-L448)
  that lists the changes. Find is the editor's own widget, since the DOM holds only the lines in
  view (inferred from the drawing code).

### CodeMirror 6 and @codemirror/merge

- **CodeMirror draws the viewport plus 1,000 px**
  ([`viewstate.ts#L52-L60`](https://github.com/codemirror/view/blob/fbff59ba004d80d8c914f64c42586387b08706ac/src/viewstate.ts#L52-L60)).
  Heights are "initially estimated, measured accurately when content is drawn"
  ([guide](https://codemirror.net/docs/guide/)).
  - The [`HeightOracle`](https://github.com/codemirror/view/blob/fbff59ba004d80d8c914f64c42586387b08706ac/src/heightmap.ts#L12-L64)
    estimates a wrapped line from its character count, which is the same idea as our wrap
    measurement below.
  - Above 7e6 px, CodeMirror scales its heights.
- **Highlighting is incremental Lezer parsing on the main thread**, in idle slices that yield to
  input
  ([`language.ts#L563-L621`](https://github.com/codemirror/language/blob/8e9700018446d46f23267f6e31da56628d5117c0/src/language.ts#L563-L621)).
  Scroll far enough in a million-line document and highlighting stops
  ([example](https://codemirror.net/examples/million/)).
- **The merge view** aligns its two sides with spacer widgets. The unified view highlights
  deleted chunks only up to 3,000 characters
  ([`unified.ts#L77-L80`](https://github.com/codemirror/merge/blob/3bc269331394691dcce9784ba8c93b318d15535f/src/unified.ts#L77-L80)).
- **Browser find only sees drawn text**
  ([forum](https://discuss.codemirror.net/t/browser-search-in-code-mirror-editor/2702)), so
  `@codemirror/search` brings its own panel.

### Pierre (@pierre/diffs)

- **Shiki runs in a pool of workers, `min(3, cores − 1)`.** Files draw as plain text first
  ([`getDefaultWorkerPoolSize.ts`](https://github.com/pierrecomputer/pierre/blob/466c22c01901a4d0d9e3feab1741f36cefaa604f/packages/diffs/src/utils/getDefaultWorkerPoolSize.ts#L1-L10)).
  Its blog notes that copying large highlighted results back "can dominate the main thread"
  ([On rendering diffs](https://pierre.computer/writing/on-rendering-diffs)).
- **It windows by file first, then by line range inside a file.**
  - Heights are estimated as `lineHeight × lines + hunks × separator` and corrected per item.
  - Rows are re-measured only when wrapping or annotations are on
    ([ARCHITECTURE.md](https://github.com/pierrecomputer/pierre/blob/466c22c01901a4d0d9e3feab1741f36cefaa604f/packages/diffs/ARCHITECTURE.md#L64-L69)).
  - It sets `overflow-anchor: none` and anchors the scroll itself.
- **Each file sits in a shadow root, and Pierre takes over the find shortcut**
  ([`CodeViewSearchManager.ts#L293-L300`](https://github.com/pierrecomputer/pierre/blob/466c22c01901a4d0d9e3feab1741f36cefaa604f/packages/diffs/src/search/CodeViewSearchManager.ts#L293-L300)).

### GitLab

- **The old merge request app had a virtual scroller.** It switched the scroller off when the
  reader pressed Ctrl+F, and its own docs doubt that it helped
  ([frontend overview](https://docs.gitlab.com/development/merge_request_concepts/diffs/frontend/)).
- **Rapid Diffs, which replaces it, renders all of its HTML on the server.**
  - Highlighting is done there, with a cache.
  - The HTML is streamed in batches.
  - Off-screen files are given `content-visibility: auto` "with a server-provided row count"
    ([docs](https://docs.gitlab.com/development/fe_guide/rapid_diffs/)).
  - The epic cites the cost of maintaining the virtual scroller, and its "gaps in screen reader
    support", as the reason ([epic 18457](https://gitlab.com/groups/gitlab-org/-/epics/18457)).

### Graphite and Linear

No primary engineering notes found. Linear's changelog says only that its diffs stay responsive
on very large PRs ([changelog](https://linear.app/changelog/2026-05-27-linear-diffs)).

### The specs

- **`content-visibility: auto` skips the contents of an element that isn't near the viewport.**
  Unlike `hidden`, those contents "must still be available as normal to user-agent features such
  as find-in-page, tab order navigation, etc., and must be focusable and selectable as normal"
  ([CSS Containment 2 §4](https://drafts.csswg.org/css-contain-2/#content-visibility)).
  - A browser that can't build the accessibility tree without laying the contents out "must omit
    the skipped contents from the accessibility tree"
    ([§4.6](https://drafts.csswg.org/css-contain-2/#cv-a11y)). So screen-reader access is allowed
    but not promised.
- **`contain-intrinsic-size: auto <length>` uses the length until the box has been drawn, then
  its last remembered size**
  ([CSS Sizing 4](https://drafts.csswg.org/css-sizing-4/#last-remembered)).
  - Note that `auto 2400px` sets both axes. For a block, `contain-intrinsic-height` is the one
    you mean (we measured the mistake: see Method).
- **Scroll anchoring picks an element in view and keeps it still when content above changes
  size** ([CSS Scroll Anchoring](https://drafts.csswg.org/css-scroll-anchoring/#anchor-node-selection)).
  - The active find match is a priority candidate.
  - Sticky and fixed elements, and anything under `overflow-anchor: none`, are never chosen.
  - [Changes to the scroller's own offsets](https://drafts.csswg.org/css-scroll-anchoring/#suppression-triggers)
    suppress it.
- **Find-in-page can reveal `hidden=until-found` content**, and fires `beforematch` as it does
  ([HTML](https://html.spec.whatwg.org/multipage/interaction.html#interaction-with-details-and-hidden=until-found)).
  It still needs the content to be in the DOM, so it can't help a windowed list (inferred).

## PR 191's diff

The complete diff, from `git diff --inter-hunk-context=1` of the merge base `82790b6e` against
the head `41a21f65` in this clone (the shape #229 found to match GitHub's):

- **Size:** 332 files and 194,962 rows (hunk headers included), with 190,612 added and 566
  deleted.
- **Missing patches:** 14 files have no patch from `/pulls/191/files`. They are 13 JSON
  fixtures, up to 39,289 rows each, and `Canvas.tsx`. The measurements include them.
- **Languages:** JSON is 66% of the rows (128,013). TypeScript is 35,410 and Rust 27,910, and
  242 rows are in files without a language.
- **Files:** 210 are added and 122 modified, 119 of them in a language highlight.js knows.
- **Rows per file:** p50 97, p95 1,286, max 39,289.
- **Line length:** p50 20 characters, p95 103, p99 352, max 163,345 (a one-line JSON fixture).
  7,156 rows are over 120 characters.
- **Height:** 3.9 million px at 20 px a row, without wrapping.

## Drawing

Each approach drew the whole diff in one column, at 1280×900, with a 20 px monospace row. That
row is 4 elements: the row, two line numbers and the text. Rows were built from HTML strings,
the browser's cheapest path, with no framework.

| Approach | First frame | Elements | Renderer memory | Scroll frames p50 / p95 / max | Jump to file 300 | Browser find | Select-all |
|---|---|---|---|---|---|---|---|
| Everything drawn | 40.4 s (24.5 s layout) | 780,854 | 1,590 MB | 52 / 136 / 276 ms | 71 ms, exact | found | 7.8 M chars in 1.0–2.5 s |
| Everything, highlighted | 53.1 s | 1,122,162 | | 30 / 94 / 133 ms | 189 ms, exact | found | 1.8–3.4 s |
| `content-visibility: auto` per file | 5.5 s (5.3 s building) | 780,854 | 403 MB | 27 / 111 / 149 ms | 117 ms, exact | found | 31–44 s |
| the same, wrapped | 4.3 s | 780,854 | | 30 / 81 / 124 ms | 38 ms, exact | found | 37–49 s |
| the same, highlighted | 10.5 s | 1,122,162 | 599 MB | 23 / 86 / 118 ms | 182 ms, exact | found | 43–46 s |
| Rows windowed (virtual-core), fixed height | 0.60 s | 216 | 183 MB | 31 / 92 / 171 ms | 91 ms, exact | not found | 2,382 chars |
| the same, wrapped and measured | 0.36 s | 216 | 165 MB | 28 / 85 / 340 ms | 126 ms, exact | not found | only what's drawn |
| the same, highlighted | 0.55 s | 307 | 186 MB | 34 / 144 / 198 ms | 85 ms, exact | not found | only what's drawn |
| Files windowed (virtual-core) | 0.16 s | 1,419 | 164 MB | 38 / 149 / 234 ms | 527 ms, exact | not found | only what's drawn |

- **Memory is the renderer process's resident set**, from one run.
  - The page holds the 12 MB `rows.json` parsed, plus 3.8 MB of colours when highlighted. So
    about 160 MB is the floor every approach shares, and the windowed rows add almost nothing
    to it.
- **The scroll frames say little.**
  - The test scrolls 400 px a frame for 60 frames, from the top.
  - Even 216 elements took 30 ms a frame at p50, so the loaded host sets the floor.
  - After its first frame, `content-visibility` scrolls as well as windowing does. Drawing
    everything is the only one that's clearly slower.
- **The cost of `content-visibility` is up front and in memory.**
  - Building 780k elements took 4 to 10 s here, against 40 s and 1.6 GB with nothing skipped.
  - Select-all, or anything that serializes the whole page, makes the browser lay out every
    skipped file. That froze the page for 31 to 49 s, against 1 to 3 s with everything drawn.
  - A selection across a few rows is drawn content and costs nothing (inferred).
- **Windowing by file** keeps a file's rows together, which helps find within it. But a big file
  is still drawn whole: 527 ms to jump, since file 300 and its neighbours get built.
  - PR 191's largest file is 39,289 rows. Drawn, that is about 160,000 elements, so a file
    window inherits the "everything drawn" problem one file at a time (inferred from the table
    above).
  - Pierre windows by line range inside each file for this reason.
- **One page can only be so tall.** 3.9 million px fits, but browsers cap an element's height.
  - Chromium's layout units top out near 33.5 million px, and Firefox's near 17.9 million (not
    measured here; CodeMirror scales above 7 million for this reason).
  - At 20 px a row, Firefox's cap is about 900,000 rows.

### Find, selection and screen readers (measured)

- **Find:** we used `window.find` (Chromium's scripted find, standing in for Ctrl+F; inferred to
  be equivalent) on the text of one row in the last file, from the top.
  - It was found with everything drawn and with `content-visibility`, wrapped and highlighted
    too.
  - It was never found with windowing.
  - `window.find` is synchronous and took 12 to 20 s over 195k rows here. The real Ctrl+F bar is
    incremental, so these times say nothing about what a reader would wait.
- **Select-all:** with `content-visibility` it selected all 7,791,458 characters, but as slowly
  as the table shows. With windowing it selects only the drawn rows: 2,382 characters.
- **Accessibility tree:** we queried Chromium's tree over the DevTools protocol
  (`Accessibility.queryAXTree`) for the same far row's text.
  - It was there with everything drawn and with `content-visibility`, so Chromium lays skipped
    content out for accessibility.
  - It wasn't there with windowing.
  - Highlighted rows split the text into several nodes, so the query by name can't say for them.
  - No screen reader was tried.
- **Turning accessibility on makes `content-visibility` costly.** In a first, broken run, every
  frame was slow once the tree had been enabled. We read this as Chromium laying out the skipped
  content to build the tree, the cost §4.6 of the spec describes (inferred; that run had another
  bug, so it isn't counted).

### Heights without measuring

- **Without wrapping, every height is a count.** A file is its header plus 20 px a row, so the
  total and every file's position are known from row counts before any text arrives.
  - The jump to file 300 landed at exactly 0 px in every windowed run.
  - With `content-visibility`, `scrollIntoView` was exact as well, even when wrapping made the
    estimates wrong, because the browser lays the target out.
- **With wrapping, a monospace character count predicts the height.** The estimate is
  `max(1, ceil(width / columns))`, with a tab as 4 columns and East Asian and emoji characters
  as 2. We checked it against the height Chromium laid out for every row, with
  `white-space: pre-wrap; overflow-wrap: anywhere`.

| Width | Columns | Rows that wrap | Predicted exactly | Off | Worst | Predict all | Measure all |
|---|---|---|---|---|---|---|---|
| 600 px | 76 | 22,651 | 193,208 of 194,962 (99.1%) | 1,754 rows, 45,500 px | 251 lines | 0.58 s | 11.7 s |
| 1,000 px | 128 | 6,483 | 194,489 (99.8%) | 473 rows, 13,320 px | 103 lines | 0.73 s | 13.5 s |

- **Every miss is too low.** `pre-wrap` breaks at spaces before it breaks mid-word, so a wrapped
  row often needs one line more than its character count says.
  - VS Code's monospace wrapper models this break rule, and doing the same would close most of
    the gap (inferred).
  - The rest can be corrected by measuring: virtual-core measures each row it draws and moves
    the rows below. Scrolling up 20 times by 300 px with wrapping on, the row in view moved
    unexpectedly once, by 20 px.

### Scroll anchoring

- **The test:** after jumping to file 300, we scrolled up 20 times by 300 px. Each time, the row
  in view should move down by exactly 300 px.
- **The browser's anchoring held it with `content-visibility`**, wrapped or not: 0 jumps in 20
  steps.
- **virtual-core's own correction held it with windowing**: 0 jumps without wrapping, and one of
  20 px with wrapping.

## Highlighting

### Where and when (measured in Chromium)

Every code file of PR 191 (329 with a language, both sides where a file has deleted rows) went
through highlight.js 11.12 and beghu's reader (`pieces`, then `splitLines`). Each line came out
as runs of (kind, length). "Frames" is the gap between animation frames on the main thread while
this ran: what a reader scrolling at that moment would feel.

| Where | Total | Per file p50 / p95 / max | Main-thread frames p95 / max | Main thread taking results |
|---|---|---|---|---|
| Main thread, a file per task, whole files | 42.2 s | 25 / 468 / 3,354 ms | 400 / 3,356 ms | |
| Main thread, hunks only | 24.8 s | 10 / 187 / 6,277 ms | 211 / 6,293 ms | |
| 1 worker, whole files | 26.8 s | 15 / 246 / 2,324 ms | 27 / 137 ms | 33 ms in all |
| 3 workers, whole files | 15.2 s | 20 / 422 / 4,642 ms | 34 / 134 ms | 43 ms in all |
| 3 workers, hunks only | 28.6 s | 26 / 876 / 9,012 ms | 72 / 401 ms | 187 ms in all |

- **The slowest files are all JSON fixtures.** `analysis-v2.json` (1 MB) took 7.6 to 23 s in
  Node across runs. The top 8 files are all JSON fixtures, and they take most of the total.
- **Throughput in Node, best of 3:** TypeScript 0.38 MB/s, JSON 0.58, Rust 0.95, SQL 1.22,
  Markdown 1.61.
- **On the main thread, one file is one long task**, since highlight.js has no way to stop part
  way. Its public `highlight(code, { language })` takes no saved state to resume from: the
  continuation is internal (`lib/core.js`, `_highlight`).
- **Workers kept the frames at the host's idle level.**
  - The worker times include each worker fetching and parsing the 26 MB `files.json` itself.
  - The colours came back as transferred `Int32Array`s, so taking them cost the main thread
    tens of milliseconds for the whole PR.
  - Hunks did worse in workers than whole files. That is many small calls, each posting more
    messages (inferred).
- **What a reader waits for is the first files.** At p50 a file is 15 to 25 ms here, so the
  first screen can be coloured within a frame or two of its text, if the worker takes the files
  in view first.
- **The long tail needs a cap.** VS Code skips lines over its limit and gives up above 20 MB or
  300k lines, and CodeMirror's unified view highlights deletions only up to 3,000 characters.
  For beghu, a cap on file size, line length or both would leave PR 191's big JSON fixtures
  plain.

### Hunks or whole files (measured in Node)

- **The test:** for each of the 119 modified files with a language, we coloured each hunk's two
  sides on their own, as a client holding only patches would. We compared every row with the
  colours the whole file gives.
- **Added files are one hunk**, the whole file, so they can't differ.

| | Rows | Coloured differently | Files with any |
|---|---|---|---|
| All rows of modified files | 9,949 | 163 (1.6%) | 15 of 119 (13%) |
| Changed rows (+ and −) | 6,877 | 68 (1.0%) | |

- **The misses are hunks that start inside something open:**
  - a TOML array (`Cargo.toml`'s members)
  - Markdown emphasis and lists (`docs/deploy.md`)
  - YAML block scalars (`ci.yml`, `perf.yml`)
  - TypeScript template literals and JSX text: `tools/dev-ctl/src/main.ts`'s help text (40 rows)
    and `AccountMenu.tsx` (23)

  By language: TypeScript 131, Markdown 11, YAML 12 and TOML 9. Rust, SQL and Go: 0.
- **Whole files cost the file, not the diff.** `crates/fake-github/tests/fake.rs` is 375 KB, of
  which 737 rows are in the diff. It took 1.5 s whole against 49 ms as hunks.
  - Most of PR 191 is added files, where the two are the same.

### Bytes on the wire (measured, the 194,086 rows that aren't hunk headers)

| Form | Raw | gzip | brotli |
|---|---|---|---|
| Plain row text | 7.76 MB | 1.64 MB | 0.84 MB |
| Row text as HTML with `<span class="hljs-kN">` spans | 17.77 MB (+129%) | 1.96 MB (+20%) | 1.03 MB (+22%) |
| Colours alone, as varint runs (kind, length) a line | 1.84 MB | 0.32 MB (+19% beside the text) | 0.26 MB |

- PR 191 has 341,308 coloured spans, 1.76 a row.
- highlight.js's real class names (`hljs-keyword`, `hljs-title function_`) are longer than this
  test's, so real HTML would be bigger raw. After gzip the difference is small (inferred).
- A server that highlights once per blob can afford the bytes.
  - Because the diffs are kept once for every account (#229), the CPU would be spent once too
    (inferred).
  - The catch is the highlighter. Rust has no highlight.js (syntect and tree-sitter are the usual
    choices), so a diff's colours would differ from the posts' code blocks, which highlight.js
    colours on the client (`web/src/md/code.ts`). Running highlight.js on the server would need a
    JS runtime there.

### What `web/src/md/` gives

- **`hljs.ts` runs as it is in a worker.** `pieces`, `splitLines` and `kindOf` touch no DOM, and
  `hljs.test.ts` already tests them under plain Node. This harness ran its type-stripped source
  unchanged, in Node, on the main thread and in workers.
- **Some of `code.ts` can be reused, but not where it lives.** The language table (`LANGUAGES`,
  `ALIASES`, `NEEDS`, `labelOfPath`) is what Files needs, but `code.ts` imports StyleX and builds
  DOM, so a worker can't load it. Moved to a module of its own, both could share it.
- **`highlightLines` won't do for Files.** It returns DOM nodes (`Node[][]`), which can't cross
  into a worker. Files needs the step before that: lines as runs of kinds, mapped to
  `TOKEN_CLASS` on the main thread as rows are drawn.
- **The chunks stay out of the view's budget.** highlight.js is already lazy: the core is 8.6 KB
  gzipped and each language a chunk of its own (`markdown-rendering.md`). In a worker they stay
  out of `browser.pr-view.kb`, though the worker's own chunk and its languages are still
  downloaded.

## Method

All the harness code is in the scratch directory, not the repo. To rerun:

1. **Data.**
   - `node build.mjs <repo> pr191.json files.jsonl 82790b6e… 41a21f65…` runs
     `git diff --inter-hunk-context=1` of base against head. It parses the rows (hunk header,
     context, added, deleted, with both line numbers) and reads both whole files with
     `git show`. `files.jsonl` is `gh api repos/AdvanGrid/beghu/pulls/191/files --paginate`,
     used only to mark the 14 files with no patch.
   - `mkdata.mjs` writes the browser's `rows.json` (12 MB), `files.json` (26 MB, with whole
     texts) and `runs.json` (whole-file colours a row).
2. **highlight.js.** It is the version `web/package-lock.json` locks (11.12.0), installed with
   `--ignore-scripts`. `mkbundle.mjs` wraps `lib/core.js` and the 11 languages PR 191 needs as
   one classic script, so pages and workers load the same code.
   - The language of a path follows `code.ts`'s aliases: `rs`→rust, `ts`/`tsx`→typescript,
     `toml`→ini, and so on.
   - `reader.js` is `web/src/md/hljs.ts` passed through Node's `stripTypeScriptTypes`.
   - `hlcore.js` highlights a file whole (`hlWhole`) or a hunk at a time (`hlHunks`), and turns
     each line's pieces into runs, the innermost kind winning.
3. **Highlighting in Chromium.**
   - `hl-run.mjs` opens `hl.html?where=main|worker&how=whole|hunks&workers=N`.
   - On the main thread, each file is one task followed by `setTimeout(0)`.
   - Workers are classic workers, each fetching `files.json` and given files biggest first by
     bytes. Each file's runs come back as a transferred `Int32Array`.
   - A `requestAnimationFrame` loop records the gaps between frames.
   - `hl-node.mjs`, `hl-mod.mjs` and `hl-rate.mjs` do correctness, bytes and throughput in Node.
4. **Drawing.**
   - `draw-run.mjs` opens `draw.html?mode=all|cv|win|winfile&wrap=0|1&hl=0|1` in Playwright
     1.64.1's Chromium (build 1248, headless) at 1280×900, 3 runs each, and records:
     - the first frame: from the start of building to two animation frames after it
     - the number of elements
     - the DevTools protocol's `LayoutDuration` and `RecalcStyleDuration`
     - 60 frames scrolling 400 px each
     - `scrollToIndex` (windowed) or `scrollIntoView` (the others) to file 300, then the header's
       offset from the top after 1 s
     - the anchoring test: 20 steps up by 300 px, tracking the row under (200, 100) and counting
       any move other than 300 px
     - `window.find` for one row's text in the last file, from the top
     - `selectAllChildren` and the selection's `toString().length`
     - last, so it couldn't slow the rest, `Accessibility.queryAXTree` for that row's text
   - Windowing uses `@tanstack/virtual-core` 3.19.8, the version `web/` locks: one flat list of
     file headers (40 px) and rows (20 px), with an overscan of 10. With wrapping it measures with
     `measureElement`.
   - `content-visibility` gives each file `contain-intrinsic-height: auto <40 + 20 × rows + 2>px`.
   - `mem-run.mjs` reads the resident memory of the page's renderer process with `ps`, after the
     first frame and after the jump.
   - `est.html` predicts and measures every row's wrapped height at 600 and 1,000 px.
5. **Two mistakes to avoid:**
   - `contain-intrinsic-size: auto 2400px` gave every file a width of 2,400 px as well. Use the
     height longhand.
   - A first version stacked the files with absolute positioning, which put every file "near the
     viewport". That made `content-visibility` look as slow as drawing everything (35 s). Those
     runs are discarded.
6. **Browser runs went under `flock /tmp/claude-1001/beghu-e2e.lock`.** The load average was 75
   to 122 on 32 cores.

## What fits beghu

### Drawing

- **Window by row, with virtual-core, in one column by default.**
  - The window's items:
    - file headers
    - hunk headers, and the folds between hunks when context is expanded
    - rows
    - later, comments
  - Without wrapping, every item's height comes from counts: 40 px a header, 20 px a row. So
    the total height and every file's offset are known before any text arrives.
  - The list already uses virtual-core through `web/src/virtual.ts`. Files needs it to take a
    size per index rather than one `size`, and to measure when wrapping is on.
  - **Numbers:** a first frame of 0.6 s against 5.5 s for `content-visibility` and 40 s for
    everything. 216 elements against 780,854. About 20 MB over the data, against 240 MB and
    1.4 GB.
  - **Trade-off:** no browser find, no select-all beyond the window, and a screen reader sees
    only the window.
- **Draw each row as cheaply as the list draws its rows.**
  - 4 elements a row plus about 1.8 coloured spans, from a class string StyleX made once (`cx`),
    as AGENTS.md asks where elements are built by the thousand.
  - GitHub's v2 is about 8 elements a line.
- **Don't wrap by default.**
  - Unwrapped heights are exact, and jumps land on the pixel.
  - Wrapping can be an option, at a cost to the 3% of PR 191's rows that wrap at 1,000 px, or the 12% that wrap at 600 px:
    - its heights are predicted from character counts (99.1% right at 600 px, 99.8% at
      1,000 px, 0.6 s for every row)
    - then measured as rows are drawn
- **Lines too long to show need a rule.**
  - PR 191 has a 163,345-character line.
  - VS Code stops drawing a line at 10,000 characters.
  - With rows windowed one by one there's no per-file horizontal scroll. The choice is one
    horizontal scroll for the whole Files pane, or wrapping any line past a limit (an open
    question).
- **Side by side** (`\` in #226) is one item per row pair with two text cells.
  - Without wrapping the height is unchanged.
  - With wrapping it is the taller side, which is predicted the same way.
  - Below about 900 px, VS Code falls back to one column, and beghu's phone layout would too.
- **Keep `content-visibility` as the fallback worth trying for small PRs.**
  - It keeps find, selection and the accessibility tree, which windowing loses.
  - Its costs grow with the PR: 780k elements and 400 MB at PR 191's size, and a page frozen
    for 30 s or more by select-all.
  - GitHub draws every line until a PR passes 10,000 diff lines. GitLab's new view relies on
    `content-visibility` with server row counts.
  - Two drawing paths are twice the code. Whether beghu wants one below a threshold is for #241.

### Highlighting

- **Highlight whole files in workers, files in view first, and draw plain text until the colours
  arrive.**
  - A pool of 2 or 3 workers, as Pierre does. 3 workers took 15 s here against 27 s for 1,
    neither touching the frames.
  - Queue the files by distance from the viewport, and drop the queue's order when the reader
    jumps.
  - Send back runs of (kind, length) a line as a transferred `Int32Array`. The main thread maps
    kinds to `TOKEN_CLASS`.
- **Why whole files:** #229 gives beghu whole files, and they fix the 1.6% of rows (13% of
  modified files) that hunks colour wrongly.
- **Why a cap:** a file past a size or line length stays plain. Without it, one JSON fixture
  holds a worker for seconds, though it no longer holds the page.
- **Don't highlight on the server for now.** The bytes are affordable (+20% gzipped), but it
  means a second highlighter whose colours don't match the posts'. If it's ever needed, send runs
  beside the text, not HTML: 0.32 MB against 1.96 MB of HTML gzipped (the text alone is 1.64 MB).
- **Reuse** `hljs.ts` as it is. Move the language table out of `code.ts`.

### Scrolling

- **Jumping** (`J`/`K`, the file list) is `scrollToIndex` on the file's header: 85 to 126 ms to
  a frame here, exact to the pixel.
- **The file list follows the scroll** by reading the file of the first item in the window. That
  is one lookup a frame, with no observers (inferred, not measured).
- **The sticky file header has to be drawn by Files**, as one header over the window for the
  current file. CSS `position: sticky` only works while a file's rows share a parent, and in a
  flat window they don't (inferred).
- **Keeping the place while heights change:** heights are exact without wrapping, so nothing above
  the reader moves.
  - With wrapping, virtual-core moves the scroll when a measured row above the view changes
    size. In our test that held, apart from one 20 px shift in 20 steps.
  - Diffs that arrive late shouldn't change a height either. For that, the server's first answer
    should give each file's row count, which it knows once it has diffed the file (#229). Its
    placeholder then has the right height before the rows arrive, as GitLab's server-provided
    row counts do.
  - A file whose diff isn't ready can use a counted estimate (additions + deletions + 6 context
    rows a hunk) and correct it once, above or below the reader, as virtual-core does.

### Open questions for #241

1. **Find.** Does beghu take over Ctrl+F with its own search over the rows (Pierre, VS Code,
   CodeMirror), offer it only on `/` and leave Ctrl+F to the browser, or switch to drawing
   everything when the reader asks to find (GitLab's old app)?
2. **Selection.** A selection dragged past the window loses its anchor when the row unmounts
   (inferred). Does beghu need a copy handler that rebuilds the text from the rows' data?
3. **Long lines.** One horizontal scroll for the whole pane, or wrapping past a limit, and at
   what limit?
4. **A threshold.** Is there a PR size below which drawing everything with `content-visibility`
   is worth a second path, for native find and screen readers?
5. **Caps for highlighting.** What file size and line length leave a file plain? PR 191's JSON
   fixtures are the case to try.
6. **Screen readers.** A windowed list needs its own roles and a way to read the changes, like
   VS Code's accessible diff viewer. What is the least that works?
7. **Solid's cost per row.** This harness built rows from HTML strings. Solid 2's template
   cloning and reactive class bindings need measuring on the same scroll, with the perf
   harness's probes.
8. **A quiet host.** The times here should be measured again on a quiet machine, and on a phone.
