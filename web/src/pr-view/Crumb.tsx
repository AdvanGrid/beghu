// The crumb (#219 §3): the view's one way up, Scope › Focus, one row for the whole view on every
// tab: under the top bar's tabs on desktop (View.tsx), one line above the drawer's tabs on a phone
// (phone/Phone.tsx). It replaced the fold bar's purpose trail and the walk's "Up from here".
//
// - The scope's crumbs: All purposes (`at=pr`), the purpose chain (each with its dot), Unclaimed
//   parts, or All purposes › Code view under `at=code` (All purposes left out when the analysis
//   can't fold, `unbacked`). Each sets `at` and `sel` as a purpose pick does (`Nav.scopeTo`).
// - The focus's, by kind: a part's containment parents, each a part pick, then the part; a line's
//   from-part's parents, then the line; a step's scenario and chapter (each showing the Order tab,
//   the focus back to the scope: the scenario folded, or the chapter folded as Backspace folds it,
//   `Nav.order`), then the step; a group's or boundary's own name; a conflict, "N parts" or "N
//   purposes", with no parents; a purpose or the unclaimed parts in their own scope, nothing more.
// - The last crumb is where the reader is, not a link (`aria-current`).
// - One line: it truncates from the left (an auto margin that only absorbs room to spare, so an
//   overflowing trail is pushed off its start), the last crumb always shown; the whole trail is
//   its tooltip.
//
// Backspace (`outLevel`, canvas/Canvas.tsx) walks it up one crumb (`upCrumb`); under Order it
// folds round the step as it did (order/Order.tsx).
import * as stylex from "@stylexjs/stylex";
import { For, Show } from "solid-js";
import { colors, fonts } from "../tokens.stylex";
import { useCanvas, type CanvasStore } from "./canvas/store";
import { folds, part, selOfScope, useNav, type Nav } from "./nav";
import { PurposeDot } from "./PurposeDot";
import { purposesOf } from "./purposes";
import { unticked } from "./ui";

/** A crumb: its words, its purpose's dot, and what picking it does (none: where the reader is). */
export interface Crumb {
  label: string;
  purpose?: string;
  go?: () => void;
}

/** The scope's crumbs, then the focus's (the last one's `go` dropped: it's where the reader is). */
export function crumbs(nav: Nav, c: CanvasStore): Crumb[] {
  const m = nav.model();
  const p = purposesOf(m);
  const at = nav.scope();
  const sel = nav.sel();
  const out: Crumb[] = [];
  const purpose = (id: string): Crumb => ({ label: p.byId.get(id)?.name ?? id, purpose: id, go: () => nav.scopeTo({ kind: "purpose", id }) });
  if (folds(m, { kind: "pr" })) out.push({ label: "All purposes", go: () => nav.scopeTo({ kind: "pr" }) });
  if (at.kind === "purpose") out.push(...[...p.ancestors(at.id), at.id].map(purpose));
  else if (at.kind === "unclaimed") out.push({ label: "Unclaimed parts", go: () => nav.scopeTo(at) });
  else if (at.kind === "code") out.push({ label: "Code view", go: () => nav.scopeTo(at) });
  /** A node's containment parents, outermost first (the system left out), each a part pick. */
  const parents = (id: string): Crumb[] =>
    m
      .ancestors(id)
      .filter((x) => m.nodes.get(x)?.kind !== "system" && m.nodes.has(x))
      .reverse()
      .map((x) => ({ label: m.nodes.get(x)!.name, go: () => nav.select(part(x)) }));
  const own = selOfScope(at);
  if (sel && !(own && sameFocus(own, sel))) {
    switch (sel.kind) {
      case "part": {
        const n = sel.ids.length === 1 ? m.nodes.get(sel.ids[0]!) : undefined;
        if (n) out.push(...parents(n.id), { label: n.name });
        else out.push({ label: `${sel.ids.length} parts` });
        break;
      }
      case "line": {
        const e = m.edges.get(sel.ids[0]!);
        if (e) out.push(...parents(e.from));
        out.push({ label: sel.ids.length > 1 ? `${sel.ids.length} lines` : e ? `${m.nodes.get(e.from)?.name ?? e.from} → ${m.nodes.get(e.to)?.name ?? e.to}` : "Line" });
        break;
      }
      case "step": {
        const sc = m.scenarios.get(sel.scenario);
        if (sc) {
          out.push({ label: unticked(sc.title), go: () => nav.order(sel.scenario) });
          // The chapter the step is in: the last that starts at or before it.
          const k = sc.chapters.findLastIndex((ch) => ch.from <= sel.n - 1);
          if (k >= 0) out.push({ label: unticked(sc.chapters[k]!.title), go: () => nav.order(sel.scenario, k) });
        }
        out.push({ label: `Step ${sel.n}` });
        break;
      }
      case "purpose":
        out.push(sel.ids.length === 1 ? purpose(sel.ids[0]!) : { label: `${sel.ids.length} purposes` });
        break;
      case "unclaimed":
        out.push({ label: "Unclaimed parts" });
        break;
      case "conflict": {
        const k = m.conflicts.get(sel.id);
        out.push({ label: k ? unticked(k.question) : "Conflict" });
        break;
      }
      case "group":
        out.push({ label: c.scene().groups.get(sel.id)?.title ?? "Group" });
        break;
      case "boundary":
        out.push({ label: m.boundaries.get(sel.id)?.name ?? "Boundary" });
        break;
    }
  }
  const last = out.at(-1);
  if (last) out[out.length - 1] = { ...last, go: undefined };
  return out;
}

