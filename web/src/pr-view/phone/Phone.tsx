// The PR view on a page (#186 and #261, ../../pages.ts; its own chunk, View.tsx loads it): one
// screen. The canvas fills the area under the top bar as a map (Map.tsx), starting folded to
// groups, with a drawer over it holding two tabs: Elements (Path's column for whatever is picked,
// Elements.tsx) and Details (the desktop panel for the selection, ending with a folded "Drawn as":
// the hover card's content). There are no Canvas, Path and Order tabs: the drawer's View section
// switches the map between Blocks and the order of actions (#219 §5, Elements.tsx), setting
// `tab=order` as the desktop's Order tab does, a new history entry; a step picked anywhere shows
// it, as on desktop.
//
// - The top bar: "← Back" while there's a step to go back to; the PR's number, always, leading to
//   its panel (as the desktop's top bar's ← does; "← #‹n›" while there's no Back); and a title
//   naming what the drawer shows: the whole system, a purpose, a block, a part, or "Inside ‹part›".
// - The drawer: about 150 px, half the screen, or nearly full. It drags by its handle or its tabs
//   (a press on a tab becomes a drag once the finger moves; a still tap switches tabs); a tap on
//   the handle toggles between 150 px and half; a pick opens it to at least half. Picking on the
//   map keeps the tab, so the drawer follows the map in both.
// - What the drawer shows: the selection, and the block it's about. An open part shown as a block
//   ("Inside ‹part›", from Open inside or a tap on its frame) is the phone's own; while a line is
//   picked (its chip), Elements keeps showing what it showed, the chip lit.
// - Every step is a browser history entry (View.tsx `PhoneSteps`; nav.ts's rules, the desktop's
//   too since #219): a pick (map or list), opening or folding a block, Open inside, Up, a jump to
//   Details (a line's chip, a part's Details button), and a purpose fold (`at=`, as on desktop).
//   Each entry keeps the map's view, the tab and what the drawer was about, so Back (the phone's
//   or the top bar's) restores them with the canvas (and Order's pills). The settings (lens,
//   Show, Colour by, Lines)
//   aren't steps, nor is switching tabs by hand. A double tap that
//   opens inside a part is one step with the pick its first tap made: Back goes to before both.
// - The crumb (#219 §3, Crumb.tsx): one line at the top of the drawer, above its tabs, the view's
//   one way up (Scope › Focus) as on desktop, truncated from the left, its last crumb always shown.
//   The top bar's title stays, naming what the drawer is about; the map's "↑ Up to ‹parent›" for
//   "Inside ‹part›" stays too (Map.tsx): it's the drawer's own view of a block, not the focus.
// - The drawer's tabs are ARIA tabs (one tab stop, the arrow keys, Home and End switch), over one
//   tab panel; its handle says whether the drawer is up past its peek (`aria-expanded`). Its
//   foot keeps clear of a phone's home indicator (`env(safe-area-inset-bottom)`).
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, untrack, type Accessor } from "solid-js";
import { useLocation } from "@solidjs/router";
import type { IssueDetail } from "../../api";
import type { Graph } from "../../analysis";
import { parseAt } from "../../at";
import { touch } from "../../keys";
import { colors, fonts } from "../../tokens.stylex";
import { Canvas, DOUBLE_MS, type View } from "../canvas/Canvas";
import { CrumbRow } from "../Crumb";
import { useCanvas } from "../canvas/store";
import { part, useNav } from "../nav";
import { Panel } from "../Panel";
import { purposesOf } from "../purposes";
import { sameSel, type Sel } from "../state";
import type { Analysed } from "../Analysed";
import type { PhoneSteps } from "../Explorers";
import { Elements, subjectTitle, type Subject } from "./Elements";
import { DrawnAsFold } from "./DrawnAs";
import { createMap } from "./Map";

export type Tab = "elements" | "details";
const TABS: readonly Tab[] = ["elements", "details"];

