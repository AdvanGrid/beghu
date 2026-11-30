// The canvas's controls. The toolbar above it (shared with Path, #184): Lens, Show, Colour by,
// Boxes' two slots, Outlines, the Lines menu, and the no-lines grid's toggle; each a view-wide
// setting in the URL, replacing its history entry (slice 7). Above Path, Boxes is greyed (Path
// draws none) and the no-lines toggle is Path's own row; Path's "N lines hidden by Lines" opens
// the Lines menu. Under the order of actions lens (#185) Show, Colour by, Boxes and Outlines don't
// apply to the canvas (greyed, saying why), and its Lines menu follows the scenario's steps
// (greyed): when each happens, and their kinds. Path, which the lens doesn't draw in, keeps
// listing the code view's parts and lines (the settings' Modules), so above it only Boxes is
// greyed, the Lines menu stays its own and the lens picker says so. The bar under it: ← Back (saying
// what it undoes) and Start over. The zoom bar, floating over the canvas's bottom right: − / + /
// Fit and Fold to groups.
//
// The fold bar (#183), above the steps: under the fold, the trail (All purposes › ● purpose) and
// "Code view at ‹part› ›" for the selected part; in the code view left from the fold, "← Back to
// ‹place›", which returns to the fold as it was.
import * as stylex from "@stylexjs/stylex";
import { createMemo, createSignal, For, onSettled, Show, type Accessor, type Element } from "solid-js";
import type { Edge } from "../../bindings/analysis";
import { colors, fonts, media } from "../../tokens.stylex";
import { useNav } from "../nav";
import { purposesOf, type Place } from "../purposes";
import { PurposeDot } from "../PurposeDot";
import { WHENS } from "../state";
import { scenarioOf, scenarioWhen, stepWhen } from "../order/state";
import { ui } from "../ui";
import { facetsFor, lensHas, LENSES, SHOWS } from "./settings";
import { useCanvas } from "./store";

const WHEN_WORD = { runtime: "Run time", build: "Build", test: "Tests" } as const;
const KINDS = ["call", "data", "event"] as const;
const KIND_WORD = { call: "Calls", data: "Data", event: "Events" } as const;

/** The Lines menu's open state, when its owner opens it too (Path's note). */
export interface MenuOpen {
  open: Accessor<boolean>;
  setOpen: (open: boolean) => void;
}

