// How a block and a line look: the canvas's (Canvas.tsx), and Path's cards and lines, which are
// drawn as the canvas draws them (path/Path.tsx). Apart from the canvas, so that Path's own link
// loads none of its drawing.
import * as stylex from "@stylexjs/stylex";
import { createMemo, For, Show } from "solid-js";
import { cx, cxMap, cxTable } from "../../cx";
import { colors, fonts, graph } from "../../tokens.stylex";
import { useNav } from "../nav";
import { PURPOSE_DOT } from "../PurposeDot";
import { purposesOf } from "../purposes";
import { CHANGE_WORD, fillOf, ringsOf, type ChangeKey, type Face } from "./look";
import type { Item } from "./scene";
import { useCanvas } from "./store";

const KINDS = ["part", "frame", "box", "column", "rest", "shared", "changedColumn", "groupBlock", "outBlock", "outFrame"] as const;
export type Look = (typeof KINDS)[number];
/** Each look's corner radius (px): its style's `--r`, and the size of its skin's corners mid-glide. */
export const RADIUS: Readonly<Record<Look, number>> = { part: 8, frame: 10, box: 10, shared: 10, column: 14, changedColumn: 14, rest: 8, groupBlock: 10, outBlock: 8, outFrame: 10 };
const CHANGES: readonly ChangeKey[] = ["added", "modified", "inside", "removed", "unchanged", "none"];
/** An item's four flags: selected, lit, faded by the lens, hovered. */
const FLAGS = 16;
/**
 * An item's class, in `ITEM`: a closed part's by its change and flags (6 × 16), then every other
 * look's by its flags alone (7 × 16): only a closed part shows its change.
 */
export const itemBits = (look: Look, change: ChangeKey, selected: boolean, lit: boolean, faded: boolean, hovered: boolean) => {
  const flags = Number(selected) | (Number(lit) << 1) | (Number(faded) << 2) | (Number(hovered) << 3);
  return (look === "part" ? CHANGES.indexOf(change) : CHANGES.length - 1 + KINDS.indexOf(look)) * FLAGS + flags;
};

/** A closed block's face: also each of Path's cards (`big`: the purpose whose dot is larger there). */
export function Block(props: { it: Item; face: Face; big?: string }) {
  const nav = useNav();
  const c = useCanvas();
  const face = () => props.face;
  const fill = createMemo(() => (props.it.node ? fillOf(nav.model(), props.it.node, c.settings()) : undefined));
  const rings = createMemo(() => (props.it.node ? ringsOf(nav.model(), props.it.node, c.settings()) : undefined));
  const stripes = () => {
    const f = fill();
    return f?.by === "facet" ? f : undefined;
  };
  return (
    <>
      <Show when={stripes()}>
        {(f) => (
          <div class={STRIPES} aria-hidden="true">
            <Show when={f().none}>
              <div class={STRIPE_FILL[12]!} data-perf="stripe" data-none="" />
            </Show>
            <For each={f().stripes}>{(i) => <div class={STRIPE_FILL[i]!} data-perf="stripe" data-colour={i} />}</For>
            <Show when={f().more > 0}>
              <div class={STRIPE_MORE} data-perf="stripe" data-more="">
                +{f().more}
              </div>
            </Show>
          </div>
        )}
      </Show>
      <div class={FACE}>
        {/* Kind · change: the kind gives way first, the change word is never cut. */}
        <div class={FACE_TOP} data-perf="face-top">
          <span class={FACE_KIND}>{face().kind}</span>
          <Show when={face().change !== "none" && face().kind}>
            <span class={CHANGE_TEXT[face().change]}>
              {" · "}
              {CHANGE_WORD[face().change]}
            </span>
          </Show>
        </div>
        <div class={FACE_NAME} data-perf="face-name">
          {face().name}
        </div>
        <div class={FACE_BOTTOM} data-perf="face-bottom">
          {face().bottom}
        </div>
        <Show when={face().opens || face().partial}>
          <div class={FACE_MARKS} data-perf="face-marks">
            {face().partial ? "partly drawn" : ""}
            {face().partial && face().opens ? " · " : ""}
            {face().opens ? (c.phone() ? (props.it.node ? "double-tap ▸" : "tap ▸") : "double-click ▸") : ""}
          </div>
        </Show>
      </div>
      <Show when={props.it.dots?.length}>
        <Dots ids={props.it.dots!} big={props.big} />
      </Show>
      <Show when={rings()}>
        {(r) => (
          <>
            <For each={r().rings}>{(colour, i) => <div class={RING[i() * 12 + colour]!} aria-hidden="true" data-perf="ring" data-colour={colour} />}</For>
            <Show when={r().more > 0}>
              <div class={RING_MORE} data-perf="ring" data-more="">
                +{r().more}
              </div>
            </Show>
          </>
        )}
      </Show>
    </>
  );
}

