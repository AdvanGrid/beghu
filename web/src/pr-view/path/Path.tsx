// Path (#184): the PR view's second explorer, its own chunk. Columns of cards, one per pick, with
// lines between them; no layout engine (columns.ts lists each column's rows, this places them).
//
// - The first column is the trail's root (columns.ts); a pick adds the next column beside it,
//   holding what the picked card connects to, and selects what it names (the panel follows). A
//   pick in an earlier column, or a crumb of the trail above the columns, cuts back to there.
//   Those crumbs are Path's trail (traversal), not the way up: the view's crumb (#219 §3,
//   Crumb.tsx, Scope › Focus) is its own row above Path, as above every tab.
//   Columns stay where they are; each new one starts level with the card it came from, so the
//   path reads as a staircase of short lines. Cards picked before keep a ✓ (while Path is
//   mounted; the trail's own picks always do).
// - A card is the canvas's part face (canvas/Canvas.tsx `Block`: kind, change, name, bottom line,
//   purpose dots), in the canvas's block classes; a picked part's card lists its
//   responsibilities, and picking one gives a column of the parts that use it. A line between
//   columns has the canvas's line style and count: strong when changed, dashed across a boundary,
//   dotted when not confirmed, thicker with a number for several, arrowheads the way it runs.
//   Under a purpose, its lines to parts that serve it take its colour and the rest are faint.
// - The view-wide state is the canvas's (the selection, lens, Show, Colour by, Outlines, Lines):
//   the same toolbar sits above Path (Boxes greyed), and "N lines hidden by Lines ›" opens its
//   Lines menu. Hovering a responsibility in the panel (or anything the panel lights) lights its
//   parts in the current column, fading the rest.
// - Path keeps its trail unless asked (#219): a focus set elsewhere (the panel, the canvas, Back)
//   that the trail doesn't show leaves it as it is, and a bar over the columns says "‹focus›
//   isn't on this path · Start Path here", which starts the trail at the focus as one entry, the
//   scope kept (with no focus, at the PR's fold or in the code view, its whole system). Once
//   Path has been shown, a pick outside it writes the trail's root as `path=` (View.tsx), so a
//   trail with no picks doesn't re-root at the new focus. Switching to Path with no trail starts
//   it at the focus. A pick inside Path sets the focus, and a purpose's the scope too (nav.ts).
//   A setting's change (the lens, Show, Lines) never touches the trail: the columns show it as
//   far as the setting lets them, so changing it back brings it back. Back and Forward restore
//   the trail with the focus, both in the URL.
// - Each column is a group named by its headings and what it hangs off; after a pick, focus
//   moves to the new column's first card.
// - The legend is the canvas's key, listing only the styles Path draws (key.ts).
//
// The DOM: an HTML layer of cards and headings, absolutely placed by their custom properties,
// under one SVG layer of lines, in a scrolled stage. Cards a pick adds slide in (not under
// `prefers-reduced-motion`); a pick brings its new column into view.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import { cx, cxTable } from "../../cx";
import { colors, fonts, graph } from "../../tokens.stylex";
import { Block, countStyles, foldHeadStyles, foldLineStyles, headStyles, itemBits, itemStyles, ITEMS, lineStyles, lineWidth, TONE_COUNT } from "../canvas/Canvas";
import { Toolbar } from "../canvas/Bars";
import { Legend } from "../canvas/Legend";
import { changeKey, faceOf, CHANGE_WORD, type Face } from "../canvas/look";
import { arrow, rounded, tipOf } from "../canvas/paths";
import { sceneOf, type Item } from "../canvas/scene";
import { START, useCanvas } from "../canvas/store";
import { PART_H, PART_W } from "../layout/graph";
import type { P } from "../layout/types";
import type { Model } from "../model";
import { useNav } from "../nav";
import { drawnFolders } from "../Panel";
import { Ticks, unticked } from "../ui";
import { purposesOf } from "../purposes";
import { PurposeDot } from "../PurposeDot";
import type { Sel } from "../state";
import { pathOf, shows, type Column, type PLine, type Row } from "./columns";
import { pathKeyRows, type PathCard, type PathLineKey } from "./key";
import { selOfPick, selOfRoot, trailOf, trailParam, type Pick, type Root } from "./trail";

/** A card's width and height: the canvas's part's. */
const CW = PART_W;
const CH = PART_H;
/** Between cards in a column, and between columns (the lines' room). */
const GAP = 8;
const COLGAP = 104;
/** A heading's room; a rest or "more" row's; a note's; a responsibility's row on a picked card. */
const HEAD_H = 26;
const NOTE_H = 26;
const RESP_H = 24;
/** The stage's margin. */
const PAD = 16;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A row where Path draws it. */
interface Placed {
  row: Row;
  col: number;
  x: number;
  y: number;
  h: number;
}

/** A column's rows where Path draws them, and its name for a screen reader. */
interface PlacedColumn {
  key: string;
  k: number;
  label: string;
  placed: Placed[];
}

/** A line from a picked card (or its responsibility's row) to a card of the next column. */
interface PlacedLine {
  key: string;
  /** The card it ends at. */
  to: string;
  node: string;
  col: number;
  line: PLine;
  route: P[];
  /** Under a purpose: its colour (2–9), or faint (0); undefined outside one. */
  tone?: number;
}

/** The node a pick is about, if any. */
const pickNode = (pk: Pick | undefined) => (pk?.kind === "part" ? pk.id : pk?.kind === "uses" ? pk.node : undefined);
/** What a pick's ✓ is kept by: its part, purpose or the unclaimed row. */
const seenId = (pk: Pick) => (pk.kind === "part" ? pk.id : pk.kind === "uses" ? pk.node : pk.kind === "purpose" ? pk.id : pk.kind);

