// PROTOTYPE (#241). PR 191's complete diff as the server would send it (make-files.mjs), arriving
// the way #238 and #239 measured: the list and the first screen kept ahead, the rest fetched on
// selection in batches, a jump fetched at once. Plus the colours from the highlight workers.
import { createRoot, createSignal } from "solid-js";

export type Drawing = "p" | "a" | "c";
export const DRAWINGS: Record<Drawing, string> = {
  p: "Pages: one file at a time",
  a: "One scroll of every file, windowed",
  c: "One scroll of every file, everything drawn",
};
const param = (k: string) => new URLSearchParams(location.search).get(k);
const OLD: Record<string, Drawing> = { b: "a", pw: "p" };
export const drawing = (): Drawing => {
  const d = param("files") ?? "";
  return d in DRAWINGS ? (d as Drawing) : (OLD[d] ?? "p");
};
/** One file at a time, as the phone does (#232); the owner picked it for the desktop too. */
export const paged = () => drawing() === "p";
/** How the diffs arrive: kept (first screen ahead, #239), select (nothing kept), slow (retries). */
export type Arrive = "kept" | "select" | "slow";
export const arrive = (): Arrive => (["kept", "select", "slow"].includes(param("arrive") ?? "") ? (param("arrive") as Arrive) : "kept");
/** A line past this many characters is cut, with the rest a click away. */
export const cutFor = (wrap: boolean) => Number(param("cut") ?? (wrap ? 2000 : 500));
/** Wrapping is the reader's own choice, kept in this browser. */
const WRAP_KEY = "beghu-proto-files-wrap";
const [wrapOn, setWrap] = createSignal(param("files") === "b" || param("files") === "pw" || localStorage.getItem(WRAP_KEY) === "1");
export { wrapOn };
export const setWrapOn = (v: boolean) => (localStorage.setItem(WRAP_KEY, v ? "1" : "0"), setWrap(v));
/** A file past this many bytes, or with a line past LINE_CAP, stays plain. */
export const HL_CAP = Number(param("hlcap") ?? 256) * 1024;
export const LINE_CAP = 2000;

export interface DFile {
  i: number;
  path: string;
  status: "added" | "removed" | "modified" | "renamed";
  add: number;
  rem: number;
  /** Rows with hunk headers, once the server has diffed it. */
  rows: number;
  hunks: number;
  bytes: number;
  binary?: boolean;
  /** The longest line, in characters. */
  widest: number;
}
/** A row: kind (0 context, 1 added, 2 removed, 3 hunk header), old and new line numbers, text. */
export interface Rows {
  kind: Uint8Array;
  a: Int32Array;
  b: Int32Array;
  text: string[];
}

export function parseRows(raw: string[]): Rows {
  const n = raw.length;
  const r: Rows = { kind: new Uint8Array(n), a: new Int32Array(n), b: new Int32Array(n), text: new Array<string>(n) };
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const l = raw[i]!;
    if (l.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(l);
      a = Number(m?.[1] ?? 1);
      b = Number(m?.[2] ?? 1);
      r.kind[i] = 3;
      r.text[i] = l;
      continue;
    }
    const t = l[0];
    r.text[i] = l.slice(1);
    if (t === "+") (r.kind[i] = 1), (r.b[i] = b++);
    else if (t === "-") (r.kind[i] = 2), (r.a[i] = a++);
    else (r.a[i] = a++), (r.b[i] = b++);
  }
  return r;
}

/** Side by side: each run of removed rows beside the added rows after it; -1 is an empty half. */
export function pairsOf(r: Rows): Int32Array {
  const out: number[] = [];
  for (let i = 0; i < r.kind.length; ) {
    const k = r.kind[i]!;
    if (k === 0 || k === 3) {
      out.push(i, i);
      i++;
      continue;
    }
    const del: number[] = [], add: number[] = [];
    while (r.kind[i] === 2) del.push(i++);
    while (r.kind[i] === 1) add.push(i++);
    for (let j = 0; j < Math.max(del.length, add.length); j++) out.push(del[j] ?? -1, add[j] ?? -1);
  }
  return Int32Array.from(out);
}