/** A block's dots: one per top-level purpose it serves, in its colour; the stood-on purpose's larger. */
function Dots(props: { ids: readonly string[]; big?: string }) {
  const nav = useNav();
  const c = useCanvas();
  const p = () => purposesOf(nav.model());
  const big = () => props.big ?? c.scene().fold?.purpose;
  return (
    <div class={DOTS} aria-hidden="true" data-perf="dots">
      <For each={props.ids.slice(0, MAX_DOTS)}>{(id) => <span class={id === big() ? DOT_BIG[p().colour(id)]! : DOT[p().colour(id)]!} data-perf="dot" data-purpose={id} data-big={id === big() ? "" : undefined} />}</For>
      <Show when={props.ids.length > MAX_DOTS}>
        <span class={DOTS_MORE}>+{props.ids.length - MAX_DOTS}</span>
      </Show>
    </div>
  );
}

/** How many dots a block shows before "+N". */
const MAX_DOTS = 6;
/** The room a block's dots take at its top right (px): 8 px each and 3 between, the larger one's 4 more, "+N". */
export const dotsRoom = (n: number) => (n === 0 ? 0 : Math.min(n, MAX_DOTS) * 11 + 4 + (n > MAX_DOTS ? 16 : 0));

// ---- Lines -------------------------------------------------------------------------------------


/** A line's stroke width, by how many connections it carries. */
export const lineWidth = (n: number) => Math.min(1.5 + 0.6 * (n - 1), 5);