export function Path(props: { shown: () => boolean }) {
  const nav = useNav();
  const c = useCanvas();
  /** Whether its tab is on: a change of it, not of the URL it's read from. */
  const shown = createMemo(() => props.shown());
  const m = () => nav.model();
  const p = createMemo(() => purposesOf(m()));
  const trail = createMemo(() => trailOf(nav.state().path, nav.sel()));
  /** The "N more parts serve it" rows opened. */
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  /**
   * Layout A's order of the top-level parts: its own drawing of them at its start (everything
   * closed, the no-lines grid after), top to bottom then left to right, whatever the canvas draws
   * now (the fold, or layout A opened down). Laid out only when a column lists them, once per
   * analysis and settings.
   */
  let ranked: { m: unknown; s: unknown; at: Map<string, number> } | undefined;
  const order = (id: string) => {
    const mm = m(), st = c.settings();
    if (ranked?.m !== mm || ranked.s !== st) {
      const sc = sceneOf(mm, st, START, true, undefined, (n) => drawnFolders(mm, n).length);
      const sys = mm.system?.id;
      const tops = [...sc.items.values()].filter((it) => it.node && (it.node.parent === sys || it.node.parent === undefined));
      tops.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
      ranked = { m: mm, s: st, at: new Map(tops.map((it, i) => [it.id, i])) };
    }
    return ranked.at.get(id);
  };
  const out = createMemo(() =>
    pathOf({
      m: m(),
      s: c.settings(),
      p: p(),
      trail: trail(),
      group: (id) => c.scene().groups.get(id),
      opened: opened(),
      showLonely: c.showLonely(),
      order,
      folders: (n) => drawnFolders(m(), n).length,
    }),
  );
  const picks = () => out().trail.picks;

  // A focus set elsewhere (the panel, the canvas, Back) that the trail doesn't show leaves the
  // trail as it is (#219): the bar over the columns offers to start Path there, as one entry.
  const off = createMemo(() => shown() && !shows(out(), nav.sel()));
  const startHere = () => nav.startPath();

  // ✓: every card picked while Path is mounted, and the trail's own picks.
  const [seen, setSeen] = createSignal<ReadonlySet<string>>(new Set());
  createEffect(picks, (ps) => {
    const now = untrack(seen);
    if (ps.every((pk) => now.has(seenId(pk)))) return;
    setSeen(new Set([...now, ...ps.map(seenId)]));
  });

  // ---- Where everything goes --------------------------------------------------------------------

  /** A picked part's responsibilities, listed on its card. */
  const respsOf = (node: string) => m().nodes.get(node)?.responsibilities ?? [];
  /** Whether column `col`'s pick is row `r`'s card (its card is the one the next column hangs off). */
  const isPicked = (r: Row, col: number) => {
    const pk = picks()[col];
    if (!pk) return false;
    if (r.kind === "part") return pickNode(pk) === r.node;
    if (r.kind === "purpose") return pk.kind === "purpose" && pk.id === r.id;
    return (r.kind === "unclaimed" || r.kind === "system") && pk.kind === r.kind;
  };
  const heightOf = (r: Row, col: number) => {
    switch (r.kind) {
      case "head":
        return HEAD_H;
      case "hidden":
      case "lonely":
        return NOTE_H;
      case "part":
        return isPicked(r, col) ? CH + 4 + respsOf(r.node).length * RESP_H : CH;
      default:
        return CH;
    }
  };
  const label = useLabel();
  const geo = createMemo(() => {
    const o = out();
    const placed: Placed[] = [];
    const cols: PlacedColumn[] = [];
    const lines: PlacedLine[] = [];
    let anchor: P | undefined;
    let width = 0, height = 0;
    o.columns.forEach((col: Column, k) => {
      const x = PAD + k * (CW + COLGAP);
      const hs = col.rows.map((r) => heightOf(r, k));
      const gapAfter = (r: Row) => (r.kind === "head" ? 0 : GAP);
      let top = PAD;
      if (k > 0 && anchor) {
        // The first card level with the card (or row) it came from: the staircase.
        const first = col.rows.findIndex((r) => r.kind !== "head" && r.kind !== "hidden");
        let before = 0;
        for (let i = 0; i < Math.max(0, first); i++) before += hs[i]! + gapAfter(col.rows[i]!);
        top = Math.max(PAD, anchor.y - CH / 2 - before);
      }
      let y = top;
      const mine: Placed[] = [];
      col.rows.forEach((r, i) => {
        const at = { row: r, col: k, x, y, h: hs[i]! };
        placed.push(at);
        mine.push(at);
        y += hs[i]! + gapAfter(r);
      });
      height = Math.max(height, y);
      width = x + CW;
      const heads = col.rows.flatMap((r) => (r.kind === "head" ? [r.text] : []));
      const from = k === 0 ? `at ${label(o.trail.root)}` : `from ${label(o.trail.picks[k - 1]!)}`;
      cols.push({ key: col.key, k, label: `Column ${k + 1}: ${[...heads, from].join(", ")}`, placed: mine });
      // This column's lines, from the anchor the column before set.
      if (k > 0 && anchor) {
        const a = anchor;
        const mid = a.x + COLGAP / 2;
        for (const at of mine) {
          const r = at.row;
          if (r.kind !== "part" || !r.line) continue;
          const y1 = at.y + CH / 2;
          lines.push({
            key: r.key,
            to: r.key,
            node: r.node,
            col: k,
            line: r.line,
            route: [a, { x: mid, y: a.y }, { x: mid, y: y1 }, { x, y: y1 }],
            tone: col.purpose === undefined ? undefined : r.faded ? 0 : 2 + p().colour(col.purpose),
          });
        }
      }
      // The next column's anchor: its pick's card, or its responsibility's row.
      const pk = o.trail.picks[k];
      anchor = undefined;
      if (pk) {
        const at = mine.find((pl) => isPicked(pl.row, k));
        if (at) {
          const node = pickNode(pk);
          const ri = pk.kind === "uses" && node !== undefined ? respsOf(node).findIndex((r) => r.id === pk.resp) : -1;
          // A responsibility's row: under the face, which fills the card's first CH less its borders.
          anchor = { x: x + CW, y: ri >= 0 ? at.y + CH - 1.5 + ri * RESP_H + RESP_H / 2 : at.y + CH / 2 };
        }
      }
    });
    return { placed, cols, lines, width: width + PAD, height: height + PAD };
  });

  // ---- What's lit, selected and faded ------------------------------------------------------------

  /** A card's dots: under a purpose, the top-level purposes its part serves. */
  const dotsOf = (col: number, node: string) => (out().columns[col]?.purpose === undefined ? undefined : p().servedBy(node));
  const seenOf = (r: Row) => (r.kind === "part" ? seen().has(r.node) : r.kind === "purpose" ? seen().has(r.id) : r.kind === "unclaimed" || r.kind === "system" ? seen().has(r.kind) : false);
  /** The tone the trail's purpose draws in, if one stands as root anywhere on it. */
  const purposeTone = () => {
    const at = out().columns.find((col) => col.purpose !== undefined)?.purpose;
    return at === undefined ? undefined : 2 + p().colour(at);
  };
  const [hover, setHover] = createSignal<string>();
  // A hovered card a cut took away never gets its pointerleave: the hover goes with it, so it
  // doesn't light the card again when a pick brings it back under a still pointer.
  createEffect(geo, (g) => {
    const h = untrack(hover);
    if (h !== undefined && !g.placed.some((pl) => pl.row.key === h)) setHover(undefined);
  });
  const [keyHover, setKeyHover] = createSignal<string>();
  const [keyPin, setKeyPin] = createSignal<string>();
  const cards = createMemo((): PathCard[] =>
    geo()
      .placed.filter((pl) => pl.row.kind !== "head" && pl.row.kind !== "hidden" && pl.row.kind !== "lonely")
      .map((pl) => {
        const r = pl.row;
        const node = r.kind === "part" ? m().nodes.get(r.node) : undefined;
        return { key: r.key, kind: r.kind, node, faded: r.kind === "part" && r.faded, dots: node ? dotsOf(pl.col, node.id) : undefined, seen: seenOf(r) };
      }),
  );
  const lineKeys = createMemo((): PathLineKey[] => geo().lines.map((l) => ({ key: l.key, line: l.line, tone: l.tone })));
  const rows = createMemo(() => pathKeyRows(m(), c.settings(), cards(), lineKeys(), purposeTone()));
  /** What everything else fades for: a key row, a hovered card or line, or what the panel lights in the current column. */
  const focus = createMemo((): { items: ReadonlySet<string>; lines: ReadonlySet<string> } | undefined => {
    const row = keyHover() ?? keyPin();
    if (row !== undefined) {
      const r = rows().find((x) => x.id === row);
      if (r) return { items: r.items, lines: r.lines };
    }
    const h = hover();
    if (h !== undefined && geo().placed.some((pl) => pl.row.key === h)) return { items: new Set([h]), lines: new Set(geo().lines.some((l) => l.key === h) ? [h] : []) };
    const lit = c.lit();
    if (lit && lit.nodes.length) {
      const last = geo().placed.filter((pl) => pl.col === out().columns.length - 1);
      const hit = last.filter((pl) => pl.row.kind === "part" && lit.nodes.some((n) => m().within(n, (pl.row as { node: string }).node))).map((pl) => pl.row.key);
      if (hit.length) return { items: new Set(hit), lines: new Set(hit.filter((k) => geo().lines.some((l) => l.key === k))) };
    }
    return undefined;
  });
  const selected = (r: Row): boolean => {
    const s = nav.sel();
    if (!s) return false;
    if (r.kind === "part") return s.kind === "part" && s.ids.includes(r.node);
    if (r.kind === "purpose") return s.kind === "purpose" && s.ids.length === 1 && s.ids[0] === r.id;
    return r.kind === "unclaimed" && s.kind === "unclaimed";
  };
  // The whole system's row stands for the PR: it's never drawn selected.
  const selLines = createMemo((): ReadonlySet<string> => {
    const s = nav.sel();
    if (s?.kind !== "line") return new Set();
    return new Set(geo().lines.filter((l) => s.ids.every((id) => l.line.members.includes(id))).map((l) => l.key));
  });

  // ---- Picks ------------------------------------------------------------------------------------

  /** Each row's focusable element (a card's face, a note), by row key, while it's mounted. */
  const els = new Map<string, HTMLElement>();
  /** Picks `pk` in column `k`: the trail cut there, the pick added, and what it names selected (a purpose's scope too). */
  const pick = (k: number, pk: Pick) => {
    const t = untrack(out).trail;
    const next = { root: t.root, picks: [...t.picks.slice(0, k), pk] };
    const sel = selOfPick(pk);
    setSeen((s) => (s.has(seenId(pk)) ? s : new Set([...s, seenId(pk)])));
    nav.walk(trailParam(next, sel), sel);
    // The new column comes into view, and focus moves to its first card.
    queueMicrotask(() => requestAnimationFrame(() => revealColumn(k + 1, true)));
  };
  /** Back to crumb `i` (0: the root): the trail cut there, and what it names selected. */
  const cut = (i: number) => {
    const t = untrack(out).trail;
    const kept = t.picks.slice(0, i);
    const sel = i === 0 ? selOfRoot(t.root) : selOfPick(kept[i - 1]!);
    nav.walk(trailParam({ root: t.root, picks: kept }, sel), sel);
    queueMicrotask(() => requestAnimationFrame(() => revealColumn(i)));
  };
  /** Column `k`'s first card into view; `focus`, focus on it too. */
  const revealColumn = (k: number, focus = false) => {
    const first = untrack(geo).placed.find((pl) => pl.col === k && pl.row.kind !== "head");
    const el = first && els.get(first.row.key);
    if (focus) el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduced() ? "auto" : "smooth" });
  };
  // Shown again, or first shown with a trail: its last column in view.
  createEffect(shown, (on) => {
    if (on) queueMicrotask(() => requestAnimationFrame(() => revealColumn(untrack(out).columns.length - 1)));
  });

  // ---- The Lines menu, which Path's notes open ---------------------------------------------------

  const [linesOpen, setLinesOpen] = createSignal(false);
  /** The lines the Lines menu counts here: the lens's lines the current column hangs on, whatever the menu hides (columns.ts `hangs`). */
  const counted = () => out().columns.at(-1)?.hangs ?? [];

  onSettled(() => {
    // Shown with a trail from a link: its last column in view.
    requestAnimationFrame(() => revealColumn(untrack(out).columns.length - 1));
  });

  return (
    <div {...stylex.attrs(s.path)} data-perf="path" style={{ "--fade": focus() ? 0.2 : 1 }}>
      <Toolbar path lines={{ open: linesOpen, setOpen: setLinesOpen }} counted={counted} />
      <Trail root={out().trail.root} picks={picks()} cut={cut} label={label} />
      <Show when={off()}>
        <div {...stylex.attrs(s.off)} role="status" data-perf="path-off">
          <span>{focusName(m(), nav.sel(), nav.scope().kind === "code")} isn't on this path</span>{" "}
          <span {...stylex.attrs(s.muted)} aria-hidden="true">
            ·
          </span>{" "}
          <button type="button" {...stylex.attrs(s.crumb)} data-perf="path-start-here" onClick={startHere}>
            Start Path here
          </button>
        </div>
      </Show>
      <div {...stylex.attrs(s.room)}>
        <div {...stylex.attrs(s.scroller)} data-perf="path-scroller">
          <div {...stylex.attrs(s.stage)} style={{ "--w": `${geo().width}px`, "--h": `${geo().height}px` }} data-perf="path-stage" data-columns={out().columns.length}>
            {/* Keyed by column, then by row: a row stays mounted while its column does (a pick's new rows slide in). */}
            <For each={geo().cols} keyed={(col) => col.key}>
              {(col) => (
                <div role="group" aria-label={col().label} class={COLUMN} data-perf="path-column" data-col={col().k}>
                  <For each={col().placed} keyed={(pl) => pl.row.key}>
                    {(pl) => (
                <Placed
                  at={pl()}
                  picked={isPicked(pl().row, pl().col)}
                  pick={picks()[pl().col]}
                  selected={selected(pl().row)}
                  lit={!!focus()?.items.has(pl().row.key)}
                  seen={seenOf(pl().row)}
                  dots={pl().row.kind === "part" ? dotsOf(pl().col, (pl().row as { node: string }).node) : undefined}
                  big={out().columns[pl().col]?.purpose === undefined ? undefined : p().top(out().columns[pl().col]!.purpose!)}
                  hover={setHover}
                  onPick={(pk) => pick(pl().col, pk)}
                  toggleMore={(key) => setOpened((o) => (o.has(key) ? new Set([...o].filter((x) => x !== key)) : new Set([...o, key])))}
                  openLines={() => setLinesOpen(true)}
                  users={(node, resp) => out().users(node, resp)}
                  els={els}
                />
                    )}
                  </For>
                </div>
              )}
            </For>
            <svg {...stylex.attrs(s.lines)} width={geo().width} height={geo().height} data-perf="path-lines">
              <For each={geo().lines} keyed={(l) => l.key}>
                {(l) => (
                  <PathLinePath
                    l={l()}
                    lit={!!focus()?.lines.has(l().key) || selLines().has(l().key)}
                    dim={!!focus() && !focus()!.lines.has(l().key)}
                    hover={setHover}
                    select={() => nav.select({ kind: "line", ids: l().line.members })}
                  />
                )}
              </For>
            </svg>
          </div>
        </div>
        <Legend hover={setKeyHover} pin={keyPin} setPin={setKeyPin} rows={rows} />
      </div>
    </div>
  );
}

