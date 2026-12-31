// A PR's two lists, its files by folder and its commits (crates/server/src/repo_store/serve.rs).
// Each is named by what's in it: the detail's `pull` section gives the names, a push gives others,
// and an old one is Gone. So a list the tab has never goes stale, and it keeps the last few.
//
// The files load as their PR is selected (`preloadFiles`, selecting.ts), never for a keyboard
// neighbour, and again as a push names new ones; with them the diffs of the PR's first screen and
// the PR view's Files, so `P` finds it all here. The commits load when their tab opens.
import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import { getIssue, getIssueAt, Gone, request, SessionEnded, signIn } from "../api";
import { atString, idAt, type At } from "../at";
import type { PullCommits } from "../bindings/PullCommits";
import type { PullFiles } from "../bindings/PullFiles";
import { pages } from "../pages";
import { api, firstOf, preloadDiffs } from "./diffs";

/** How many lists the tab keeps: the last read. */
const KEPT = 12;

type Kept = { value?: unknown; read: Promise<unknown> };
const kept = new Map<string, Kept>();

/** The list at `url`: itself if the tab has it, else on its way. A failed read isn't kept. */
function list<T>(url: string): T | Promise<T> {
  let k = kept.get(url);
  if (!k) {
    const read = request<T>(url);
    const mine: Kept = { read };
    k = mine;
    read.then(
      (value) => (mine.value = value),
      () => kept.get(url) === mine && kept.delete(url),
    );
  }
  kept.delete(url);
  kept.set(url, k);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  return k.value === undefined ? (k.read as Promise<T>) : (k.value as T);
}

export const filesOf = (a: At, digest: string) => list<PullFiles>(api(a, `files/${digest}`));
export const commitsOf = (a: At, digest: string) => list<PullCommits>(api(a, `commits/${digest}`));

/** The tab has the list `digest` names from elsewhere. */
export function keepFiles(a: At, digest: string, value: PullFiles): void {
  kept.set(api(a, `files/${digest}`), { value, read: Promise.resolve(value) });
}

/** Whether the tab has a list of the files of the PR at `a`. */
export const hasFiles = (a: At): boolean => [...kept].some(([url, k]) => k.value !== undefined && url.startsWith(api(a, "files/")));

/** The PR the panel shows, and its files' name. */
let open: { key: string; digest: string | undefined } | undefined;
const keyOf = (a: At) => atString(a).toLowerCase();

/** The panel shows the PR at `a`: a push that names new files loads them. */
export function showsPull(a: At, digest: string | undefined): void {
  const key = keyOf(a);
  const pushed = open?.key === key && digest !== undefined && digest !== open.digest;
  open = { key, digest };
  if (pushed) void Promise.resolve(filesOf(a, digest)).catch(() => undefined);
}

/** The panel shows it no more. */
export function hidesPull(a: At): void {
  if (open?.key === keyOf(a)) open = undefined;
}

/**
 * Loads the files of the PR at `a`, whose detail is on its way or here, then what the PR view would
 * open with. Rejects if the detail or the list fails.
 */
export async function preloadFiles(a: At): Promise<void> {
  let digest = open?.key === keyOf(a) ? open.digest : undefined;
  if (digest === undefined) {
    // The same read the panel (or the link's preload) makes: the router answers both with one.
    const id = untrack(() => idAt(a));
    const d = await (id === undefined ? getIssueAt(atString(a)) : getIssue(id));
    digest = d.pull?.digest;
  }
  if (digest === undefined) return;
  const files = await filesOf(a, digest);
  // On a page a file opens on GitHub.
  if (untrack(pages)) return;
  preloadDiffs(a, firstOf(files.folders.flatMap((f) => f.files)), files.diffs);
  // A chunk that doesn't load says so when the view opens.
  for (const chunk of [import("../pr-view/View"), import("../pr-view/files/Files")]) chunk.catch(() => undefined);
}

/** One turn of the event loop: what a read wrote is on screen. */
const turn = () => new Promise((r) => setTimeout(r));

/**
 * The list `digest` names, following a push: the one on screen stays until the next is here, and
 * stays, with `behind` set, if that doesn't load. `load` reads one, and `again` the detail, which
 * has the new name when an old one is Gone. The first read's failure is thrown, to the tab's
 * boundary.
 */
export function followed<T>(digest: () => string, load: (digest: string) => T | Promise<T>, again: () => Promise<void>) {
  let wanted = untrack(digest);
  const [shown, setShown] = createSignal(wanted);
  const [behind, setBehind] = createSignal(false);
  const go = (to: string) => {
    wanted = to;
    setBehind(false);
    const got = load(to);
    if (!(got instanceof Promise)) return void setShown(to);
    got.then(
      () => wanted === to && setShown(to),
      (e: unknown) => {
        if (wanted !== to) return;
        if (e instanceof SessionEnded) return signIn();
        if (!(e instanceof Gone)) return void setBehind(true);
        // Another push: the detail names the list after it.
        void again()
          .then(turn)
          .then(() => wanted === to && setBehind(true));
      },
    );
  };
  createEffect(digest, (to) => {
    if (to !== wanted) go(to);
  });
  const first = async (to: string, got: Promise<T>): Promise<T> => {
    try {
      return await got;
    } catch (e) {
      if (!(e instanceof Gone)) throw e;
      await again();
      await turn();
      const now = untrack(digest);
      if (now === to) throw e;
      return load(now);
    }
  };
  const value = createMemo(() => {
    const to = shown();
    const got = load(to);
    return got instanceof Promise ? first(to, got) : got;
  });
  return { value, behind, retry: () => go(untrack(digest)) };
}
