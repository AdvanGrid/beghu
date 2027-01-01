// What a file's diff leaves out: the lines of an opened gap, a page of them at a time as the
// window reaches them, and the rest of a line the server cut (crates/server/src/repo_store/file.rs).
// Kept for as long as the file's page is open; the browser's cache has them after that.
import { createSignal, untrack } from "solid-js";
import { request } from "../../api";
import type { At } from "../../at";
import type { PullBlobLine } from "../../bindings/PullBlobLine";
import type { PullBlobLines } from "../../bindings/PullBlobLines";
import type { PullFileCut } from "../../bindings/PullFileCut";
import { api } from "../../pull/diffs";

/** How many lines come at once. */
const PAGE = 1_000;
/** How many pages are asked for at once: a copy of a whole file of a million lines wants a thousand. */
const AT_ONCE = 4;

/** A cut line: what came of the rest, and how many characters are still to come. */
export type Rest = { text: string; more: number };
type Page = { lines?: readonly string[]; words?: readonly string[]; read?: Promise<void>; plain?: boolean };
/** What a file's lines are coloured as, in their address; undefined for one that's plain. */
export type As = { lang: string; version: string };

/** One side of a file: the blob `sha`, `lines` long, its lines coloured as `as` says when they're asked for. */
export function createBlob(at: At, sha: string, lines: number, cut: readonly PullFileCut[] = [], as: () => As | undefined = () => undefined) {
  const pages = new Map<number, Page>();
  const rests = new Map<number, Rest>(cut.map((c) => [c.line, { text: "", more: c.more }]));
  // One signal says that lines came or failed: few are ever drawn at a time.
  const [came, setCame] = createSignal(0);
  const [failed, setFailed] = createSignal<unknown>();
  const say = () => setCame((n) => n + 1);

  const ask = (k: number, of: As | undefined) =>
    request<PullBlobLines>(api(at, `blobs/${sha}/lines/${k * PAGE + 1}-${Math.min(lines, (k + 1) * PAGE)}${of ? `?lang=${of.lang}&version=${of.version}` : ""}`));
  const load = (k: number): Promise<void> => {
    const page = pages.get(k) ?? {};
    pages.set(k, page);
    if (page.lines) return Promise.resolve();
    const of = untrack(as);
    page.read ??= ask(k, of).then(
      (got) => {
        page.lines = got.lines;
        page.words = got.kinds?.split(" ");
        page.plain = !of;
        for (const c of got.cut ?? []) if (!rests.has(c.line)) rests.set(c.line, { text: "", more: c.more });
        say();
      },
      (e: unknown) => {
        page.read = undefined;
        setFailed(() => e);
        throw e;
      },
    );
    return page.read;
  };
  /** The pages lines `from` to `to` are in. */
  const pagesOf = (from: number, to: number) => {
    const out: number[] = [];
    for (let k = Math.floor((from - 1) / PAGE); k * PAGE < to; k++) out.push(k);
    return out;
  };

  return {
    /** Line `n`'s text, once it's here. Reactive. */
    line: (n: number): string | undefined => {
      came();
      return pages.get(Math.floor((n - 1) / PAGE))?.lines?.[(n - 1) % PAGE];
    },
    /** Line `n`'s kinds, as a diff's lines have them. Reactive. */
    word: (n: number): string | undefined => {
      came();
      return pages.get(Math.floor((n - 1) / PAGE))?.words?.[(n - 1) % PAGE];
    },
    /** Colours the lines that came while the file had no colours yet. If that fails they stay plain. */
    recolour: async (): Promise<void> => {
      const of = untrack(as);
      if (!of) return;
      for (const [k, page] of pages) {
        await page.read?.catch(() => undefined);
        if (!page.lines || !page.plain) continue;
        page.plain = false;
        page.words = (await ask(k, of)).kinds?.split(" ");
        say();
      }
    },
    /** Brings lines `from` to `to`, or what has come of them once `stop` says so. Rejects if they don't come. */
    want: async (from: number, to: number, stop?: AbortSignal): Promise<void> => {
      if (untrack(failed) !== undefined) setFailed(undefined);
      const todo = pagesOf(from, to);
      // Each takes the next page there is, until one fails.
      const some = async () => {
        for (let k = todo.shift(); k !== undefined && !stop?.aborted; k = todo.shift()) await load(k);
      };
      try {
        await Promise.all(Array.from({ length: AT_ONCE }, some));
      } finally {
        todo.length = 0;
      }
    },
    /** Why the last lines asked for didn't come. Reactive. */
    failed,
    /** What line `n` has after its cut, if it's cut. Reactive. */
    rest: (n: number): Rest | undefined => {
      came();
      return rests.get(n);
    },
    /** Brings more of cut line `n`, of which `held` characters are here. */
    more: async (n: number, held: number): Promise<void> => {
      const was = rests.get(n);
      if (!was || was.more === 0) return;
      const got = await request<PullBlobLine>(api(at, `blobs/${sha}/line/${n}/${held}`));
      rests.set(n, { text: was.text + got.text, more: got.more });
      say();
    },
  };
}
export type Blob = ReturnType<typeof createBlob>;

/** How many characters a text has as the server counts them: a surrogate pair is one. */
export function charsOf(text: string): number {
  let n = text.length;
  for (let i = 0; i < text.length - 1; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00) {
      n--;
      i++;
    }
  }
  return n;
}