export interface Pr {
  files: DFile[];
  /** Each file's rows, once it has arrived. */
  rows: (Rows | undefined)[];
  /** Arrival state per file: 0 waiting, 1 ready, 2 retrying, 3 failed. */
  state: Uint8Array;
  retry: Uint8Array;
  /** Bumped on every arrival, retry or colour, so what draws reads again. */
  tick: () => number;
  /** Fetch these files next (a jump, or the files near the screen). */
  want: (is: number[]) => void;
  retryFile: (i: number) => void;
  /** When the data was asked for. */
  t0: number;
}

/** The PR's data, from web/public/proto-files/ (191 for #191, 220 for every other PR). */
export async function loadPr(number: number, firstScreen: (files: DFile[]) => number[]): Promise<Pr> {
  const t0 = performance.now();
  const dir = `/proto-files/${number === 191 ? 191 : 220}`;
  const [list, raw] = await Promise.all([
    fetch(`${dir}/list.json`).then((r) => r.json() as Promise<Omit<DFile, "i" | "widest">[]>),
    fetch(`${dir}/rows.json`).then((r) => r.json() as Promise<string[][]>),
  ]);
  const files: DFile[] = list.map((f, i) => ({ ...f, i, widest: raw[i]!.reduce((m, l) => Math.max(m, l.length - 1), 0) }));
  const n = files.length;
  return createRoot(() => {
    const [tick, setTick] = createSignal(0);
    const bump = () => setTick((t) => t + 1);
    const pr: Pr = { files, rows: new Array(n), state: new Uint8Array(n), retry: new Uint8Array(n), tick, want: () => {}, retryFile: () => {}, t0 };
    const land = (i: number) => {
      if (pr.state[i] === 1) return;
      pr.rows[i] = parseRows(raw[i]!);
      pr.state[i] = 1;
    };
    const mode = arrive();
    // What's on its way, in order; a jump goes to the front.
    const queue: number[] = [];
    const inFlight = new Set<number>();
    const failOnce = new Set<number>();
    if (mode === "slow") failOnce.add(Math.min(n - 1, 40));
    const send = (batch: number[], wait: number, attempt = 1) => {
      for (const i of batch) inFlight.add(i);
      setTimeout(() => {
        // Slow GitHub: every other batch is retried, one file fails for good until Retry.
        if (mode === "slow" && attempt < 3 && batch[0]! % 2 === 0) {
          for (const i of batch) (pr.state[i] = 2), (pr.retry[i] = attempt + 1);
          bump();
          send(batch, 1000 * 2 ** (attempt - 1), attempt + 1);
          return;
        }
        for (const i of batch) {
          inFlight.delete(i);
          if (failOnce.has(i)) (pr.state[i] = 3), failOnce.delete(i);
          else land(i);
        }
        bump();
        pump();
      }, wait);
    };
    const pump = () => {
      while (inFlight.size < 4 * 30 && queue.length) {
        const batch = queue.splice(0, 30).filter((i) => pr.state[i] !== 1 && !inFlight.has(i));
        if (batch.length) send(batch, 250 + Math.random() * 150);
      }
    };
    pr.want = (is) => {
      const fresh = is.filter((i) => pr.state[i] !== 1 && !inFlight.has(i));
      if (!fresh.length) return;
      for (const i of fresh) {
        const at = queue.indexOf(i);
        if (at >= 0) queue.splice(at, 1);
      }
      send(fresh, 220 + Math.random() * 80);
    };
    pr.retryFile = (i) => ((pr.state[i] = 0), bump(), send([i], 250));
    const first = firstScreen(files);
    if (mode === "kept") for (const i of first) land(i);
    const rest = files.map((f) => f.i).filter((i) => !first.includes(i) || mode !== "kept");
    if (mode === "kept") queue.push(...rest);
    else {
      send(first, 450 + Math.random() * 150);
      queue.push(...rest.filter((i) => !first.includes(i)));
    }
    // The rest starts once the first screen is in (or at once, when it was kept).
    setTimeout(pump, mode === "kept" ? 0 : 600);
    return pr;
  });
}

