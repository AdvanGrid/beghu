// Path's columns (#184), as one pure step: the model, the view-wide settings and the trail in, each
// column's rows out (headings, cards, rest rows and notes), with the line each card hangs on from
// the card picked before it. No layout engine and no DOM: Path.tsx places the rows.
//
// - The first column, from the root: at the PR, its top-level purposes (then the unclaimed parts'
//   row, and the whole system's, whose pick lists every top-level part, so Path reaches any part)
//   when it has any, else its top-level parts in layout A's order (people, changed, unchanged,
//   outside, each in the order layout A draws them, whatever the canvas draws now: Path.tsx), those
//   with no line shown left out unless the canvas's "parts with no lines" are shown; at a purpose, its stops in walk order
//   (a line stop as its two ends), then a folded "N more parts serve it"; at the unclaimed parts,
//   those parts; at any other selection, its parts (a line's or a step's ends, a group's or a
//   boundary's parts, what a conflict touches).
// - A picked part: what's inside it (a partly drawn part's rest row last: "6 folders not drawn"),
//   then the parts its lines go to and come from, each at the level the canvas would draw it with
//   the part's frames open (the far end rolled up to the frame they share), sorted changed first,
//   then by name. Under a purpose, the parts that serve it sort first and the rest are faded.
// - A picked responsibility: the parts whose lines use it (`uses`), by the line's owner
//   (model.ts `ownerOf`), as the panel's "used by N parts" counts them.
// - A picked purpose or the unclaimed row: as that root's first column.
// - The lens and the Lines menu pick the lines (only those shown), Show the parts at their far
//   ends; each column a part or a responsibility hangs off ends with "N lines hidden by Lines"
//   when the menu hides some of the lines it hangs on (`hangs`). The other columns hang on no
//   line, so the menu hides nothing of theirs (the whole system's parts with no line shown wait
//   behind their own row).
// - The root and each pick go through forward.ts's one step (a renamed or merged ID, from an old
//   link or across Show it, keeps its place); a pick that then names no row of its column (an
//   analysis that lost it, a lens or a Lines menu that hides it) cuts the trail there, though the
//   URL keeps it, so changing the setting back brings it back.
import type { Edge, Node } from "../../bindings/analysis";
import { touched } from "../canvas/look";
import { COLUMN_NAME, COLUMNS, columnOfNode, topParts, type Group } from "../canvas/scene";
import { lensDraws, lensHas, menuHas, shownEdges, type Settings } from "../canvas/settings";
import { forward, forwardId } from "../forward";
import type { Model } from "../model";
import type { Purposes } from "../purposes";
import { sameSel, type Sel } from "../state";
import { pickString, rootString, selOfRoot, type Pick, type Root, type Trail } from "./trail";

/** The line a card hangs on: the analysis lines between it and the card picked before it, in the canvas's style. */
export interface PLine {
  members: string[];
  changed: boolean;
  /** Crosses a boundary: any of its lines does. */
  dashed: boolean;
  /** Not confirmed: only undetermined claims back every one of its lines. */
  dotted: boolean;
  /** Arrowheads at the card's end (`to`) and at the picked card's (`from`). */
  heads: { to: boolean; from: boolean };
}

export type Row =
  | { kind: "head"; key: string; text: string }
  | { kind: "part"; key: string; node: string; line?: PLine; faded: boolean; reason?: string }
  | { kind: "purpose"; key: string; id: string }
  | { kind: "unclaimed"; key: string; n: number }
  | { kind: "system"; key: string; n: number }
  | { kind: "rest"; key: string; of: string; folders: number }
  | { kind: "more"; key: string; n: number; open: boolean }
  | { kind: "lonely"; key: string; n: number; shown: boolean }
  | { kind: "hidden"; key: string; n: number };

export interface Column {
  /** What it hangs from: its index and the root's or the pick's string. */
  key: string;
  rows: Row[];
  /** The purpose standing as its root: its cards' dots and sort, and its lines' colour. */
  purpose?: string;
  /**
   * The lens's lines its cards hang on, whatever the Lines menu hides (the menu counts these
   * here): a part's or a responsibility's column's lines to the parts Show draws; the whole
   * system's (and the PR's parts without purposes), the lines between top-level parts, which
   * decide the parts with no line; none for the others, which list without lines.
   */
  hangs: readonly Edge[];
}

