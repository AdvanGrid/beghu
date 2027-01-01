// A PR's changed files and the addresses of their diffs, as the web app has them
// (web/src/pull/diffs.ts), for the gates on Files, the PR view's first tab (#263).
import type { Session } from "./http.ts";

export interface PullFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  sha: string;
  old?: string;
  modes?: [string, string];
}

export interface PullFiles {
  /** In the list's order. */
  files: PullFile[];
  /** The address `f`'s diff is read at; undefined for a file that has none to ask for. */
  diff: (f: PullFile) => string | undefined;
}

/** Past this many changed lines a file isn't drawn. */
const MOST_LINES = 50_000;
/** What a PR opens with: files until they fill about this many rows, each its changed lines and a few around them. */
const FIRST_ROWS = 100;
const ROWS_AROUND = 7;

export const linesOf = (f: PullFile): number => f.additions + f.deletions;

/** PR `number`'s files; undefined on a build that serves no diffs (main, when this tree is compared with it). */
export async function pullFiles(s: Session, repo: string, number: number): Promise<PullFiles | undefined> {
  const json = async <T>(path: string): Promise<T> => {
    const a = await s.get(path);
    if (a.status !== 200) throw new Error(`${path}: ${a.status} ${a.body.toString().slice(0, 200)}`);
    return JSON.parse(a.body.toString()) as T;
  };
  const { pull } = await json<{ pull: { digest: string } | null }>(`/api/at/${repo}/${number}`);
  if (!pull) return undefined;
  const list = await json<{ diffs?: number; folders: { files: PullFile[] }[] }>(`/api/${repo}/pulls/${number}/files/${pull.digest}`);
  if (list.diffs === undefined) return undefined;
  return {
    files: list.folders.flatMap((f) => f.files),
    diff: (f) => {
      const [old, now] = f.status === "removed" ? [f.old ?? f.sha, undefined] : [f.old, f.sha];
      if (old === now || linesOf(f) > MOST_LINES || f.modes?.includes("160000")) return undefined;
      const lang = /\.([a-z0-9]{1,12})$/i.exec(f.path)?.[1]?.toLowerCase();
      return `/api/${repo}/pulls/${number}/diffs/${old ?? "none"}/${now ?? "none"}/${list.diffs}${lang ? `?lang=${lang}` : ""}`;
    },
  };
}

/** The first of a PR's files that fill a screen. */
export function firstScreen(p: PullFiles): PullFile[] {
  let rows = 0;
  const end = p.files.findIndex((f) => {
    if (rows >= FIRST_ROWS) return true;
    rows += (p.diff(f) === undefined ? 0 : linesOf(f)) + ROWS_AROUND;
    return false;
  });
  return end < 0 ? p.files : p.files.slice(0, end);
}

/** The file with the most rows to draw. */
export const largestOf = (p: PullFiles): PullFile => p.files.filter((f) => p.diff(f) !== undefined).reduce((a, b) => (linesOf(b) > linesOf(a) ? b : a));
