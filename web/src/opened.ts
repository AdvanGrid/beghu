// Which PR this tab shows now, in the panel, on its page or in the PR view: told to beghu as it
// changes (`PUT /api/open`, crates/server/src/live.rs), since what GitHub sends no webhook of is read
// every so often while a PR is open. Not a selection (selecting.ts), which is one moment: a hover
// selects a PR too, and nothing says when that's over.
//
// The tab goes by the name its stream gave it. Each stream opens with a `reset` that has one, so what
// the tab shows is said again after a reconnect or a restart of beghu's. One in the background shows
// nothing: nobody looks, and as it's back in front it says so.
//
// It's said once things have stood for a second: the first frame has no request of this beside its own,
// and a walk down the list says only where it stops.
import { accountHeaders } from "./account";
import type { At } from "./at";

/** The name of the tab's stream. */
let tab: string | undefined;
let shown: At | undefined;
/** What beghu was last told. */
let told: string | undefined;
let telling = false;

const REST_MS = 1000;
const RETRY_MS = 5000;

const say = (a: At | undefined) => JSON.stringify({ tab, pull: a && !document.hidden ? { owner: a.owner, repo: a.repo, number: a.number } : null });

/** Tells beghu what it doesn't know yet, one request at a time: the last one sent is how things are. */
async function tell(): Promise<void> {
  if (telling || tab === undefined) return;
  telling = true;
  for (let now = say(shown); now !== told; now = say(shown)) {
    told = now;
    try {
      // Refused, it's told again with the next change: the stream ends with the tab's access.
      await fetch("/api/open", { method: "PUT", headers: { ...accountHeaders(), "content-type": "application/json" }, body: now });
    } catch {
      told = undefined;
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  }
  telling = false;
}

let resting: ReturnType<typeof setTimeout> | undefined;
function tellSoon(): void {
  clearTimeout(resting);
  resting = setTimeout(() => void tell(), REST_MS);
}

/** The tab shows the PR at `a` now, or none. */
export function shows(a: At | undefined): void {
  shown = a;
  tellSoon();
}

/** The tab has a stream of this name now, of which beghu knows nothing yet. */
export function noteTab(name: string | undefined): void {
  tab = name;
  told = say(undefined);
  tellSoon();
}

/** Watches whether the tab is in front, for the page's life. */
export function watchOpened(): void {
  document.addEventListener("visibilitychange", tellSoon);
}
