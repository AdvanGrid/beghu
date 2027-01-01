// One file's diff as numbered rows, from what the server sent (../../bindings/PullFileLines): which
// row is what is worked out as it's asked for, so a file of a million lines costs as much as one of
// ten. A gap is one row until it's opened, then a row that hides it again and its lines, whose text
// comes later (blob.ts).
import type { PullFileLines } from "../../bindings/PullFileLines";
import type { PullFilePart } from "../../bindings/PullFilePart";

const wordsOf = new WeakMap<object, [string[], string[]]>();
/** The kinds of each of a part's lines, by the letter a run has (code.tsx): of its removed lines, and of the others. */
function words(p: PullFilePart): [string[], string[]] {
  let w = wordsOf.get(p);
  if (!w) {
    const split = (kinds: string | undefined) => kinds?.split(" ") ?? [];
    w = "removed" in p ? [split(p.removed_kinds), split(p.added_kinds)] : [[], split("same" in p ? p.kinds : undefined)];
    wordsOf.set(p, w);
  }
  return w;
}

/** A line: of the old file (`removed`), or of the new. Its `text` is left out in an opened gap. */
export type LineRow = { kind: "same" | "added" | "removed"; old?: number; new?: number; text?: string };
/** A gap: `n` unchanged lines behind one row, or, once open, the row at its top. */
export type GapRow = { kind: "gap" | "hide"; part: number; n: number };
export type Row = LineRow | GapRow;
/** What a change is called, and its first row. */
export type Change = { row: number; rows: number };

export const isLine = (r: Row): r is LineRow => r.kind !== "gap" && r.kind !== "hide";

/** Rows of one part keep keys of their own, whatever opens above them: its index, and theirs in it. */
const PART = 2 ** 23;
/** A closed gap's row: not the one that hides it once it's open. */
const CLOSED = PART - 1;

/** How wide a line is, in characters, a tab taking four. */
export function widthOf(text: string): number {
  let tabs = 0;
  for (let i = text.indexOf("\t"); i >= 0; i = text.indexOf("\t", i + 1)) tabs++;
  return text.length + 3 * tabs;
}

export class Sheet {
  readonly count: number;
  /** Every change, blocks that touch as one: what `N` goes through. */
  readonly changes: readonly Change[];
  /** How many of its gaps are closed, and how many it has. */
  readonly closed: number;
  readonly gaps: readonly number[];
  /** Each part's first row, and the end of the last. */
  private readonly starts: readonly number[];

  constructor(
    private readonly d: PullFileLines,
    private readonly open: ReadonlySet<number>,
  ) {
    const starts = [0];
    const changes: { row: number; rows: number }[] = [];
    const gaps: number[] = [];
    d.parts.forEach((p, i) => {
      const at = starts[i]!;
      const rows = this.rowsOf(i);
      starts.push(at + rows);
      if ("gap" in p) gaps.push(i);
      if (!("removed" in p)) return;
      const last = changes.at(-1);
      if (last && last.row + last.rows === at) last.rows += rows;
      else changes.push({ row: at, rows });
    });
    this.starts = starts;
    this.changes = changes;
    this.gaps = gaps;
    this.closed = gaps.filter((i) => !open.has(i)).length;
    this.count = starts.at(-1)!;
  }

  private rowsOf(part: number): number {
    const p = this.d.parts[part]!;
    if ("gap" in p) return this.open.has(part) ? p.gap + 1 : 1;
    return "same" in p ? p.same.length : p.removed.length + p.added.length;
  }

  /** The part row `i` is in, and its place there. */
  private place(i: number): [part: number, at: number] {
    let lo = 0;
    let hi = this.d.parts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= i) lo = mid;
      else hi = mid - 1;
    }
    return [lo, i - this.starts[lo]!];
  }

  row(i: number): Row {
    const [part, at] = this.place(i);
    const p = this.d.parts[part]!;
    if ("gap" in p) {
      if (!this.open.has(part)) return { kind: "gap", part, n: p.gap };
      if (at === 0) return { kind: "hide", part, n: p.gap };
      return { kind: "same", old: p.old + at - 1, new: p.new + at - 1 };
    }
    if ("same" in p) return { kind: "same", old: p.old + at, new: p.new + at, text: p.same[at]! };
    if (at < p.removed.length) return { kind: "removed", old: p.old + at, text: p.removed[at]! };
    const k = at - p.removed.length;
    return { kind: "added", new: p.new + k, text: p.added[k]! };
  }

  key(i: number): number {
    const [part, at] = this.place(i);
    return part * PART + ("gap" in this.d.parts[part]! && !this.open.has(part) ? CLOSED : at);
  }

  /** The kinds of the line `key` names, if the diff has any of it. */
  word(key: number): string | undefined {
    const p = this.d.parts[Math.floor(key / PART)]!;
    const at = key % PART;
    const [removed, rest] = words(p);
    const gone = "removed" in p ? p.removed.length : 0;
    return at < gone ? removed[at] : rest[at - gone];
  }

  /** The function the change after a gap is in, if it's in one. */
  name(part: number): string | undefined {
    const p = this.d.parts[part]!;
    return "gap" in p ? p.name : undefined;
  }

  /** The row `key` names, or the closed gap it's in. */
  indexOf(key: number): number {
    const part = Math.floor(key / PART);
    const at = key % PART;
    return this.starts[part]! + (at >= this.rowsOf(part) ? 0 : at);
  }

  /** Where line `n` of the old file or the new is: its row, or the closed gap to open. */
  find(old: boolean, n: number): { row: number } | { gap: number } | undefined {
    const side = old ? "old" : "new";
    for (const [i, p] of this.d.parts.entries()) {
      const at = n - p[side];
      if (at < 0) return undefined;
      const start = this.starts[i]!;
      if ("gap" in p) {
        if (at < p.gap) return this.open.has(i) ? { row: start + 1 + at } : { gap: i };
      } else if ("same" in p) {
        if (at < p.same.length) return { row: start + at };
      } else if (at < p[old ? "removed" : "added"].length) return { row: start + at + (old ? 0 : p.removed.length) };
    }
    return undefined;
  }

  /** The widest line it holds, in characters. */
  width(): number {
    let most = 0;
    for (const p of this.d.parts) {
      if ("gap" in p) continue;
      for (const lines of "same" in p ? [p.same] : [p.removed, p.added]) for (const l of lines) if (l.length * 4 > most) most = Math.max(most, widthOf(l));
    }
    return most;
  }
}