export interface PathInput {
  m: Model;
  s: Settings;
  p: Purposes;
  trail: Trail;
  /** A canvas group, for a group's selection as the root. */
  group: (id: string) => Group | undefined;
  /** The "N more parts serve it" rows opened, by key. */
  opened: ReadonlySet<string>;
  /** Whether the canvas's parts with no lines are shown. */
  showLonely: boolean;
  /** Layout A's order of a top-level part, if it draws it: asked only for the columns that list them. */
  order?: (id: string) => number | undefined;
  /** How many of a partly drawn part's folders are drawn. */
  folders: (n: Node) => number;
}

export interface PathOut {
  columns: Column[];
  /** The trail as shown: the URL's, forwarded, cut at the first pick its column doesn't hold. */
  trail: Trail;
  /** A part's responsibility's users as its column would list them (`listed`), and its lines the Lines menu hides. */
  users: (node: string, resp: string) => { listed: number; hidden: number };
}

const byName = (m: Model) => (a: string, b: string) => {
  const x = m.name(a).toLowerCase(), y = m.name(b).toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

export function pathOf(x: PathInput): PathOut {
  const { m, s, p } = x;
  const sys = m.system?.id;
  const edges = shownEdges(m, s);
  const hiddenEdges = m.a.edges.filter((e) => lensHas(e, s.lens, m) && !menuHas(e, s));
  const tops = topParts(m, s, edges);
  const topSet = new Set(tops.map((n) => n.id));
  const topOf = (id: string) => [id, ...m.ancestors(id)].filter((a) => a !== sys).at(-1) ?? id;
  /** Whether the lens and Show draw the part: its top-level part's drawn. */
  const shown = (id: string) => topSet.has(topOf(id));
  const name = byName(m);
  const unconfirmed = (e: Edge) => e.claims.length > 0 && e.claims.every((c) => m.stubs.get(c)?.status === "undetermined");

  // What serves a purpose: its tree's members, the parts they sit in, and the parts inside them.
  const serving = new Map<string, { holders: Set<string>; members: string[] }>();
  const servesOf = (purpose: string) => {
    let v = serving.get(purpose);
    if (!v) {
      const members = [...p.members({ kind: "purpose", id: purpose })];
      const holders = new Set<string>();
      for (const n of members) for (const a of [n, ...m.ancestors(n)]) holders.add(a);
      serving.set(purpose, (v = { holders, members }));
    }
    return v;
  };
  const serves = (purpose: string | undefined, node: string) => {
    if (purpose === undefined) return true;
    const v = servesOf(purpose);
    return v.holders.has(node) || v.members.some((mm) => m.within(node, mm));
  };
  /** Serving parts first (under a purpose), then changed ones, then by name. */
  const sortParts = (purpose: string | undefined, ids: string[]) =>
    [...ids].sort((a, b) => Number(serves(purpose, b)) - Number(serves(purpose, a)) || Number(touched(m, b)) - Number(touched(m, a)) || name(a, b));
  const partRow = (key: string, node: string, purpose: string | undefined, extra: Partial<Extract<Row, { kind: "part" }>> = {}): Row => ({
    kind: "part",
    key: `${key}|${node}`,
    node,
    faded: !serves(purpose, node),
    ...extra,
  });

  /** The way a line runs, from the picked part's side: toward the far end, back, or both (Data flow: the data's way). */
  const way = (e: Edge, outward: boolean): "to" | "from" | "both" => {
    const d = s.lens === "data" ? (e.data?.direction ?? "forward") : "forward";
    if (d === "both") return "both";
    return (d === "forward") === outward ? "to" : "from";
  };
  const lineOf = (es: { e: Edge; outward: boolean }[]): PLine => {
    const heads = { to: false, from: false };
    for (const { e, outward } of es) {
      const w = way(e, outward);
      if (w !== "from") heads.to = true;
      if (w !== "to") heads.from = true;
    }
    return {
      members: es.map((x) => x.e.id),
      changed: es.some((x) => x.e.change !== "unchanged"),
      dashed: es.some((x) => x.e.boundaries.length > 0),
      dotted: es.length > 0 && es.every((x) => unconfirmed(x.e)),
      heads,
    };
  };
  /** The far end of a line from `x`, as the canvas draws it with `x`'s frames open: the part just inside the frame they share. */
  const rollUp = (other: string, x: string): string | undefined => {
    const mine = new Set([x, ...m.ancestors(x)]);
    const chain = [other, ...m.ancestors(other)];
    const at = chain.findIndex((a) => mine.has(a));
    return at <= 0 ? undefined : chain[at - 1];
  };

  // ---- Each kind of column ---------------------------------------------------------------------

  type Built = { rows: Row[]; hangs: readonly Edge[] };
  const none: readonly Edge[] = [];
  const lensEdges = m.a.edges.filter((e) => lensHas(e, s.lens, m));
  /** The lens's lines between two top-level parts Show draws: rule 6's. */
  const topLines = () => lensEdges.filter((e) => topSet.has(topOf(e.from)) && topSet.has(topOf(e.to)) && topOf(e.from) !== topOf(e.to));

  // Rule 6: a top-level part with no line shown is left out, unless the canvas shows them (or one's picked).
  let lonelySet: Set<string> | undefined;
  const lonelyOf = () => {
    if (!lonelySet) {
      const linked = new Set<string>();
      for (const e of edges) {
        const a = topOf(e.from), b = topOf(e.to);
        if (a !== b && topSet.has(a) && topSet.has(b)) (linked.add(a), linked.add(b));
      }
      lonelySet = new Set(tops.filter((n) => !linked.has(n.id)).map((n) => n.id));
    }
    return lonelySet;
  };
  /** The top-level parts the whole system's column lists. */
  const listedTops = (picked: string | undefined) => tops.filter((n) => x.showLonely || !lonelyOf().has(n.id) || n.id === picked);

  const prColumn = (key: string, want: Pick | undefined): Built => {
    if (p.tops.length) {
      const rows: Row[] = [{ kind: "head", key: `${key}|head`, text: `Purposes (${p.tops.length})` }];
      for (const t of p.tops) rows.push({ kind: "purpose", key: `${key}|${t.id}`, id: t.id });
      if (m.a.unclaimed.length) rows.push({ kind: "unclaimed", key: `${key}|unclaimed`, n: m.a.unclaimed.length });
      // Its count is what its column lists: those with no line shown wait behind their row there.
      rows.push({ kind: "system", key: `${key}|system`, n: listedTops(undefined).length });
      return { rows, hangs: none };
    }
    return partsColumn(key, want);
  };

  /** Every top-level part the lens and Show draw, in layout A's order, under its column's heading. */
  const partsColumn = (key: string, want: Pick | undefined): Built => {
    const picked = want?.kind === "part" || want?.kind === "uses" ? (want.kind === "part" ? want.id : want.node) : undefined;
    const lonely = tops.filter((n) => lonelyOf().has(n.id));
    const list = listedTops(picked);
    const index = new Map(m.a.nodes.map((n, i) => [n.id, i]));
    const ord = (id: string) => x.order?.(id) ?? Number.MAX_SAFE_INTEGER;
    const rows: Row[] = [];
    for (const c of COLUMNS) {
      const ids = list
        .filter((n) => columnOfNode(n, (id) => touched(m, id)) === c)
        .map((n) => n.id)
        .sort((a, b) => ord(a) - ord(b) || index.get(a)! - index.get(b)!);
      if (!ids.length) continue;
      rows.push({ kind: "head", key: `${key}|head:${c}`, text: `${COLUMN_NAME[c]} (${ids.length})` });
      for (const id of ids) rows.push(partRow(key, id, undefined));
    }
    if (lonely.length) rows.push({ kind: "lonely", key: `${key}|lonely`, n: lonely.length, shown: x.showLonely });
    return { rows, hangs: topLines() };
  };

  const purposeColumn = (key: string, id: string, want: Pick | undefined): Built => {
    const q = p.byId.get(id)!;
    const rows: Row[] = [{ kind: "head", key: `${key}|head`, text: q.stops.length ? `${q.name}: its stops, in walk order` : `${q.name}: what serves it` }];
    const listed: string[] = [];
    const seen = new Set<string>();
    const addPart = (n: string) => {
      const node = m.nodes.get(n);
      if (!node || node.kind === "system" || seen.has(n) || !lensDraws(node, s.lens)) return;
      seen.add(n);
      listed.push(n);
      rows.push(partRow(key, n, id));
    };
    const addPurpose = (sp: string) => {
      if (seen.has(sp)) return;
      seen.add(sp);
      rows.push({ kind: "purpose", key: `${key}|${sp}`, id: sp });
    };
    // Its stops in walk order: a sub-purpose, a part, or a line's two ends.
    for (const st of q.stops) {
      if (p.byId.has(st.ref)) addPurpose(st.ref);
      else if (m.nodes.has(st.ref)) addPart(st.ref);
      else {
        const e = m.edges.get(st.ref);
        if (e) (addPart(e.from), addPart(e.to));
      }
    }
    // No journey written: its sub-purposes, then the parts that serve it (as the walkthrough lists them).
    if (!q.stops.length) {
      for (const sp of p.subs(id)) addPurpose(sp.id);
      for (const sv of q.serves) addPart(sv.node);
    }
    // The rest of its parts, folded: those no stop names, nor sits inside one that does.
    const more = [...p.members({ kind: "purpose", id })].filter((n) => {
      const node = m.nodes.get(n);
      return node && lensDraws(node, s.lens) && !listed.some((l) => m.within(n, l));
    });
    if (more.length) {
      const moreKey = `${key}|more`;
      const wanted = want?.kind === "part" ? want.id : want?.kind === "uses" ? want.node : undefined;
      const open = x.opened.has(moreKey) || (wanted !== undefined && more.includes(wanted));
      rows.push({ kind: "more", key: moreKey, n: more.length, open });
      if (open) for (const n of sortParts(undefined, more)) rows.push(partRow(key, n, id));
    }
    return { rows, hangs: none };
  };

  const unclaimedColumn = (key: string): Built => {
    const us = m.a.unclaimed.filter((u) => m.nodes.has(u.node));
    return {
      rows: [{ kind: "head", key: `${key}|head`, text: `Changed parts that serve no purpose (${us.length})` }, ...us.map((u) => partRow(key, u.node, undefined, { reason: u.reason }))],
      hangs: none,
    };
  };

  /** The parts a selection names, for Path's first column at it. */
  const selParts = (sel: Sel): { text: string; ids: string[] } => {
    const known = (ids: string[]) => [...new Set(ids)].filter((id) => m.nodes.has(id) && id !== sys);
    switch (sel.kind) {
      case "part":
        return { text: sel.ids.length === 1 ? "Selected" : `Selected (${sel.ids.length})`, ids: known(sel.ids) };
      case "line":
        return { text: "The line's two ends", ids: known(sel.ids.flatMap((id) => (m.edges.has(id) ? [m.edges.get(id)!.from, m.edges.get(id)!.to] : []))) };
      case "purpose":
        return { text: "The purposes' parts", ids: known(sel.ids.flatMap((id) => (p.byId.has(id) ? [...p.members({ kind: "purpose", id })] : []))) };
      case "group": {
        const g = x.group(sel.id);
        return { text: g ? `${g.title}: its parts` : "The group's parts", ids: known(g?.members ?? []) };
      }
      case "conflict": {
        const c = m.conflicts.get(sel.id);
        return { text: "What the conflict touches", ids: known(c?.touches.nodes ?? []) };
      }
      case "step": {
        const st = m.scenarios.get(sel.scenario)?.steps[sel.n - 1];
        return { text: "The step's two ends", ids: known(st ? [st.from, st.to] : []) };
      }
      case "boundary":
        return { text: "Parts on lines that cross it", ids: known(m.a.edges.filter((e) => e.boundaries.includes(sel.id)).flatMap((e) => [e.from, e.to])) };
      case "unclaimed":
        return { text: "", ids: [] };
    }
  };

  const firstColumn = (root: Root, key: string, want: Pick | undefined): Built => {
    switch (root.kind) {
      case "pr":
        return prColumn(key, want);
      case "purpose":
        return purposeColumn(key, root.id, want);
      case "unclaimed":
        return unclaimedColumn(key);
      case "sel": {
        const { text, ids } = selParts(root.sel);
        return { rows: [{ kind: "head", key: `${key}|head`, text }, ...ids.map((id) => partRow(key, id, undefined))], hangs: none };
      }
    }
  };

  const partColumn = (key: string, id: string, purpose: string | undefined): Built => {
    const n = m.nodes.get(id)!;
    const rows: Row[] = [];
    // What's inside it, as its frame on the canvas holds it.
    const kids = (m.children.get(id) ?? []).filter((c) => lensDraws(c, s.lens)).map((c) => c.id);
    if (kids.length || n.drawn) {
      rows.push({ kind: "head", key: `${key}|head:inside`, text: `Inside ${n.name} (${kids.length})` });
      for (const k of sortParts(purpose, kids)) rows.push(partRow(key, k, purpose));
      if (n.drawn) {
        const rest = Math.max(0, n.drawn.folders - x.folders(n));
        if (rest > 0) rows.push({ kind: "rest", key: `${key}|rest`, of: id, folders: rest });
      }
    }
    // Its lines, by the part at their far end.
    const w = m.subtree(id);
    const far = new Map<string, { e: Edge; outward: boolean }[]>();
    const farOf = (e: Edge): { o: string; outward: boolean } | undefined => {
      const a = w.has(e.from), b = w.has(e.to);
      if (a === b) return undefined;
      const o = rollUp(a ? e.to : e.from, id);
      return o === undefined || o === sys || !shown(o) ? undefined : { o, outward: a };
    };
    for (const e of edges) {
      const f = farOf(e);
      if (!f) continue;
      const list = far.get(f.o);
      if (list) list.push({ e, outward: f.outward });
      else far.set(f.o, [{ e, outward: f.outward }]);
    }
    const out: string[] = [], into: string[] = [];
    const lines = new Map<string, PLine>();
    for (const [o, es] of far) {
      const l = lineOf(es);
      lines.set(o, l);
      (l.heads.to ? out : into).push(o);
    }
    if (out.length) {
      rows.push({ kind: "head", key: `${key}|head:out`, text: `Lines from ${n.name} (${out.length})` });
      for (const o of sortParts(purpose, out)) rows.push(partRow(key, o, purpose, { line: lines.get(o) }));
    }
    if (into.length) {
      rows.push({ kind: "head", key: `${key}|head:in`, text: `Lines into ${n.name} (${into.length})` });
      for (const o of sortParts(purpose, into)) rows.push(partRow(key, o, purpose, { line: lines.get(o) }));
    }
    const hidden = hiddenEdges.filter((e) => farOf(e) !== undefined).length;
    if (hidden) rows.push({ kind: "hidden", key: `${key}|hidden`, n: hidden });
    return { rows, hangs: lensEdges.filter((e) => farOf(e) !== undefined) };
  };

  /** A responsibility's users' lines (its owner's, model.ts `ownerOf`) whose users Show draws, grouped by user; and those the Lines menu hides. */
  const usersOf = (node: string, resp: string) => {
    const uses = (e: Edge) => e.uses === resp && m.ownerOf(e) === node && e.from !== node && shown(e.from);
    const by = new Map<string, { e: Edge; outward: boolean }[]>();
    for (const e of edges) {
      if (!uses(e)) continue;
      const list = by.get(e.from);
      if (list) list.push({ e, outward: false });
      else by.set(e.from, [{ e, outward: false }]);
    }
    return { by, hidden: hiddenEdges.filter(uses).length, hangs: lensEdges.filter(uses) };
  };

  const usersColumn = (key: string, node: string, resp: string, purpose: string | undefined): Built => {
    const { by, hidden, hangs } = usersOf(node, resp);
    const rows: Row[] = [{ kind: "head", key: `${key}|head`, text: `Parts that use it (${by.size})` }];
    for (const u of sortParts(purpose, [...by.keys()])) rows.push(partRow(key, u, purpose, { line: lineOf(by.get(u)!) }));
    if (hidden) rows.push({ kind: "hidden", key: `${key}|hidden`, n: hidden });
    return { rows, hangs };
  };

  // ---- The trail, column by column -------------------------------------------------------------

  // The root, forwarded one step; a purpose the analysis lost, the PR.
  let root = x.trail.root;
  if (root.kind === "purpose") {
    const id = forwardId(root.id, "purpose", m);
    root = id !== undefined && p.byId.has(id) ? { kind: "purpose", id } : { kind: "pr" };
  } else if (root.kind === "sel") {
    const sel = forward(root.sel, m).sel;
    root = sel ? { kind: "sel", sel } : { kind: "pr" };
  }
  /** The purpose standing as root after `root` and `picks`: the last purpose on the trail, until an unclaimed pick. */
  const placeAfter = (picks: readonly Pick[]): string | undefined => {
    let at = root.kind === "purpose" ? root.id : undefined;
    for (const pk of picks) if (pk.kind === "purpose") at = pk.id;
    else if (pk.kind === "unclaimed" || pk.kind === "system") at = undefined;
    return at;
  };
  /** A pick, forwarded one step; undefined when its ID went nowhere one ID names. */
  const forwardPick = (pk: Pick | undefined): Pick | undefined => {
    if (pk?.kind === "part") {
      const id = forwardId(pk.id, "part", m);
      return id === undefined ? undefined : { kind: "part", id };
    }
    if (pk?.kind === "uses") {
      const node = forwardId(pk.node, "part", m);
      return node === undefined ? undefined : { ...pk, node };
    }
    if (pk?.kind === "purpose") {
      const id = forwardId(pk.id, "purpose", m);
      return id === undefined ? undefined : { kind: "purpose", id };
    }
    return pk;
  };
  const picks: Pick[] = [];
  for (const pk of x.trail.picks) {
    const f = forwardPick(pk);
    if (!f) break;
    picks.push(f);
  }
  const rootKey = `0|${rootString(root)}`;
  const columns: Column[] = [{ key: rootKey, ...firstColumn(root, rootKey, picks[0]), purpose: placeAfter([]) }];
  const kept: Pick[] = [];
  for (let k = 0; k < picks.length; k++) {
    const pk = picks[k]!;
    const col = columns[k]!;
    const has = (r: Row) =>
      pk.kind === "part" || pk.kind === "uses"
        ? r.kind === "part" && r.node === (pk.kind === "part" ? pk.id : pk.node)
        : pk.kind === "purpose"
          ? r.kind === "purpose" && r.id === pk.id
          : pk.kind === "system"
            ? r.kind === "system"
            : r.kind === "unclaimed";
    if (!col.rows.some(has)) break;
    if (pk.kind === "uses" && !m.nodes.get(pk.node)?.responsibilities.some((r) => r.id === pk.resp)) break;
    kept.push(pk);
    const purpose = placeAfter(kept);
    const key = `${k + 1}|${pickString(pk)}`;
    const next = picks[k + 1];
    const built =
      pk.kind === "part"
        ? partColumn(key, pk.id, purpose)
        : pk.kind === "uses"
          ? usersColumn(key, pk.node, pk.resp, purpose)
          : pk.kind === "purpose"
            ? purposeColumn(key, pk.id, next)
            : pk.kind === "system"
              ? partsColumn(key, next)
              : unclaimedColumn(key);
    columns.push({ key, ...built, purpose });
  }
  const users = (node: string, resp: string) => {
    const u = usersOf(node, resp);
    return { listed: u.by.size, hidden: u.hidden };
  };
  return { columns, trail: { root, picks: kept }, users };
}

/** Whether Path shows the selection: its root, or a card (or a line) in one of its columns. */
export function shows(out: PathOut, sel: Sel | undefined): boolean {
  const root = out.trail.root;
  if (!sel) return root.kind === "pr";
  if (root.kind !== "pr" && sameSel(selOfRoot(root), sel)) return true;
  const rows = out.columns.flatMap((c) => c.rows);
  switch (sel.kind) {
    case "part":
      return sel.ids.every((id) => rows.some((r) => r.kind === "part" && r.node === id));
    case "purpose":
      return sel.ids.length === 1 && rows.some((r) => r.kind === "purpose" && r.id === sel.ids[0]);
    case "unclaimed":
      return rows.some((r) => r.kind === "unclaimed");
    case "line":
      return rows.some((r) => r.kind === "part" && !!r.line && sel.ids.every((id) => r.line!.members.includes(id)));
    default:
      return false;
  }
}
