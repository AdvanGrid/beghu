// Selecting and copying in a diff. Only the rows near the pane are in the page, so what's copied
// is built from the data: every line from where the selection starts to where it ends, gaps
// that are closed left out, and none of the numbers and signs.
//
// The rows a selection starts and ends in stay drawn (window.ts, `pinned`), or scrolling would take
// it away. A line in an opened gap whose text hasn't come yet is fetched first, the copy waiting
// for it and saying so; `copy` (../../clipboard.ts) hands the clipboard a promise.
import { createSignal, onSettled } from "solid-js";
import { copy } from "../../clipboard";
import { many } from "../../pull/parts";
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

type Copied = { text: string; lines: number; cut: number };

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
 * Answers a `copy` with what's selected in `box`. `waits` is told how many lines it is when some
 * have to come first, and `done` what was copied, or why it wasn't; neither once `stop` says so.
 * A selection inside one line, or none of the rows', is the browser's.
 */
function copyRows(e: ClipboardEvent, rows: Rows, stop: AbortSignal, waits: (lines: number) => void, done: (c: Copied | Error) => void): void {
  const { box, sheet, old, now } = rows;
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
  let lines = 0;
  const missing: number[] = [];
  for (let i = from; i <= to; i++) {
    const r = sheet.row(i);
    if (!isLine(r)) continue;
    lines++;
    if (r.text === undefined) missing.push(r.new!);
  }
  waits(lines);
  const bring = async (): Promise<Copied> => {
    await now?.want(missing[0]!, missing.at(-1)!, stop);
    stop.throwIfAborted();
    const got = textOf(sheet, from, to, ends, whole);
    if (!got) throw new Error("the lines came and aren't here");
    return got;
  };
  const got = bring();
  // Lines that don't come are said at once: the clipboard needn't say so of a text that fails.
  Promise.all([got, copy(got.then((c) => c.text))]).then(
    ([c]) => stop.aborted || done(c),
    (x: unknown) => stop.aborted || done(x instanceof Error ? x : new Error(String(x))),
  );
}

/** What a page copies from: its rows in the page, and all of them. */
export type Rows = { box: HTMLElement; sheet: Sheet; old: Blob | undefined; now: Blob | undefined };

/**
 * Files' copies, and what's said of them. A long one goes on while the reader goes on, its note
 * with it on whatever file is open; the next copy of anything takes its place, and leaving the
 * view ends it.
 */
export function createCopies() {
  const [note, setNote] = createSignal<string>();
  let clearing: ReturnType<typeof setTimeout> | undefined;
  const say = (text: string | undefined) => {
    clearTimeout(clearing);
    setNote(text);
  };
  /** Says how a copy went, for a while. */
  const end = (text: string | undefined) => {
    say(text);
    clearing = setTimeout(() => setNote(undefined), 8000);
  };
  let under: AbortController | undefined;
  onSettled(() => {
    const newer = (e: ClipboardEvent) => {
      if (!under || (getSelection()?.isCollapsed !== false && !(e.target instanceof HTMLInputElement))) return;
      under.abort();
      under = undefined;
      say(undefined);
    };
    // Before the page's own, which may begin another.
    document.addEventListener("copy", newer, true);
    return () => {
      document.removeEventListener("copy", newer, true);
      clearTimeout(clearing);
      // Nobody is here to hear of a newer one any more.
      under?.abort();
    };
  });
  return {
    /** What to say of the last copy. */
    note,
    /** Answers a `copy` with what's selected in `rows`, if it's theirs. */
    take: (e: ClipboardEvent, rows: Rows) => {
      const mine = new AbortController();
      let waited = false;
      copyRows(
        e,
        rows,
        mine.signal,
        (lines) => {
          waited = true;
          under = mine;
          say(`Copying ${many(lines, "line")}…`);
        },
        (c) => {
          if (waited) under = undefined;
          if (c instanceof Error) end("Couldn't copy: some of the lines didn't come");
          else if (c.cut > 0) end(`${many(c.cut, "copied line")} ${c.cut === 1 ? "is" : "are"} cut: ${c.cut === 1 ? "it's" : "they're"} longer than what's here`);
          else end(waited ? `Copied ${many(c.lines, "line")}` : undefined);
        },
      );
    },
  };
}
export type Copies = ReturnType<typeof createCopies>;
