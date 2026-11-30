// The order of actions lens's drawing (#185, #146), worked out from one scenario: pure, so its
// rules are checked in Node (sequence.test.ts) and the view only draws what it returns.
//
// - **Lifelines** (lanes) roll up to a zoom level: a step's end is drawn on its ancestor at that
//   depth (1, the system's top-level parts; 2, one level in; 3, two; 0, as written), or deeper
//   where the reader split a lifeline into its children. Lanes go in order of first appearance,
//   by their whole chain (a top-level part's lanes together, whatever the zoom or split); a split
//   lane's children take its place, side by side, so nothing else moves.
// - **Rows** (columns, when time runs across): a scenario's chapters in order, each a band with
//   its title and step count (none for a flow of one chapter), then its steps. A step between two
//   lanes is an arrow; steps that stay inside one lane fold into a "N steps inside" pill, one run
//   of them per pill, and a run of one is drawn as itself, a loop on its lane. Step numbers are
//   the scenario's own, whatever is folded.
// - **Every row stays in the list**, in a fixed order, whatever is open: a folded chapter's rows,
//   and a closed pill's, are there but not shown, at the place they grow out of (the chapter's
//   band, the pill), so the view's elements keep their places and only move. Opening one shows
//   its rows and slides what follows along; folding runs it backwards.
// - **Two directions:** `down` (lanes across the top, time down the page) and `across` (lanes
//   down a first column, time left to right, a folded chapter a column of its own and an open
//   one's title in a band over its columns).
//
// Labels are wrapped here, by an estimate of the UI font's width (`CHAR`), so they fit their room:
// the test checks every label's box lies in its row and in the drawing.
import type { Change } from "../../bindings/analysis.ts";

export type Dir = "down" | "across";

export interface SeqStep {
  from: string;
  to: string;
  action: string;
  change: Change;
}

export interface SeqChapter {
  title: string;
  from: number;
}

export interface SeqInput {
  steps: readonly SeqStep[];
  chapters: readonly SeqChapter[];
  /** A node's chain from its top-level part down to itself (the system left out). */
  chain: (id: string) => readonly string[];
  /** A node's name, as a step's loop inside one lane says its two ends. */
  name: (id: string) => string;
  /** 1: top-level parts; 2: one level in; 3: two levels in; 0: as written. */
  level: number;
  /** Lanes split into their children. */
  split: ReadonlySet<string>;
  /** The chapters opened (0-based). A flow of one chapter is always open. */
  open: ReadonlySet<number>;
  /** The pills opened, by key. */
  pills: ReadonlySet<string>;
}

export interface Lane {
  id: string;
  /** Its middle, across time: x when time runs down, y when it runs across. */
  at: number;
  /** Whether a split shows something else: some step's end is inside it. */
  splits: boolean;
  /** The lanes it was split from, outermost first. */
  from: readonly string[];
}

export type RowKind = "chapter" | "step" | "pill" | "inner";

/** A box in the drawing's coordinates, with the wrapped lines it holds. */
export interface Label {
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
}

export interface Row {
  key: string;
  kind: RowKind;
  /** The chapter it's in (0-based). */
  chapter: number;
  /** The scenario's steps it stands for (0-based): one for a step. */
  steps: number[];
  /** A step's two lanes; a pill's or a loop's one lane in both. */
  from: string;
  to: string;
  /** A chapter or pill: whether it's open. */
  open: boolean;
  /** Whether it's drawn; a hidden row sits where it grows out of. */
  shown: boolean;
  /** Where it starts along time, and how long it is. */
  pos: number;
  size: number;
  /** Its words, placed. */
  label: Label;
  /** A chapter: the lanes its steps touch. */
  lanes: string[];
}

/** An open chapter's title over its columns, when time runs across. */
export interface Span {
  key: string;
  chapter: number;
  pos: number;
  size: number;
  label: Label;
}

export interface Sequence {
  dir: Dir;
  lanes: Lane[];
  rows: Row[];
  spans: Span[];
  /** Along time: the rows' extent. */
  length: number;
  /** Across time: the lanes' extent. */
  breadth: number;
  /** Whether the flow is cut into chapters (more than one). */
  chaptered: boolean;
}

/** The estimate of the UI font's width per character (px), on the wide side, so a label fits. */
export const CHAR = 6.9;
export const LINE = 14;

/** Time runs down: lane width, the head row's height, and the drawing's least width. */
export const DOWN = { lane: 184, head: 64, pad: 14, minWidth: 600, chapter: 26, pill: 36, step: 22, inner: 22 } as const;
/** Time runs across: lane height, the head column's width, the band over open chapters, each kind's width. */
export const ACROSS = { lane: 62, head: 156, band: 58, pad: 8, chapter: 176, pill: 136, step: 140, inner: 140 } as const;