// ---- Colours ------------------------------------------------------------------------------------

/** Runs per line: for line l, runs[start[l] .. start[l+1]) as (kind, length) pairs. */
export interface Colours {
  start: Int32Array;
  runs: Int32Array;
}
export const KINDS = ["attr", "comment", "keyword", "number", "string", "title", "type"] as const;

const LANG: Record<string, string> = {
  rs: "rust", ts: "typescript", tsx: "typescript", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  json: "json", toml: "ini", yml: "yaml", yaml: "yaml", md: "markdown", sh: "bash", sql: "sql", css: "css", html: "xml", go: "go", py: "python",
};
export const langOf = (path: string): string | undefined => LANG[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];

/** Why a file stays plain, or undefined if it's coloured. */
export function plainBecause(f: DFile): string | undefined {
  if (!langOf(f.path)) return "no language";
  if (f.bytes > HL_CAP) return `plain: over ${HL_CAP / 1024} KB`;
  if (f.widest > LINE_CAP) return `plain: a line over ${LINE_CAP.toLocaleString("en")} characters`;
  return undefined;
}

export interface Painter {
  /** The colours of file i's side ("old" or "new"), if they're in. */
  get: (i: number, side: "old" | "new") => Colours | undefined;
  /** Colour these files next, nearest first. */
  want: (is: number[]) => void;
  done: () => number;
  plain: () => number;
  busyMs: () => number;
}

export function createPainter(pr: Pr, dir: string, bump: () => void, workers = Math.min(3, Math.max(1, navigator.hardwareConcurrency - 1))): Painter {
  const got = new Map<string, Colours>();
  const asked = new Set<string>();
  let queue: { i: number; side: "old" | "new" }[] = [];
  let busy = 0;
  let done = 0;
  const pool = Array.from({ length: workers }, () => ({ w: new Worker(new URL("./hl.worker.ts", import.meta.url), { type: "module" }), free: true }));
  const next = () => {
    for (const p of pool) {
      if (!p.free || !queue.length) continue;
      const job = queue.shift()!;
      p.free = false;
      p.w.onmessage = (e: MessageEvent<{ i: number; side: "old" | "new"; start?: Int32Array; runs?: Int32Array; ms: number }>) => {
        const m = e.data;
        busy += m.ms;
        if (m.start && m.runs) got.set(`${m.i}${m.side}`, { start: m.start, runs: m.runs });
        done++;
        p.free = true;
        bump();
        next();
      };
      const f = pr.files[job.i]!;
      p.w.postMessage({ i: job.i, side: job.side, url: `${dir}/t/${job.i}.${job.side}`, lang: langOf(f.path) });
    }
  };
  const plain = pr.files.filter((f) => plainBecause(f)).length;
  return {
    get: (i, side) => got.get(`${i}${side}`),
    want(is) {
      const jobs: { i: number; side: "old" | "new" }[] = [];
      for (const i of is) {
        const f = pr.files[i]!;
        if (plainBecause(f) || f.binary) continue;
        for (const side of ["new", "old"] as const) {
          if ((side === "new" && f.status === "removed") || (side === "old" && f.status === "added")) continue;
          if (side === "old" && f.rem === 0) continue;
          const k = `${i}${side}`;
          if (!asked.has(k)) asked.add(k), jobs.push({ i, side });
          else if (!got.has(k)) jobs.push({ i, side });
        }
      }
      // The newest want goes first; what was queued and isn't wanted now waits behind it.
      const keys = new Set(jobs.map((j) => `${j.i}${j.side}`));
      queue = [...jobs, ...queue.filter((j) => !keys.has(`${j.i}${j.side}`))];
      next();
    },
    done: () => done,
    plain: () => plain,
    busyMs: () => busy,
  };
}
