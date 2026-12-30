// Pages (#261): the layout below 900 px and on a phone on its side (`media.pages`), where an issue,
// a PR and the app's other panels each cover the window, over the list. Root.tsx lays the page
// out; the DOM is the same in both layouts, so a window that crosses the width redraws and nothing
// typed, open or scrolled is lost.
//
// The list stays where it was under the page, inert. The page closes to it (`closePage`): back in
// the browser's history to the list's own entry, so the list isn't one entry further on each time.
//
// In first-load JS: only what the list and the keys need. A PR's swipe is pull/swipe.ts.
import { createSignal, untrack } from "solid-js";
import { covered } from "./keys";
import { detailBars } from "./layout.stylex";
import { media } from "./tokens.stylex";

/** Whether the window has pages, as it changes. */
const query = matchMedia(media.pages.replace("@media ", ""));
const [pages, setPages] = createSignal(query.matches);
query.addEventListener("change", () => setPages(query.matches));
export { pages };

/** What the page's bar calls the issue or PR it shows, once its detail is here (IssuePanel.tsx): its `atString`, lower case, and its title. */
const [pageTitle, setPageTitle] = createSignal<{ at: string; title: string }>();
export { pageTitle, setPageTitle };

/** The bars stuck over the top of a detail's scroller, in px: the title's, and a PR's tabs. */
export const barsOver = (pr: boolean): number => (pages() ? 0 : detailBars.titleBar) + (pr ? (pages() ? detailBars.tabBarPage : detailBars.tabBar) : 0);

/** What to do once the page is gone, in place of the focus going to the page's row. */
let after: (() => void) | undefined;
export function takeAfter(): (() => void) | undefined {
  const a = after;
  after = undefined;
  return a;
}

/**
 * Closes the page over the list at `list` (`/issues` and the view): back to that entry if it's one
 * of this tab's before, else on to it, through `go`. `then` runs once the list is there.
 */
export function closePage(list: string, go: (to: string) => void, then?: () => void): void {
  if (!untrack(covered)) return then?.();
  after = then;
  // The Navigation API knows the tab's entries. A browser without it goes on to the list.
  const nav = (window as { navigation?: Navigation }).navigation;
  const at = nav?.currentEntry?.index ?? -1;
  const to = new URL(list, location.href).href;
  const back = at > 0 ? nav!.entries().slice(0, at).findLastIndex((e) => e.url === to) : -1;
  if (back >= 0) history.go(back - at);
  else go(list);
}
