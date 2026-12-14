// The phone's Elements tab (#186): Path's column for whatever the drawer is about. The way up is
// the drawer's crumb above its tabs (#219 §3, Phone.tsx, Crumb.tsx), not a trail of its own.
//
// - Nothing picked (the PR): the blocks (layout A's columns), each with its parts; a block's
//   heading opens it on the map. Then "View": the lens, Show, Colour by, the Lines menu (the
//   canvas's toolbar) and Start over, and when the analysis was made.
// - A purpose or the unclaimed parts: Path's first column (its stops in walk order, then "N more
//   parts serve it"), then "View".
// - A block (a group, or an open part shown as "Inside ‹part›"): its parts, its lines to other
//   blocks, and "Fold it on the map" (or "Open it on the map", folded).
// - A part: Details and Open inside, then "Uses or sends to" and "Uses it or sends to it": each
//   line a row, the part at its far end with the line's chip and "Go ›". The chip is the line:
//   it opens the line's details in the Details tab and lights its whole route on the map; Go ›
//   (and the row) moves to the far end.
// - Anything else (a conflict, a step, a boundary): Path's first column for it, its parts.
// - "View" ends the PR's and a purpose's lists always, and every other list whenever there's
//   something to start over from (an open, a fold, anything the map isn't at its start for this
//   place), so Start over is never a trip back to the PR away. At the start its button is
//   disabled, saying why.
// - "View" starts with the map's switch, "Map: Blocks | Order of actions" (#219 §5: the phone's
//   stand-in for the desktop's Canvas and Order tabs), setting `tab`, a new history entry. Under
//   the order of actions the map draws the scenarios, not the blocks: what acts on the blocks'
//   drawing goes (the PR's blocks, "Open it on the map" and "Fold it on the map", Open inside, and
//   View's toolbar and Start over), leaving the picks (which the Details tab follows) and the
//   switch back.
import * as stylex from "@stylexjs/stylex";
import { createMemo, createSignal, Errored, For, Loading, Match, Show, Switch, type Accessor } from "solid-js";
import type { Edge } from "../../bindings/analysis";
import type { IssueDetail } from "../../api";
import type { Graph } from "../../analysis";
import { colors, fonts, graph } from "../../tokens.stylex";
import { Toolbar } from "../canvas/Bars";
import { changeKey, CHANGE_WORD, kindWord, type ChangeKey } from "../canvas/look";
import { COLUMNS, type Scene } from "../canvas/scene";
import { shownEdges } from "../canvas/settings";
import { useCanvas } from "../canvas/store";
import { columnGroup } from "../layout/graph";
import type { Model } from "../model";
import { part, useNav } from "../nav";
import { drawnFolders } from "../Panel";
import { PurposeDot } from "../PurposeDot";
import { purposesOf, type Purposes } from "../purposes";
import { pathOf, type PLine, type Row } from "../path/columns";
import { rootOf, type Trail } from "../path/trail";
import { sameSel, type Sel } from "../state";
import type { Analysed } from "../Analysed";
import type { PhoneCtl } from "./Phone";

/** What the drawer is about. */
export type Subject =
  | { kind: "pr" }
  | { kind: "purpose"; id: string }
  | { kind: "unclaimed" }
  | { kind: "group"; id: string }
  | { kind: "inside"; id: string }
  | { kind: "part"; id: string }
  | { kind: "other"; sel: Sel };

/** The top bar's title for what the drawer is about. */
export function subjectTitle(m: Model, p: Purposes, sc: Scene, x: Subject): string {
  switch (x.kind) {
    case "pr":
      return "Whole system";
    case "purpose":
      return p.byId.get(x.id)?.name ?? "Purpose";
    case "unclaimed":
      return "Serving no purpose";
    case "group":
      return sc.groups.get(x.id)?.title ?? "Block";
    case "inside":
      return `Inside ${m.name(x.id)}`;
    case "part":
      return m.name(x.id);
    case "other": {
      const s = x.sel;
      if (s.kind === "line") return s.ids.length === 1 ? lineName(m, s.ids[0]!) : `${s.ids.length} connections`;
      if (s.kind === "part" || s.kind === "purpose") return `${s.ids.length} ${s.kind === "part" ? "parts" : "purposes"}`;
      if (s.kind === "conflict") return "Conflict";
      if (s.kind === "step") return `Step ${s.n}`;
      if (s.kind === "boundary") return m.boundaries.get(s.id)?.name ?? "Boundary";
      return "Selection";
    }
  }
}