/** `path`: above Path, whose `lines` open the Lines menu, and whose `counted` lines its counts are of. */
export function Toolbar(props: { path?: boolean; lines?: MenuOpen; counted?: Accessor<readonly Edge[]> }) {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const st = () => c.settings();
  const boxes = (own: string, outside: string) => nav.set("boxes", `${own},${outside}`);
  /** Under the fold, Show and Boxes don't apply: greyed, saying why. Path applies Show, and draws no boxes. */
  const folded = () => !props.path && c.mode().kind === "fold";
  /**
   * Under the order of actions, nothing but the lens and the Lines menu (which follows the steps)
   * applies to the canvas. Path lists the code view's parts and lines under it, as under Modules.
   */
  const order = () => !props.path && nav.state().lens === "order";
  const noBoxes = () => (props.path ? PATH_NO_BOXES : order() ? ORDER_IGNORES : folded() ? BOXES_IGNORED : undefined);
  return (
    <div {...stylex.attrs(s.bar)} role="toolbar" aria-label={props.path ? "What Path lists" : "What the canvas draws"} data-perf={props.path ? "path-toolbar" : "canvas-toolbar"}>
      <Picker label="Lens" perf="lens" value={nav.state().lens === "order" ? "order" : st().lens} hint={props.path && nav.state().lens === "order" ? PATH_ORDER : undefined} onChange={(v) => nav.set("lens", v === "modules" ? undefined : v)}>
        <For each={LENSES}>
          {(l) => (
            <option value={l.id} disabled={l.disabled}>
              {l.name}
              {l.disabled ? " (coming soon)" : ""}
            </option>
          )}
        </For>
      </Picker>
      <Picker label="Show" perf="show" value={st().show} disabled={order() ? ORDER_IGNORES : folded() ? "The fold shows what serves the purpose, the rest in rest blocks" : undefined} onChange={(v) => nav.set("show", v === "all" ? undefined : v)}>
        <For each={SHOWS}>{(x) => <option value={x.id}>{x.name}</option>}</For>
      </Picker>
      <Picker label="Colour by" perf="colour" value={st().colour ?? "change"} disabled={order() ? "The order of actions colours each step by how the PR changed it" : undefined} onChange={(v) => nav.set("colour", v === "change" ? undefined : v)}>
        <option value="change">The change</option>
        <For each={facetsFor(m())}>{(f) => <option value={f.id}>{f.name}</option>}</For>
      </Picker>
      <span {...stylex.attrs(s.group)} role="group" aria-label="Boxes">
        <span {...stylex.attrs(s.label)}>Boxes</span>
        <Picker label="Own parts" perf="boxes-own" small value={st().own ?? "none"} disabled={noBoxes()} onChange={(v) => boxes(v, st().outside ?? "none")}>
          <option value="folder">Folder</option>
          <For each={facetsFor(m(), "inside-")}>{(f) => <option value={f.id}>{f.name}</option>}</For>
          <option value="none">None</option>
        </Picker>
        <Picker label="Outside" perf="boxes-outside" small value={st().outside ?? "none"} disabled={noBoxes()} onChange={(v) => boxes(st().own ?? "none", v)}>
          <For each={facetsFor(m(), "outside-")}>{(f) => <option value={f.id}>{f.name}</option>}</For>
          <option value="none">None</option>
        </Picker>
      </span>
      <Picker label="Outlines" perf="outlines" value={st().outlines ?? "none"} disabled={order() ? ORDER_IGNORES : undefined} onChange={(v) => nav.set("outlines", v === "none" ? undefined : v)}>
        <option value="none">None</option>
        <For each={facetsFor(m())}>{(f) => <option value={f.id}>{f.name}</option>}</For>
      </Picker>
      <Show when={order()} fallback={<LinesMenu open={props.lines} counted={props.counted} />}>
        <StepLines />
      </Show>
      <Show when={!props.path && !order() && (c.scene().lonely.length > 0 || c.showLonely())}>
        <button type="button" {...stylex.attrs(ui.button)} aria-pressed={c.showLonely() ? "true" : "false"} data-perf="show-lonely" onClick={() => c.setShowLonely(!c.showLonely())}>
          {c.showLonely() ? "Hide" : "Show"} {c.scene().lonely.length} {c.scene().lonely.length === 1 ? "part" : "parts"} with no lines
        </button>
      </Show>
    </div>
  );
}

const BOXES_IGNORED = "Boxes are ignored under the purpose's fold; they return when you leave it";
const PATH_NO_BOXES = "Path draws no boxes; they're the canvas's";
const ORDER_IGNORES = "The order of actions draws a scenario's lifelines and steps; this returns with another lens";
const PATH_ORDER = "The order of actions draws in the Canvas tab; Path lists the code view's parts and lines, as under Modules";

/** A picker; `disabled` greys it, saying why; `hint` says what it means here without greying it. */
function Picker(props: { label: string; perf: string; value: string; small?: boolean; disabled?: string; hint?: string; onChange: (v: string) => void; children: Element }) {
  return (
    <label {...stylex.attrs(s.picker, props.disabled !== undefined && s.greyed)} title={props.disabled ?? props.hint}>
      <span {...stylex.attrs(props.small ? s.subLabel : s.label)}>{props.label}</span>
      <select {...stylex.attrs(s.select)} data-perf={`picker-${props.perf}`} value={props.value} disabled={props.disabled !== undefined} onChange={(e) => props.onChange(e.currentTarget.value)}>
        {props.children}
      </select>
    </label>
  );
}

