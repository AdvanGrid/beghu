// PROTOTYPE (#253). From two whole files and #248's stored hunk list to the rows drawn: which
// unchanged lines hide, which changed words are marked, which lines differ only in whitespace, and
// which blocks moved. Nothing here changes the hunk list: every candidate is worked out from it.

export type Hunk = [a0: number, a1: number, b0: number, b1: number];
export interface Img { url: string; w: number; h: number; bytes: number }
export interface Case {
  q: Question; path: string; from?: string; what: string; status: "added" | "removed" | "modified" | "renamed"; add: number; rem: number;
  img?: { old?: Img; new?: Img };
  old?: string[]; new?: string[]; hunks?: Hunk[]; co?: number[][]; cn?: number[][];
}
export type Question = "expand" | "words" | "space" | "image" | "move";
export interface Opts {
  expand: "a" | "b" | "c";
  words: "a" | "b" | "c" | "d";
  /** show: as any change; quiet: one dim row; hide: as unchanged. */
  space: "show" | "quiet" | "hide";
  move: "a" | "b" | "c";
}

/** One line, or a removed or added one. Line numbers are 0-based here. */
interface Line { t: "same" | "del" | "add" | "ws"; a: number; b: number; h: number }
export interface Move { id: number; a0: number; a1: number; b0: number; b1: number; edited: number; lines: number; as: Set<number>; bs: Set<number> }
export interface Gap { id: string; n: number; from: number; to: number; label: string; up?: { n: number; name: string }; down?: { n: number; name: string }; first: boolean; last: boolean }
export interface Row {
  k: string;
  t: "same" | "del" | "add" | "ws" | "gap" | "shown" | "from" | "to" | "pair";
  a: number; b: number;
  gap?: Gap; move?: Move;
  /** The first row of a change, for N. */
  start?: boolean;
}
export type Marks = Map<number, [col: number, len: number][]>;
export interface Built { rows: Row[]; ma: Marks; mb: Marks; moves: Move[]; ws: number; movedA: Map<number, Move>; movedB: Map<number, Move> }
/** What the reader opened in a file: per gap, how many lines from its top and its bottom. */
export interface Open { whole?: boolean; gaps: Map<string, { top: number; bot: number }>; moves: Set<number> }

const CONTEXT = 3;
const ink = (s: string) => s.replace(/\s+/g, "");

/** The longest common run of pairs, in order, of two lists of keys ("" never pairs). */
function lcs(x: string[], y: string[]): [number, number][] {
  const n = x.length, m = y.length;
  if (n * m > 4e6) return [];
  const w = m + 1, d = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      d[i * w + j] = x[i] && x[i] === y[j] ? d[(i + 1) * w + j + 1]! + 1 : Math.max(d[(i + 1) * w + j]!, d[i * w + j + 1]!);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (x[i] && x[i] === y[j]) out.push([i++, j++]);
    else if (d[(i + 1) * w + j]! >= d[i * w + j + 1]!) i++;
    else j++;
  }
  return out;
}

// ---- Lines --------------------------------------------------------------------------------------

function linesOf(c: Case, space: Opts["space"]): Line[] {
  const O = c.old!, N = c.new!, out: Line[] = [];
  let a = 0, b = 0;
  c.hunks!.forEach(([a0, a1, b0, b1], h) => {
    while (a < a0) out.push({ t: "same", a: a++, b: b++, h: -1 });
    let same: [number, number][] = [];
    if (space !== "show") {
      const pairs = lcs(O.slice(a0, a1).map(ink), N.slice(b0, b1).map(ink));
      // A lone bracket that matches doesn't break up a rewritten block: runs need some ink.
      for (let i = 0; i < pairs.length; ) {
        let j = i + 1;
        while (j < pairs.length && pairs[j]![0] - pairs[j - 1]![0] <= 2 && pairs[j]![1] - pairs[j - 1]![1] <= 2) j++;
        if (pairs.slice(i, j).reduce((s, p) => s + ink(O[a0 + p[0]]!).length, 0) > 4) same.push(...pairs.slice(i, j));
        i = j;
      }
    }
    same = [...same, [a1 - a0, b1 - b0]];
    for (const [i, j] of same) {
      while (a < a0 + i && a < a1) out.push({ t: "del", a: a++, b: -1, h });
      while (b < b0 + j && b < b1) out.push({ t: "add", a: -1, b: b++, h });
      if (a < a1 && b < b1) out.push({ t: O[a] === N[b] ? "same" : "ws", a: a++, b: b++, h });
    }
  });
  while (a < O.length && b < N.length) out.push({ t: "same", a: a++, b: b++, h: -1 });
  return out;
}

