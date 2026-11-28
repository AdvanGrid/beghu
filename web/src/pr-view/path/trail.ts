// Path's trail (#184): where its first column comes from (its root) and the card picked in each
// column, as the URL's `path=` writes them: the root first, then one entry per pick, comma-separated.
//
// - The root: `pr` (the whole PR), `unclaimed`, `purpose:<slug>`, or any other selection as `sel`
//   writes it (`part:<id>`, `line:<id>`, `group:<id>`, `conflict:<id>`, `step:<s>/<n>`,
//   `boundary:<id>`), its own list of IDs joined by `~` in place of `,` (`part:a~b`).
// - A pick: a part's ID; a purpose's (`purpose:<slug>`, as the analysis writes it); `unclaimed`;
//   `system` (the PR's row of every top-level part); or a part's responsibility, `uses:<part>/<responsibility>` (split at the last `/`), whose
//   column lists the parts that use it.
//
// No `path` at all: Path starts at the selection, with nothing picked. A pick writes the trail
// out, so the root stays put while the picks move the selection; the view writes it out too when
// it leaves Path for the canvas, so a later switch back can tell whether Path still shows the
// selection (columns.ts `shows`) or restarts at it. This is the view's chunk's only Path code:
// the columns and their drawing load with Path (Path.tsx).
import { parseSel, selString, type Sel } from "../state";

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
  return selString(selOfRoot(r)!).replace(/,/g, "~");
}

export function pickString(p: Pick): string {
  switch (p.kind) {
    case "part":
    case "purpose":
      return p.id;
    case "unclaimed":
    case "system":
      return p.kind;
    case "uses":
      return `uses:${p.node}/${p.resp}`;
  }
}

export function trailString(t: Trail): string {
  return [rootString(t.root), ...t.picks.map(pickString)].join(",");
}

export const samePick = (a: Pick | undefined, b: Pick | undefined) => (a ? pickString(a) : "") === (b ? pickString(b) : "");

function parsePick(x: string): Pick | undefined {
  if (!x) return undefined;
  if (x === "unclaimed") return { kind: "unclaimed" };
  if (x === "system") return { kind: "system" };
  if (x.startsWith("purpose:")) return { kind: "purpose", id: x };
  if (x.startsWith("uses:")) {
    const body = x.slice("uses:".length);
    const at = body.lastIndexOf("/");
    return at > 0 && at < body.length - 1 ? { kind: "uses", node: body.slice(0, at), resp: body.slice(at + 1) } : undefined;
  }
  return { kind: "part", id: x };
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
    root = rootOf(sel);
  }
  const picks: Pick[] = [];
  for (const x of rest) {
    const p = parsePick(x);
    if (!p) break;
    picks.push(p);
  }
  return { root, picks };
}

/** The trail Path shows: the URL's, else a start at the selection. */
export function trailOf(path: string | undefined, sel: Sel | undefined): Trail {
  return parseTrail(path) ?? { root: rootOf(sel), picks: [] };
}
