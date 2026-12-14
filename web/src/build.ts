// Which build the tab runs, and whether beghu has moved on to another (spec #86). The shell names
// its build (`<meta name="beghu-build">`, crates/server/src/shell.rs); in dev, where Vite serves
// the shell, the tab takes the first build beghu names as its own. Every API answer names the
// server's build (`X-Beghu-Build`, api.ts), and so does the stream's `reset` (live.ts), which
// every stream opens with: a tab whose stream reconnects after a deploy hears at once. An answer
// the browser may keep (a PR's claims) isn't read: its copy names the build that first served it.
//
// Once beghu names another build, the tab's next in-app navigation is a full document load, which
// gets the new build's shell and code; the old build's lazy chunks may be gone (pruned a day after
// the deploy, docs/deploy.md). It waits while the tab holds unsaved text (unsaved.ts), while a
// write is on its way, and while the focus is in a text field (typing in the filter box changes
// the URL at every token): those navigations stay in the app, and the first one made without
// goes. A navigation that stays on the page, only its search changing (the filter box's tokens,
// every pick, open and fold in the PR view, and Back and Forward between them), stays in the app
// too: a load there would blink the page mid-gesture and drop what the entry kept (a double-click's
// open, the canvas's drawing). The first navigation to another page loads.

import { useBeforeLeave } from "@solidjs/router";
import { isTextField } from "./keys";
import { unsavedText } from "./unsaved";

let mine = document.querySelector<HTMLMetaElement>('meta[name="beghu-build"]')?.content || undefined;
let behind = false;
/** Writes on their way (`whileWriting`). */
let writes = 0;

/**
 * An API answer's `X-Beghu-Build`, unless the answer may be the HTTP cache's: one kept for a time
 * (a PR's claims, `immutable` for a year) carries the build that first served it, so after a
 * deploy it would name the old build on every load, and every navigation would load again.
 */
export function noteBuildOf(res: Response): void {
  const cache = res.headers.get("cache-control") ?? "";
  if (/\bimmutable\b|\bmax-age=[1-9]/.test(cache)) return;
  noteBuild(res.headers.get("x-beghu-build"));
}

/** beghu says it runs `build` (a fresh answer's header, or the stream's). */
export function noteBuild(build: string | null | undefined): void {
  if (!build) return;
  if (mine === undefined) mine = build;
  else if (build !== mine) behind = true;
}

/** Runs `send` (a write, with its resends) as a write on its way: the load waits for it. */
export async function whileWriting<T>(send: () => Promise<T>): Promise<T> {
  writes++;
  try {
    return await send();
  } finally {
    writes--;
  }
}

/** Whether a full load now would cost the user something: text, a write, a field being typed in. */
function busy(): boolean {
  return unsavedText() || writes > 0 || isTextField(document.activeElement);
}

/**
 * Loads `url` as a whole document, its shell fetched afresh: it puts `url` in the address bar
 * (as a new history entry, or in place of this one) and reloads. A plain navigation could take
 * the old build's shell from the HTTP cache (`private, max-age=300`), naming chunks that are
 * gone; a reload revalidates it.
 */
export function loadAfresh(url: string, replace: boolean): void {
  if (url !== location.pathname + location.search + location.hash) {
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  }
  location.reload();
}

/**
 * The rule, in the router (call once, under it): once beghu runs another build, a navigation the
 * app would make in place loads the document instead, unless it would cost the user something
 * (`busy`) or stays on the page (only the search changes). Back and Forward between the app's own
 * pages have moved the address bar already, so they reload it.
 */
export function newBuildOnNavigate(): void {
  useBeforeLeave((e) => {
    if (!behind || e.defaultPrevented || busy()) return;
    // Back and Forward: the address bar is the destination already.
    const to = typeof e.to === "number" ? location.pathname : new URL(e.to, location.href).pathname;
    if (to === e.from.pathname) return;
    if (typeof e.to === "number") {
      location.reload();
      return;
    }
    e.preventDefault();
    loadAfresh(e.to, e.options?.replace === true);
  });
}