// ---- Moved blocks -------------------------------------------------------------------------------

/** Removed runs that were added again elsewhere in the file: 3 lines and 60 characters at least, a small edit inside allowed. */
function movesOf(c: Case, ls: Line[]): Move[] {
  const dels = ls.filter((l) => l.t === "del"), adds = ls.filter((l) => l.t === "add");
  const kd = dels.map((l) => ink(c.old![l.a]!)), ka = adds.map((l) => ink(c.new![l.b]!));
  const at = new Map<string, number[]>();
  ka.forEach((k, j) => { if (k.length > 4) at.set(k, [...(at.get(k) ?? []), j]); });
  const usedD = new Set<number>(), usedA = new Set<number>(), found: { p: [number, number][]; ink: number }[] = [];
  const SKIP = 4;
  const grow = (i: number, j: number) => {
    const p: [number, number][] = [[i, j]];
    for (;;) {
      const [x, y] = p.at(-1)!;
      let next: [number, number] | undefined;
      for (let s = 2; s <= 2 * SKIP && !next; s++)
        for (let dx = 1; dx < s && !next; dx++) {
          const nx = x + dx, ny = y + s - dx;
          if (nx >= dels.length || ny >= adds.length || dels[nx]!.a - dels[x]!.a !== dx || adds[ny]!.b - adds[y]!.b !== s - dx) continue;
          if (kd[nx] && kd[nx] === ka[ny]) next = [nx, ny];
        }
      if (!next) return p;
      p.push(next);
    }
  };
  for (let i = 0; i < dels.length; i++) for (const j of at.get(kd[i]!) ?? []) {
    if (dels[i]!.h === adds[j]!.h) continue;
    const p = grow(i, j);
    found.push({ p, ink: p.reduce((s, [x]) => s + kd[x]!.length, 0) });
  }
  found.sort((x, y) => y.ink - x.ink);
  const out: Move[] = [];
  for (const f of found) {
    const p = f.p.filter(([x, y]) => !usedD.has(x) && !usedA.has(y));
    if (p.length < 3 || p.reduce((s, [x]) => s + kd[x]!.length, 0) < 60) continue;
    for (const [x, y] of p) usedD.add(x), usedA.add(y);
    const a0 = dels[p[0]![0]]!.a, a1 = dels[p.at(-1)![0]]!.a + 1, b0 = adds[p[0]![1]]!.b, b1 = adds[p.at(-1)![1]]!.b + 1;
    out.push({ id: a0, a0, a1, b0, b1, lines: b1 - b0, edited: Math.max(a1 - a0, b1 - b0) - p.length, as: new Set(p.map(([x]) => dels[x]!.a)), bs: new Set(p.map(([, y]) => adds[y]!.b)) });
  }
  return out.sort((x, y) => x.a0 - y.a0);
}

// ---- Changed words ------------------------------------------------------------------------------

interface Tok { s: string; line: number; col: number }
const tokens = (s: string, line: number): Tok[] => [...s.matchAll(/[\p{L}\p{N}_$]+|\s+|[^\s\p{L}\p{N}_$]/gu)].map((m) => ({ s: m[0], line, col: m.index }));
const word = /[\p{L}\p{N}]/u;

