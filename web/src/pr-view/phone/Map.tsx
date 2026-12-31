// The phone's map (#186): the canvas's drawing (canvas/Canvas.tsx, under its `map` hooks), with
// its own controls over it and its own placement.
//
// - Taps (one finger drags and two pinch, as the drawing does at any width): a folded block opens
//   in place and the drawer shows it; an open block's title folds it, dropping any picks inside;
//   anywhere else in an open block shows that block in the drawer; a part picks it, and a double
//   tap on one with parts inside opens inside it ("Open inside"). Lines and trunks are never
//   tapped: each is a row in Elements.
// - Placement: a pick moves to the middle of the map above the drawer at the reader's zoom
//   (zooming in to at least 0.45 if further out); opening a block zooms so its width fills the
//   map (never below 0.4, never past 1); a place's fold (the PR, a purpose) fits the whole drawing.
//   Each waits for the glide that opens down to it, and a tap on a part that opens inside waits
//   out the double tap it may begin, so the part stays under the finger for the second tap. A
//   line picked comes into view at the reader's zoom if it's off it. Back puts the view back as
//   the entry left it. Each drawing the map binds (the first, and again on switching the map back
//   from the order of actions to Blocks, #219's Map switch: `tab`) starts with the whole of it
//   fitted, drawn there from its first frame with no glide, unless Back bound it (Back from the
//   order of actions to Blocks), which puts the view back as its entry left it; under the order of
//   actions there's no map to place.
// - Over the map: the key strip along its top (the change colours, or under another Colour by its
//   values, most-used first, as many as fit on the line; the purposes' dots under a purpose's
//   fold), then "more ▾", which opens the whole key over the map; Fit; and inside a part, "↑ Up
//   to ‹parent›" (it stays beside the view's crumb, #219 §3: it's the drawer's own view of a block,
//   "Inside ‹part›", not the focus). The strip counts the parts the lens draws, folded or not, so the map's start,
//   every part folded into a group, still says what the colours mean; the whole key lists only
//   what's drawn, as the legend does.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack, type Accessor } from "solid-js";
import { colors, fonts } from "../../tokens.stylex";
import { DOUBLE_MS, GLIDE_MS, isOpen, opensIn, type MapHooks, type MapView, type View } from "../canvas/Canvas";
import { SampleView } from "../canvas/Legend";
import { CHANGE_ROW, type KeyRow, type Sample } from "../canvas/key";
import { CHANGE_KEYS, changeKey, colourOf, valueLabel, valuesOf } from "../canvas/look";
import { lensDraws } from "../canvas/settings";
import { UNKNOWN } from "../facets";
import type { Rect } from "../layout/types";
import { useCanvas } from "../canvas/store";
import { part, useNav } from "../nav";
import { PurposeDot } from "../PurposeDot";
import { purposesOf } from "../purposes";
import type { PhoneCtl } from "./Phone";

/** Where the next placement takes the view: the selection to the middle, a block's width, or the whole drawing. */
export type Want = { kind: "centre" } | { kind: "fit"; id: string } | { kind: "all" };

/** The key strip's height (px): the map's top. */
const STRIP = 34;
/** The zoom a pick comes to at least, and the least an opened block's width is fitted at. */
const PICK_Z = 0.45;
const BLOCK_Z = 0.4;
const PAD = 8;

