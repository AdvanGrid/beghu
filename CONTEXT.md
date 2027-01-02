# beghu

A fast frontend for GitHub issues, for one person and a few teammates. GitHub is the source of truth; beghu keeps disposable copies of its data so the app can be fast.

## Language

**Connected account**:
A GitHub account that has signed in to beghu and whose repos it syncs.
_Avoid_: User, tenant

**Browser session**:
One browser's sign-in to beghu, held in its session cookie. It carries every connected account signed in on that browser, one of them active. URLs carry no account: each tab works as the account that was active when it loaded, and a tab left on another account goes stale and freezes its writes.
_Avoid_: Login, user session

**Dormant account**:
A connected account nobody has used beghu as for 30 days. Its mirror is deleted and it receives no webhooks or sweeps; using it again re-imports its synced repos.
_Avoid_: Inactive account, idle account

**Synced repo**:
A repo whose issues and PRs beghu copies into a mirror.
_Avoid_: Tracked repo, watched repo

**Role**:
A connected account's permission on a synced repo: Read, Triage, or Write and up. With authorship, the repo's archived flag and the issue's locked flag, it decides which writes beghu offers on an issue.
_Avoid_: Access level, permission set

**Mirror**:
The server-side copy of a connected account's GitHub data: its issues and PRs, their comments and what the account may do. What a PR's code changes is in the repo store instead. It is disposable and can always be rebuilt from GitHub.
_Avoid_: Database, replica, backend store

**Repo store**:
The server-side copy of what a synced repo's PRs change: each open PR's totals, file list, commits and checks, the repo's history and the code its PRs change, read with the installation's token before anyone opens it. One per repo, shared by every connected account that syncs it, and shown only to one whose role lets it read the repo. It is disposable, like a mirror, and goes when no account that isn't dormant syncs the repo.
_Avoid_: Repo mirror, PR cache, diff store

**First screen**:
The files that fill about the first 100 rows of a PR's Files, by folder and by purpose. beghu keeps them for every open PR, so opening Files never waits on GitHub.
_Avoid_: Preview, above the fold

**Missing state**:
What a feature shows in its own place when a permission it needs isn't granted: what's missing, and who can fix it.
_Avoid_: Error, fallback, degraded mode

**Selecting a PR**:
Looking at a PR: opening it, or resting the pointer on it. beghu then reads it from GitHub ahead of every other and checks that its head is the one the repo store has. Unlike a selection (below), it's something the server is told.
_Avoid_: Focusing a PR, activating a PR

**Brief**:
A PR panel's first tab: its size, description, busiest folders, how its checks stand and its last commits.
_Avoid_: Overview, summary

**Check**:
One thing GitHub says passed or failed on a PR's newest commit: a check run, which an App reports and GitHub Actions makes one of for each job, or a commit status. It's failed, running, queued, waiting, passed or skipped. A PR has one of each App, workflow, event and name: the newest run.
_Avoid_: CI, build, job (the thing Actions runs)

**Required check**:
A check the base branch's rules want passed before the PR may merge.
_Avoid_: Mandatory check, blocking check

**Files**:
A PR's changed files. In the panel, folders and their files. In the PR view, the tab that shows one file's diff at a time.
_Avoid_: Code, Diff, Changes ("Code view" is a scope of the canvas)

**Gap**:
A run of unchanged lines a diff hides behind one row, which opens it whole. The row names the function the next change is in.
_Avoid_: Fold, collapsed lines, expander

