// Diff mode's comparison (#194): two versions of a post's top-level blocks, older into newer, for
// BodyDiff.tsx to draw. No Solid and no DOM here: blocks in, lines and their layout out.
//
// Blocks compare whole, by their AST (a longest common subsequence over them). Each run of
// changes lists its removed blocks first, then its added ones. In a run, a removed block and an
// added one pair up when they are the same element (a paragraph and a paragraph, a list and a
// list): a reworded paragraph, a list with an item added, a link pointed elsewhere. A pair still
// shows as two blocks, each with its own attributes and only its changes marked. Their children
// line up the way blocks do: those in both versions stay as they are, a changed one pairs with
// the other side's that is the same element (or text with text) and shares the most words with
// it, and compares the same way in turn, and one only on its side (a list item added) keeps its
// element with all its text marked. Texts compare word by word. Marked text is wrapped in
// WORD_REMOVED or WORD_ADDED elements, which the Markdown walker draws as marks. A code block
// never pairs: its highlighting replaces its text.
//
// Unchanged runs fold (`layout`): one block of context stays beside each change, and the rest
// folds into one item, unless that would fold a single block.
import { WORD_ADDED, WORD_REMOVED, type Md, type MdNode } from "../md/ast";

/** A block as the diff shows it: in both versions, only the older, or only the newer. */
export type Line = {
  kind: "same" | "del" | "add";
  /** The block, as it renders: a paired one with its changed words wrapped. */
  block: MdNode;
  /** Paired with a block on the other side: only its changed words are marked. */
  paired: boolean;
};

/** What the diff draws, in order. */
export type Item =
  /** An unchanged block shown. */
  | { kind: "same"; line: Line }
  /** One run of changes, the `n`th from the top: its removed blocks, then its added ones. */
  | { kind: "change"; n: number; lines: Line[] }
  /** Unchanged blocks folded away; `id` tells one fold from another in the same diff. */
  | { kind: "fold"; id: number; lines: Line[] };

/**
 * The most cells a longest-common-subsequence table may have: past it, blocks between the common
 * start and end count as all removed and all added, and words as a whole leaf changed.
 */
const MAX_CELLS = 4_000_000;

/** The pairs of equal items in `a` and `b`, by index, in order: a longest common subsequence. */
function common<T>(a: readonly T[], b: readonly T[]): [number, number][] {
  const n = a.length;
  const m = b.length;
  const out: [number, number][] = [];
  // The common start and end need no table.
  let start = 0;
  while (start < n && start < m && a[start] === b[start]) out.push([start, start++]);
  let endA = n;
  let endB = m;
  const tail: [number, number][] = [];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) tail.push([--endA, --endB]);
  const rows = endA - start;
  const cols = endB - start;
  if (rows > 0 && cols > 0 && rows * cols <= MAX_CELLS) {
    // t[i][j]: the longest common subsequence of a[start + i..endA] and b[start + j..endB].
    const w = cols + 1;
    const t = new Uint32Array((rows + 1) * w);
    for (let i = rows - 1; i >= 0; i--)
      for (let j = cols - 1; j >= 0; j--)
        t[i * w + j] = a[start + i] === b[start + j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
      if (a[start + i] === b[start + j]) {
        out.push([start + i++, start + j++]);
      } else if (t[(i + 1) * w + j]! >= t[i * w + j + 1]!) i++;
      else j++;
    }
  }
  return out.concat(tail.reverse());
}

/** A block's identity for comparing: its whole AST. */
const keyOf = (b: MdNode) => JSON.stringify(b);

/** Whether `b` holds a code block, whose highlighting would undo word marks. */
function hasCode(b: MdNode): boolean {
  return typeof b !== "string" && (b[0] === "pre" || (b.slice(2) as MdNode[]).some(hasCode));
}

/** `older`'s blocks into `newer`'s, each run of changes as its removals, then its additions. */
export function diffBlocks(older: Md, newer: Md): Line[] {
  const pairs = common(older.map(keyOf), newer.map(keyOf));
  const out: Line[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [older.length, newer.length] as [number, number]]) {
    out.push(...run(older.slice(i, pi), newer.slice(j, pj)));
    if (pi < older.length) out.push({ kind: "same", block: newer[pj]!, paired: false });
    i = pi + 1;
    j = pj + 1;
  }
  return out;
}

