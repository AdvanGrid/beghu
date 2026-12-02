// Path's key (#184): the canvas's legend (canvas/key.ts), listing only the styles Path's columns
// draw, each row naming the cards and lines drawn in it so hovering it fades the rest. Colour (by
// the change, or the facet's values, stripes and grey), Parts (partly drawn, rest rows, purpose
// dots, faded, ✓ explored), Lines (strong and quiet, or under a purpose its colour and faint;
// dashed, dotted, thicker with a number, both ways, no labels) and Outlines. Path draws no
// areas, trunks or groups.
import type { Node } from "../../bindings/analysis";
import { CHANGE_ROW, type KeyRow } from "../canvas/key";
import { CHANGE_KEYS, changeKey, colourOf, ringsOf, valueLabel, valuesOf } from "../canvas/look";
import type { Settings } from "../canvas/settings";
import { standing, UNASSIGNED, UNKNOWN, UNSETTLED } from "../facets";
import type { Model } from "../model";
import type { PLine } from "./columns";

/** A drawn card, as the key reads it. */
export interface PathCard {
  key: string;
  kind: string;
  node?: Node;
  faded: boolean;
  dots?: readonly string[];
  seen: boolean;
}

/** A drawn line, as the key reads it: its tone under a purpose (0 faint, 2–9 its colour). */
export interface PathLineKey {
  key: string;
  line: PLine;
  tone?: number;
}

/** The key's rows for Path's cards and lines; `tone`, the trail's purpose's line tone, if it stands on one. */
export function pathKeyRows(m: Model, s: Settings, cards: readonly PathCard[], lines: readonly PathLineKey[], tone?: number): KeyRow[] {
  const rows: KeyRow[] = [];
  const add = (r: Omit<KeyRow, "count" | "trunks" | "items" | "lines"> & { items?: Set<string>; lines?: Set<string> }) => {
    const items = r.items ?? new Set<string>(), ls = r.lines ?? new Set<string>();
    const count = items.size + ls.size;
    if (count) rows.push({ ...r, items, lines: ls, trunks: new Set(), count });
  };
  const parts = cards.filter((c) => c.node);
  const where = (pred: (c: PathCard) => boolean, from: readonly PathCard[] = parts) => new Set(from.filter(pred).map((c) => c.key));

  if (s.colour === undefined) {
    const section = "Colour: how the PR changed it";
    for (const k of CHANGE_KEYS) add({ id: `change:${k}`, section, words: CHANGE_ROW[k], sample: { kind: "part", change: k }, items: where((c) => changeKey(m, c.node!) === k) });
  } else {
    const def = m.facets.get(s.colour)!;
    const section = def.name;
    for (const v of def.values) {
      if (v.id === UNKNOWN) continue;
      add({ id: `value:${v.id}`, section, words: v.label, sample: { kind: "part", colour: colourOf(m, def.id, v.id) }, items: where((c) => valuesOf(c.node!, def.id).includes(v.id)) });
    }
    add({ id: "value:*stripes", section, words: "Stripes: several values", sample: { kind: "part", stripes: true }, items: where((c) => valuesOf(c.node!, def.id).length > 1) });
    add({ id: "value:*unsettled", section, words: `Grey: ${UNSETTLED.toLowerCase()}`, sample: { kind: "part", none: true }, items: where((c) => standing(c.node!.facets, def.id).none === "unsettled") });
    add({ id: "value:*unassigned", section, words: `Grey: ${UNASSIGNED.toLowerCase()}`, sample: { kind: "part", none: true }, items: where((c) => standing(c.node!.facets, def.id).none === "unassigned") });
  }

  {
    const section = "Parts";
    add({ id: "purpose", section, words: "Purpose: something the PR sets out to do", sample: { kind: "text", text: "purpose" }, items: where((c) => c.kind === "purpose", cards) });
    add({ id: "partial", section, words: "Partly drawn: some folders not drawn", sample: { kind: "text", text: "partly drawn" }, items: where((c) => !!c.node?.drawn) });
    add({ id: "rest", section, words: "Dashed, muted: stands for parts not listed", sample: { kind: "part", dashed: true }, items: where((c) => c.kind === "rest" || c.kind === "more", cards) });
    add({ id: "dots", section, words: "● Dots: the purposes it serves (the panel names them)", sample: { kind: "dots" }, items: where((c) => (c.dots?.length ?? 0) > 0, cards) });
    add({ id: "faded", section, words: "Faded: doesn't serve the purpose", sample: { kind: "part", faded: true }, items: where((c) => c.faded, cards) });
    add({ id: "seen", section, words: "Explored: picked before", sample: { kind: "text", text: "✓" }, items: where((c) => c.seen, cards) });
  }

  {
    const section = "Lines";
    const lw = (pred: (l: PathLineKey) => boolean) => new Set(lines.filter(pred).map((l) => l.key));
    add({ id: "line:serves", section, words: "In the purpose's colour: to a part that serves it", sample: { kind: "line", tone }, lines: lw((l) => l.tone !== undefined && l.tone > 0) });
    add({ id: "line:faint", section, words: "Faint: to a part that doesn't serve it", sample: { kind: "line", tone: 0 }, lines: lw((l) => l.tone === 0) });
    add({ id: "line:quiet", section, words: "Quiet purple: unchanged", sample: { kind: "line" }, lines: lw((l) => l.tone === undefined && !l.line.changed) });
    add({ id: "line:strong", section, words: "Strong purple: added, changed or removed", sample: { kind: "line", changed: true }, lines: lw((l) => l.tone === undefined && l.line.changed) });
    add({ id: "line:dashed", section, words: "Dashed: crosses a boundary", sample: { kind: "line", dashed: true }, lines: lw((l) => l.line.dashed && !l.line.dotted) });
    add({ id: "line:dotted", section, words: "Dotted: not confirmed", sample: { kind: "line", dotted: true }, lines: lw((l) => l.line.dotted) });
    add({ id: "line:thick", section, words: "Thicker, with a number: several connections", sample: { kind: "line", thick: true }, lines: lw((l) => l.line.members.length > 1) });
    add({ id: "line:both", section, words: "Arrowheads at both ends: both ways", sample: { kind: "line", both: true }, lines: lw((l) => l.line.heads.to && l.line.heads.from) });
    add({ id: "line:labels", section, words: "No labels: select a line", sample: { kind: "line" }, lines: lw(() => true) });
  }

  if (s.outlines !== undefined) {
    const def = m.facets.get(s.outlines)!;
    const section = `Outlines: ${def.name}`;
    for (const v of def.values) {
      if (v.id === UNKNOWN) continue;
      add({ id: `ring:${v.id}`, section, words: valueLabel(m, def.id, v.id), sample: { kind: "ring", colour: colourOf(m, def.id, v.id) }, items: where((c) => valuesOf(c.node!, def.id).includes(v.id)) });
    }
    add({ id: "ring:*more", section, words: "+N: more values", sample: { kind: "ring", more: true }, items: where((c) => (ringsOf(m, c.node!, s)?.more ?? 0) > 0) });
  }
  return rows;
}
