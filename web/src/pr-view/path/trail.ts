// Path's trail (#184): where its first column comes from (its root) and the card picked in each
// column, as the URL's `path=` writes them: the root first, then one entry per pick, comma-separated.
// Every ID in an entry is percent-encoded for the four characters the format uses (`,` `~` `/`
// `%`), so any ID reads back as itself.
//
// - The root: `pr` (the whole PR), `unclaimed`, `purpose:<slug>`, or any other selection as `sel`
//   writes it (`part:<id>`, `line:<id>`, `group:<id>`, `conflict:<id>`, `step:<s>/<n>`,
//   `boundary:<id>`), its own list of IDs joined by `~` in place of `,` (`part:a~b`).
// - A pick, typed: a part, `part:<id>`; a purpose, `purpose:<slug>` (its ID as the analysis
//   writes it); `unclaimed`; `system` (the PR's row of every top-level part); or a part's
//   responsibility, `uses:<part>/<responsibility>`, whose column lists the parts that use it. So a
//   part whose ID is `system`, `unclaimed`, `purpose:…` or `uses:…` is still a part.
//
// No `path` at all: Path starts at the selection, with nothing picked, and a trail that says only
// that (its root the selection's, nothing picked) is written as none (`trailParam`). An entry
// that isn't one of these ends the trail there; so does a pick its column doesn't hold
// (columns.ts). This is the view's chunk's only Path code: the columns and their drawing load
// with Path (Path.tsx).
import { parseSel, sameSel, selString, type Sel } from "../state";

/** An ID inside an entry: its `,` `~` `/` `%` percent-encoded. */
const enc = (id: string) => id.replace(/[%,~/]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/** Back again; any other `%` stays as it is, so a hand-edited link never throws. */
const dec = (x: string) => x.replace(/%(25|2C|7E|2F)/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/** A selection with each of its IDs passed through `f`. */
function mapIds(s: Sel, f: (id: string) => string): Sel {
  switch (s.kind) {
    case "part":
    case "line":
    case "purpose":
      return { kind: s.kind, ids: s.ids.map(f) };
    case "conflict":
    case "group":
    case "boundary":
      return { kind: s.kind, id: f(s.id) };
    case "step":
      return { kind: "step", scenario: f(s.scenario), n: s.n };
    case "unclaimed":
      return s;
  }
}

/** Where Path's first column comes from. */
export type Root = { kind: "pr" } | { kind: "purpose"; id: string } | { kind: "unclaimed" } | { kind: "sel"; sel: Sel };

/** A card picked in a column: what the next column lists. */
export type Pick = { kind: "part"; id: string } | { kind: "purpose"; id: string } | { kind: "unclaimed" } | { kind: "system" } | { kind: "uses"; node: string; resp: string };

export interface Trail {
  root: Root;
  picks: Pick[];
}

/** The root Path restarts at for a selection: the PR, a purpose, the unclaimed parts, or the selection's own parts. */
export function rootOf(sel: Sel | undefined): Root {
  if (!sel) return { kind: "pr" };
  if (sel.kind === "unclaimed") return { kind: "unclaimed" };
  if (sel.kind === "purpose" && sel.ids.length === 1) return { kind: "purpose", id: sel.ids[0]! };
  return { kind: "sel", sel };
}

/** The selection a root stands for: what picking it in the trail selects. */
export function selOfRoot(r: Root): Sel | undefined {
  switch (r.kind) {
    case "pr":
      return undefined;
    case "unclaimed":
      return { kind: "unclaimed" };
    case "purpose":
      return { kind: "purpose", ids: [r.id] };
    case "sel":
      return r.sel;
  }
}

/** The selection a pick makes: its part (a responsibility's too), purpose or the unclaimed parts; the whole system's, the PR. */
export function selOfPick(p: Pick): Sel | undefined {
  switch (p.kind) {
    case "system":
      return undefined;
    case "part":
      return { kind: "part", ids: [p.id] };
    case "uses":
      return { kind: "part", ids: [p.node] };
    case "purpose":
      return { kind: "purpose", ids: [p.id] };
    case "unclaimed":
      return { kind: "unclaimed" };
  }
}

export function rootString(r: Root): string {
  if (r.kind === "pr") return "pr";
  return selString(mapIds(selOfRoot(r)!, enc)).replace(/,/g, "~");
}

export function pickString(p: Pick): string {
  switch (p.kind) {
    case "part":
      return `part:${enc(p.id)}`;
    case "purpose":
      return enc(p.id);
    case "unclaimed":
    case "system":
      return p.kind;
    case "uses":
      return `uses:${enc(p.node)}/${enc(p.resp)}`;
  }
}

export function trailString(t: Trail): string {
  return [rootString(t.root), ...t.picks.map(pickString)].join(",");
}

export const samePick = (a: Pick | undefined, b: Pick | undefined) => (a ? pickString(a) : "") === (b ? pickString(b) : "");

function parsePick(x: string): Pick | undefined {
  if (x === "unclaimed") return { kind: "unclaimed" };
  if (x === "system") return { kind: "system" };
  const typed = (prefix: string) => (x.startsWith(prefix) && x.length > prefix.length ? x.slice(prefix.length) : undefined);
  const part = typed("part:");
  if (part !== undefined) return { kind: "part", id: dec(part) };
  if (typed("purpose:") !== undefined) return { kind: "purpose", id: dec(x) };
  const uses = typed("uses:")?.split("/");
  if (uses?.length === 2 && uses[0] && uses[1]) return { kind: "uses", node: dec(uses[0]), resp: dec(uses[1]) };
  return undefined;
}

/**
 * The trail `path=` names, as written (columns.ts checks it against the analysis), or undefined
 * when there's none or its root isn't one: Path starts at the selection.
 */
export function parseTrail(v: string | undefined): Trail | undefined {
  if (!v) return undefined;
  const [head = "", ...rest] = v.split(",");
  let root: Root;
  if (head === "pr") root = { kind: "pr" };
  else {
    const sel = parseSel(head.replace(/~/g, ","));
    if (!sel) return undefined;
    root = rootOf(mapIds(sel, dec));
  }
  const picks: Pick[] = [];
  for (const x of rest) {
    const p = parsePick(x);
    if (!p) break;
    picks.push(p);
  }
  return { root, picks };
}

/** The trail as `path=` holds it: none when it says only what no `path` says, Path at the selection with nothing picked. */
export function trailParam(t: Trail, sel: Sel | undefined): string | undefined {
  return t.picks.length === 0 && sameRoot(t.root, rootOf(sel)) ? undefined : trailString(t);
}

const sameRoot = (a: Root, b: Root) => (a.kind === "pr" || b.kind === "pr" ? a.kind === b.kind : sameSel(selOfRoot(a), selOfRoot(b)));

/** The trail Path shows: the URL's, else a start at the selection. */
export function trailOf(path: string | undefined, sel: Sel | undefined): Trail {
  return parseTrail(path) ?? { root: rootOf(sel), picks: [] };
}
