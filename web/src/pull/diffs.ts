// Changed files' diffs (crates/server/src/repo_store/file.rs), one request a file. An address names
// both blobs, what they're coloured as, and the version of the diff and of the colours, so an answer
// never goes stale: the tab keeps the last ones read, and the browser's cache has the rest. Only a
// large file that had to come from GitHub first may be sent without its colours, as `pending`; the
// same address is asked again at once then, and has them when it answers (`colouredOf`).
//
// They load ahead of being opened: a PR's first screen as it's selected (`preloadFiles`,
// lists.ts), a folder's first files and a file's own while the panel's Files rests on it (Files.tsx),
// and in the PR view the files next to the open one. One that isn't on beghu yet is fetched from
// GitHub, the request held until it's there; `fetchOf` (selecting.ts) says when that goes badly.
import { request } from "../api";
import type { At } from "../at";
import type { PullFile } from "../bindings/PullFile";
import type { PullFileDiff } from "../bindings/PullFileDiff";

/** Where beghu answers for the PR at `a`. */
export const api = (a: At, rest: string) => `/api/${encodeURIComponent(a.owner)}/${encodeURIComponent(a.repo)}/pulls/${a.number}/${rest}`;

/** Past this many changed lines a file isn't drawn, as the server has it (code.rs, `MOST_LINES`). */
const MOST_LINES = 50_000;
/** The mode git gives a submodule. */
const SUBMODULE = "160000";
/** How many lines a first screen is, and about how many each file adds to its changed ones: the server's (code.rs). */
const FIRST_ROWS = 100;
const ROWS_AROUND = 7;

/** A file's blobs: the old one, and the new. */
export type Sides = { old?: string; new?: string };
export const sidesOf = (f: PullFile): Sides => (f.status === "removed" ? { old: f.old ?? f.sha } : { old: f.old, new: f.sha });

/** What there is to say of a file whose diff isn't asked for; undefined for the others. */
export type Plain = { is: "submodule" } | { is: "too_many"; lines: number } | { is: "same"; moved: boolean };
export function plainOf(f: PullFile): Plain | undefined {
  if (f.modes?.includes(SUBMODULE)) return { is: "submodule" };
  const lines = f.additions + f.deletions;
  if (lines > MOST_LINES) return { is: "too_many", lines };
  const s = sidesOf(f);
  if (s.old === s.new) return { is: "same", moved: f.previous !== undefined };
  return undefined;
}

export function diffUrl(a: At, f: PullFile, version: string): string {
  const s = sidesOf(f);
  return api(a, `diffs/${s.old ?? "none"}/${s.new ?? "none"}/${version}${f.lang ? `?lang=${f.lang}` : ""}`);
}

/** How many changed lines the kept diffs may have in all: PR 191's, twice over. */
const KEPT_LINES = 200_000;

type Kept = { value?: PullFileDiff; read: Promise<PullFileDiff>; lines: number; coloured?: Promise<PullFileDiff> };
const isPending = (d: PullFileDiff | undefined) => d?.kind === "lines" && d.pending === true;

const kept = new Map<string, Kept>();
let lines = 0;

function drop(url: string): void {
  lines -= kept.get(url)?.lines ?? 0;
  kept.delete(url);
}

function keep(url: string, f: PullFile, read: Promise<PullFileDiff>, value?: PullFileDiff): Kept {
  const k: Kept = { read, value, lines: f.additions + f.deletions + ROWS_AROUND };
  drop(url);
  kept.set(url, k);
  lines += k.lines;
  for (const old of kept.keys()) {
    if (lines <= KEPT_LINES || old === url) break;
    drop(old);
  }
  read.then(
    (v) => {
      k.value = v;
      if (isPending(v)) colour(url, k);
    },
    () => kept.get(url) === k && drop(url),
  );
  return k;
}

/** Asks for the diff at `url` again, which came without its colours. If that fails, its next opening does. */
function colour(url: string, k: Kept): Promise<PullFileDiff> {
  k.coloured ??= request<PullFileDiff>(url).then(
    (v) => (k.value = v),
    (e: unknown) => {
      k.coloured = undefined;
      throw e;
    },
  );
  k.coloured.catch(() => undefined);
  return k.coloured;
}

/** The diff of `f` with its colours, if `diffOf` gave one that's still without. */
export function colouredOf(a: At, f: PullFile, version: string): Promise<PullFileDiff> | undefined {
  const url = diffUrl(a, f, version);
  const k = kept.get(url);
  return k && (k.coloured || isPending(k.value)) ? colour(url, k) : undefined;
}

/** The diff of `f`: itself if the tab has it, else on its way. A failed read isn't kept. */
export function diffOf(a: At, f: PullFile, version: string): PullFileDiff | Promise<PullFileDiff> {
  const url = diffUrl(a, f, version);
  const has = kept.get(url);
  if (has) {
    // The last asked for is the last to go.
    kept.delete(url);
    kept.set(url, has);
  }
  const k = has ?? keep(url, f, request<PullFileDiff>(url));
  return k.value ?? k.read;
}

/** The tab has the diff of `f` from elsewhere. */
export function keepDiff(a: At, f: PullFile, version: string, value: PullFileDiff): void {
  keep(diffUrl(a, f, version), f, Promise.resolve(value), value);
}

/** Loads the diffs of `files` ahead: those that have one, and that beghu knows both sides of. */
export function preloadDiffs(a: At, files: readonly PullFile[], version: string | undefined): void {
  if (version === undefined) return;
  for (const f of files) if (!plainOf(f)) void Promise.resolve(diffOf(a, f, version)).catch(() => undefined);
}

/** The first of `files` that fill a screen: what a PR, or a folder of it, opens with. */
export function firstOf(files: readonly PullFile[]): PullFile[] {
  let rows = 0;
  const end = files.findIndex((f) => {
    if (rows >= FIRST_ROWS) return true;
    rows += (plainOf(f) ? 0 : f.additions + f.deletions) + ROWS_AROUND;
    return false;
  });
  return end < 0 ? [...files] : files.slice(0, end);
}