/** `t` wrapped into lines of at most `n` characters, at most `max` lines, the last clipped with "…". */
export function wrap(t: string, n: number, max: number): string[] {
  const width = Math.max(4, n);
  const out: string[] = [];
  for (const word of t.split(/\s+/).filter(Boolean)) {
    const last = out.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= width) out[out.length - 1] = `${last} ${word}`;
    else {
      // A word longer than a line is cut across lines.
      let w = word;
      while (w.length > width) {
        out.push(w.slice(0, width));
        w = w.slice(width);
      }
      out.push(w);
    }
  }
  if (out.length <= max) return out;
  const kept = out.slice(0, max);
  const rest = out.slice(max - 1).join(" ");
  kept[max - 1] = rest.length > width ? `${rest.slice(0, width - 1).trimEnd()}…` : rest;
  return kept;
}

/** How many characters fit in `w` px. */
const fits = (w: number) => Math.floor(w / CHAR);

/** The lane a node is drawn on at this zoom: its ancestor at the level, or deeper where split. */
export function laneOf(input: Pick<SeqInput, "chain" | "level" | "split">, id: string): string {
  const ch = input.chain(id);
  if (ch.length === 0) return id;
  let k = input.level <= 0 ? ch.length - 1 : Math.min(ch.length - 1, input.level - 1);
  while (k < ch.length - 1 && input.split.has(ch[k]!)) k++;
  return ch[k]!;
}

/** Each chapter's steps (0-based), covering every step in order; one chapter for a flow with none. */
export function chaptersOf(steps: number, chapters: readonly SeqChapter[]): { title: string; steps: number[] }[] {
  const all = Array.from({ length: steps }, (_, i) => i);
  const cs = chapters.filter((c, k) => c.from >= 0 && c.from < steps && (k === 0 || c.from > chapters[k - 1]!.from));
  if (!cs.length) return [{ title: "", steps: all }];
  // The first chapter starts at step 0 (the validator's rule): any before the first named are its.
  return cs.map((c, k) => ({ title: c.title, steps: all.slice(k === 0 ? 0 : c.from, cs[k + 1]?.from ?? steps) }));
}

/** A pill's key: its lane and its first step. */
export const pillKey = (lane: string, first: number) => `p:${lane}@${first}`;

/** Where step `i` sits at this zoom: its chapter, and the pill it's folded into, if it is. */
export function placeOf(input: SeqInput, i: number): { chapter: number; pill?: string } | undefined {
  if (i < 0 || i >= input.steps.length) return undefined;
  const cs = chaptersOf(input.steps.length, input.chapters);
  const chapter = cs.findIndex((c) => c.steps.includes(i));
  for (const run of runsOf(input, cs[chapter]!.steps)) if (run.inside && run.steps.length > 1 && run.steps.includes(i)) return { chapter, pill: pillKey(run.lane, run.steps[0]!) };
  return { chapter };
}

/** A chapter's steps as runs: one step between two lanes, or steps in a row inside one lane. */
function runsOf(input: SeqInput, steps: readonly number[]): { inside: boolean; lane: string; to: string; steps: number[] }[] {
  const out: { inside: boolean; lane: string; to: string; steps: number[] }[] = [];
  for (const i of steps) {
    const st = input.steps[i]!;
    const f = laneOf(input, st.from), t = laneOf(input, st.to);
    if (f === t) {
      const last = out.at(-1);
      if (last?.inside && last.lane === f) last.steps.push(i);
      else out.push({ inside: true, lane: f, to: f, steps: [i] });
    } else out.push({ inside: false, lane: f, to: t, steps: [i] });
  }
  return out;
}

/** The lanes, in order: by first appearance, a split lane's children in its place. */
function lanesOf(input: SeqInput): { id: string; from: string[] }[] {
  const firstSeen = new Map<string, number>();
  const ends: string[] = [];
  for (const st of input.steps) ends.push(st.from, st.to);
  ends.forEach((id, n) => {
    for (const x of input.chain(id)) if (!firstSeen.has(x)) firstSeen.set(x, n);
    if (!firstSeen.has(id)) firstSeen.set(id, n);
  });
  const lanes = new Map<string, { chain: readonly string[]; from: string[] }>();
  for (const id of ends) {
    const lane = laneOf(input, id);
    if (lanes.has(lane)) continue;
    // Its whole chain orders it, so a top-level part's lanes stay together at any zoom or split;
    // the path from its unsplit ancestor at the level down to it is what it was split from.
    const ch = input.chain(lane);
    const base = input.level <= 0 ? ch.length - 1 : Math.min(ch.length - 1, input.level - 1);
    lanes.set(lane, { chain: ch.length ? ch : [lane], from: ch.length ? ch.slice(base, -1) : [] });
  }
  const key = (path: readonly string[]) => path.map((x) => firstSeen.get(x) ?? 0);
  return [...lanes.entries()]
    .sort(([, a], [, b]) => {
      const ka = key(a.chain), kb = key(b.chain);
      for (let k = 0; k < Math.min(ka.length, kb.length); k++) if (ka[k] !== kb[k]) return ka[k]! - kb[k]!;
      return ka.length - kb.length;
    })
    .map(([id, l]) => ({ id, from: l.from }));
}