/**
 * The Lines menu: When (run time on, build and test off) and Kind (calls, data, events), each
 * with the connections it draws at this level. Data flow fixes Kind to lines with `data`, shown
 * greyed.
 */
function LinesMenu(props: { open?: MenuOpen; counted?: Accessor<readonly Edge[]> }) {
  const nav = useNav();
  const c = useCanvas();
  const [own, setOwn] = createSignal(false);
  const open = () => (props.open ? props.open.open() : own());
  const setOpen = (v: boolean) => (props.open ? props.open.setOpen(v) : setOwn(v));
  let root!: HTMLDivElement;
  const st = () => c.settings();
  /** The connections a value would draw at this level: the lens's lines with it whose ends are drawn apart (in the no-lines grid too). */
  const counts = createMemo(() => {
    const sc = c.scene();
    const m = nav.model();
    // Counted as drawn with the no-lines grid shown: a line turned on may join a part in it.
    const drawnApart = (e: Edge) => {
      const a = sc.wouldHold(e.from), b = sc.wouldHold(e.to);
      return a !== undefined && b !== undefined && a !== b;
    };
    const es = props.counted ? props.counted() : m.a.edges.filter((e) => lensHas(e, st().lens, m) && drawnApart(e));
    const when = new Map<string, number>(), kind = new Map<string, number>();
    for (const e of es) {
      if (st().lens === "data" || st().lines.kind.has(e.kind)) when.set(e.when, (when.get(e.when) ?? 0) + 1);
      if (st().lines.when.has(e.when)) kind.set(e.kind, (kind.get(e.kind) ?? 0) + 1);
    }
    return { when, kind };
  });
  const toggle = (v: string) => {
    const l = st().lines;
    const on = new Set([...l.when, ...l.kind]);
    if (on.has(v)) on.delete(v);
    else on.add(v);
    nav.set("lines", [...on].join(",") || "none");
  };
  const close = (e: PointerEvent) => {
    if (!root.contains(e.target as Node)) setOpen(false);
  };
  onSettled(() => {
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  });
  const fixed = () => st().lens === "data";
  return (
    <div ref={root} {...stylex.attrs(s.menuRoot)}>
      <button type="button" {...stylex.attrs(ui.button)} aria-expanded={open() ? "true" : "false"} aria-haspopup="true" data-perf="lines-menu" onClick={() => setOpen(!open())}>
        Lines ▾
      </button>
      <Show when={open()}>
        <div {...stylex.attrs(s.menu)} role="group" aria-label="Lines shown" data-perf="lines-when" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
          <div {...stylex.attrs(s.menuHead)}>When</div>
          <For each={WHENS}>
            {(w) => (
              <label {...stylex.attrs(s.check)} data-perf="lines-option" data-value={w}>
                <input type="checkbox" checked={st().lines.when.has(w)} onChange={() => toggle(w)} />
                <span {...stylex.attrs(s.grow)}>{WHEN_WORD[w]}</span>
                <span {...stylex.attrs(s.count)} data-perf="lines-count">{counts().when.get(w) ?? 0}</span>
              </label>
            )}
          </For>
          <div {...stylex.attrs(s.menuHead)}>Kind</div>
          <Show when={fixed()}>
            <p {...stylex.attrs(s.fixed)} data-perf="lines-fixed">
              Data flow draws lines with data only.
            </p>
          </Show>
          <For each={KINDS}>
            {(k) => (
              <label {...stylex.attrs(s.check, fixed() && s.greyed)} data-perf="lines-option" data-value={k} aria-disabled={fixed() ? "true" : undefined}>
                <input type="checkbox" checked={fixed() || st().lines.kind.has(k)} disabled={fixed()} onChange={() => toggle(k)} />
                <span {...stylex.attrs(s.grow)}>{KIND_WORD[k]}</span>
                <span {...stylex.attrs(s.count)} data-perf="lines-count">{counts().kind.get(k) ?? 0}</span>
              </label>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/**
 * The Lines menu under the order of actions (#185): it follows the shown scenario's steps, greyed.
 * When: each step's line's (a step with no line, the scenario's: `build` for a flow a deploy
 * starts, else run time), with the steps at each; Kind: the steps' lines' kinds.
 */
function StepLines() {
  const nav = useNav();
  const [open, setOpen] = createSignal(false);
  let root!: HTMLDivElement;
  const counts = createMemo(() => {
    const m = nav.model();
    const id = scenarioOf(m, nav.state().scenario);
    const sc = id === undefined ? undefined : m.scenarios.get(id);
    const when = new Map<string, number>(), kind = new Map<string, number>();
    sc?.steps.forEach((st, i) => {
      const w = stepWhen(m, sc.id, i);
      when.set(w, (when.get(w) ?? 0) + 1);
      const e = st.edge === undefined || st.edge === null ? undefined : m.edges.get(st.edge);
      if (e) kind.set(e.kind, (kind.get(e.kind) ?? 0) + 1);
    });
    return { when, kind, of: id === undefined ? "runtime" : scenarioWhen(m, id) };
  });
  const close = (e: PointerEvent) => {
    if (!root.contains(e.target as Node)) setOpen(false);
  };
  onSettled(() => {
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  });
  return (
    <div ref={root} {...stylex.attrs(s.menuRoot)}>
      <button type="button" {...stylex.attrs(ui.button)} aria-expanded={open() ? "true" : "false"} aria-haspopup="true" data-perf="lines-menu" onClick={() => setOpen(!open())}>
        Lines ▾
      </button>
      <Show when={open()}>
        <div {...stylex.attrs(s.menu)} role="group" aria-label="Lines shown" data-perf="lines-when" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
          <p {...stylex.attrs(s.fixed)} data-perf="lines-fixed">
            {counts().of === "build" ? "A deploy starts this flow: the order of actions draws its every step, at build time and after." : "The order of actions draws every step of the flow, at run time."}
          </p>
          <div {...stylex.attrs(s.menuHead)}>When</div>
          <For each={WHENS}>
            {(w) => (
              <label {...stylex.attrs(s.check, s.greyed)} data-perf="lines-option" data-value={w} aria-disabled="true">
                <input type="checkbox" checked={(counts().when.get(w) ?? 0) > 0} disabled />
                <span {...stylex.attrs(s.grow)}>{WHEN_WORD[w]}</span>
                <span {...stylex.attrs(s.count)} data-perf="lines-count">{counts().when.get(w) ?? 0}</span>
              </label>
            )}
          </For>
          <div {...stylex.attrs(s.menuHead)}>Kind</div>
          <For each={KINDS}>
            {(k) => (
              <label {...stylex.attrs(s.check, s.greyed)} data-perf="lines-option" data-value={k} aria-disabled="true">
                <input type="checkbox" checked={(counts().kind.get(k) ?? 0) > 0} disabled />
                <span {...stylex.attrs(s.grow)}>{KIND_WORD[k]}</span>
                <span {...stylex.attrs(s.count)} data-perf="lines-count">{counts().kind.get(k) ?? 0}</span>
              </label>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** A place's name: "All purposes", a purpose's, or the unclaimed parts'. */
function placeName(place: Place, name: (id: string) => string, unclaimed: number): string {
  return place.kind === "pr" ? "All purposes" : place.kind === "purpose" ? name(place.id) : `${unclaimed} changed ${unclaimed === 1 ? "part serves" : "parts serve"} no purpose`;
}

/** The fold's trail and the way into the code view, or the way back to the fold from it. */
export function FoldBar() {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const name = (id: string) => p().byId.get(id)?.name ?? id;
  const unclaimed = () => m().a.unclaimed.length;
  /** The selected part, for "Code view at ‹part› ›". */
  const picked = () => {
    const s = nav.sel();
    return s?.kind === "part" && s.ids.length === 1 && m().nodes.has(s.ids[0]!) && m().nodes.get(s.ids[0]!)!.kind !== "system" ? s.ids[0]! : undefined;
  };
  const md = () => c.mode();
  return (
    <Show when={md().kind === "fold" || (md().kind === "code" && (md() as { from?: Place }).from)}>
      <div {...stylex.attrs(s.steps, s.fold)} data-perf="fold-bar">
        <Show
          when={md().kind === "fold" && (md() as { place: Place }).place}
          fallback={
            <>
              <button type="button" {...stylex.attrs(ui.button)} data-perf="back-to-fold" onClick={() => c.backToFold()}>
                ← Back to{" "}
                <Show when={(md() as { from?: Place }).from?.kind === "purpose" && ((md() as { from: { id: string } }).from.id)}>{(id) => <PurposeDot id={id()} />}</Show>
                {placeName((md() as { from: Place }).from, name, unclaimed())}
              </button>
              <span {...stylex.attrs(ui.muted, ui.small)}>The code view, opened down to the part</span>
            </>
          }
        >
          {(place) => (
            <>
              <nav {...stylex.attrs(s.trail)} aria-label="Where the fold stands" data-perf="fold-trail">
                <Show when={place().kind !== "pr"} fallback={<span {...stylex.attrs(s.here)}>All purposes</span>}>
                  <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} onClick={() => nav.select(undefined)}>
                    All purposes
                  </button>
                </Show>
                <Show when={place().kind === "purpose" && (place() as { id: string }).id}>
                  {(id) => (
                    <For each={[...p().ancestors(id()), id()]}>
                      {(x, i) => (
                        <>
                          <span {...stylex.attrs(ui.muted)}> › </span>
                          <Show when={i() < p().ancestors(id()).length} fallback={<span {...stylex.attrs(s.here)}><PurposeDot id={x} />{name(x)}</span>}>
                            <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} onClick={() => nav.select({ kind: "purpose", ids: [x] })}>
                              <PurposeDot id={x} />
                              {name(x)}
                            </button>
                          </Show>
                        </>
                      )}
                    </For>
                  )}
                </Show>
                <Show when={place().kind === "unclaimed"}>
                  <span {...stylex.attrs(ui.muted)}> › </span>
                  <span {...stylex.attrs(s.here)}>{placeName(place(), name, unclaimed())}</span>
                </Show>
              </nav>
              <span {...stylex.attrs(s.grow)} />
              <Show when={picked()}>
                {(id) => (
                  <button type="button" {...stylex.attrs(ui.button)} data-perf="code-view-at" onClick={() => c.codeView(id())}>
                    Code view at {m().nodes.get(id())!.name} ›
                  </button>
                )}
              </Show>
            </>
          )}
        </Show>
      </div>
    </Show>
  );
}

/** ← Back and Start over, above the canvas. */
export function StepBar() {
  const c = useCanvas();
  const last = () => c.history().at(-1);
  return (
    <div {...stylex.attrs(s.steps)} data-perf="canvas-steps">
      <button type="button" {...stylex.attrs(ui.button, s.keep)} disabled={!last()} data-perf="canvas-back" onClick={() => c.back()}>
        ← Back
      </button>
      <span {...stylex.attrs(ui.muted, ui.small, s.undoes)} data-perf="canvas-undoes">
        {last() ? `undoes: ${last()!.what}` : c.mode().kind === "fold" ? "Click selects; double-click opens, or goes to the code view" : "Opens and folds you make can be undone here"}
      </span>
      <span {...stylex.attrs(s.grow)} />
      <button type="button" {...stylex.attrs(ui.button, s.keep)} disabled={c.atStart()} data-perf="canvas-start-over" onClick={() => c.startOver()}>
        Start over
      </button>
    </div>
  );
}

/** − / + / Fit and Fold to groups, over the canvas's bottom right. */
export function ZoomBar(props: { zoom: () => number; zoomBy: (f: number) => void; fit: () => void }) {
  const c = useCanvas();
  return (
    <div {...stylex.attrs(s.zoom)} data-chrome="" data-perf="zoom-bar" onPointerDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <button type="button" {...stylex.attrs(ui.button, s.zoomButton)} aria-label="Zoom out" data-perf="zoom-out" onClick={() => props.zoomBy(0.8)}>
        −
      </button>
      <span {...stylex.attrs(s.zoomText)} data-perf="zoom-level">
        {Math.round(props.zoom() * 100)}%
      </span>
      <button type="button" {...stylex.attrs(ui.button, s.zoomButton)} aria-label="Zoom in" data-perf="zoom-in" onClick={() => props.zoomBy(1.25)}>
        +
      </button>
      <button type="button" {...stylex.attrs(ui.button)} data-perf="zoom-fit" onClick={() => props.fit()}>
        Fit
      </button>
      <button type="button" {...stylex.attrs(ui.button)} data-perf="fold-to-groups" onClick={() => c.foldToGroups()}>
        Fold to groups
      </button>
    </div>
  );
}

const s = stylex.create({
  bar: {
    paddingBlock: 6,
    paddingInline: 12,
    alignItems: "center",
    backgroundColor: colors.bg,
    columnGap: 12,
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    fontFamily: fonts.ui,
    rowGap: 6,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
  },
  picker: { gap: 5, alignItems: "center", display: "inline-flex", },
  label: { color: colors.muted, fontSize: 11.5, fontWeight: 600 },
  subLabel: { color: colors.muted, fontSize: 11 },
  // A phone's drawer (#186) is narrower than a group of pickers: it wraps there.
  group: { gap: 8, alignItems: "center", display: "inline-flex", flexWrap: { default: "nowrap", [media.phone]: "wrap" }, maxWidth: "100%" },
  select: {
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    backgroundColor: colors.bg,
    color: colors.fg,
    fontFamily: fonts.ui,
    fontSize: 12,
    height: 24,
    maxWidth: 210,
  },
  menuRoot: { position: "relative" },
  menu: {
    borderColor: colors.line,
    borderRadius: 8,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 2,
    paddingBlock: 8,
    paddingInline: 10,
    backgroundColor: colors.pop,
    boxShadow: `0 6px 20px ${colors.popShadow}`,
    display: "flex",
    flexDirection: "column",
    position: "absolute",
    zIndex: 30,
    left: 0,
    minWidth: 220,
    top: 30,
  },
  menuHead: { color: colors.muted, fontSize: 11, fontWeight: 650, letterSpacing: "0.04em", textTransform: "uppercase", marginTop: 4, },
  check: { gap: 6, paddingBlock: 2, alignItems: "center", cursor: "pointer", display: "flex", fontSize: 12.5, },
  greyed: { color: colors.muted, cursor: "default", opacity: 0.6 },
  grow: { flexGrow: 1 },
  count: { color: colors.muted, fontSize: 11.5, fontVariantNumeric: "tabular-nums" },
  fixed: { margin: 0, color: colors.muted, fontSize: 11.5, },
  steps: {
    gap: 8,
    paddingBlock: 4,
    paddingInline: 12,
    alignItems: "center",
    backgroundColor: colors.bg,
    display: "flex",
    flexShrink: 0,
    fontFamily: fonts.ui,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
  },
  undoes: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  fold: { fontSize: 12.5, minHeight: 32 },
  keep: { flexShrink: 0, whiteSpace: "nowrap" },
  trail: { overflow: "hidden", alignItems: "baseline", columnGap: 2, display: "flex", flexWrap: "wrap", minWidth: 0, },
  here: { fontWeight: 650 },
  zoom: {
    padding: 4,
    borderColor: colors.line,
    borderRadius: 8,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 4,
    alignItems: "center",
    backgroundColor: colors.pop,
    boxShadow: `0 4px 14px ${colors.popShadow}`,
    display: "flex",
    fontFamily: fonts.ui,
    position: "absolute",
    zIndex: 20,
    bottom: 12,
    right: 12,
  },
  zoomButton: { width: 26 },
  zoomText: { color: colors.muted, fontSize: 11.5, fontVariantNumeric: "tabular-nums", textAlign: "center", width: 40 },
});