/** A crumb's words: a root's or a pick's (a responsibility's, its part's name and its text). */
function useLabel(): (x: Root | Pick) => string {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const label = (x: Root | Pick): string => {
    switch (x.kind) {
      case "pr":
        return p().tops.length ? "All purposes" : "The whole system";
      case "purpose":
        return p().byId.get(x.id)?.name ?? x.id;
      case "unclaimed":
        return `${m().a.unclaimed.length} changed ${m().a.unclaimed.length === 1 ? "part serves" : "parts serve"} no purpose`;
      case "system":
        return "The whole system";
      case "part":
        return m().name(x.id);
      case "uses":
        return `${m().name(x.node)}: ${m().nodes.get(x.node)?.responsibilities.find((r) => r.id === x.resp)?.text ?? x.resp}`;
      case "sel":
        return selLabel(x.sel);
    }
  };
  const selLabel = (sel: Sel): string => {
    const mm = m();
    switch (sel.kind) {
      case "part":
        return sel.ids.map((id) => mm.name(id)).join(", ");
      case "line": {
        const e = mm.edges.get(sel.ids[0] ?? "");
        return e ? `${mm.name(e.from)} → ${mm.name(e.to)}` : "A line";
      }
      case "group":
        return c.scene().groups.get(sel.id)?.title ?? "A group";
      case "conflict":
        return mm.conflicts.get(sel.id)?.question ?? "A conflict";
      case "step":
        return `${mm.scenarios.get(sel.scenario)?.title ?? "A flow"}, step ${sel.n}`;
      case "boundary":
        return mm.boundaries.get(sel.id)?.name ?? "A boundary";
      case "purpose":
        return sel.ids.map((id) => p().byId.get(id)?.name ?? id).join(", ");
      case "unclaimed":
        return "Serve no purpose";
    }
  };
  return label;
}