/** The tokens changed between two lists, as marks per line; undefined when too little is left in common. */
function wordsIn(x: Tok[], y: Tok[], ma: Marks, mb: Marks, least: number) {
  const X = x.filter((t) => t.s.trim()), Y = y.filter((t) => t.s.trim());
  const pairs = lcs(X.map((t) => t.s), Y.map((t) => t.s));
  const keepX = new Uint8Array(X.length), keepY = new Uint8Array(Y.length);
  // A lone bracket or comma in common between two changes is chance: marked with them.
  for (let i = 0; i < pairs.length; ) {
    let j = i + 1;
    while (j < pairs.length && pairs[j]![0] === pairs[j - 1]![0] + 1 && pairs[j]![1] === pairs[j - 1]![1] + 1) j++;
    const run = pairs.slice(i, j);
    const edge = (run[0]![0] === 0 && run[0]![1] === 0) || (run.at(-1)![0] === X.length - 1 && run.at(-1)![1] === Y.length - 1);
    if (edge || run.length > 2 || run.some(([p]) => word.test(X[p]!.s))) for (const [p, q] of run) (keepX[p] = 1), (keepY[q] = 1);
    i = j;
  }
  const size = (l: Tok[], keep?: Uint8Array) => l.reduce((s, t, i) => s + (!keep || keep[i] ? t.s.length : 0), 0);
  if (size(X, keepX) < least * Math.max(size(X), size(Y))) return;
  const put = (all: Tok[], keep: Uint8Array, m: Marks) => {
    const lines = new Map<number, { t: Tok; on: boolean }[]>();
    all.forEach((t, i) => lines.set(t.line, [...(lines.get(t.line) ?? []), { t, on: !keep[i] }]));
    for (const [line, ts] of lines) {
      // A line that's new whole is only tinted: the marks say what changed inside a line.
      if (ts.every((q) => q.on) || !ts.some((q) => q.on)) continue;
      const out: [number, number][] = [];
      let last = false;
      for (const { t, on } of ts) {
        const l = out.at(-1);
        if (on && last && l) l[1] = t.col + t.s.length - l[0];
        else if (on) out.push([t.col, t.s.length]);
        last = on;
      }
      m.set(line, out);
    }
  };
  put(X, keepX, ma), put(Y, keepY, mb);
}

/** Which removed line became which added one, by the words they share, in order. */
function match(O: string[], N: string[], ds: number[], as: number[]): [number, number][] {
  if (ds.length * as.length > 40000) return [];
  const bag = (s: string) => { const m = new Map<string, number>(); for (const t of tokens(s, 0)) if (t.s.trim()) m.set(t.s, (m.get(t.s) ?? 0) + t.s.length); return m; };
  const X = ds.map((i) => bag(O[i]!)), Y = as.map((i) => bag(N[i]!));
  const total = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0);
  const tx = X.map(total), ty = Y.map(total);
  const alike = (i: number, j: number) => { let s = 0; for (const [k, v] of X[i]!) s += Math.min(v, Y[j]!.get(k) ?? 0); const r = (2 * s) / (tx[i]! + ty[j]! || 1); return r >= 0.5 && s >= 3 ? r : 0; };
  const n = ds.length, m = as.length, w = m + 1, d = new Float32Array((n + 1) * w), sim = new Float32Array(n * m);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    const s = (sim[i * m + j] = alike(i, j));
    d[i * w + j] = Math.max(d[(i + 1) * w + j]!, d[i * w + j + 1]!, s ? d[(i + 1) * w + j + 1]! + s : 0);
  }
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    const s = sim[i * m + j]!;
    if (s && Math.abs(d[i * w + j]! - (d[(i + 1) * w + j + 1]! + s)) < 1e-4) out.push([ds[i++]!, as[j++]!]);
    else if (d[(i + 1) * w + j]! >= d[i * w + j + 1]!) i++;
    else j++;
  }
  return out;
}

// ---- Enclosing blocks, by indentation (the build would ask the syntax tree) ----------------------