const st = stylex.create({
  // An item's border and fill are its look's custom properties (`--edge`, `--edge-w`, `--fill`,
  // `--r`; its border's style its skin inherits), so its skin's pieces draw the same mid-glide;
  // `--bare` (set while it wears one) hides its own.
  item: {
    "--edge-w": "1.5px",
    borderColor: "var(--bare, var(--edge))",
    borderRadius: "var(--r)",
    borderStyle: "solid",
    borderWidth: "var(--edge-w)",
    backgroundColor: "var(--bare, var(--fill))",
    boxSizing: "border-box",
    fontFamily: fonts.ui,
    opacity: "var(--fade, 1)",
    position: "absolute",
    transform: "translate(var(--x), var(--y))",
    transformOrigin: "0 0",
    transitionDuration: "120ms",
    transitionProperty: "opacity",
    height: "var(--h)",
    left: 0,
    top: 0,
    width: "var(--w)",
  },
  part: { "--edge": graph.partEdge, "--fill": graph.part, "--r": `${RADIUS.part}px`, cursor: "pointer" },
  frame: { "--edge": graph.partEdge, "--fill": graph.canvas, "--r": `${RADIUS.frame}px`, borderStyle: "solid", },
  box: { "--edge": graph.boxEdge, "--edge-w": "1px", "--fill": graph.boxFill, "--r": `${RADIUS.box}px`, borderStyle: "solid", },
  shared: { "--edge": graph.boxEdge, "--edge-w": "1px", "--fill": graph.boxFill, "--r": `${RADIUS.shared}px`, borderStyle: "dashed", },
  column: { "--edge": graph.groupEdge, "--edge-w": "1px", "--fill": "transparent", "--r": `${RADIUS.column}px`, borderStyle: "dashed", },
  changedColumn: { "--edge": colors.warn, "--fill": graph.changedGroup, "--r": `${RADIUS.changedColumn}px`, borderStyle: "solid", },
  rest: { "--edge": graph.partEdge, "--fill": graph.outsideFill, "--r": `${RADIUS.rest}px`, borderStyle: "dashed", color: colors.muted, cursor: "default", },
  groupBlock: { "--edge": graph.partEdge, "--edge-w": "2.5px", "--fill": graph.outsideFill, "--r": `${RADIUS.groupBlock}px`, cursor: "pointer" },
  // Under the fold: a part reached only through a conflict, and the column holding them.
  outBlock: { "--edge": colors.warn, "--fill": graph.part, "--r": `${RADIUS.outBlock}px`, borderStyle: "dashed", cursor: "pointer" },
  outFrame: { "--edge": colors.warn, "--edge-w": "1px", "--fill": "transparent", "--r": `${RADIUS.outFrame}px`, borderStyle: "dashed" },
  added: { "--edge": colors.open, "--fill": graph.addedFill },
  modified: { "--edge": colors.warn, "--fill": graph.modifiedFill },
  inside: { "--edge": colors.warn, "--fill": graph.insideFill },
  removed: { "--edge": colors.danger, "--fill": graph.removedFill },
  unchanged: {},
  none: {},
  outside: { "--fill": graph.outsideFill },
  selected: { outlineColor: `var(--bare, ${colors.accent})`, outlineOffset: 3, outlineStyle: "solid", outlineWidth: 2.5 },
  lit: { opacity: 1 },
  faded: { opacity: 0.4 },
  hovered: { boxShadow: `0 2px 10px ${colors.popShadow}` },
  // A block's stripes are at its own size: hidden while it wears a skin mid-glide (`--worn`), whose
  // fill stands in, and faded back in as it lands (at once out, eased in).
  stripes: {
    inset: 0,
    borderRadius: 7,
    overflow: "hidden",
    display: "flex",
    opacity: "var(--worn, 1)",
    pointerEvents: "none",
    position: "absolute",
    transitionDuration: "calc(var(--worn, 1) * 150ms)",
    transitionProperty: "opacity",
  },
  stripe: { flexBasis: 0, flexGrow: 1, borderTopStyle: "solid", borderTopWidth: 4, height: "100%", },
  stripeNone: { backgroundColor: graph.noValueFill, borderTopColor: graph.noValue },
  stripeMore: { backgroundColor: graph.noValueFill, color: colors.muted, fontSize: 10, fontWeight: 700, textAlign: "center", borderTopColor: graph.noValue, paddingTop: 50, },
  face: {
    gap: 1,
    overflow: "hidden",
    paddingBlock: 5,
    paddingInline: 10,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    pointerEvents: "none",
    position: "relative",
    height: "100%",
  },
  faceTop: { alignItems: "baseline", display: "flex", fontSize: 10.5, lineHeight: 1.25, paddingInlineEnd: "var(--dots, 0px)", whiteSpace: "pre", },
  faceKind: { overflow: "hidden", color: colors.muted, flexShrink: 1, textOverflow: "ellipsis", minWidth: 0, },
  faceMarks: { overflow: "hidden", color: colors.accent, fontSize: 10.5, fontWeight: 600, lineHeight: 1.25, textOverflow: "ellipsis", whiteSpace: "nowrap", },
  changeWord: { flexShrink: 0 },
  faceName: { overflow: "hidden", color: colors.fg, fontSize: 13, fontWeight: 650, lineHeight: 1.25, textOverflow: "ellipsis", whiteSpace: "nowrap", },
  faceBottom: { overflow: "hidden", color: colors.muted, fontSize: 11, lineHeight: 1.25, textOverflow: "ellipsis", whiteSpace: "nowrap", },
  ring: { borderRadius: 10, borderStyle: "solid", borderWidth: 2, pointerEvents: "none", position: "absolute" },
  // A block's purpose dots, at its top right, over its face.
  dots: { gap: 3, alignItems: "center", display: "flex", pointerEvents: "none", position: "absolute", right: 7, top: 6 },
  dot: { borderRadius: 999, flexShrink: 0, height: 8, width: 8 },
  dotBig: { borderRadius: 999, boxShadow: `0 0 0 1.5px ${graph.part}`, flexShrink: 0, height: 12, width: 12 },
  dotsMore: { color: colors.muted, fontSize: 9.5, fontWeight: 700 },
  ringMore: {
    borderColor: graph.partEdge,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 4,
    backgroundColor: graph.part,
    color: colors.muted,
    fontSize: 10,
    fontWeight: 700,
    pointerEvents: "none",
    position: "absolute",
    right: -14,
    top: -14,
  },
});