/** The trail above the columns: its root, then each pick, each cutting back to there. */
function Trail(props: { root: Root; picks: Pick[]; cut: (i: number) => void; label: (x: Root | Pick) => string }) {
  const label = (x: Root | Pick) => props.label(x);
  const crumbs = () => [props.root, ...props.picks] as (Root | Pick)[];
  const purposeOf = (x: Root | Pick) => (x.kind === "purpose" ? x.id : undefined);
  return (
    <nav {...stylex.attrs(s.trail)} aria-label="Your path" data-perf="path-trail">
      <span {...stylex.attrs(s.muted)}>Your path:</span>
      <For each={crumbs()}>
        {(x, i) => (
          <>
            <Show when={i() > 0}>
              <span {...stylex.attrs(s.muted)} aria-hidden="true">
                ›
              </span>
            </Show>
            <button
              type="button"
              {...stylex.attrs(s.crumb, i() === crumbs().length - 1 && s.crumbOn)}
              aria-current={i() === crumbs().length - 1 ? "step" : undefined}
              data-perf="path-crumb"
              data-crumb={i()}
              onClick={() => props.cut(i())}
            >
              <Show when={purposeOf(x)}>{(id) => <PurposeDot id={id()} />}</Show>
              {label(x)}
            </button>
          </>
        )}
      </For>
      <span {...stylex.attrs(s.muted, s.hint)}>· pick a card to follow it · pick an earlier one, or a crumb, to go back · ✓ explored</span>
    </nav>
  );
}