/** The drawer's heights (px): its peek, and how much of the map nearly full leaves. */
const PEEK = 150;
const KEEP = 56;

/** What the phone's controls do: the steps a tap or a row makes, and the drawer's state. */
export interface PhoneCtl {
  tab: Accessor<Tab>;
  setTab: (t: Tab) => void;
  /** The drawer's height (px), and the map's height above it. */
  drawer: Accessor<number>;
  /** The open part the drawer shows as a block ("Inside ‹part›"), if it does. */
  inside: Accessor<string | undefined>;
  subject: Accessor<Subject>;
  /** A pick, on the map or in a list: a step; the drawer opens to at least half. */
  pick: (sel: Sel | undefined) => void;
  /** Opens a folded block (a group, or a part's frame) in place, the drawer showing it: a step. */
  openBlock: (id: string) => void;
  /** Folds an open block, dropping the picks inside it: a step. */
  foldBlock: (id: string) => void;
  /** Shows an open block in the drawer: a step. */
  showBlock: (id: string) => void;
  /**
   * Opens a part with parts inside in place, the drawer showing its inside: a step. A double
   * tap's (`double`) joins the step its first tap's pick of the part made, if it made one.
   */
  openInside: (part: string, double?: boolean) => void;
  /** Out one level from the part the drawer is inside, picking it: a step. */
  up: () => void;
  /** What the drawer is inside of, and its name and the name of what Up goes out to. */
  upTo: Accessor<{ part: string; to: string } | undefined>;
  /** A jump to Details for `sel`: a step. */
  details: (sel: Sel) => void;
  /** The view starts over at its starting state for the place: a step. */
  startOver: () => void;
}

/** What one of the phone's history entries keeps of the map and the drawer. */
interface Kept {
  view?: View;
  tab: Tab;
  inside?: string;
  kept?: Subject;
}

/** The drawer as it was. */
type Left = Pick<Kept, "tab" | "inside" | "kept"> & { height: number };

/**
 * The phone's view. `Analysed` is the view's (Analysed.tsx), handed over rather than imported, so
 * this chunk imports nothing back from the view's.
 */