/** One run of changes: `dels` then `adds`, paired as `align` pairs them. */
function run(dels: MdNode[], adds: MdNode[]): Line[] {
  const [was, now] = align(dels, adds);
  // A block is one node; text at the top, which the server doesn't send, would be its pieces.
  const one = (p: MdNode[]): MdNode => (p.length === 1 ? p[0]! : ["span", 0, ...p]);
  return [
    ...was.map((p, k): Line => ({ kind: "del", block: p ? one(p) : dels[k]!, paired: p !== undefined })),
    ...now.map((p, k): Line => ({ kind: "add", block: p ? one(p) : adds[k]!, paired: p !== undefined })),
  ];
}

/** What a node pairs with: the same element (by its tag), text with text; code with nothing. */
const pairing = (n: MdNode): string | undefined => (typeof n === "string" ? "" : hasCode(n) ? undefined : n[0]);

/** The most removed-by-added candidates a run weighs by their words, to pair the likest. */
const MAX_WEIGHED = 10_000;

/**
 * Two runs of nodes that differ throughout, each removed one paired, in order, with the added one
 * after the last one paired that it pairs with and shares the most words with (the first, when it
 * shares none), and marked against it. For each side: each node's pieces as they render if it
 * was paired, or undefined.
 */
function align(dels: MdNode[], adds: MdNode[]): [(MdNode[] | undefined)[], (MdNode[] | undefined)[]] {
  const was: (MdNode[] | undefined)[] = dels.map(() => undefined);
  const now: (MdNode[] | undefined)[] = adds.map(() => undefined);
  const kinds = adds.map(pairing);
  // Past this many candidates to weigh, the first that pairs is taken.
  const weigh = dels.length * adds.length <= MAX_WEIGHED;
  const bags = weigh ? adds.map(bagOf) : [];
  let from = 0;
  dels.forEach((d, k) => {
    const kind = pairing(d);
    if (kind === undefined) return;
    let at = kinds.indexOf(kind, from);
    if (at < 0) return;
    if (weigh) {
      const bag = bagOf(d);
      let best = shared(bag, bags[at]!);
      for (let c = at + 1; c < adds.length; c++) {
        if (kinds[c] !== kind) continue;
        const n = shared(bag, bags[c]!);
        if (n > best) [at, best] = [c, n];
      }
    }
    [was[k], now[at]] = markPair(d, adds[at]!);
    from = at + 1;
  });
  return [was, now];
}

/** A node's words, each with how often it has it. */
function bagOf(n: MdNode): Map<string, number> {
  const bag = new Map<string, number>();
  const walk = (x: MdNode): void => {
    if (typeof x !== "string") return (x.slice(2) as MdNode[]).forEach(walk);
    for (const w of x.split(/\s+/)) if (w) bag.set(w, (bag.get(w) ?? 0) + 1);
  };
  walk(n);
  return bag;
}

/** How many words two nodes share. */
function shared(a: Map<string, number>, b: Map<string, number>): number {
  let n = 0;
  for (const [w, k] of a) n += Math.min(k, b.get(w) ?? 0);
  return n;
}

/**
 * Two nodes that pair, each as its pieces with what it doesn't share with the other marked: two
 * texts word by word, two elements (each with its own attributes) by their children.
 */
function markPair(a: MdNode, b: MdNode): [MdNode[], MdNode[]] {
  if (typeof a === "string" || typeof b === "string") return words(String(a), String(b));
  const [tag, attrsA, ...ka] = a;
  const [, attrsB, ...kb] = b;
  const [outA, outB] = children(ka, kb);
  return [[[tag, attrsA, ...outA]], [[tag, attrsB, ...outB]]];
}

/**
 * Two elements' children, lined up as blocks are: those in both kept, a changed one paired with
 * one of the other side's and marked against it, and one only on its side marked whole.
 */