/** One placed row: a heading, a card (a part's, a purpose's, the unclaimed parts'), a rest or "more" row, or a note. */
function Placed(props: {
  at: Placed;
  picked: boolean;
  pick: Pick | undefined;
  selected: boolean;
  lit: boolean;
  seen: boolean;
  dots?: string[];
  big?: string;
  hover: (key: string | undefined) => void;
  onPick: (pk: Pick) => void;
  toggleMore: (key: string) => void;
  openLines: () => void;
  /** A responsibility's users as its column would list them, and its lines Lines hides. */
  users: (node: string, resp: string) => { listed: number; hidden: number };
  els: Map<string, HTMLElement>;
}) {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  // A row's key names its kind: only what it shows changes while it stays mounted.
  const kind = untrack(() => props.at.row.kind);
  const key = untrack(() => props.at.row.key);
  let mine: HTMLElement | undefined;
  const ref = (el: HTMLElement) => {
    mine = el;
    props.els.set(key, el);
  };
  onCleanup(() => {
    if (props.els.get(key) === mine) props.els.delete(key);
  });
  if (kind === "head") {
    const r = () => props.at.row as Extract<Row, { kind: "head" }>;
    return (
      <div role="heading" aria-level={3} {...stylex.attrs(s.head)} style={{ "--x": `${props.at.x}px`, "--y": `${props.at.y}px`, "--w": `${CW}px`, "--h": `${props.at.h}px` }} data-perf="path-head" data-col={props.at.col}>
        {r().text}
      </div>
    );
  }
  if (kind === "hidden" || kind === "lonely") {
    const r = () => props.at.row as Extract<Row, { kind: "hidden" | "lonely" }>;
    const lonely = () => props.at.row as Extract<Row, { kind: "lonely" }>;
    return (
      <div class={ENTER}>
        <button
          type="button"
          ref={ref}
          {...stylex.attrs(s.note)}
          style={{ "--x": `${props.at.x}px`, "--y": `${props.at.y}px`, "--w": `${CW}px`, "--h": `${props.at.h}px` }}
          data-perf={kind === "hidden" ? "path-hidden" : "path-lonely"}
          data-col={props.at.col}
          onClick={() => (kind === "hidden" ? props.openLines() : c.setShowLonely(!lonely().shown))}
        >
          {kind === "hidden"
            ? `${r().n} ${r().n === 1 ? "line" : "lines"} hidden by Lines ›`
            : `${lonely().shown ? "Hide" : "Show"} ${r().n} ${r().n === 1 ? "part" : "parts"} with no lines`}
        </button>
      </div>
    );
  }
  type CardRow = Extract<Row, { kind: "part" | "purpose" | "unclaimed" | "system" | "rest" | "more" }>;
  const r = () => props.at.row as CardRow;
  // A card: its face, as the canvas draws a closed block.
  const item = (): Item => {
    const x = r();
    return {
      id: key,
      kind: x.kind === "rest" ? "rest" : "part",
      rect: { x: props.at.x, y: props.at.y, w: CW, h: CH },
      depth: 0,
      folded: false,
      grid: false,
      node: x.kind === "part" ? m().nodes.get(x.node) : undefined,
      rest: x.kind === "rest" ? { of: x.of, folders: x.folders } : undefined,
      dots: x.kind === "purpose" ? [p().top(x.id)] : props.dots,
      opens: false,
    };
  };
  const face = createMemo((): Face => {
    const x = r();
    switch (x.kind) {
      case "part": {
        const f = faceOf(m(), item(), c.settings());
        // An unclaimed part's bottom line: why it serves no purpose.
        return x.reason ? { ...f, bottom: unticked(x.reason) } : f;
      }
      case "rest":
        return faceOf(m(), item(), c.settings());
      case "purpose": {
        const q = p().byId.get(x.id)!;
        const n = p().members({ kind: "purpose", id: x.id }).size;
        return { kind: `${q.parent != null ? "sub-purpose" : "purpose"} · ${q.kind}`, change: "none", name: q.name, bottom: `${n} ${n === 1 ? "part serves" : "parts serve"} it`, opens: false, partial: false };
      }
      case "unclaimed":
        return { kind: "", change: "none", name: `${x.n} changed ${x.n === 1 ? "part serves" : "parts serve"} no purpose`, bottom: "each with the reason it serves none", opens: false, partial: false };
      case "system":
        return { kind: "", change: "none", name: "The whole system", bottom: `${x.n} top-level ${x.n === 1 ? "part" : "parts"}, as the canvas lays them out`, opens: false, partial: false };
      case "more":
        return { kind: "", change: "none", name: `${x.n} more ${x.n === 1 ? "part serves" : "parts serve"} it`, bottom: x.open ? "▾ listed below" : "▸ show them", opens: false, partial: false };
    }
  });
  const look = () => (kind === "rest" || kind === "more" ? "rest" : "part");
  const change = () => {
    const x = r();
    if (x.kind !== "part") return x.kind === "purpose" || x.kind === "unclaimed" || x.kind === "system" ? "unchanged" : "none";
    const n = m().nodes.get(x.node);
    return n ? changeKey(m(), n) : "none";
  };
  const faded = () => {
    const x = r();
    return x.kind === "part" && x.faded;
  };
  const label = () => {
    const f = face();
    const what = `${f.kind ? `${f.kind}${f.change !== "none" ? ` · ${CHANGE_WORD[f.change]}` : ""}, ` : ""}${f.name}`;
    const x = r();
    const why = x.kind === "part" && x.reason ? `, serves no purpose: ${unticked(x.reason)}` : "";
    return `${what}${why}${props.seen ? ", explored" : ""}`;
  };
  const press = () => {
    const x = r();
    switch (x.kind) {
      case "part":
        return props.onPick({ kind: "part", id: x.node });
      case "purpose":
        return props.onPick({ kind: "purpose", id: x.id });
      case "unclaimed":
      case "system":
        return props.onPick({ kind: x.kind });
      case "rest":
        return nav.select({ kind: "part", ids: [x.of] });
      case "more":
        return props.toggleMore(key);
    }
  };
  const node = () => {
    const x = r();
    return x.kind === "part" ? x.node : x.kind === "rest" ? x.of : undefined;
  };
  const resps = () => {
    const x = r();
    return x.kind === "part" && props.picked ? (m().nodes.get(x.node)?.responsibilities ?? []) : [];
  };
  const expanded = () => {
    const x = r();
    return x.kind === "more" ? (x.open ? "true" : "false") : x.kind === "rest" ? undefined : props.picked ? "true" : "false";
  };
  return (
    <div class={ENTER}>
      <div
        class={ITEM[itemBits(look(), change(), props.selected, props.lit, faded(), false)]!}
        style={{ "--x": `${props.at.x}px`, "--y": `${props.at.y}px`, "--w": `${CW}px`, "--h": `${props.at.h}px`, "--face": `${CH}px` }}
        title={(() => {
          const x = r();
          return x.kind === "part" && x.reason ? unticked(x.reason) : undefined;
        })()}
        data-perf="path-card"
        data-kind={kind}
        data-key={key}
        data-col={props.at.col}
        data-y={props.at.y}
        data-node={node()}
        data-purpose={(() => {
          const x = r();
          return x.kind === "purpose" ? x.id : undefined;
        })()}
        data-picked={props.picked ? "" : undefined}
        data-seen={props.seen ? "" : undefined}
        data-selected={props.selected ? "" : undefined}
        data-faded={faded() ? "" : undefined}
        data-lit={props.lit ? "" : undefined}
        data-change={change()}
        data-dots={item().dots?.join(" ") || undefined}
        onPointerEnter={() => props.hover(key)}
        onPointerLeave={() => props.hover(undefined)}
      >
        <button
          type="button"
          ref={ref}
          class={resps().length ? FACE_TOP : FACE_ALL}
          aria-label={label()}
          aria-expanded={expanded()}
          aria-current={props.selected ? "true" : undefined}
          data-perf="path-face"
          onClick={press}
        >
          <Block it={item()} face={face()} big={props.big} />
        </button>
        <Show when={props.seen}>
          <span {...stylex.attrs(s.seen)} aria-hidden="true" data-perf="path-seen">
            ✓
          </span>
        </Show>
        <Show when={resps().length > 0}>
          <ul {...stylex.attrs(s.resps)} aria-label="What it does" data-perf="path-resps">
            <For each={resps()}>
              {(x) => {
                // As its column lists them under the lens, Show and Lines; the lines Lines hides, beside.
                const count = () => (node() === undefined ? { listed: 0, hidden: 0 } : props.users(node()!, x.id));
                const users = () => count().listed;
                const on = () => props.pick?.kind === "uses" && props.pick.resp === x.id;
                return (
                  <li>
                    <button
                      type="button"
                      {...stylex.attrs(s.resp, on() && s.respOn)}
                      disabled={users() + count().hidden === 0}
                      aria-pressed={on() ? "true" : "false"}
                      data-perf="path-resp"
                      data-resp={x.id}
                      data-users={users()}
                      title={unticked(x.text)}
                      onClick={() => {
                        const n = node();
                        if (n !== undefined) props.onPick({ kind: "uses", node: n, resp: x.id });
                      }}
                    >
                      <span {...stylex.attrs(s.respText)}>
                        <Ticks text={x.text} />
                      </span>
                      <span {...stylex.attrs(s.respUsers)}>
                        {users() + count().hidden === 0 ? "no users" : `${users()} ${users() === 1 ? "user" : "users"}${count().hidden ? ` · ${count().hidden} hidden` : ""} ›`}
                      </span>
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
      </div>
    </div>
  );
}

/** A line between columns, in the canvas's style (under a purpose, its tone). */
function PathLinePath(props: { l: PlacedLine; lit: boolean; dim: boolean; hover: (key: string | undefined) => void; select: () => void }) {
  const l = () => props.l;
  const d = createMemo(() => rounded(l().route));
  const to = createMemo(() => (l().line.heads.to ? tipOf(l().route, false) : undefined));
  const from = createMemo(() => (l().line.heads.from ? tipOf(l().route, true) : undefined));
  const count = () => l().line.members.length;
  const end = () => l().route.at(-1)!;
  const bits = () => Number(l().line.changed) | (Number(l().line.dashed && !l().line.dotted) << 1) | (Number(l().line.dotted) << 2) | (Number(props.lit) << 3) | (Number(props.dim && !props.lit) << 4);
  const head = () => Number(l().line.changed) | (Number(props.lit) << 1) | (Number(props.dim && !props.lit) << 2);
  const foldBits = () => (l().tone ?? 0) * 12 + (l().line.dotted ? 2 : l().line.dashed ? 1 : 0) * 4 + Number(props.lit) * 2 + Number(props.dim && !props.lit);
  const foldHead = () => (l().tone ?? 0) * 4 + Number(props.lit) * 2 + Number(props.dim && !props.lit);
  const style = () => [l().line.changed ? "strong" : "quiet", l().line.dotted ? "dotted" : l().line.dashed ? "dashed" : "solid"].join(" ");
  return (
    <g>
      <path d={d()} class={l().tone === undefined ? LINE[bits()]! : FOLD_LINE[foldBits()]!} stroke-width={lineWidth(count()) + (props.lit ? 1 : 0) + (l().tone !== undefined && l().tone! > 0 ? 0.75 : 0)} />
      <Show when={to()}>{(t) => <path d={arrow(t())} class={l().tone === undefined ? HEAD[head()]! : FOLD_HEAD[foldHead()]!} />}</Show>
      <Show when={from()}>{(t) => <path d={arrow(t())} class={l().tone === undefined ? HEAD[head()]! : FOLD_HEAD[foldHead()]!} />}</Show>
      <Show when={count() > 1}>
        <text x={end().x - 22} y={end().y - 5} class={COUNT[Number(props.dim && !props.lit)]!}>
          {count()}
        </text>
      </Show>
      <path
        d={d()}
        class={HIT_LINE}
        data-perf="path-line"
        data-to={l().node}
        data-col={l().col}
        data-count={count()}
        data-members={l().line.members.join(" ")}
        data-style={style()}
        data-tone={l().tone === undefined ? undefined : l().tone === 0 ? "faint" : "purpose"}
        data-heads={l().line.heads.to && l().line.heads.from ? "both" : l().line.heads.from ? "from" : "to"}
        data-lit={props.lit ? "" : undefined}
        onPointerEnter={() => props.hover(l().key)}
        onPointerLeave={() => props.hover(undefined)}
        onClick={props.select}
      />
    </g>
  );
}

/** The focus, as the "isn't on this path" bar names it: with none, the scope's (`code`: the code view's whole system). */
function focusName(m: Model, sel: Sel | undefined, code: boolean): string {
  if (!sel) return code ? "The whole system" : "The whole PR";
  switch (sel.kind) {
    case "part":
      return sel.ids.length === 1 ? m.name(sel.ids[0]!) : `${sel.ids.length} parts`;
    case "line": {
      const e = m.edges.get(sel.ids[0]!);
      return sel.ids.length > 1 ? `${sel.ids.length} connections` : e ? `${m.name(e.from)} → ${m.name(e.to)}` : "The connection";
    }
    case "purpose":
      return sel.ids.length === 1 ? (m.purposes.get(sel.ids[0]!)?.name ?? "The purpose") : `${sel.ids.length} purposes`;
    case "unclaimed":
      return "The unclaimed parts";
    case "conflict":
      return "The conflict";
    case "step":
      return `Step ${sel.n} of ${m.scenarios.get(sel.scenario)?.title ?? "the scenario"}`;
    case "group":
      return "The group";
    case "boundary":
      return "The boundary";
  }
}

const slideIn = stylex.keyframes({ from: { opacity: 0, translate: "-18px 0" }, to: { opacity: 1, translate: "0 0" } });

const s = stylex.create({
  path: { backgroundColor: graph.canvas, display: "flex", flexDirection: "column", fontFamily: fonts.ui, height: "100%", minHeight: 0 },
  trail: {
    paddingBlock: 6,
    paddingInline: 12,
    alignItems: "center",
    backgroundColor: colors.bg,
    columnGap: 4,
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    fontSize: 12.5,
    rowGap: 4,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    minHeight: 32,
  },
  muted: { color: colors.muted },
  off: {
    paddingBlock: 4,
    paddingInline: 12,
    alignItems: "center",
    backgroundColor: colors.bgRaised,
    columnGap: 6,
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    fontSize: 12.5,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
  },
  hint: { fontSize: 12, marginInlineStart: 6 },
  crumb: {
    font: "inherit",
    borderRadius: 6,
    borderWidth: 0,
    paddingBlock: 2,
    paddingInline: 6,
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: colors.accent,
    cursor: "pointer",
    display: "inline-flex",
  },
  crumbOn: { backgroundColor: { default: colors.selected, ":hover": colors.selected }, color: colors.fg, fontWeight: 650 },
  room: { flexGrow: 1, position: "relative", minHeight: 0 },
  scroller: { inset: 0, overflow: "auto", position: "absolute" },
  stage: { position: "relative", height: "var(--h)", width: "var(--w)" },
  lines: { overflow: "visible", pointerEvents: "none", position: "absolute", zIndex: 1, left: 0, top: 0 },
  head: {
    overflow: "hidden",
    color: colors.muted,
    fontSize: 11,
    fontWeight: 650,
    letterSpacing: "0.04em",
    lineHeight: `${HEAD_H - 6}px`,
    opacity: "var(--fade, 1)",
    position: "absolute",
    textOverflow: "ellipsis",
    textTransform: "uppercase",
    transform: "translate(var(--x), var(--y))",
    whiteSpace: "nowrap",
    left: 0,
    top: 0,
    width: "var(--w)",
  },
  note: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: { default: "none", ":hover": "underline" },
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 600,
    position: "absolute",
    textAlign: "start",
    transform: "translate(var(--x), var(--y))",
    height: "var(--h)",
    left: 0,
    top: 0,
    width: "var(--w)",
  },
  // At the face's bottom right, clear of a picked card's responsibilities under it.
  seen: { color: colors.open, fontSize: 12, fontWeight: 700, lineHeight: "16px", pointerEvents: "none", position: "absolute", right: 8, top: "calc(var(--face) - 20px)" },
  resps: { margin: 0, listStyle: "none", paddingBlock: 0, paddingInline: 4, display: "flex", flexDirection: "column", },
  resp: {
    font: "inherit",
    borderRadius: 5,
    borderWidth: 0,
    gap: 6,
    paddingInline: 6,
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover:not(:disabled)": colors.hover },
    color: { default: colors.fg, ":disabled": colors.muted },
    cursor: { default: "pointer", ":disabled": "default" },
    display: "flex",
    fontSize: 11.5,
    textAlign: "start",
    height: RESP_H,
    width: "100%",
  },
  respOn: { backgroundColor: { default: colors.selected, ":hover:not(:disabled)": colors.selected }, fontWeight: 650 },
  respText: { overflow: "hidden", flexGrow: 1, textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  respUsers: { color: colors.accent, flexShrink: 0, fontSize: 11 },
});

const parts = stylex.create({
  // A column's group, at the stage's corner: its rows are placed from there, as the stage's.
  column: { position: "absolute", left: 0, top: 0 },
  // A row's own layer, at the stage's corner; what it holds is placed by its custom properties.
  // A row a pick adds slides in.
  enter: {
    animationDuration: { default: "240ms", "@media (prefers-reduced-motion: reduce)": "0s" },
    animationFillMode: "backwards",
    animationName: slideIn,
    position: "absolute",
    left: 0,
    top: 0,
  },
  // A card's face: the button that picks it, its part face inside (all of the card, or its top
  // when a picked part's responsibilities are listed under it).
  face: {
    font: "inherit",
    padding: 0,
    borderRadius: 7,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    cursor: "pointer",
    display: "block",
    position: "relative",
    textAlign: "start",
    width: "100%",
  },
  all: { height: "100%" },
  // The part face's height (`--face`, the canvas's PART_H, set on the card), inside its border.
  top: { height: "calc(var(--face) - 2 * var(--edge-w))" },
  hit: { fill: "none", stroke: "transparent", strokeWidth: 10, cursor: "pointer", pointerEvents: "stroke" },
});

const ENTER = cx(parts.enter);
const COLUMN = cx(parts.column);
const FACE_ALL = cx(parts.face, parts.all);
const FACE_TOP = cx(parts.face, parts.top);
const HIT_LINE = cx(parts.hit);
// The canvas's block and line classes, the same tables as its own (canvas/Canvas.tsx).
const ITEM = cxTable(ITEMS, itemStyles);
const LINE = cxTable(32, lineStyles);
const HEAD = cxTable(8, headStyles);
const COUNT = cxTable(2, countStyles);
const FOLD_LINE = cxTable(TONE_COUNT * 12, foldLineStyles);
const FOLD_HEAD = cxTable(TONE_COUNT * 4, foldHeadStyles);