const lineName = (m: Model, id: string) => {
  const e = m.edges.get(id);
  return e ? `${m.name(e.from)} → ${m.name(e.to)}` : "1 connection";
};

/** The selection a drawn item stands for: its part, its group, a rest block's part (under the fold, the frame's). */
export function selOfItem(sc: Scene, id: string): Sel | undefined {
  const it = sc.items.get(id);
  if (!it) return undefined;
  if (it.node) return part(it.node.id);
  if (it.group) return { kind: "group", id: it.group.id };
  if (it.rest) return part(it.rest.of);
  const frame = it.parent === undefined ? undefined : sc.items.get(it.parent);
  return frame?.node ? part(frame.node.id) : undefined;
}

export function Elements(props: { ctl: PhoneCtl; graph: Accessor<Graph>; detail: Accessor<IssueDetail>; Analysed: typeof Analysed }) {
  const nav = useNav();
  const sub = () => props.ctl.subject();
  const c = useCanvas();
  const view = () => <ViewSection ctl={props.ctl} graph={props.graph} detail={props.detail} Analysed={props.Analysed} />;
  const order = () => nav.state().tab === "order";
  /** View under any other list, while there's something to start over from. */
  const viewIfMoved = () => <Show when={!c.atStart()}>{view()}</Show>;
  return (
    <div {...stylex.attrs(s.list)} data-perf="phone-elements" data-level={sub().kind}>
      <Switch>
        <Match when={sub().kind === "pr"}>
          <Show when={!order()}>
            <Blocks ctl={props.ctl} />
          </Show>
          {view()}
        </Match>
        <Match when={sub().kind === "purpose" || sub().kind === "unclaimed"}>
          <FirstColumn ctl={props.ctl} sel={sub().kind === "purpose" ? { kind: "purpose", ids: [(sub() as { id: string }).id] } : { kind: "unclaimed" }} />
          {view()}
        </Match>
        <Match when={(sub().kind === "group" || sub().kind === "inside") && (sub() as { id: string }).id} keyed>
          {(id) => (
            <>
              <BlockList ctl={props.ctl} id={id} inside={sub().kind === "inside"} />
              {viewIfMoved()}
            </>
          )}
        </Match>
        <Match when={sub().kind === "part" && (sub() as { id: string }).id} keyed>
          {(id) => (
            <>
              <PartList ctl={props.ctl} id={id} />
              {viewIfMoved()}
            </>
          )}
        </Match>
        <Match when={sub().kind === "other" && (sub() as { sel: Sel }).sel}>
          {(sel) => (
            <>
              <FirstColumn ctl={props.ctl} sel={sel()} />
              {viewIfMoved()}
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}

/** Path's columns for a trail, as Path reads them. */
function usePath() {
  const nav = useNav();
  const c = useCanvas();
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  const columns = (trail: Trail) =>
    pathOf({
      m: nav.model(),
      s: c.settings(),
      p: purposesOf(nav.model()),
      trail,
      group: (id) => c.scene().groups.get(id),
      opened: opened(),
      showLonely: c.showLonely(),
      folders: (n) => drawnFolders(nav.model(), n).length,
    }).columns;
  const toggle = (key: string) => setOpened((o) => (o.has(key) ? new Set([...o].filter((k) => k !== key)) : new Set([...o, key])));
  return { columns, opened, toggle };
}

/** The PR: layout A's columns, each a block heading over its parts. */
function Blocks(props: { ctl: PhoneCtl }) {
  const c = useCanvas();
  const columns = createMemo(() =>
    COLUMNS.map((col) => c.scene().groups.get(columnGroup(col)))
      .filter((g) => g !== undefined)
      .map((g) => g!),
  );
  const heading = (id: string) => {
    const it = c.scene().items.get(id);
    if (it?.folded || !it) props.ctl.openBlock(id);
    else props.ctl.showBlock(id);
  };
  return (
    <For each={columns()}>
      {(g) => (
        <>
          <button type="button" {...stylex.attrs(s.heading)} data-perf="phone-block-heading" data-id={g.id} onClick={() => heading(g.id)}>
            <span>
              {g.title} ({g.members.length})
            </span>
            <span {...stylex.attrs(s.headingGo)}>{c.scene().items.get(g.id)?.folded ? "open on the map ›" : "show ›"}</span>
          </button>
          <For each={g.members}>{(id) => <PartRow ctl={props.ctl} id={id} />}</For>
        </>
      )}
    </For>
  );
}

/** Path's first column for `sel`: a purpose's stops, the unclaimed parts, a selection's parts. */
function FirstColumn(props: { ctl: PhoneCtl; sel: Sel }) {
  const path = usePath();
  const rows = createMemo(() => path.columns({ root: rootOf(props.sel), picks: [] })[0]?.rows ?? []);
  return <Rows ctl={props.ctl} rows={rows()} toggle={path.toggle} />;
}

function Rows(props: { ctl: PhoneCtl; rows: readonly Row[]; toggle: (key: string) => void }) {
  const nav = useNav();
  const p = () => purposesOf(nav.model());
  return (
    <For each={props.rows}>
      {(r) => (
        <Switch>
          <Match when={r.kind === "head" && (r as Extract<Row, { kind: "head" }>)}>{(h) => <div {...stylex.attrs(s.section)}>{h().text}</div>}</Match>
          <Match when={r.kind === "part" && (r as Extract<Row, { kind: "part" }>)}>
            {(x) => <PartRow ctl={props.ctl} id={x().node} faded={x().faded} line={x().line} />}
          </Match>
          <Match when={r.kind === "purpose" && (r as Extract<Row, { kind: "purpose" }>)}>
            {(x) => (
              <button type="button" {...stylex.attrs(s.row, s.rowButton)} data-perf="phone-purpose" data-id={x().id} onClick={() => props.ctl.pick({ kind: "purpose", ids: [x().id] })}>
                <PurposeDot id={x().id} />
                <span {...stylex.attrs(s.name)}>{p().byId.get(x().id)?.name ?? x().id}</span>
              </button>
            )}
          </Match>
          <Match when={r.kind === "unclaimed" && (r as Extract<Row, { kind: "unclaimed" }>)}>
            {(x) => (
              <button type="button" {...stylex.attrs(s.row, s.rowButton)} onClick={() => props.ctl.pick({ kind: "unclaimed" })}>
                <span {...stylex.attrs(s.name)}>{x().n} changed parts serve no purpose ›</span>
              </button>
            )}
          </Match>
          <Match when={r.kind === "more" && (r as Extract<Row, { kind: "more" }>)}>
            {(x) => (
              <button type="button" {...stylex.attrs(s.note, s.noteButton)} data-perf="phone-more" onClick={() => props.toggle(x().key)}>
                {x().open ? "▾" : "▸"} {x().n} more parts serve it
              </button>
            )}
          </Match>
          <Match when={r.kind === "rest" && (r as Extract<Row, { kind: "rest" }>)}>{(x) => <div {...stylex.attrs(s.note)}>{x().folders} folders not drawn</div>}</Match>
          <Match when={r.kind === "hidden" && (r as Extract<Row, { kind: "hidden" }>)}>{(x) => <div {...stylex.attrs(s.note)}>{x().n} lines hidden by Lines (under View)</div>}</Match>
          <Match when={r.kind === "lonely" && (r as Extract<Row, { kind: "lonely" }>)}>{(x) => <div {...stylex.attrs(s.note)}>{x().n} parts with no lines</div>}</Match>
        </Switch>
      )}
    </For>
  );
}

/** A block: a group's parts, or an open part's inside; its lines to other blocks; fold or open it on the map. */
function BlockList(props: { ctl: PhoneCtl; id: string; inside: boolean }) {
  const nav = useNav();
  const order = () => nav.state().tab === "order";
  const c = useCanvas();
  const m = () => nav.model();
  const group = () => (props.inside ? undefined : c.scene().groups.get(props.id));
  const members = createMemo(() => (props.inside ? (m().children.get(props.id) ?? []).map((n) => n.id) : (group()?.members ?? [])));
  const changed = () => members().filter((id) => changeKey(m(), m().nodes.get(id)!) !== "unchanged" && changeKey(m(), m().nodes.get(id)!) !== "none").length;
  const item = () => c.scene().items.get(props.id);
  const lines = createMemo(() => blockLines(m(), shownEdges(m(), c.settings()), c.scene(), new Set(members().flatMap((id) => [...m().subtree(id)]))));
  return (
    <>
      <div {...stylex.attrs(s.head)} data-perf="phone-head">
        <div {...stylex.attrs(s.kind)}>
          {props.inside ? "inside" : (group()?.by.toLowerCase() ?? "block")} · {members().length} {members().length === 1 ? "part" : "parts"}
          {changed() ? ` · ${changed()} changed` : ""}
        </div>
        <div {...stylex.attrs(s.headName)}>{props.inside ? m().name(props.id) : (group()?.title ?? props.id)}</div>
        <div {...stylex.attrs(s.actions)}>
          <Show when={!order()}>
          <Show
            when={item() && !item()!.folded}
            fallback={
              <button type="button" {...stylex.attrs(s.button)} data-perf="phone-open-block" onClick={() => props.ctl.openBlock(props.id)}>
                Open it on the map
              </button>
            }
          >
            <button type="button" {...stylex.attrs(s.button)} data-perf="phone-fold-block" onClick={() => props.ctl.foldBlock(props.id)}>
              Fold it on the map
            </button>
          </Show>
          </Show>
          <Show when={props.inside}>
            <button type="button" {...stylex.attrs(s.button)} data-perf="phone-details" onClick={() => props.ctl.details(part(props.id))}>
              Details
            </button>
          </Show>
        </div>
      </div>
      <div {...stylex.attrs(s.section)}>Parts ({members().length})</div>
      <For each={members()}>{(id) => <PartRow ctl={props.ctl} id={id} />}</For>
      <Show when={lines().length}>
        <div {...stylex.attrs(s.section)}>Lines to other blocks ({lines().length})</div>
        <For each={lines()}>
          {(l) => (
            <div {...stylex.attrs(s.row)} data-perf="phone-row" data-id={l.id}>
              <span {...stylex.attrs(s.bar, l.changed ? bars.barModified : bars.barNone)} />
              <button type="button" {...stylex.attrs(s.main)} onClick={() => l.sel && props.ctl.pick(l.sel)}>
                <span {...stylex.attrs(s.name)}>↔ {l.name}</span>
              </button>
              <Chip ctl={props.ctl} line={{ members: l.edges, changed: l.changed, dashed: l.dashed, dotted: false, heads: { to: true, from: true } }} />
              <button type="button" {...stylex.attrs(s.go)} data-perf="phone-go" onClick={() => l.sel && props.ctl.pick(l.sel)}>
                Go ›
              </button>
            </div>
          )}
        </For>
      </Show>
    </>
  );
}

/** Lines between a block's nodes and the rest, by the drawn block at their far end. */
function blockLines(m: Model, edges: readonly Edge[], sc: Scene, inside: ReadonlySet<string>) {
  const by = new Map<string, Edge[]>();
  for (const e of edges) {
    const a = inside.has(e.from), b = inside.has(e.to);
    if (a === b) continue;
    const h = sc.holder(a ? e.to : e.from);
    if (h === undefined) continue;
    by.set(h, [...(by.get(h) ?? []), e]);
  }
  const name = (id: string) => {
    const it = sc.items.get(id);
    return it?.node ? m.name(it.node.id) : (it?.group?.title ?? id);
  };
  return [...by]
    .map(([id, es]) => ({ id, name: name(id), sel: selOfItem(sc, id), edges: es.map((e) => e.id), changed: es.some((e) => e.change !== "unchanged"), dashed: es.some((e) => e.boundaries.length > 0) }))
    .sort((a, b) => b.edges.length - a.edges.length || (a.name < b.name ? -1 : 1));
}

/** A part: Details and Open inside, then its lines out and in, each by the part at its far end. */
function PartList(props: { ctl: PhoneCtl; id: string }) {
  const nav = useNav();
  const m = () => nav.model();
  const n = () => m().nodes.get(props.id);
  const path = usePath();
  const rows = createMemo(() => path.columns({ root: rootOf(part(props.id)), picks: [{ kind: "part", id: props.id }] })[1]?.rows ?? []);
  const lined = () => rows().filter((r): r is Extract<Row, { kind: "part" }> => r.kind === "part" && r.line !== undefined);
  const out = () => lined().filter((r) => r.line!.heads.to);
  const into = () => lined().filter((r) => !r.line!.heads.to);
  const hidden = () => rows().find((r): r is Extract<Row, { kind: "hidden" }> => r.kind === "hidden");
  const inside = () => (m().children.get(props.id) ?? []).length;
  const key = (): ChangeKey => (n() ? changeKey(m(), n()!) : "none");
  return (
    <Show when={n()}>
      {(node) => (
        <>
          <div {...stylex.attrs(s.head)} data-perf="phone-head">
            <div {...stylex.attrs(s.kind, KIND_TEXT[key()])}>
              {kindWord(node())}
              {key() !== "none" ? ` · ${CHANGE_WORD[key()]}` : ""}
            </div>
            <div {...stylex.attrs(s.headName)}>{m().name(props.id)}</div>
            <div {...stylex.attrs(s.actions)}>
              <button type="button" {...stylex.attrs(s.button)} data-perf="phone-details" onClick={() => props.ctl.details(part(props.id))}>
                Details
              </button>
              <Show when={inside() && nav.state().tab !== "order"}>
                <button type="button" {...stylex.attrs(s.button)} data-perf="phone-open-inside" onClick={() => props.ctl.openInside(props.id)}>
                  Open inside ({inside()} {inside() === 1 ? "part" : "parts"})
                </button>
              </Show>
            </div>
          </div>
          <Show when={out().length}>
            <div {...stylex.attrs(s.section)} data-perf="phone-out">
              Uses or sends to ({out().length})
            </div>
            <For each={out()}>{(r) => <PartRow ctl={props.ctl} id={r.node} faded={r.faded} line={r.line} />}</For>
          </Show>
          <Show when={into().length}>
            <div {...stylex.attrs(s.section)} data-perf="phone-in">
              Uses it or sends to it ({into().length})
            </div>
            <For each={into()}>{(r) => <PartRow ctl={props.ctl} id={r.node} faded={r.faded} line={r.line} />}</For>
          </Show>
          <Show when={hidden()}>{(h) => <div {...stylex.attrs(s.note)}>{h().n} lines hidden by Lines (under View)</div>}</Show>
        </>
      )}
    </Show>
  );
}

/** A part as a row: its change, kind and name; on a line, the line's chip and Go ›. */
function PartRow(props: { ctl: PhoneCtl; id: string; faded?: boolean; line?: PLine }) {
  const nav = useNav();
  const m = () => nav.model();
  const n = () => m().nodes.get(props.id);
  const key = (): ChangeKey => (n() ? changeKey(m(), n()!) : "none");
  const go = () => props.ctl.pick(part(props.id));
  return (
    <div {...stylex.attrs(s.row, props.faded && s.faded)} data-perf="phone-row" data-id={props.id}>
      <span {...stylex.attrs(s.bar, BAR[key()])} />
      <button type="button" {...stylex.attrs(s.main)} data-perf="phone-row-pick" onClick={go}>
        <span {...stylex.attrs(s.kind, KIND_TEXT[key()])}>
          {n() ? kindWord(n()!) : ""}
          {key() !== "none" ? ` · ${CHANGE_WORD[key()]}` : ""}
        </span>
        <span {...stylex.attrs(s.name)}>{m().name(props.id)}</span>
      </button>
      <Show when={props.line}>
        {(l) => (
          <>
            <Chip ctl={props.ctl} line={l()} />
            <button type="button" {...stylex.attrs(s.go)} data-perf="phone-go" onClick={go}>
              Go ›
            </button>
          </>
        )}
      </Show>
    </div>
  );
}

/** A line's chip: the line itself. A tap opens its details and lights its route on the map. */
function Chip(props: { ctl: PhoneCtl; line: PLine }) {
  const nav = useNav();
  const sel = (): Sel => ({ kind: "line", ids: props.line.members });
  const on = () => sameSel(sel(), nav.sel());
  const n = () => props.line.members.length;
  const arrow = () => (props.line.heads.to && props.line.heads.from ? "↔" : props.line.heads.to ? "→" : "←");
  return (
    <button
      type="button"
      {...stylex.attrs(s.chip, props.line.changed ? s.chipStrong : s.chipQuiet, props.line.dotted ? s.chipDotted : props.line.dashed && s.chipDashed, on() && s.chipOn)}
      aria-pressed={on() ? "true" : "false"}
      aria-label={`${n()} ${n() === 1 ? "connection" : "connections"}: its details`}
      data-perf="phone-chip"
      data-line={props.line.members.join(",")}
      onClick={() => props.ctl.details(sel())}
    >
      {arrow()}
      <Show when={n() > 1}> {n()}</Show>
    </button>
  );
}

/**
 * "View": the map's switch (Blocks or the order of actions: `tab`); under Blocks the canvas's
 * toolbar (lens, Show, Colour by, Boxes, Outlines, the Lines menu) and Start over (disabled at the
 * start, saying why); and when the analysis was made.
 */
function ViewSection(props: { ctl: PhoneCtl; graph: Accessor<Graph>; detail: Accessor<IssueDetail>; Analysed: typeof Analysed }) {
  const nav = useNav();
  const c = useCanvas();
  const order = () => nav.state().tab === "order";
  return (
    <>
      <div {...stylex.attrs(s.section)} data-perf="phone-view">
        View
      </div>
      <div {...stylex.attrs(s.view)}>
        <div {...stylex.attrs(s.mapSwitch)} role="group" aria-label="Map" data-perf="phone-map">
          <span {...stylex.attrs(s.kind, s.mapLabel)}>Map</span>
          <button type="button" {...stylex.attrs(s.seg, nav.state().tab !== "order" && s.segOn)} aria-pressed={order() ? "false" : "true"} data-perf="phone-map-blocks" onClick={() => nav.tab("canvas")}>
            Blocks
          </button>
          <button type="button" {...stylex.attrs(s.seg, nav.state().tab === "order" && s.segOn)} aria-pressed={order() ? "true" : "false"} data-perf="phone-map-order" onClick={() => nav.tab("order")}>
            Order of actions
          </button>
        </div>
        <Show when={!order()}>
        <Toolbar />
        <div {...stylex.attrs(s.actions, s.viewActions)}>
          <button
            type="button"
            {...stylex.attrs(s.button)}
            disabled={c.atStart()}
            aria-describedby={c.atStart() ? "phone-start-over-why" : undefined}
            data-perf="phone-start-over"
            onClick={() => props.ctl.startOver()}
          >
            Start over
          </button>
          <Show when={c.atStart()}>
            <span {...stylex.attrs(s.why)} id="phone-start-over-why" data-perf="phone-start-over-why">
              The map is as it starts here: nothing to start over from
            </span>
          </Show>
        </div>
        </Show>
        <div {...stylex.attrs(s.analysed)}>
          <Errored fallback={null}>
            <Loading fallback={null}>
              <props.Analysed graph={props.graph()} detail={props.detail()} />
            </Loading>
          </Errored>
        </div>
      </div>
    </>
  );
}

const s = stylex.create({
  list: { fontFamily: fonts.ui, paddingBottom: 24, },
  section: {
    paddingInline: 14,
    color: colors.muted,
    fontSize: 11,
    fontWeight: 650,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    marginBottom: 4,
    marginTop: 14,
  },
  heading: {
    borderWidth: 0,
    gap: 8,
    paddingBlock: 8,
    paddingInline: 14,
    alignItems: "baseline",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: colors.fg,
    cursor: "pointer",
    display: "flex",
    fontFamily: fonts.ui,
    fontSize: 13,
    fontWeight: 650,
    justifyContent: "space-between",
    textAlign: "start",
    marginTop: 8,
    width: "100%",
  },
  headingGo: { color: colors.accent, fontSize: 12, fontWeight: 500 },
  row: {
    gap: 8,
    alignItems: "center",
    display: "flex",
    paddingInlineEnd: 10,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    minHeight: 48,
  },
  rowButton: { borderWidth: 0, paddingInline: 14, backgroundColor: "transparent", color: colors.fg, cursor: "pointer", fontFamily: fonts.ui, textAlign: "start", width: "100%" },
  faded: { opacity: 0.5 },
  bar: { alignSelf: "stretch", flexShrink: 0, width: 4 },
  main: {
    borderWidth: 0,
    gap: 1,
    paddingBlock: 6,
    paddingInline: 6,
    backgroundColor: "transparent",
    color: colors.fg,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    fontFamily: fonts.ui,
    textAlign: "start",
    minWidth: 0,
  },
  kind: { color: colors.muted, fontSize: 11.5 },
  name: { overflow: "hidden", fontSize: 14, textOverflow: "ellipsis", whiteSpace: "nowrap" },
  go: { borderWidth: 0, paddingBlock: 10, paddingInline: 6, backgroundColor: "transparent", color: colors.accent, cursor: "pointer", flexShrink: 0, fontFamily: fonts.ui, fontSize: 13 },
  chip: {
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 2,
    paddingBlock: 3,
    paddingInline: 10,
    backgroundColor: "transparent",
    cursor: "pointer",
    flexShrink: 0,
    fontFamily: fonts.ui,
    fontSize: 13,
    fontWeight: 650,
    minHeight: 32,
    minWidth: 44,
  },
  chipStrong: { borderColor: graph.line, color: graph.line },
  chipQuiet: { borderColor: graph.lineQuiet, color: graph.line },
  chipDashed: { borderStyle: "dashed" },
  chipDotted: { borderStyle: "dotted" },
  chipOn: { borderColor: graph.lineLit, backgroundColor: colors.selected, color: graph.lineLit, },
  head: { paddingBlock: 10, paddingInline: 14, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1 },
  headName: { fontSize: 17, fontWeight: 650, overflowWrap: "anywhere" },
  actions: { gap: 8, display: "flex", flexWrap: "wrap", marginTop: 8 },
  viewActions: { paddingInline: 12, alignItems: "center" },
  why: { color: colors.muted, fontSize: 12.5 },
  button: {
    borderColor: colors.line,
    borderRadius: 8,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 7,
    paddingInline: 12,
    backgroundColor: { default: colors.bg, ":hover": colors.hover },
    color: { default: colors.fg, ":disabled": colors.muted },
    cursor: { default: "pointer", ":disabled": "default" },
    fontFamily: fonts.ui,
    fontSize: 13,
    fontWeight: 600,
  },
  note: { paddingBlock: 8, paddingInline: 14, color: colors.muted, fontSize: 12.5 },
  noteButton: { borderWidth: 0, backgroundColor: "transparent", cursor: "pointer", fontFamily: fonts.ui, textAlign: "start", width: "100%" },
  view: { gap: 8, display: "flex", flexDirection: "column" },
  mapSwitch: { gap: 0, paddingInline: 14, alignItems: "center", display: "flex", flexWrap: "wrap" },
  seg: {
    borderColor: colors.line,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 6,
    paddingInline: 12,
    backgroundColor: colors.bg,
    color: colors.muted,
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontSize: 13,
    fontWeight: 600,
    marginInlineStart: -1,
    minHeight: 36,
  },
  segOn: { backgroundColor: colors.selected, color: colors.fg },
  mapLabel: { marginInlineEnd: 10 },
  analysed: { gap: 8, paddingInline: 14, alignItems: "center", display: "flex", flexWrap: "wrap", marginTop: 4 },
});

/** A row's change bar. */
const bars = stylex.create({
  added: { backgroundColor: colors.open },
  modified: { backgroundColor: colors.warn },
  inside: { backgroundColor: colors.warn, opacity: 0.45 },
  removed: { backgroundColor: colors.danger },
  unchanged: { backgroundColor: colors.line },
  none: { backgroundColor: "transparent" },
  barModified: { backgroundColor: graph.line },
  barNone: { backgroundColor: graph.lineQuiet },
});
const BAR: Record<ChangeKey, stylex.StyleXStyles> = { added: bars.added, modified: bars.modified, inside: bars.inside, removed: bars.removed, unchanged: bars.unchanged, none: bars.none };

/** A row's kind line, in its change's colour. */
const kindText = stylex.create({
  added: { color: colors.open },
  modified: { color: colors.warn },
  removed: { color: colors.danger },
  muted: { color: colors.muted },
});
const KIND_TEXT: Record<ChangeKey, stylex.StyleXStyles> = { added: kindText.added, modified: kindText.modified, inside: kindText.modified, removed: kindText.removed, unchanged: kindText.muted, none: kindText.muted };