export function createMap(o: { ctl: () => PhoneCtl; drawer: Accessor<number> }) {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const [mv, setMv] = createSignal<MapView>();
  let want: Want | undefined;
  /** Back is putting the view where an entry left it: nothing else places it till its glide lands. */
  let holdUntil = 0;
  /** When the map was last tapped: a placement waits out the double tap it may begin. */
  let tappedAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  /** The map above the drawer and under the key strip: its width, its top and its height. */
  const room = () => {
    const sz = mv()!.size();
    return { w: sz.w, top: STRIP, h: Math.max(80, sz.h - o.drawer() - STRIP) };
  };
  const go = (to: View, ms = 300) => mv()?.panTo(to, ms);
  /** The whole drawing fitted to the room, gliding there over `ms` (the first placement's is 0: it's drawn there). */
  const fitAll = (ms = 300) => {
    const sc = c.scene(), a = room();
    const z = Math.max(0.1, Math.min(1, (a.w - 2 * PAD) / Math.max(1, sc.width), (a.h - 2 * PAD) / Math.max(1, sc.height)));
    go({ x: (a.w - sc.width * z) / 2, y: a.top + Math.max(PAD, (a.h - sc.height * z) / 2), z }, ms);
  };
  const fitWidth = (r: Rect) => {
    const a = room();
    const z = Math.max(BLOCK_Z, Math.min(1, (a.w - 2 * PAD) / Math.max(1, r.w)));
    go({ x: Math.max(PAD, (a.w - r.w * z) / 2) - r.x * z, y: a.top + PAD - r.y * z, z });
  };
  const centreOn = (r: Rect, least: number) => {
    const a = room(), v = mv()!.view();
    const z = Math.min(2, Math.max(v.z, least));
    go({ x: a.w / 2 - (r.x + r.w / 2) * z, y: a.top + a.h / 2 - (r.y + r.h / 2) * z, z });
  };
  /** The selection to the middle of the map: a part or a block; a line's route if it's off the map; a place, the whole drawing. */
  const centre = () => {
    const sel = nav.sel(), sc = c.scene();
    if (!mv()) return;
    if (!sel || sel.kind === "purpose" || sel.kind === "unclaimed") return fitAll();
    if (sel.kind === "line") {
      const pts = sel.ids.flatMap((id) => sc.drawnAs.get(id) ?? []).flatMap((l) => sc.lines.get(l)?.route ?? []);
      if (!pts.length) return;
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      const r = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      const v = mv()!.view(), a = room();
      const x0 = r.x * v.z + v.x, y0 = r.y * v.z + v.y;
      const off = x0 + r.w * v.z < 0 || x0 > a.w || y0 + r.h * v.z < a.top || y0 > a.top + a.h;
      if (off) centreOn(r, 0);
      return;
    }
    const id = sel.kind === "part" ? sc.holder(sel.ids[0]!) : sel.kind === "group" ? sel.id : undefined;
    const it = id === undefined ? undefined : sc.items.get(id);
    if (it) centreOn(it.rect, PICK_Z);
  };
  const run = () => {
    if (!mv() || !want || c.glide() || performance.now() < holdUntil) return;
    const wait = tappedAt + DOUBLE_MS - performance.now();
    if (wait > 0) {
      clearTimeout(timer);
      timer = setTimeout(() => untrack(run), wait);
      return;
    }
    const w = want;
    want = undefined;
    if (w.kind === "all") return fitAll();
    if (w.kind === "centre") return centre();
    const it = c.scene().items.get(w.id);
    if (it) fitWidth(it.rect);
  };
  /** Places the view once what was just done has drawn: at once, or when its glide lands. */
  const wantIt = (w: Want) => {
    want = w;
    clearTimeout(timer);
    timer = setTimeout(() => untrack(run), 0);
  };

  // A pick made anywhere else (Details' panel, a link) comes to the middle too; a step's own
  // placement goes first.
  createEffect(nav.sel, () => {
    if (performance.now() < holdUntil) return;
    wantIt(want ?? { kind: "centre" });
  });
  // A drawing, once the map has its size: all of it, in the room above the drawer, at once (no
  // glide from the canvas's zoom 1: its first frame is the fit), or the view Back restored while
  // no drawing was bound (Back from the order of actions to Blocks). Each drawing bound is placed
  // afresh (`bind`); later fits (Fit, a place's fold, Start over) glide.
  let placed = false;
  /** The view an entry restored while no drawing was bound, for the next one bound. */
  let held: View | undefined;
  createEffect(
    () => [mv(), c.scene(), mv()?.size()] as const,
    ([v, sc, sz]) => {
      if (placed || !v || !sz || sz.w < 50 || sz.h < 50 || !sc.items.size) return;
      placed = true;
      const h = held;
      held = undefined;
      const was = c.turned();
      untrack(() => {
        if (h) return go(h, 0);
        if (!was) return fitAll(0);
        // The desktop's canvas, its middle in the map's: as the window left it.
        restore(undefined);
        const at = middle();
        go({ x: at.x - was.x * was.z, y: at.y - was.y * was.z, z: was.z }, 0);
      });
    },
  );

  /** The middle of the map above the drawer. */
  const middle = () =>
    untrack(() => {
      const a = room();
      return { x: a.w / 2, y: a.top + a.h / 2 };
    });

  /** Back to an entry: its view, held there while the canvas glides back. */
  const restore = (v: View | undefined) => {
    want = undefined;
    clearTimeout(timer);
    holdUntil = performance.now() + GLIDE_MS + 150;
    held = undefined;
    if (!v) return;
    if (mv() && placed) go(v, 0);
    else held = v;
  };

  const hooks: MapHooks = {
    middle: () => (mv() ? middle() : { x: 0, y: 0 }),
    chrome: () => <Chrome ctl={o.ctl()} fit={fitAll} />,
    tap({ it, title, double }) {
      const ctl = o.ctl();
      // Only a part that opens inside can be a double tap's first: the placement waits for it.
      tappedAt = !double && it?.node && !isOpen(it) && opensIn(m(), it) ? performance.now() : -Infinity;
      if (!it || untrack(c.glide)) return;
      if (isOpen(it)) return title ? ctl.foldBlock(it.id) : ctl.showBlock(it.id);
      if (it.folded) return ctl.openBlock(it.id);
      // A pick is placed for itself: a placement still waiting (an open's fit, due when its glide
      // lands) is for what was there before, and would leave the pick at the block's zoom.
      want = undefined;
      if (it.node) {
        if (double && opensIn(m(), it)) return ctl.openInside(it.node.id, true);
        return ctl.pick(part(it.node.id));
      }
      if (it.rest) return ctl.pick(part(it.rest.of));
      // A rest block under the fold: the part whose frame it's in.
      const frame = it.parent === undefined ? undefined : c.scene().items.get(it.parent);
      if (frame?.node) ctl.pick(part(frame.node.id));
    },
    bind(v) {
      placed = false;
      if (!v) {
        want = undefined;
        clearTimeout(timer);
      }
      setMv(v);
    },
    // After the glide's end has flushed: till then the canvas still says it's gliding.
    landed: () => {
      clearTimeout(timer);
      timer = setTimeout(() => untrack(run), 0);
    },
  };

  return {
    hooks,
    want: wantIt,
    centre: () => untrack(centre),
    /** The view as it is, for a history entry. */
    view: () => untrack(() => mv()?.view()),
    restore,
  };
}