/** Under the fold, a line's tone (`toneOf`): faint, strong purple, then each purpose colour. */
export const toneStroke = stylex.create({
  faint: { stroke: graph.lineQuiet },
  strong: { stroke: graph.line },
  p0: { stroke: graph.purpose0 },
  p1: { stroke: graph.purpose1 },
  p2: { stroke: graph.purpose2 },
  p3: { stroke: graph.purpose3 },
  p4: { stroke: graph.purpose4 },
  p5: { stroke: graph.purpose5 },
  p6: { stroke: graph.purpose6 },
  p7: { stroke: graph.purpose7 },
});
const toneFill = stylex.create({
  faint: { fill: graph.lineQuiet },
  strong: { fill: graph.line },
  p0: { fill: graph.purpose0 },
  p1: { fill: graph.purpose1 },
  p2: { fill: graph.purpose2 },
  p3: { fill: graph.purpose3 },
  p4: { fill: graph.purpose4 },
  p5: { fill: graph.purpose5 },
  p6: { fill: graph.purpose6 },
  p7: { fill: graph.purpose7 },
});
/** The tones of a line under the fold: one the place doesn't carry, one it does, and each purpose's. */
export const TONES = ["faint", "strong", "p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"] as const;

const ringAt = stylex.create({
  r0: { inset: -5 },
  r1: { inset: -9, borderRadius: 13 },
  r2: { inset: -13, borderRadius: 16 },
});
const RING_AT = [ringAt.r0, ringAt.r1, ringAt.r2];

const fills = stylex.create({
  f0: { backgroundColor: graph.facet0Fill, borderTopColor: graph.facet0 },
  f1: { backgroundColor: graph.facet1Fill, borderTopColor: graph.facet1 },
  f2: { backgroundColor: graph.facet2Fill, borderTopColor: graph.facet2 },
  f3: { backgroundColor: graph.facet3Fill, borderTopColor: graph.facet3 },
  f4: { backgroundColor: graph.facet4Fill, borderTopColor: graph.facet4 },
  f5: { backgroundColor: graph.facet5Fill, borderTopColor: graph.facet5 },
  f6: { backgroundColor: graph.facet6Fill, borderTopColor: graph.facet6 },
  f7: { backgroundColor: graph.facet7Fill, borderTopColor: graph.facet7 },
  f8: { backgroundColor: graph.facet8Fill, borderTopColor: graph.facet8 },
  f9: { backgroundColor: graph.facet9Fill, borderTopColor: graph.facet9 },
  f10: { backgroundColor: graph.facet10Fill, borderTopColor: graph.facet10 },
  f11: { backgroundColor: graph.facet11Fill, borderTopColor: graph.facet11 },
});
export const FACET_FILL = [fills.f0, fills.f1, fills.f2, fills.f3, fills.f4, fills.f5, fills.f6, fills.f7, fills.f8, fills.f9, fills.f10, fills.f11];
const edges = stylex.create({
  e0: { borderColor: graph.facet0 },
  e1: { borderColor: graph.facet1 },
  e2: { borderColor: graph.facet2 },
  e3: { borderColor: graph.facet3 },
  e4: { borderColor: graph.facet4 },
  e5: { borderColor: graph.facet5 },
  e6: { borderColor: graph.facet6 },
  e7: { borderColor: graph.facet7 },
  e8: { borderColor: graph.facet8 },
  e9: { borderColor: graph.facet9 },
  e10: { borderColor: graph.facet10 },
  e11: { borderColor: graph.facet11 },
});
export const FACET_EDGE = [edges.e0, edges.e1, edges.e2, edges.e3, edges.e4, edges.e5, edges.e6, edges.e7, edges.e8, edges.e9, edges.e10, edges.e11];

const changeText = stylex.create({
  added: { color: colors.open },
  modified: { color: colors.warn },
  inside: { color: colors.warn },
  removed: { color: colors.danger },
  unchanged: { color: colors.muted },
  none: { color: colors.muted },
});

const ln = stylex.create({
  line: { fill: "none", stroke: graph.lineQuiet, strokeLinecap: "round", strokeLinejoin: "round", opacity: "var(--fade, 1)", },
  changed: { stroke: graph.line },
  dashed: { strokeDasharray: "7 5" },
  dotted: { strokeDasharray: "1.5 4.5" },
  lit: { stroke: graph.lineLit, opacity: 1, },
  dim: { opacity: 0.12 },
  head: { fill: graph.lineQuiet, opacity: "var(--fade, 1)" },
  headChanged: { fill: graph.line },
  headLit: { fill: graph.lineLit, opacity: 1 },
  count: {
    fill: colors.fg,
    stroke: graph.canvas,
    strokeLinejoin: "round",
    strokeWidth: 3,
    textAnchor: "middle",
    fontFamily: fonts.ui,
    fontSize: 11,
    fontWeight: 700,
    opacity: "var(--fade, 1)",
    paintOrder: "stroke",
  },
  // Under the fold: a line the place doesn't carry, faint; a lit one the place carries keeps its colour.
  faint: { opacity: "calc(var(--fade, 1) * 0.5)" },
  litKeep: { opacity: 1 },
});