export function Phone(props: { steps: PhoneSteps; where: string; graph: Accessor<Graph>; detail: Accessor<IssueDetail>; note?: string; dismiss: () => void; Analysed: typeof Analysed }) {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const location = useLocation<{ back?: string }>();
  // A window that comes back to this layout finds the drawer as it left it.
  const left = untrack(() => props.steps.left.drawer) as Left | undefined;
  const [tab, setTab] = createSignal<Tab>(left?.tab ?? "elements");
  const [inside, setInside] = createSignal<string | undefined>(left?.inside);
  const [room, setRoom] = createSignal(0);
  const [height, setHeight] = createSignal(left?.height ?? 0);
  const [dragging, setDragging] = createSignal(false);
  /** What the drawer is about while a line is picked: what it was about before. */
  const [kept, setKept] = createSignal<Subject | undefined>(left?.kept);
  onCleanup(() => untrack(() => (props.steps.left.drawer = { tab: tab(), inside: inside(), kept: kept(), height: height() } satisfies Left)));

  const half = () => Math.round(room() * 0.5);
  const full = () => Math.max(half(), room() - KEEP);
  const drawer = () => height() || half();
  const atLeastHalf = () => setHeight((h) => Math.max(h || half(), half()));

  const subject = createMemo((): Subject => {
    const s = nav.sel();
    const ins = inside();
    if (s === undefined) return { kind: "pr" };
    if (s.kind === "line") return kept() ?? { kind: "other", sel: s };
    if (s.kind === "purpose" && s.ids.length === 1) return { kind: "purpose", id: s.ids[0]! };
    if (s.kind === "unclaimed") return { kind: "unclaimed" };
    if (s.kind === "group") return { kind: "group", id: s.id };
    if (s.kind === "part" && s.ids.length === 1) return ins === s.ids[0] ? { kind: "inside", id: ins } : { kind: "part", id: s.ids[0]! };
    return { kind: "other", sel: s };
  });
  // What the drawer was about before a line was picked stays its subject while the line is.
  createEffect(subject, (sub) => {
    if (nav.sel()?.kind !== "line") setKept(sub);
  });
  // An "Inside" goes when its part isn't the selection (a line picked from it aside), or isn't open.
  createEffect(
    () => {
      const x = inside();
      const sel = nav.sel();
      if (x === undefined || sel?.kind === "line") return false;
      return !(sel?.kind === "part" && sel.ids.length === 1 && sel.ids[0] === x) || !c.state().open.has(x);
    },
    (gone) => {
      if (gone) setInside(undefined);
    },
  );

  const map = createMap({
    ctl: () => ctl,
    drawer,
  });

  /** The last pick a tap or a row made a step of: its part, and when. */
  let picked: { id: string; at: number } | undefined;
  /** Makes what follows a step of its own, the drawer opening to at least half. */
  const step = () => {
    picked = undefined;
    props.steps.step();
    atLeastHalf();
  };
  const sc = () => c.scene();
  /** The selection an item stands for: its part, its group, a rest block's part. */
  const selOfItem = (id: string): Sel | undefined => {
    const it = sc().items.get(id);
    if (!it) return undefined;
    if (it.node) return part(it.node.id);
    if (it.group) return { kind: "group", id: it.group.id };
    if (it.rest) return part(it.rest.of);
    const frame = it.parent === undefined ? undefined : sc().items.get(it.parent);
    return frame?.node ? part(frame.node.id) : undefined;
  };
  /** Focuses `s`; nothing (an item that stands for no part or group) is the focus back to the scope, never the PR. */
  const focusOn = (s: Sel | undefined) => (s ? nav.select(s) : nav.clear());
  /** Whether the selection is drawn inside item `id` (not the item itself). */
  const selInside = (id: string) => {
    const s = nav.sel();
    const nodes = s?.kind === "part" ? s.ids : s?.kind === "line" ? s.ids.flatMap((e) => [m().edges.get(e)?.from ?? "", m().edges.get(e)?.to ?? ""]) : [];
    return nodes.some((n) => {
      for (let x = sc().holder(n); x !== undefined; x = sc().items.get(x)?.parent) if (x === id) return n !== id;
      const it = sc().items.get(id);
      return it?.node ? m().within(n, it.node.id) && n !== it.node.id : !!it?.group?.members.some((top) => m().within(n, top));
    });
  };

  const ctl: PhoneCtl = {
    tab,
    setTab,
    drawer,
    inside,
    subject,
    pick(sel) {
      if (sameSel(sel, untrack(nav.sel)) && untrack(inside) === undefined) {
        atLeastHalf();
        return map.centre();
      }
      step();
      setInside(undefined);
      nav.select(sel);
      if (sel?.kind === "part" && sel.ids.length === 1) picked = { id: sel.ids[0]!, at: performance.now() };
      map.want({ kind: "centre" });
    },
    openBlock(id) {
      step();
      setInside(undefined);
      c.open(id, id);
      focusOn(selOfItem(id));
      map.want({ kind: "fit", id });
    },
    foldBlock(id) {
      step();
      const dropping = selInside(id);
      const it = sc().items.get(id);
      if (it?.node && untrack(inside) === it.node.id) setInside(undefined);
      else if (untrack(inside) !== undefined && it?.node && m().within(untrack(inside)!, it.node.id)) setInside(undefined);
      c.fold(id);
      if (dropping) focusOn(selOfItem(id));
      map.want({ kind: "centre" });
    },
    showBlock(id) {
      const it = sc().items.get(id);
      const s = selOfItem(id);
      if (it?.node) {
        if (untrack(inside) === it.node.id && sameSel(s, untrack(nav.sel))) return atLeastHalf();
        step();
        setInside(it.node.id);
        nav.select(s);
        return;
      }
      if (sameSel(s, untrack(nav.sel))) return atLeastHalf();
      step();
      setInside(undefined);
      focusOn(s);
    },
    openInside(id, double = false) {
      // The double tap's first tap picked the part, a step of its own just now: this is that
      // step's too (the selection doesn't change, so the URL doesn't), and Back goes to before it.
      const joins = double && picked?.id === id && performance.now() - picked.at < 2 * DOUBLE_MS;
      if (joins) atLeastHalf();
      else step();
      if (joins) c.inEntry(() => c.open(id, id));
      else c.open(id, id);
      setInside(id);
      nav.select(part(id));
      map.want({ kind: "fit", id });
    },
    up() {
      const u = untrack(ctl.upTo);
      if (!u) return;
      step();
      setInside(undefined);
      c.fold(u.part);
      nav.select(part(u.part));
      map.want({ kind: "centre" });
    },
    upTo: createMemo(() => {
      // Inside a part: the open part frame the drawer is about, or the nearest one round the pick.
      const s = nav.sel();
      const at = inside() ?? (s?.kind === "part" && s.ids.length === 1 ? s.ids[0] : undefined);
      if (at === undefined) return undefined;
      const scene = sc();
      let x = scene.holder(at);
      // A closed part: from the frame it's drawn in.
      if (x !== undefined && scene.items.get(x)?.kind !== "frame") x = scene.items.get(x)?.parent;
      while (x !== undefined && !(scene.items.get(x)?.kind === "frame" && scene.items.get(x)?.node)) x = scene.items.get(x)?.parent;
      const frame = x === undefined ? undefined : scene.items.get(x);
      if (!frame?.node) return undefined;
      const out = frame.parent === undefined ? undefined : scene.items.get(frame.parent);
      return { part: frame.node.id, to: out?.node ? m().name(out.node.id) : (out?.group?.title ?? "the map") };
    }),
    details(sel) {
      step();
      nav.select(sel);
      setTab("details");
    },
    startOver() {
      if (c.atStart()) return;
      step();
      setInside(undefined);
      c.startOver();
      map.want({ kind: "all" });
    },
  };

  // Each history entry keeps the map's view, the tab and what the drawer was about.
  onSettled(() =>
    props.steps.keep({
      snap: (): Kept => ({ view: map.view(), tab: untrack(tab), inside: untrack(inside), kept: untrack(kept) }),
      restore: (k) => {
        const x = k as Kept | undefined;
        if (!x) return;
        setTab(x.tab);
        setInside(x.inside);
        setKept(x.kept);
        map.restore(x.view);
      },
    }),
  );

  // What the drawer shows changing (another subject, or tab) starts its list at the top.
  let body!: HTMLDivElement;
  createEffect(
    () => [subject(), tab()] as const,
    () => {
      if (body) body.scrollTop = 0;
    },
  );

  // The drawer's room: the area under the top bar.
  let area!: HTMLDivElement;
  onSettled(() => {
    const ro = new ResizeObserver(() => setRoom(area.clientHeight));
    ro.observe(area);
    setRoom(area.clientHeight);
    return () => ro.disconnect();
  });
  // A height dragged past the room (the phone turned) comes back inside it.
  createEffect(room, (r) => {
    if (r > 0 && untrack(height) > full()) setHeight(full());
  });

  // The drawer drags by its handle and its tabs; a press on a tab becomes a drag only once it moves.
  let drag: { y: number; h: number; moved: boolean; id: number } | undefined;
  let swallow = false;
  const snapTo = (x: number) => [PEEK, half(), full()].reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));
  const end = () => {
    if (!drag) return;
    setDragging(false);
    swallow = drag.moved;
    if (drag.moved) setHeight(snapTo(drawer()));
    drag = undefined;
  };
  const grip = {
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      drag = { y: e.clientY, h: drawer(), moved: false, id: e.pointerId };
      swallow = false;
    },
    onPointerMove: (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved && Math.abs(e.clientY - drag.y) > 6) {
        drag.moved = true;
        setDragging(true);
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
      }
      if (drag.moved) setHeight(Math.max(60, Math.min(full(), drag.h - (e.clientY - drag.y))));
    },
    onPointerUp: end,
    onPointerCancel: end,
    onClickCapture: (e: MouseEvent) => {
      if (!swallow) return;
      swallow = false;
      e.stopPropagation();
      e.preventDefault();
    },
  };
  /** A tap on the handle: between the peek and half. */
  const toggle = () => setHeight(drawer() <= PEEK + 4 ? half() : PEEK);
  const switchTab = (t: Tab) => {
    setTab(t);
    atLeastHalf();
  };
  /** The tabs' keys: the arrows, Home and End move to a tab, switching to it. */
  const roam = (e: KeyboardEvent) => {
    const at = TABS.indexOf(tab());
    const to = e.key === "ArrowRight" ? (at + 1) % TABS.length : e.key === "ArrowLeft" ? (at + TABS.length - 1) % TABS.length : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
    if (to < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    switchTab(TABS[to]!);
    document.getElementById(`phone-tab-${TABS[to]!}`)?.focus();
  };

  // The keys of a PR's tabs, by place: the pages the view has. (Files, the first, comes with its page.)
  touch("prTab2", () => nav.tab("canvas"), undefined, "Map as blocks");
  touch("prTab3", () => switchTab("elements"), undefined, "Elements");
  touch("prTab4", () => nav.tab("order"), undefined, "Map as order of actions");

  const title = createMemo(() => subjectTitle(m(), purposesOf(m()), sc(), subject()));
  const pr = () => parseAt(props.where);
  const prHref = () => location.state?.back ?? `/${pr()?.owner}/${pr()?.repo}/pull/${pr()?.number}`;

  return (
    <div {...stylex.attrs(s.phone)} data-perf="phone">
      <header {...stylex.attrs(s.bar)} data-perf="phone-bar">
        <Show when={props.steps.canBack()}>
          <button type="button" {...stylex.attrs(s.back, s.backButton)} data-perf="phone-back" onClick={() => history.back()}>
            ← Back
          </button>
        </Show>
        <a href={prHref()} {...stylex.attrs(s.back, props.steps.canBack() && s.prQuiet)} aria-label={`Back to ${pr()?.repo}#${pr()?.number}`} data-perf="phone-pr">
          {props.steps.canBack() ? "" : "← "}#{pr()?.number}
        </a>
        <span {...stylex.attrs(s.title)} data-perf="phone-title" title={title()}>
          {title()}
        </span>
      </header>
      <div ref={area} {...stylex.attrs(s.area)} style={{ "--drawer-h": `${drawer()}px` }}>
        <Canvas map={map.hooks} />
        <section
          {...stylex.attrs(s.drawer, height() === 0 && s.atHalf, dragging() && s.dragging)}
          aria-label="Drawer"
          data-perf="phone-drawer"
          data-height={String(drawer())}
        >
          {/* A button, so iOS Safari sends its tap a click. */}
          <button
            type="button"
            {...stylex.attrs(s.grip)}
            {...grip}
            onClick={() => (swallow ? (swallow = false) : toggle())}
            data-perf="phone-grip"
            aria-label="Drawer height"
            aria-expanded={drawer() > PEEK + 4 ? "true" : "false"}
          >
            <span {...stylex.attrs(s.gripBar)} />
          </button>
          <CrumbRow phone />
          <div {...stylex.attrs(s.tabs)} {...grip} role="tablist" aria-label="What the drawer shows" onKeyDown={roam}>
            <For each={TABS}>
              {(t) => (
                <button
                  type="button"
                  role="tab"
                  id={`phone-tab-${t}`}
                  aria-controls="phone-tab-panel"
                  aria-selected={tab() === t ? "true" : "false"}
                  tabindex={tab() === t ? 0 : -1}
                  {...stylex.attrs(s.tab, tab() === t && s.tabOn)}
                  data-perf={`phone-tab-${t}`}
                  onClick={() => switchTab(t)}
                >
                  {t === "elements" ? "Elements" : "Details"}
                </button>
              )}
            </For>
          </div>
          <div ref={body} {...stylex.attrs(s.body)} role="tabpanel" id="phone-tab-panel" aria-labelledby={`phone-tab-${tab()}`} data-perf="phone-drawer-body">
            <Show when={tab() === "elements"}>
              <Elements ctl={ctl} graph={props.graph} detail={props.detail} Analysed={props.Analysed} />
            </Show>
            <Show when={tab() === "details"}>
              <Panel note={props.note} dismiss={props.dismiss} />
              <DrawnAsFold />
            </Show>
          </div>
        </section>
      </div>
    </div>
  );
}