/** The key strip's entries: the colours by use, or under a purpose's fold the purposes drawn. */
type Chip = { kind: "colour"; id: string; words: string; sample: Sample } | { kind: "dot"; id: string; name: string };

function Chrome(props: { ctl: PhoneCtl; fit: () => void }) {
  const nav = useNav();
  const c = useCanvas();
  const [open, setOpen] = createSignal(false);
  const chips = createMemo((): Chip[] => {
    const sc = c.scene();
    if (sc.fold) {
      const p = purposesOf(nav.model());
      const drawn = new Set([...sc.items.values()].flatMap((it) => it.dots ?? []));
      return p.tops.filter((t) => drawn.has(t.id)).map((t) => ({ kind: "dot", id: t.id, name: t.name }));
    }
    // Counted over the parts the lens draws, folded or not: the map starts with every part
    // folded into its group, and the strip still says what the colours mean.
    const m = nav.model(), st = c.settings();
    const parts = m.a.nodes.filter((n) => n.kind !== "system" && lensDraws(n, st.lens));
    const use = new Map<string, number>();
    const add = (k: string) => use.set(k, (use.get(k) ?? 0) + 1);
    const chips: Chip[] = [];
    if (st.colour === undefined) {
      for (const n of parts) add(changeKey(m, n));
      for (const k of CHANGE_KEYS) if (use.has(k)) chips.push({ kind: "colour", id: `change:${k}`, words: CHANGE_ROW[k].split(":")[0]!, sample: { kind: "part", change: k } });
    } else {
      const def = m.facets.get(st.colour);
      for (const n of parts) for (const v of valuesOf(n, st.colour)) add(v);
      for (const v of def?.values ?? [])
        if (v.id !== UNKNOWN && use.has(v.id)) chips.push({ kind: "colour", id: `value:${v.id}`, words: valueLabel(m, st.colour, v.id), sample: { kind: "part", colour: colourOf(m, st.colour, v.id) } });
    }
    const n = (x: Chip) => use.get(x.id.slice(x.id.indexOf(":") + 1)) ?? 0;
    return chips.sort((a, b) => n(b) - n(a));
  });
  const sections = createMemo(() => {
    const out: { name: string; rows: KeyRow[] }[] = [];
    for (const r of c.rows()) {
      const last = out.at(-1);
      if (last?.name === r.section) last.rows.push(r);
      else out.push({ name: r.section, rows: [r] });
    }
    return out;
  });
  // The map's own controls take no part in its gestures.
  const stop = (e: Event) => e.stopPropagation();
  const own = { "data-chrome": "", onPointerDown: stop, onClick: stop, onDblClick: stop };
  return (
    <>
      <div {...stylex.attrs(s.strip)} {...own} role="group" aria-label="Key" data-perf="key-strip">
        <div {...stylex.attrs(s.chips)}>
          <For each={chips()}>
            {(x) =>
              x.kind === "dot" ? (
                <span {...stylex.attrs(s.chip)} data-perf="key-chip" data-dot={x.id}>
                  <PurposeDot id={x.id} />
                  {x.name}
                </span>
              ) : (
                <span {...stylex.attrs(s.chip)} data-perf="key-chip" data-row={x.id}>
                  <SampleView sample={x.sample} />
                  {x.words}
                </span>
              )
            }
          </For>
        </div>
        <button type="button" {...stylex.attrs(s.more)} aria-expanded={open() ? "true" : "false"} data-perf="key-more" onClick={() => setOpen(!open())}>
          {open() ? "less ▴" : "more ▾"}
        </button>
      </div>
      <Show when={open()}>
        <section {...stylex.attrs(s.key)} {...own} aria-label="The whole key" data-perf="phone-key">
          <For each={sections()}>
            {(sec) => (
              <div data-perf="legend-section" data-section={sec.name}>
                <div {...stylex.attrs(s.section)}>{sec.name}</div>
                <For each={sec.rows}>
                  {(r) => (
                    <div {...stylex.attrs(s.row)} data-perf="legend-row" data-row={r.id}>
                      <SampleView sample={r.sample} />
                      <span {...stylex.attrs(s.words)}>{r.words}</span>
                      <span {...stylex.attrs(s.count)}>{r.count}</span>
                    </div>
                  )}
                </For>
              </div>
            )}
          </For>
        </section>
      </Show>
      <Show when={props.ctl.upTo()}>
        {(u) => (
          <button type="button" {...stylex.attrs(s.button, s.up)} {...own} data-perf="phone-up" onClick={() => props.ctl.up()}>
            ↑ Up to {u().to}
          </button>
        )}
      </Show>
      <button type="button" {...stylex.attrs(s.button, s.fit)} {...own} data-perf="phone-fit" onClick={() => props.fit()}>
        Fit
      </button>
    </>
  );
}