const indent = (s: string) => /^[ \t]*/.exec(s)![0].replaceAll("\t", "    ").length;
const DEF = /^\s*(export\s+|default\s+|pub(\([^)]*\))?\s+|async\s+|unsafe\s+|static\s+)*(fn|function|class|impl|struct|enum|trait|mod|interface|type|def)\b|^\s*(export\s+)?const\s+\w+\s*=\s*(async\s*)?(\(|cx|stylex)|^\s*(test|describe|it)\(|^\s*\[+[\w."-]+\]+\s*$|^\s*[\w-]+:\s*$/;
/** The line that opens the block line `i` is in. */
function opener(N: string[], i: number): number {
  let at = i;
  while (at < N.length && !N[at]!.trim()) at++;
  let low = at < N.length ? indent(N[at]!) : 0;
  if (N[at] && DEF.test(N[at]!) && at === i) return i;
  for (let j = i - 1; j >= 0; j--) {
    const l = N[j]!;
    if (!l.trim()) continue;
    // The end of a signature over several lines isn't where the block opens.
    if (/^\s*\)/.test(l)) continue;
    const d = indent(l);
    if (d < low || /^\[/.test(l)) { low = Math.min(low, d); if (DEF.test(l)) return j; }
    if (low === 0 && d === 0 && !/^[[\s]/.test(l) && !DEF.test(l) && !/^[}\])<#/*]/.test(l)) { /* a top-level statement */ }
  }
  return -1;
}
/** One past the last line of the block that opens at `j`. */
function closer(N: string[], j: number): number {
  const d = indent(N[j]!);
  for (let k = j + 1; k < N.length; k++) {
    const l = N[k]!;
    if (!l.trim() || indent(l) > d || /^\s*[)>]/.test(l)) continue;
    return /^\s*[}\]]/.test(l) ? k + 1 : k;
  }
  return N.length;
}
export const nameOf = (l: string) => { const s = l.trim().replace(/^((export|default|async|unsafe|static|pub(\([^)]*\))?)\s+)+/, ""); return s.replace(/\s*[{(=:<].*$/, "") || s.slice(0, 40); };

// ---- Rows ---------------------------------------------------------------------------------------

export function build(c: Case, o: Opts, open: Open, split: boolean): Built {
  const O = c.old!, N = c.new!;
  const ls = linesOf(c, o.space);
  const moves = o.move === "a" ? [] : movesOf(c, ls);
  const movedA = new Map<number, Move>(), movedB = new Map<number, Move>();
  for (const m of moves) { for (const x of m.as) movedA.set(x, m); for (const x of m.bs) movedB.set(x, m); }
  const inFrom = (a: number) => moves.find((m) => a >= m.a0 && a < m.a1), inTo = (b: number) => moves.find((m) => b >= m.b0 && b < m.b1);
  const ma: Marks = new Map(), mb: Marks = new Map();

  // Which unchanged lines show: near a change, or opened.
  const quiet = (l: Line) => l.t === "same" || (l.t === "ws" && o.space === "hide");
  const n = ls.length, show = new Uint8Array(n);
  let last = -1e9;
  for (let i = 0; i < n; i++) { if (!quiet(ls[i]!)) last = i; if (i - last <= CONTEXT) show[i] = 1; }
  last = 1e9;
  for (let i = n - 1; i >= 0; i--) { if (!quiet(ls[i]!)) last = i; if (last - i <= CONTEXT) show[i] = 1; }

  const rows: Row[] = [];
  const line = (l: Line): Row => ({ k: `${l.t}${l.a}.${l.b}`, t: l.t === "ws" && o.space === "hide" ? "same" : l.t, a: l.a, b: l.b });
  const fold = (m: Move) => o.move === "c" && !open.moves.has(m.id);

  for (let i = 0; i < n; ) {
    const l = ls[i]!;
    if (quiet(l)) {
      if (show[i]) { rows.push(line(l)); i++; continue; }
      let j = i;
      while (j < n && !show[j]) j++;
      const all = ls.slice(i, j), id = `g${l.a}`;
      const st = open.gaps.get(id) ?? { top: 0, bot: 0 };
      const left = all.length - st.top - st.bot;
      if (open.whole || all.length <= CONTEXT) rows.push(...all.map(line));
      else if (left <= 0) {
        if (o.expand === "b") rows.push({ k: `s${id}`, t: "shown", a: -1, b: -1, gap: { id, n: all.length, from: l.b, to: l.b + all.length, label: "", first: i === 0, last: j === n } });
        rows.push(...all.map(line));
      } else {
        rows.push(...all.slice(0, st.top).map(line));
        const hid = all.slice(st.top, all.length - st.bot), from = hid[0]!.b, to = hid.at(-1)!.b + 1;
        const g: Gap = { id, n: hid.length, from, to, label: "", first: i === 0, last: j === n };
        if (j < n) { const d = opener(N, to); if (d >= 0) { g.label = nameOf(N[d]!); if (d >= from && d < to) g.up = { n: to - d, name: nameOf(N[d]!) }; } }
        if (i > 0) { const d = opener(N, from - 1); if (d >= 0) { const e = closer(N, d); if (e > from && e < to) g.down = { n: e - from, name: nameOf(N[d]!) }; } }
        rows.push({ k: id, t: "gap", a: -1, b: -1, gap: g });
        rows.push(...all.slice(all.length - st.bot).map(line));
      }
      i = j;
      continue;
    }
    if (l.t === "ws") { rows.push({ ...line(l), start: ls[i - 1]?.t !== "ws" }); i++; continue; }

    // A change: its removed lines, then its added ones.
    const ds: number[] = [], as: number[] = [];
    let j = i;
    while (j < n && ls[j]!.t === "del" && ls[j]!.h === l.h) ds.push(ls[j++]!.a);
    while (j < n && ls[j]!.t === "add" && ls[j]!.h === l.h) as.push(ls[j++]!.b);
    i = j;
    const freeD = ds.filter((a) => !movedA.has(a)), freeA = as.filter((b) => !movedB.has(b));
    let pairs: [number, number][] = [];
    if (o.words === "a") { if (freeD.length === freeA.length) pairs = freeD.map((a, x) => [a, freeA[x]!]); }
    else if (o.words !== "d") pairs = match(O, N, freeD, freeA);
    if (o.words === "a" || o.words === "b") for (const [a, b] of pairs) wordsIn(tokens(O[a]!, a), tokens(N[b]!, b), ma, mb, o.words === "a" ? 0 : 0.4);
    if (o.words === "c" && freeD.length && freeA.length) wordsIn(freeD.flatMap((a) => tokens(O[a]!, a)), freeA.flatMap((b) => tokens(N[b]!, b)), ma, mb, 0.4);

    const start = rows.length;
    const said = new Set<string>();
    const head = (t: "from" | "to", m: Move) => { const k = `${t}${m.id}`; if (!said.has(k)) said.add(k), rows.push({ k, t, a: -1, b: -1, move: m }); };
    if (!split || !ds.length || !as.length) {
      for (const a of ds) { const m = inFrom(a); if (m) { head("from", m); if (fold(m)) continue; } rows.push({ k: `d${a}`, t: "del", a, b: -1 }); }
      for (const b of as) { const m = inTo(b); if (m) head("to", m); rows.push({ k: `a${b}`, t: "add", a: -1, b }); }
    } else {
      // Side by side: matched lines sit opposite each other, the rest fill in between.
      const seq: [number, number][] = [];
      let x = 0, y = 0;
      const fill = (dx: number, dy: number) => { while (x < dx || y < dy) seq.push([x < dx ? ds[x++]! : -1, y < dy ? as[y++]! : -1]); };
      for (const [a, b] of o.words === "a" || o.words === "d" ? [] : pairs) fill(ds.indexOf(a), as.indexOf(b)), seq.push([ds[x++]!, as[y++]!]);
      fill(ds.length, as.length);
      for (const [a, b] of seq) {
        const m = a >= 0 ? inFrom(a) : undefined, t = b >= 0 ? inTo(b) : undefined;
        if (m) head("from", m);
        if (t) head("to", t);
        const da = m && fold(m) ? -1 : a;
        if (da >= 0 || b >= 0) rows.push({ k: `p${da}.${b}`, t: "pair", a: da, b });
      }
    }
    if (rows[start]) rows[start]!.start = true;
  }
  return { rows, ma, mb, moves, ws: ls.filter((l) => l.t === "ws").length, movedA, movedB };
}
