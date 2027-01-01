// Selecting and copying in a diff. Only the rows near the pane are in the page, so what's copied
// is built from the data: every line from where the selection starts to where it ends, gaps
// that are closed left out, and none of the numbers and signs.
//
// The rows a selection starts and ends in stay drawn (window.ts, `pinned`), or scrolling would take
// it away. A line in an opened gap whose text hasn't come yet is fetched first, the copy waiting
// for it; `copy` (../../clipboard.ts) hands the clipboard a promise.
import { copy } from "../../clipboard";
import { charsOf, type Blob } from "./blob";
import { isLine, type LineRow, type Sheet } from "./sheet";

/** Where a selection ends: a row by its key, and how far into its text. */
export type End = { key: number; at: number };
const ALL = Number.MAX_SAFE_INTEGER;

/** Where a selection's `node` and `offset` are in the rows of `box`, or on which side of them. */
function endOf(box: HTMLElement, node: Node, offset: number): End | "before" | "after" {
  const range = document.createRange();
  range.selectNodeContents(box);
  const side = range.comparePoint(node, offset);
  if (side !== 0) return side < 0 ? "before" : "after";
  let row: HTMLElement | null | undefined = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-key]");
  if (!row) {
    // Between rows: at the start of the next.
    row = [...box.querySelectorAll<HTMLElement>("[data-key]")].find((r) => {
      range.setStartBefore(r);
      range.collapse(true);
      return range.comparePoint(node, offset) <= 0;
    });
    return row ? { key: Number(row.dataset.key), at: 0 } : "after";
  }
  const key = Number(row.dataset.key);
  const text = row.querySelector("[data-text]");
  if (!text) return { key, at: 0 };
  range.selectNodeContents(text);
  const inText = range.comparePoint(node, offset);
  if (inText !== 0) return { key, at: inText < 0 ? 0 : ALL };
  range.setEnd(node, offset);
  return { key, at: range.toString().length };
}

/** The selection's ends in `box`, in the page's order; undefined if it has none of it. */
export function selected(box: HTMLElement): { from: End | "before"; to: End | "after" } | undefined {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return undefined;
  const r = sel.getRangeAt(0);
  if (!r.intersectsNode(box)) return undefined;
  const from = endOf(box, r.startContainer, r.startOffset);
  const to = endOf(box, r.endContainer, r.endOffset);
  return from === "after" || to === "before" ? undefined : { from, to };
}

export type Copied = { text: string; lines: number; cut: number };

/** The text from `from` to `to`; `blob` gives each side's lines. Undefined if some of it isn't here yet. */
function textOf(sheet: Sheet, from: number, to: number, ends: [start: number, end: number], blob: (r: LineRow) => { text?: string; more: number }): Copied | undefined {
  const out: string[] = [];
  let cut = 0;
  for (let i = from; i <= to; i++) {
    const r = sheet.row(i);
    if (!isLine(r)) continue;
    const { text, more } = blob(r);
    if (text === undefined) return undefined;
    if (more > 0 && (i < to || ends[1] >= text.length)) cut++;
    out.push(text.slice(i === from ? ends[0] : 0, i === to ? ends[1] : undefined));
  }
  return { text: out.join("\n"), lines: out.length, cut };
}

/** The whole text of a line's row as far as it's here, and how many characters it's short of. */
export function wholeOf(r: LineRow, old: Blob | undefined, now: Blob | undefined): { text?: string; more: number } {
  const side = r.kind === "removed" ? old : now;
  const n = r.kind === "removed" ? r.old! : r.new!;
  const text = r.text ?? side?.line(n);
  const rest = side?.rest(n);
  return { text: text === undefined ? undefined : text + (rest?.text ?? ""), more: rest?.more ?? 0 };
}
export const heldOf = (r: LineRow, old: Blob | undefined, now: Blob | undefined) => charsOf(wholeOf(r, old, now).text ?? "");

/**
 * Answers a `copy` with what's selected in `box`. `done` is told what was copied, or why it wasn't.
 * A selection inside one line, or none of the rows', is the browser's.
 */
export function copyRows(e: ClipboardEvent, box: HTMLElement, sheet: Sheet, old: Blob | undefined, now: Blob | undefined, done: (c: Copied | Error) => void): void {
  const s = selected(box);
  if (!s) return;
  const from = s.from === "before" ? 0 : sheet.indexOf(s.from.key);
  const to = s.to === "after" ? sheet.count - 1 : sheet.indexOf(s.to.key);
  const ends: [number, number] = [s.from === "before" ? 0 : s.from.at, s.to === "after" ? ALL : s.to.at];
  if (from === to && ends[1] !== ALL) return;
  const whole = (r: LineRow) => wholeOf(r, old, now);
  e.preventDefault();
  const at = textOf(sheet, from, to, ends, whole);
  if (at) {
    e.clipboardData?.setData("text/plain", at.text);
    return done(at);
  }
  const bring = async (): Promise<Copied> => {
    const lines: number[] = [];
    for (let i = from; i <= to; i++) {
      const r = sheet.row(i);
      if (isLine(r) && r.text === undefined) lines.push(r.new!);
    }
    await now?.want(lines[0]!, lines.at(-1)!);
    const got = textOf(sheet, from, to, ends, whole);
    if (!got) throw new Error("the lines came and aren't here");
    return got;
  };
  const got = bring();
  // Lines that don't come are said at once: the clipboard needn't say so of a text that fails.
  Promise.all([got, copy(got.then((c) => c.text))]).then(
    ([c]) => done(c),
    (x: unknown) => done(x instanceof Error ? x : new Error(String(x))),
  );
}