/** The drawing of `input`'s scenario, with time running `dir`. */
export function sequence(input: SeqInput, dir: Dir): Sequence {
  const order = lanesOf(input);
  const index = new Map(order.map((l, k) => [l.id, k]));
  const ends = input.steps.flatMap((s) => [s.from, s.to]);
  const lanes: Lane[] = order.map((l, k) => ({
    id: l.id,
    at: dir === "down" ? DOWN.pad + k * DOWN.lane + DOWN.lane / 2 : ACROSS.band + k * ACROSS.lane + ACROSS.lane / 2,
    // It splits if it isn't split yet (its own steps keep it) and some step's end lies below it.
    splits: input.level !== 0 && !input.split.has(l.id) && ends.some((id) => id !== l.id && input.chain(id).includes(l.id)),
    from: l.from,
  }));
  const at = (id: string) => lanes[index.get(id) ?? 0]!.at;
  const breadth = dir === "down" ? Math.max(DOWN.minWidth, 2 * DOWN.pad + lanes.length * DOWN.lane) : ACROSS.band + lanes.length * ACROSS.lane + ACROSS.pad;
  const cs = chaptersOf(input.steps.length, input.chapters);
  const chaptered = cs.length > 1;
  const rows: Row[] = [];
  const spans: Span[] = [];
  let pos = 0;
  cs.forEach((c, k) => {
    const open = !chaptered || input.open.has(k);
    const runs = runsOf(input, c.steps);
    const touched = [...new Set(runs.flatMap((r) => [r.lane, r.to]))].sort((a, b) => (index.get(a) ?? 0) - (index.get(b) ?? 0));
    const start = pos;
    const count = `${c.steps.length} ${c.steps.length === 1 ? "step" : "steps"}`;
    if (chaptered) {
      const title = `${k + 1}. ${c.title}`;
      if (dir === "down") {
        // After its ▸, and clear of its step range on the right.
        const w = breadth - 2 * DOWN.pad - 26 - 110;
        const lines = wrap(title, fits(w), 2);
        const size = DOWN.chapter + lines.length * LINE;
        rows.push({ key: `c:${k}`, kind: "chapter", chapter: k, steps: c.steps, from: "", to: "", open, shown: true, pos, size, lanes: touched, label: { x: DOWN.pad + 26, y: pos + 8, w, h: lines.length * LINE, lines } });
        pos += size;
      } else {
        // A folded chapter's column: its title down it, wide enough for the title to fit the lanes' room.
        const room = lanes.length * ACROSS.lane + ACROSS.band - 52;
        const maxLines = Math.max(2, Math.floor(room / LINE));
        let w: number = ACROSS.chapter;
        let lines = wrap(title, fits(w - 30), maxLines);
        while (lines.join(" ").length < title.length && w < 360) lines = wrap(title, fits((w += 24) - 30), maxLines);
        rows.push({ key: `c:${k}`, kind: "chapter", chapter: k, steps: c.steps, from: "", to: "", open, shown: !open, pos, size: w, lanes: touched, label: { x: pos + 22, y: 10, w: w - 30, h: lines.length * LINE, lines } });
        if (!open) pos += w;
      }
    }
    // Where a folded chapter's rows wait: its band.
    const origin = start;
    for (const run of runs) {
      if (!run.inside) {
        const i = run.steps[0]!;
        rows.push(stepRow(dir, input, i, k, run.lane, run.to, at, breadth, open, open ? pos : origin));
        if (open) pos += rows.at(-1)!.size;
        continue;
      }
      if (run.steps.length === 1) {
        const i = run.steps[0]!;
        rows.push(innerRow(dir, input, i, k, run.lane, at, breadth, open, open ? pos : origin));
        if (open) pos += rows.at(-1)!.size;
        continue;
      }
      const key = pillKey(run.lane, run.steps[0]!);
      const pillOpen = input.pills.has(key);
      const pillPos = open ? pos : origin;
      rows.push(pillRow(dir, key, k, run.lane, run.steps, at, pillOpen, open, pillPos));
      if (open) pos += rows.at(-1)!.size;
      for (const i of run.steps) {
        const shown = open && pillOpen;
        rows.push(innerRow(dir, input, i, k, run.lane, at, breadth, shown, shown ? pos : pillPos));
        if (shown) pos += rows.at(-1)!.size;
      }
    }
    if (dir === "across" && chaptered && open) {
      // An open chapter is at least a folded one's width, so its title has room over it.
      const end = Math.max(pos, start + ACROSS.chapter);
      pos = end;
      const w = end - start - 8;
      const lines = wrap(`${k + 1}. ${c.title} · ${count}`, fits(w - 20), 3);
      spans.push({ key: `h:${k}`, chapter: k, pos: start, size: end - start, label: { x: start + 14, y: 8, w: w - 20, h: lines.length * LINE, lines } });
    }
  });
  return { dir, lanes, rows, spans, length: pos + (dir === "down" ? DOWN.pad : ACROSS.pad), breadth, chaptered };
}