const s = stylex.create({
  // `manipulation`: no double-tap zoom of the page, so a double tap is the map's (and no 300 ms
  // wait for it on the drawer's buttons).
  phone: { display: "flex", flexDirection: "column", flexGrow: 1, touchAction: "manipulation", minHeight: 0, minWidth: 0 },
  bar: {
    gap: 10,
    paddingInline: 12,
    alignItems: "center",
    backgroundColor: colors.bg,
    display: "flex",
    flexShrink: 0,
    fontFamily: fonts.ui,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: 44,
  },
  back: {
    textDecoration: "none",
    color: colors.accent,
    flexShrink: 0,
    fontSize: 14,
    whiteSpace: "nowrap",
  },
  backButton: { borderWidth: 0, paddingBlock: 8, paddingInline: 0, backgroundColor: "transparent", cursor: "pointer", fontFamily: fonts.ui },
  prQuiet: { color: colors.muted, fontSize: 13 },
  title: { overflow: "hidden", fontSize: 15, fontWeight: 650, textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  area: { flexGrow: 1, position: "relative", minHeight: 0 },
  drawer: {
    transition: { default: "height 220ms cubic-bezier(0.4, 0, 0.2, 1)", "@media (prefers-reduced-motion: reduce)": "none" },
    backgroundColor: colors.bg,
    boxShadow: `0 -6px 20px ${colors.popShadow}`,
    display: "flex",
    flexDirection: "column",
    fontFamily: fonts.ui,
    position: "absolute",
    zIndex: 40,
    borderTopColor: colors.line,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderTopStyle: "solid",
    borderTopWidth: 1,
    bottom: 0,
    height: "var(--drawer-h)",
    left: 0,
    right: 0,
  },
  // At half by CSS until a height is set: the room is measured after the first layout, and a first
  // height from 0 would glide up on every load.
  atHalf: { height: "50%" },
  dragging: { transition: "none" },
  grip: { padding: 0, borderWidth: 0, alignItems: "center", backgroundColor: "transparent", cursor: "grab", display: "flex", flexShrink: 0, justifyContent: "center", touchAction: "none", height: 22, width: "100%", },
  gripBar: { borderRadius: 3, backgroundColor: colors.line, height: 5, width: 40 },
  tabs: {
    gap: 4,
    paddingInline: 12,
    display: "flex",
    flexShrink: 0,
    touchAction: "none",
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
  },
  tab: {
    borderWidth: 0,
    paddingBlock: 9,
    paddingInline: 12,
    backgroundColor: "transparent",
    color: colors.muted,
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontSize: 14,
    fontWeight: 600,
    borderBottomColor: "transparent",
    borderBottomStyle: "solid",
    borderBottomWidth: 2,
  },
  tabOn: { color: colors.fg, borderBottomColor: colors.accent, },
  body: { overscrollBehavior: "contain", flexGrow: 1, minHeight: 0, overflowY: "auto", paddingBottom: "env(safe-area-inset-bottom)" },
});