function children(ka: MdNode[], kb: MdNode[]): [MdNode[], MdNode[]] {
  const outA: MdNode[] = [];
  const outB: MdNode[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...common(ka.map(keyOf), kb.map(keyOf)), [ka.length, kb.length] as [number, number]]) {
    const [was, now] = align(ka.slice(i, pi), kb.slice(j, pj));
    was.forEach((p, k) => outA.push(...(p ?? [markAll(ka[i + k]!, WORD_REMOVED)])));
    now.forEach((p, k) => outB.push(...(p ?? [markAll(kb[j + k]!, WORD_ADDED)])));
    if (pi < ka.length) {
      outA.push(ka[pi]!);
      outB.push(kb[pj]!);
    }
    i = pi + 1;
    j = pj + 1;
  }
  return [outA, outB];
}

/** `n` with every text in it marked, its elements kept: a list item only one side has. */
function markAll(n: MdNode, tag: string): MdNode {
  if (typeof n === "string") return /^\s*$/.test(n) ? n : [tag, 0, n];
  const [t, attrs, ...kids] = n;
  return [t, attrs, ...kids.map((k) => markAll(k, tag))];
}

/**
 * Two texts compared word by word: each as its pieces, the words only it has (and the spaces
 * between two such words) wrapped as removed (the first) or added (the second).
 */
export function words(a: string, b: string): [MdNode[], MdNode[]] {
  if (a === b) return [[a], [b]];
  const ta = a.split(/(\s+)/).filter((t) => t !== "");
  const tb = b.split(/(\s+)/).filter((t) => t !== "");
  if (ta.length * tb.length > MAX_CELLS) return [[[WORD_REMOVED, 0, a]], [[WORD_ADDED, 0, b]]];
  const pairs = common(ta, tb);
  const keptA = new Set(pairs.map(([i]) => i));
  const keptB = new Set(pairs.map(([, j]) => j));
  return [pieces(ta, keptA, WORD_REMOVED), pieces(tb, keptB, WORD_ADDED)];
}

/** `tokens` as text and marks: those not `kept` wrapped in `tag`, with the spaces between them. */
function pieces(tokens: string[], kept: Set<number>, tag: string): MdNode[] {
  const changed = tokens.map((_, i) => !kept.has(i));
  // A space kept between two changed words is part of the change.
  for (let i = 1; i < tokens.length - 1; i++) if (!changed[i] && /^\s+$/.test(tokens[i]!) && changed[i - 1] && changed[i + 1]) changed[i] = true;
  const out: MdNode[] = [];
  let text = "";
  let mark = "";
  for (let i = 0; i < tokens.length; i++) {
    if (changed[i]) {
      if (text) out.push(text);
      text = "";
      mark += tokens[i];
    } else {
      if (mark) out.push([tag, 0, mark]);
      mark = "";
      text += tokens[i];
    }
  }
  if (text) out.push(text);
  if (mark) out.push([tag, 0, mark]);
  return out;
}

/** How many blocks the diff removes and adds. */
export function counts(lines: readonly Line[]): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const l of lines) {
    if (l.kind === "add") add++;
    else if (l.kind === "del") del++;
  }
  return { add, del };
}

/**
 * `lines` as drawn: each run of changes as one item, numbered from the top, and each run of
 * unchanged blocks with one block of context kept beside each change and the rest in a fold, as
 * long as the fold would hold more than one block.
 */
export function layout(lines: readonly Line[]): Item[] {
  const out: Item[] = [];
  let changes = 0;
  let k = 0;
  while (k < lines.length) {
    const start = k;
    if (lines[k]!.kind !== "same") {
      while (k < lines.length && lines[k]!.kind !== "same") k++;
      out.push({ kind: "change", n: changes++, lines: lines.slice(start, k) });
      continue;
    }
    while (k < lines.length && lines[k]!.kind === "same") k++;
    const same = lines.slice(start, k);
    const before = start === 0 ? 0 : 1;
    const after = k === lines.length ? 0 : 1;
    if (same.length <= before + after + 1) {
      for (const line of same) out.push({ kind: "same", line });
      continue;
    }
    for (const line of same.slice(0, before)) out.push({ kind: "same", line });
    out.push({ kind: "fold", id: start, lines: same.slice(before, same.length - after) });
    for (const line of same.slice(same.length - after)) out.push({ kind: "same", line });
  }
  return out;
}