/** Whether focus `a` is the same place as `b` (a purpose, the unclaimed parts): a scope's own. */
const sameFocus = (a: { kind: string; ids?: string[] }, b: { kind: string; ids?: string[] }) => a.kind === b.kind && (a.ids ?? []).join() === (b.ids ?? []).join();

/**
 * Up one crumb (Backspace): a line, like a top-level part, a group and the rest, goes to the
 * scope; anything else to the crumb before the last. False when there's nowhere up to go.
 */
export function upCrumb(nav: Nav, c: CanvasStore): boolean {
  const list = crumbs(nav, c);
  const sel = nav.sel();
  if (sel?.kind === "line") {
    nav.scopeTo(nav.scope());
    return true;
  }
  const up = list.at(-2)?.go;
  up?.();
  return up !== undefined;
}

/** The crumb row. `phone`: the drawer's line, a touch target's height. */
export function CrumbRow(props: { phone?: boolean }) {
  const nav = useNav();
  const c = useCanvas();
  const list = () => crumbs(nav, c);
  return (
    <nav {...stylex.attrs(s.row, props.phone && s.phone)} aria-label="Where you are" title={list().map((x) => x.label).join(" › ")} data-perf="crumbs">
      <span {...stylex.attrs(s.trail)}>
        <For each={list()}>
          {(x, i) => (
            <>
              <Show when={i() > 0}>
                <span {...stylex.attrs(s.sep)} aria-hidden="true">
                  {" › "}
                </span>
              </Show>
              <Show
                when={x.go}
                fallback={
                  <span {...stylex.attrs(s.crumb, s.here)} aria-current="location" data-perf="crumb">
                    <Show when={x.purpose}>{(id) => <PurposeDot id={id()} />}</Show>
                    {x.label}
                  </span>
                }
              >
                {(go) => (
                  <button type="button" {...stylex.attrs(s.crumb, s.link)} data-perf="crumb" onClick={() => go()()}>
                    <Show when={x.purpose}>{(id) => <PurposeDot id={id()} />}</Show>
                    {x.label}
                  </button>
                )}
              </Show>
            </>
          )}
        </For>
      </span>
    </nav>
  );
}

const s = stylex.create({
  // An overflowing trail is pushed off its start (`flex-end`); one with room to spare sits at the
  // start, its auto margin taking the room.
  row: {
    overflow: "hidden",
    paddingInline: 14,
    alignItems: "center",
    backgroundColor: colors.bg,
    display: "flex",
    flexShrink: 0,
    fontFamily: fonts.ui,
    fontSize: 12.5,
    justifyContent: "flex-end",
    whiteSpace: "nowrap",
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: 28,
  },
  phone: { paddingInline: 12, fontSize: 13, height: 30 },
  trail: { alignItems: "center", display: "flex", flexShrink: 0, marginInlineEnd: "auto" },
  sep: { color: colors.muted, whiteSpace: "pre" },
  crumb: { font: "inherit", padding: 0, borderWidth: 0, alignItems: "center", backgroundColor: "transparent", display: "inline-flex", whiteSpace: "nowrap" },
  link: { textDecoration: { default: "none", ":hover": "underline" }, color: colors.accent, cursor: "pointer" },
  // The last crumb, always shown: a long one (a conflict's question) ends in an ellipsis.
  here: { overflow: "hidden", color: colors.fg, display: "block", fontWeight: 650, textOverflow: "ellipsis", maxWidth: "min(40em, 80vw)" },
});
