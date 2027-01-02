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
  /** What beghu colours it as; undefined for a file that stays plain. */
  lang?: string;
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
  const list = await json<{ diffs?: string; folders: { files: PullFile[] }[] }>(`/api/${repo}/pulls/${number}/files/${pull.digest}`);
  if (list.diffs === undefined) return undefined;
  return {
    files: list.folders.flatMap((f) => f.files),
    diff: (f) => {
      const [old, now] = f.status === "removed" ? [f.old ?? f.sha, undefined] : [f.old, f.sha];
      if (old === now || linesOf(f) > MOST_LINES || f.modes?.includes("160000")) return undefined;
      return `/api/${repo}/pulls/${number}/diffs/${old ?? "none"}/${now ?? "none"}/${list.diffs}${f.lang ? `?lang=${f.lang}` : ""}`;
    },
  };
}

/** How many rows of a file a screen shows, about. */
const ON_SCREEN = 30;
/** Whether the first lines a file's page shows at its top have colours, by its diff's answer. */
export function colouredAtTop(diff: string): boolean {
  type Part = { gap?: number; same?: string[]; removed?: string[]; added?: string[]; kinds?: string; removed_kinds?: string; added_kinds?: string };
  const d = JSON.parse(diff) as { kind: string; parts?: Part[] };
  let rows = 0;
  for (const p of d.parts ?? []) {
    const blocks = [[p.same, p.kinds], [p.removed, p.removed_kinds], [p.added, p.added_kinds]] as const;
    for (const [lines, kinds] of blocks) {
      if (kinds?.split(" ").slice(0, Math.max(0, ON_SCREEN - rows)).some((w) => w !== "")) return true;
      rows += lines?.length ?? 0;
    }
    rows += p.gap ? 1 : 0;
  }
  return false;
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
