Closes #219.

The PR view's URL used `sel` for three things: what the panel shows, which fold the canvas draws, and where Path's trail starts. So one click could change any of the three, depending on what was clicked. This PR gives each of those its own owner in the URL, makes browser history the only way back, and replaces the separate "up" trails with one crumb.

## What changes

- **Scope (`at=`)**: a new URL parameter, `pr`, `purpose:<slug>`, `unclaimed` or `code`. Its default is the selection's place, so links written before this change open the same view. The canvas's mode comes only from `at`: the store's private `mode` and `left` are gone, and a reload, Back or a shared link draws the same thing.
  - Picking a purpose or the unclaimed parts sets both `at` and `sel`. Picking anything else sets only `sel`, except a part the scope's fold can't draw, which moves to `at=code` in the same history entry.
  - A background click and Escape set the focus back to the scope.
  - `forward.ts` carries `at` forward when a purpose is renamed, merged, dropped or split.
- **One way back**: every open, fold, Open inside, Fold to groups and Start over is a history entry carrying the canvas's drawing, at every width. Removed: the canvas's ← Back button, the panel's link back to where it came from, and the fold bar's "← Back to". Stepping through "used by N parts", Order's j/k and the step panel's Previous/Next take one Back to leave. A desktop double-click that opens a part is one entry with its pick, as the phone's double tap already was.
- **One way up**: the crumb, Scope › Focus, on every tab and in the phone's drawer. It replaces the fold bar's trail and the walk's "Up from here". Backspace moves up one crumb, purposes included.
- **Kept drawings**: each scope keeps its opens and folds per lens, so coming back to it by a pick draws it as the reader left it.
- **Order of actions is a tab** (Canvas · Path · Order, `tab=order`) with its own bar, and the canvas toolbar loses its greyed-out controls. Its chapter and pill opens are history entries. Old `lens=order` links open the Order tab. On the phone it is "Map: Blocks | Order of actions".
- **Path keeps its trail**: a focus set elsewhere no longer replaces it. A bar offers "Start Path here" instead.
- CONTEXT.md adds **Scope**, **Focus** and **Crumb**, and the header comments of the changed files are updated.

Fable 5.2 reviewed the spec before the build, and the branch after it. The branch review found 13 issues and all are fixed here: among them, a lens switch that could move the scope to the code view, "Start Path here" resetting the scope, Order clearing the focus to nothing, kept drawings filed under the other width's key, and the phone's map view lost on Back. The fix for the desktop double-click also fixed a real timing bug behind the phone double-tap failure (`phone.spec.ts:404`).

## Checks (local, host at load 65–100)

- `web/`: `typecheck`, `lint`, `test:lint` (172) and `vite build` pass.
- `browser.pr-view.kb`: 96.9 KB of the 98.3 KB budget (it was 98.0 after the first phase). Moving Order's step Lines menu and key samples into Order's own chunk paid for the crumb. `browser.cold.pr-view-modules` is 0, and `perf-budgets.toml` is unchanged.
- e2e:

| Project | Result |
|---|---|
| purposes | 33/33 |
| order | 23/23 |
| phone | 23/23 (Chromium) |
| pr-view | 29/29 |
| path | 24/25 |
| canvas | 29/31 |

- The failures are a glide timing test (`canvas.spec.ts:512`, which also fails without this change), a second glide test (`canvas.spec.ts:467`) that is over its halfway-frame limit by 3–36 ms and passed 2 of 3 times alone, and a reload timeout (`path.spec.ts:784`, which also fails without this change). All three track host load; CI's run settles them.
- Not run locally: `phone-webkit` (no WebKit on this host), and the local `./dev-ctl perf` timing gates, which were too noisy at this load. CI's perf check runs them.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