const LOOK_STYLE: Record<Look, stylex.StyleXStyles> = {
  part: st.part,
  frame: st.frame,
  box: st.box,
  column: st.column,
  rest: st.rest,
  shared: st.shared,
  changedColumn: st.changedColumn,
  groupBlock: st.groupBlock,
  outBlock: st.outBlock,
  outFrame: st.outFrame,
};
/** How many item classes there are, and each one's styles (Path's cards build the same table). */
export const ITEMS = (CHANGES.length + KINDS.length - 1) * FLAGS;
export const itemStyles = (i: number) => {
  const at = Math.floor(i / FLAGS);
  const look = at < CHANGES.length ? "part" : (KINDS[at - CHANGES.length + 1] ?? "part");
  const change = at < CHANGES.length ? CHANGES[at]! : "none";
  const closedPart = look === "part";
  return [
    st.item,
    LOOK_STYLE[look],
    closedPart && st[change],
    closedPart && change === "none" && st.outside,
    !!(i & 1) && st.selected,
    !!(i & 4) && st.faded,
    !!(i & 2) && st.lit,
    !!(i & 8) && st.hovered,
  ];
};
const FACE = cx(st.face);
const FACE_TOP = cx(st.faceTop);
const FACE_KIND = cx(st.faceKind);
const FACE_MARKS = cx(st.faceMarks);
const FACE_NAME = cx(st.faceName);
const FACE_BOTTOM = cx(st.faceBottom);
const STRIPES = cx(st.stripes);
const CHANGE_TEXT = cxMap(CHANGES, (k) => [changeText[k], st.changeWord]);
const STRIPE_FILL = cxTable(13, (i) => [st.stripe, i < 12 ? FACET_FILL[i] : st.stripeNone]);
const STRIPE_MORE = cx(st.stripe, st.stripeMore);
const RING = cxTable(36, (i) => [st.ring, RING_AT[Math.floor(i / 12)], FACET_EDGE[i % 12]]);
const RING_MORE = cx(st.ringMore);
/** A line's class: changed, dashed, dotted, lit, faded (32); its arrowhead's: changed, lit, faded (8). Path's lines build the same tables. */
export const lineStyles = (i: number) => [ln.line, !!(i & 1) && ln.changed, !!(i & 2) && ln.dashed, !!(i & 4) && ln.dotted, !!(i & 8) && ln.lit, !!(i & 16) && ln.dim];
export const headStyles = (i: number) => [ln.head, !!(i & 1) && ln.headChanged, !!(i & 2) && ln.headLit, !!(i & 4) && ln.dim];
export const countStyles = (i: number) => [ln.count, !!i && ln.dim];
/** Under the fold, a line's class: its tone (10), dashes (solid, dashed, dotted), lit, dimmed; its arrowhead's: tone, lit, dimmed. */
export const TONE_COUNT = TONES.length;
export const foldLineStyles = (i: number) => {
  const t = Math.floor(i / 12), dash = Math.floor((i % 12) / 4), lit = !!(i & 2), dim = !!(i & 1);
  return [ln.line, toneStroke[TONES[t]!], t === 0 && ln.faint, dash === 1 && ln.dashed, dash === 2 && ln.dotted, lit && (t === 0 ? ln.lit : ln.litKeep), dim && ln.dim];
};
export const foldHeadStyles = (i: number) => {
  const t = Math.floor(i / 4), lit = !!(i & 2), dim = !!(i & 1);
  return [ln.head, toneFill[TONES[t]!], t === 0 && ln.faint, lit && (t === 0 ? ln.headLit : ln.litKeep), dim && ln.dim];
};
const DOTS = cx(st.dots);
const DOT = cxTable(8, (i) => [st.dot, PURPOSE_DOT[i]]);
const DOT_BIG = cxTable(8, (i) => [st.dotBig, PURPOSE_DOT[i]]);
const DOTS_MORE = cx(st.dotsMore);