function stepRow(dir: Dir, input: SeqInput, i: number, chapter: number, from: string, to: string, at: (id: string) => number, breadth: number, shown: boolean, pos: number): Row {
  const st = input.steps[i]!;
  const text = `${i + 1}. ${st.action}`;
  if (dir === "down") {
    const x1 = at(from), x2 = at(to);
    const w = Math.abs(x2 - x1) - 16;
    const lines = wrap(text, fits(w), 2);
    const size = DOWN.step + lines.length * LINE;
    return { key: `s:${i}`, kind: "step", chapter, steps: [i], from, to, open: false, shown, pos, size, lanes: [], label: { x: Math.min(x1, x2) + 8, y: pos + 6, w, h: lines.length * LINE, lines } };
  }
  const y1 = at(from), y2 = at(to);
  const w = ACROSS.step - 30;
  const lines = wrap(text, fits(w), 5);
  const h = lines.length * LINE + 4;
  const lo = Math.min(y1, y2), hi = Math.max(y1, y2);
  // Beside the line, in the middle of its run, or past its lower end when the run is short.
  let y = hi - lo > h + 20 ? (lo + hi) / 2 - h / 2 : hi + 12;
  y = Math.max(ACROSS.band, Math.min(y, breadth - ACROSS.pad - h));
  return { key: `s:${i}`, kind: "step", chapter, steps: [i], from, to, open: false, shown, pos, size: ACROSS.step, lanes: [], label: { x: pos + 22, y, w, h, lines } };
}

function innerRow(dir: Dir, input: SeqInput, i: number, chapter: number, lane: string, at: (id: string) => number, breadth: number, shown: boolean, pos: number): Row {
  const st = input.steps[i]!;
  const ends = st.from === st.to ? input.name(st.from) : `${input.name(st.from)} → ${input.name(st.to)}`;
  const text = `${i + 1}. ${st.action} (${ends})`;
  if (dir === "down") {
    const x = at(lane);
    // To the loop's right, or its left near the drawing's right edge.
    const right = breadth - DOWN.pad - (x + 34);
    const left = x - 34 - DOWN.pad;
    const room = Math.min(DOWN.lane * 2 - 30, Math.max(right, left));
    const lines = wrap(text, fits(room), 2);
    const w = Math.min(room, Math.max(...lines.map((l) => l.length)) * CHAR + 6);
    const lx = right >= left || right >= room ? x + 34 : x - 34 - w;
    const size = DOWN.inner + lines.length * LINE;
    return { key: `s:${i}`, kind: "inner", chapter, steps: [i], from: lane, to: lane, open: false, shown, pos, size, lanes: [], label: { x: lx, y: pos + (size - lines.length * LINE) / 2, w, h: lines.length * LINE, lines } };
  }
  const y = at(lane);
  const w = ACROSS.inner - 16;
  const lines = wrap(text, fits(w), 3);
  const h = lines.length * LINE;
  const ly = Math.min(y + 14, breadth - ACROSS.pad - h);
  return { key: `s:${i}`, kind: "inner", chapter, steps: [i], from: lane, to: lane, open: false, shown, pos, size: ACROSS.inner, lanes: [], label: { x: pos + 8, y: ly, w, h, lines } };
}

function pillRow(dir: Dir, key: string, chapter: number, lane: string, steps: number[], at: (id: string) => number, open: boolean, shown: boolean, pos: number): Row {
  const text = `${open ? "▾" : "▸"} ${steps.length} steps inside`;
  if (dir === "down") {
    const x = at(lane);
    const w = DOWN.lane - 28;
    return { key, kind: "pill", chapter, steps, from: lane, to: lane, open, shown, pos, size: DOWN.pill, lanes: [], label: { x: x - w / 2, y: pos + 6, w, h: 24, lines: [text] } };
  }
  const y = at(lane);
  const w = ACROSS.pill - 12;
  return { key, kind: "pill", chapter, steps, from: lane, to: lane, open, shown, pos, size: ACROSS.pill, lanes: [], label: { x: pos + 6, y: y - 12, w, h: 24, lines: [text] } };
}