const s = stylex.create({
  strip: {
    gap: 8,
    paddingInline: 10,
    alignItems: "center",
    backgroundColor: colors.bg,
    boxSizing: "border-box",
    display: "flex",
    fontFamily: fonts.ui,
    fontSize: 12,
    position: "absolute",
    zIndex: 20,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: STRIP,
    left: 0,
    right: 0,
    top: 0,
  },
  // One line: what doesn't fit wraps onto a second, which is cut off.
  chips: { overflow: "hidden", alignItems: "center", columnGap: 12, display: "flex", flexGrow: 1, flexWrap: "wrap", height: 20, minWidth: 0 },
  chip: { gap: 5, alignItems: "center", display: "inline-flex", whiteSpace: "nowrap", height: 20 },
  more: { borderWidth: 0, paddingBlock: 6, paddingInline: 4, backgroundColor: "transparent", color: colors.accent, cursor: "pointer", flexShrink: 0, fontFamily: fonts.ui, fontSize: 12, whiteSpace: "nowrap" },
  key: {
    borderColor: colors.line,
    borderRadius: 10,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 8,
    paddingInline: 12,
    backgroundColor: colors.pop,
    boxShadow: `0 6px 20px ${colors.popShadow}`,
    fontFamily: fonts.ui,
    position: "absolute",
    zIndex: 30,
    left: 8,
    maxHeight: `calc(100% - var(--drawer-h) - ${STRIP + 16}px)`,
    overflowY: "auto",
    right: 8,
    top: STRIP + 4,
  },
  section: { color: colors.muted, fontSize: 11, fontWeight: 650, letterSpacing: "0.04em", textTransform: "uppercase", marginTop: 6 },
  row: { gap: 8, paddingBlock: 3, alignItems: "center", display: "flex", fontSize: 12.5 },
  words: { flexGrow: 1 },
  count: { color: colors.muted, fontSize: 11.5, fontVariantNumeric: "tabular-nums" },
  button: {
    borderColor: colors.line,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 7,
    paddingInline: 14,
    backgroundColor: colors.pop,
    boxShadow: `0 4px 14px ${colors.popShadow}`,
    color: colors.fg,
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontSize: 13,
    fontWeight: 600,
    position: "absolute",
    zIndex: 20,
    bottom: "calc(var(--drawer-h) + 10px)",
  },
  fit: { right: 10 },
  up: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", left: 10, maxWidth: "calc(100% - 100px)" },
});
