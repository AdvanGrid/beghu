// Selecting a PR: telling beghu someone looks at it now (`POST …/pulls/{n}/select`), so its reads
// from GitHub go first and its head is compared with GitHub's. Nothing on screen waits for it, and
// one that fails says nothing: the PR shows what beghu has.
//
// A click (any navigation but a keyed one) sends it at once, keys once they've rested as the
// list's preloads do, and a pointer resting on a link to a PR after 65 ms. A keyboard neighbour's
// preload never does.
//
// A selected PR's file list loads too, once its detail is here (pull/lists.ts): a click on the
// Files tab then finds it.
//
// `pullTab` is the tab a PR's panel shows, kept from PR to PR for the page's life.
//
// `fetchOf` is what beghu last said of a selected PR's read that GitHub is failing (a `fetch`
// event, live.ts), until the PR's facts arrive (`pull`). Its checks' read is told apart, as nothing
// else waits for it. A read beghu gave up on is said again right after those.
import { createSignal, untrack } from "solid-js";
import { accountHeaders } from "./account";
import { atOfPath, atString, type At } from "./at";
import type { StreamFetch } from "./bindings/StreamFetch";
import { shows, watchOpened } from "./opened";

/** The rest a held key's repeats never reach (IssueList.tsx, `PRELOAD_REST_MS`). */
const KEYS_REST_MS = 150;
const HOVER_MS = 65;
/** A hover and the click that follows it are one selection. */
const ONE_SELECTION_MS = 5000;

/** A read of a selected PR GitHub is failing: the next attempt, and when it comes. */
export type Fetching = {
  attempt: number;
  of: number;
  /** When the next attempt starts (`performance.now()`); `undefined` once beghu gave up. */
  at?: number;
  /** How long the whole wait is, in seconds. */
  wait: number;
};

const [fetching, setFetching] = createSignal<ReadonlyMap<string, Fetching>>(new Map());

/** What of a PR is being read: a file, or its checks. */
type Part = { path: string } | "checks";

/** A PR, or a part of it. */
const keyOf = (repo: string, number: number, part?: Part) => `${repo}/${number}`.toLowerCase() + (part === undefined ? "" : part === "checks" ? "?checks" : `:${part.path}`);

/** The failing read of the PR at `a`, or of a part of it, if beghu says there's one. */
export function fetchOf(a: At, part?: Part): Fetching | undefined {
  return fetching().get(keyOf(`${a.owner}/${a.repo}`, a.number, part));
}

/** A `fetch` event. */
export function noteFetch(f: StreamFetch): void {
  const next = new Map(untrack(fetching));
  next.set(keyOf(f.repo, f.number, f.checks ? "checks" : f.path === undefined ? undefined : { path: f.path }), {
    attempt: f.attempt,
    of: f.of,
    wait: f.wait ?? 0,
    at: f.wait === null ? undefined : performance.now() + f.wait * 1000,
  });
  setFetching(next);
}

/** The file arrived, or failed: nothing of it is retried now. */
export function forgetFileFetch(a: At, path: string): void {
  const next = new Map(untrack(fetching));
  if (next.delete(keyOf(`${a.owner}/${a.repo}`, a.number, { path }))) setFetching(next);
}

/**
 * `parts` of the PR arrived (all of them if none is named), or, with no PR named, the stream missed
 * whatever came.
 */
export function forgetFetch(repo?: string, number?: number, parts?: readonly string[]): void {
  if (repo === undefined || number === undefined) {
    setFetching(new Map());
    return;
  }
  const next = new Map(untrack(fetching));
  // Its checks come on their own, and say nothing of the rest.
  const code = parts === undefined || parts.some((p) => p !== "checks");
  const checks = parts === undefined || parts.includes("checks");
  const went = [code && next.delete(keyOf(repo, number)), checks && next.delete(keyOf(repo, number, "checks"))];
  if (went.includes(true)) setFetching(next);
}

/** The tabs of a PR's panel, in order: a digit's key is the nth (keys.ts). */
export const PULL_TABS = ["brief", "files", "checks", "commits", "discussion"] as const;
export type PullTab = (typeof PULL_TABS)[number];

const [pullTab, setPullTab] = createSignal<PullTab>("brief");
export { pullTab, setPullTab };

/** Where Discussion is to open: at a comment of a PR, or at the description. */
export type Spotlight = { path: string; comment: number } | "body";
let spotlight: Spotlight | undefined;

/** Opens Discussion there. */
export function openDiscussionAt(where: Spotlight): void {
  spotlight = where;
  setPullTab("discussion");
}

/** Where Discussion, opening now, was asked to; once. */
export function takeSpotlight(): Spotlight | undefined {
  const s = spotlight;
  spotlight = undefined;
  return s;
}

let last: { key: string; at: number } | undefined;

/** Tells beghu the PR at `a` is selected; `again` whatever was sent of it before (Retry). */
export function selectPull(a: At, again = false): void {
  const key = atString(a).toLowerCase();
  const now = performance.now();
  if (!again && last?.key === key && now - last.at < ONE_SELECTION_MS) return;
  last = { key, at: now };
  if (again) forgetFetch(`${a.owner}/${a.repo}`, a.number);
  const path = `/api/${encodeURIComponent(a.owner)}/${encodeURIComponent(a.repo)}/pulls/${a.number}/select`;
  fetch(path, { method: "POST", headers: accountHeaders() }).catch(() => {
    // Not sent: the next selection of it is another.
    if (last?.key === key) last = undefined;
  });
}

/** The PR at `path` is selected; its file list loads, if it's the panel that shows it. */
function select(a: At, path: string): void {
  selectPull(a);
  if (path.endsWith("/view")) return;
  // A list that doesn't load says so where it shows.
  import("./Pull").then((m) => m.preloadFiles(a)).catch(() => undefined);
}

/** The PR a link or a page leads to: its own page, or its view. */
const pullOf = (path: string): At | undefined => (path.includes("/pull/") ? atOfPath(path.replace(/\/view$/, "")) : undefined);

/** Whether the last thing the user did was a key, and the selection waiting for its rest. */
let keyed = false;
let resting: ReturnType<typeof setTimeout> | undefined;

/** The tab went to `path` (router.tsx): if it's a PR's, the PR is selected, and open (opened.ts). */
export function wentTo(path: string): void {
  clearTimeout(resting);
  const a = pullOf(path);
  if (!a || Number.isNaN(a.number)) return shows(undefined);
  const there = () => {
    select(a, path);
    shows(a);
  };
  if (keyed) resting = setTimeout(there, KEYS_REST_MS);
  else there();
}

/** Watches the pointer, the keys and whether the tab is in front, for the page's life. */
export function watchSelecting(): void {
  watchOpened();
  let over: Element | null = null;
  let hovering: ReturnType<typeof setTimeout> | undefined;
  addEventListener("keydown", () => (keyed = true), { capture: true, passive: true });
  addEventListener("pointerdown", () => (keyed = false), { capture: true, passive: true });
  addEventListener(
    "pointerover",
    (e) => {
      const link = (e.target as Element | null)?.closest?.("a[href]") ?? null;
      if (link === over) return;
      over = link;
      clearTimeout(hovering);
      if (e.pointerType === "touch" || !(link instanceof HTMLAnchorElement) || link.origin !== location.origin) return;
      const a = pullOf(link.pathname);
      if (a) hovering = setTimeout(select, HOVER_MS, a, link.pathname);
    },
    { passive: true },
  );
}