**Kind**:
What a piece of code is, and so its colour: an attribute, a comment, a keyword, a number, a string, a title (something's name) or a type. The rest of a line has none. A file without kinds is plain: one in a language beghu doesn't parse, over 4 MB, or that takes too long or too much memory.
_Avoid_: Token, scope, highlight

**Pages**:
The layout below 900 px, where the list, an issue, a PR and the PR view each cover the window. A phone on its side has it too, whatever its width. Not Files' paging, one file at a time, which both layouts have.
_Avoid_: Mobile view, phone mode

**Relationship**:
A link between two issues: a sub-issue (parent/child), a dependency (blocked by / blocking), or "relates to" (symmetric, no direction).
_Avoid_: Link, edge

**Stub**:
A placeholder for an issue in a repo that isn't synced, reached through a relationship. It has a title and a link out to GitHub.
_Avoid_: Ghost, external issue

**Linked PR**:
A PR that will close an issue when it merges, through a closing keyword in its body ("closes #12") or a manual link in GitHub's Development sidebar. Read-only in beghu, and not a relationship.
_Avoid_: Closing reference, development link, PR relationship

**Pending write**:
A change the user made in beghu that GitHub hasn't confirmed yet. It shows at once, lives only in the tab that made it, and reverts visibly if GitHub refuses it.
_Avoid_: Outbox entry, queued write

**Failed write**:
A pending write that didn't go through: GitHub refused it, it never reached GitHub, or beghu can't tell whether it did (a lost write, a maybe-posted comment). Its change is reverted, but it stays visible until the user retries or dismisses it, or reloads the tab. It offers Retry, except where sending it again can't work, or a comment may already be in the thread and hasn't yet looked for itself there.
_Avoid_: Error, rejected op

**Lost write**:
A failed write beghu lost track of: the server restarted while it was on its way, or had forgotten it (past 10 minutes, or past the 500 writes per account it remembers) when the tab sent it again, or the tab's resends went unanswered for 9 minutes. It may or may not have reached GitHub, so it's never sent again on its own; it says to check, and a lost comment looks for itself in the thread first.
_Avoid_: Dropped write, orphaned op

**Maybe-posted comment**:
A comment GitHub may have posted though beghu can't confirm it: GitHub answered with a 5xx or an answer beghu couldn't read, or didn't answer at all. It's never sent again on its own. It looks for itself in the thread, among the comments newer than any it could be confused with: exactly one by the same account with its text, and it shows as posted; none, or more than one, and it offers Retry.
_Avoid_: Unconfirmed comment, ghost comment

**Unsaved text**:
Text the user typed that the tab would lose by leaving: a comment draft, a comment GitHub never got, or an open title or body editor's text that differs from what it opened with or whose edit failed. Leaving, reloading or signing out asks first while there is some; a pending write alone doesn't, since the server finishes it without the tab.
_Avoid_: Dirty state, unsaved changes

**Post**:
An issue's or PR's body, or one of its comments: Markdown written on GitHub, which beghu renders on the server and sends as a compact tree, never as HTML.
_Avoid_: Message, entry, content

**Place**:
The issue or PR a post belongs to, which is all its rendering depends on besides its text: a bare `#n` in it means an issue in that repo, and its relative links resolve against that issue's page on GitHub.
_Avoid_: Context, location

**Ref**:
An issue, PR, comment, user or team a post refers to (`#12`, `acme/web#12`, a link to an issue, `@ilze-k`, `@acme/core`), which links when shown. Beside a post goes its refs map: what the viewer's mirror holds of the issues and PRs it refers to, which open in-app with their state; every other ref links to GitHub.
_Avoid_: Mention (for issues), link, cross-reference

**Digest**:
The SHA-256 of a post's Markdown. A comment's digest is how a maybe-posted or lost comment finds itself in the thread without the thread carrying every comment's text.
_Avoid_: Hash, checksum, fingerprint

**Attachment**:
A file someone uploaded to GitHub through its editor, which a post shows by its `user-attachments` URL: an image, a video, or another file. Images and videos load through beghu's attachment route, for viewers who can read a post holding them; other files are file chips.
_Avoid_: Upload, asset, user image

**Minted URL**:
The short-lived URL GitHub writes into a post's rendered HTML for each attachment in it, good for 300 s and for whoever holds it. beghu reads it from the HTML (with the viewer's token for the attachment route, the installation's for probes) and fetches the bytes from it; it never reaches the browser.
_Avoid_: Signed URL, JWT URL, private image URL

**Image proxy**:
beghu's route for any image a post names that isn't an attachment (`/api/img`): it fetches only URLs beghu signed when rendering a post, through an address guard on every hop, with size and time limits, for a signed-in session.
_Avoid_: Camo, image relay

**Probe**:
A server-side read of an image's or attachment's first bytes, to learn its size and type (or why it can't be shown) before the browser loads it, so the thread doesn't move. Its finding is stored per mirror; the bytes never are.
_Avoid_: Image check, prefetch

**Placeholder**:
What a post shows in an image's or video's place when it can't be shown: the image's box when its size is known, the alt text, why, a link to the original or to GitHub, and one Retry for a load that failed. The browser's broken-image icon never shows.
_Avoid_: Broken image, fallback, error tile

**File chip**:
How a post shows a file attachment that isn't an image or video: a small link with an icon and the file's name, opening on GitHub, where the viewer's own login downloads it.
_Avoid_: File link, download button

**Fake GitHub**:
A stand-in for GitHub used in local dev and CI. It keeps its own copy of the fixture, whose PRs are made of beghu's own merged commits, answers the API calls beghu makes, serves those PRs' code over git, signs in fixture users and sends webhooks back, with latency and failures set at runtime. Never used in production.
_Avoid_: Mock GitHub, GitHub stub, stand-in

**Held change**:
A layout change from a live update that waits while the user is in intent mode, so nothing moves under the pointer: a list's order changing (an issue moving, arriving or leaving), or the detail growing or shrinking (new comments, a body edit, a PR's files or commits after a push). It applies in reading mode, behind a shift cue and then animated. Changes to contents that don't move layout are never held, and neither is a change wholly off-screen: it applies at once and the reading position is kept.
_Avoid_: Frozen order, pending reorder

**Intent mode**:
The user may be about to act: the pointer is moving over the view or has rested on it under 5 s, a press, drag or text selection is in progress, a key was pressed outside a text field in the last 5 s, or a touch ended in the last 1 s. Held changes wait.
_Avoid_: Busy, active

**Reading mode**:
The pointer has been still for 5 s or more, or is away from the view, with no keys, presses or touches meanwhile. Held changes apply, each behind a shift cue.
_Avoid_: Idle

**Shift cue**:
A still mark at the exact spot of a held change, shown for a moment before it applies: a line where something will open (a comment, a paragraph, a row, a first blocker) and an outline on what will go. It marks only the part that changes, such as one property line, never a whole section around it.
_Avoid_: Warning, toast, transition indicator

**Touchpoint**:
Something a view lets the keyboard do, by name (next issue, comment, close/reopen), while the view can do it. Keys reach a touchpoint only through the keymap in effect, and only where the focus is in an area it works in: an issue's write keys need the focus in the issue.
_Avoid_: Shortcut handler, hotkey, command

**Selection**:
The issue the list's keys are on: the open issue, or the one the keys just stepped to while it opens. Its row is the one in the tab order when it's on screen, and it follows the issue, not the row's position.
_Avoid_: Cursor, highlighted row, current row

**Context**:
In Tree mode, an ancestor shown only because one of the view's matches is below it: dimmed but selectable, and open by default, so a filtered tree opens along each path to a match.
_Avoid_: Dimmed ancestor, filler node

**Focus view**:
The list's third mode: a tree with one root, the issue in focus, and what's reached down from it along one chain, its sub-issues (parent-child) or what it blocks and what those block (blocking), with each issue's linked PRs as leaves. Opening an issue that isn't on screen in it puts that issue in focus and clears the search's words, keeping its qualifiers; one that is only opens.
_Avoid_: Zoom, drill-down, subtree view

**Repeat**:
In Focus view, an issue reached again after the place it first shows (two blockers block it, or a loop): marked "shown above", with nothing under it.
_Avoid_: Duplicate, clone

**Match mode**:
How a search's text affects the list order: Blend (match field weighted against age on the sort key), Best match (title matches, then body, then comment), or Off (the text only filters). Under Blend and Best match, an issue whose number a word names (`2273`, `#2273`) comes before every field's matches.
_Avoid_: Relevance, search ranking

**Preference**:
A choice a user makes about how beghu looks or behaves for them. A device preference (theme, divider and column widths, tree expand state) stays in the browser where it was set. An account preference (comment order, key bindings) is stored per connected account on the server and follows that account to every browser.
_Avoid_: Setting, user config

**Contract check**:
The scheduled check that sends Fake GitHub's request set to real GitHub and compares each answer's fields and types with the fake's recorded templates, so the fake can't drift from GitHub. It has a read run and a write run.
_Avoid_: API test, conformance test

**Template**:
The recorded shape of one GitHub answer or webhook payload (its fields, their kinds, and the values beghu relies on), kept with Fake GitHub. The fake may answer only what its template holds, and GitHub must still answer all of it.
_Avoid_: Fixture, snapshot, schema

**Drift**:
An answer from GitHub that no longer fits its template: a field gone, or of another kind. Drift fails the contract check and is reported on one issue on the sandbox. Webhook events not seen for 14 days are coverage gaps, not drift.
_Avoid_: Breakage, mismatch

**Read run**:
The nightly half of the contract check: reads on the two sandboxes with read-only tokens, git's among them, plus the webhook payloads read back from the App's delivery log.
_Avoid_: Nightly check

**Write run**:
The weekly half of the contract check: each of beghu's writes made on a sandbox and undone in the same run, which then checks the sandbox is as it found it.
_Avoid_: Write test

**Sandbox**:
`AdvanGrid/beghu-sandbox`, the real repo beghu's tooling writes to: the contract check's write run, and dev mode against real GitHub, which refuses writes anywhere else. The public `AdvanGrid/beghu-queue-sandbox` is the second one, for what needs a merge queue or running Actions. The contract check's App is on these two and nothing else.
_Avoid_: Test repo, scratch repo

**Machine user**:
The AdvanGrid bot account whose non-expiring token runs the contract check's user-token half and its writes.
_Avoid_: Bot user, service account


### PR view

**PR view**:
The full-screen view of a pull request: its files' diffs, and the graph an agent drew of it, from services and modules down to claims and exact code lines.
_Avoid_: PR graph, diagram

**Analysis**:
The graph one connected account's agent built for one PR at one head, with its claims. Only the latest is kept, and it belongs only to the account that uploaded it.
_Avoid_: Report, review

**Analysis run**:
One attempt to produce an analysis: started by the button, the beghu CLI or beghu itself, pinned to the PR's head, and open to uploads until it's idle.
_Avoid_: Job, session

**CLI sign-in**:
The beghu CLI's credential on one machine for one connected account, made by `beghu login` once a person signed in to beghu approves its code, and listed on the setup page by the machine's name. It can only start analysis runs and act within them; it expires after 90 days unused, and goes when it's revoked or its account goes dormant or disconnects. Signing out of a browser leaves it.
_Avoid_: API key, CLI token, personal access token

**Claim**:
A statement of fact about the code in an analysis, backed by evidence: exact lines at base or head. It is supported or undetermined, never a judgement.
_Avoid_: Finding, note

**Purpose**:
Something the PR sets out to do, from its description, its linked issues and its code. Purposes form a second view that crosses the code's structure; one purpose can span many parts, and a part can serve several.
_Avoid_: Goal, intent, feature

**Part**:
A node of the analysis that is code: a service, app, library or module, always a real folder or files. A top-level part hangs directly off the system.
_Avoid_: Component, group

**Line**:
One interaction drawn between two nodes: a call, a data flow or an event, at run time, build time or in tests. Using a part is a line; importing it is not. A call line names the callee's responsibility it uses.
_Avoid_: Edge, dependency, connection

**Area**:
One agent's share of a split analysis run: a disjoint slice of the repo drawn from its own structure. A system area covers unchanged parts and draws only their lines and responsibilities.
_Avoid_: Chunk, shard

**Seam hint**:
A line an area expects to cross into another area, left for the seam pass to draw or reject. It never reaches the upload.
_Avoid_: Cross-ref, TODO edge

**Candidate**:
A pair of top-level parts where one might use the other, found from imports, manifests or config, which the caller's area must draw as lines or reject with a claim. It never reaches the upload.
_Avoid_: Suspected edge, dependency

**Partly drawn part**:
An unchanged part opened only along the paths a line, step, purpose or conflict needs, so it holds some of its modules, not all.
_Avoid_: Stub, partial node

**Conflict**:
Two facts about a PR that don't agree, side by side with their sources and no verdict: what the description or an issue says against the code, two purposes against each other, or a purpose's rule against code outside the diff.
_Avoid_: Issue, problem, finding

**Canvas**:
The PR view's one drawing of the code view, where parts open in place as frames. A purpose's fold is drawn on it too. The order of actions isn't: it has its own tab, Order (`tab=order`), beside Files, Canvas and Path; on a phone, the map's "Order of actions".
_Avoid_: Drawn graph, Clusters, diagram

**Scope**:
Within what the PR view stands: the whole PR, a purpose, the unclaimed parts, or the code view. The canvas draws it (a place's fold, or layout A in the code view) and the crumb starts at it. It's the URL's `at`, left out at its default, the focus's place. Picking a purpose or the unclaimed parts sets it; a pick the scope's fold can't draw moves it to the code view.
_Avoid_: Place (for the code view too), mode, level

**Focus**:
What the PR view's panel reads about: a part, line, purpose, conflict, step, group or boundary, or nothing. It's the URL's `sel`. Not Focus view, the list's mode, nor keyboard focus.
_Avoid_: Selection (in the PR view), current item

**Crumb**:
The PR view's one way up: one trail for the whole analysis, on every tab but Files, Scope › Focus ("All purposes › ● Purpose › service › module › part"). Its scope crumbs move the scope as a purpose pick does; the focus's are its containment parents (a part's, a line's from-part's), a step's scenario and chapter, or nothing more. The last crumb is where the reader is. Backspace walks it up one crumb. Not Path's crumbs, which are its trail of picks.
_Avoid_: Breadcrumbs, trail (for this), Up from here

**Path**:
The PR view's second explorer: columns of cards, one per pick, each holding what the picked card connects to.
_Avoid_: Columns view, drill-down

**Fold plan**:
How the canvas rolls a purpose's parts up to a budget of blocks (16, or 8 on a phone): made once per purpose, so later opens never rearrange it.
_Avoid_: Purpose layout, roll-up

**Group**:
A block on the canvas that isn't a part: a column, a box, or a fold of same-kind siblings ("middleware in 21 services").
_Avoid_: Cluster, grouping node

**Rest block**:
A muted, dashed block on the canvas that stands for parts left out, because they don't serve the purpose or weren't drawn. It can't be opened.
_Avoid_: Stub, placeholder

**Trunk**:
Lines that run along the same stretch of the drawing, merged into one thick stroke.
_Avoid_: Bundle, highway
