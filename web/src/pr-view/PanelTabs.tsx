// The panel's tabs: under a place's summary (its kind line, title and walk; the way up is the
// view's crumb since #219 §3, Crumb.tsx, above every tab), what the place holds, split by kind,
// so the panel never reads as one long scroll. At the PR: Purposes · Conflicts · All changes ·
// Description and coverage. At a purpose: Overview · Conflicts · Parts and lines. At a part:
// Overview · Conflicts · Questions · Connections · Files. At a line: Overview · Conflicts ·
// Questions and evidence.
//
// - The tab is the view's, not the place's: moving to another place keeps it, when that place has
//   a tab of the same key with something in it (reading Conflicts, a click to a purpose shows the
//   purpose's conflicts); else the place's first tab. A reload starts at the first.
// - A tab with a count shows it; at 0 it's disabled, and Conflicts' count is the danger colour
//   while there are any.
// - Only the chosen tab's body is built.
// - Keys as the view's own Canvas/Path/Order tabs: ←/→ the previous or next enabled tab, Home
//   and End the first and last, each chosen and focused.
import * as stylex from "@stylexjs/stylex";
import { createContext, createMemo, createSignal, For, Show, untrack, useContext, type Accessor, type Element, type Setter } from "solid-js";
import { colors } from "../tokens.stylex";

/** One tab: its key (shared across places), its label, its count if it has one, and its body. */
export interface PanelTab {
  key: string;
  label: string;
  count?: number;
  /** Its count in the danger colour while above 0 (Conflicts). */
  danger?: boolean;
  body: () => Element;
}

/** The tab the reader last chose, held by the panel across the places it shows. */
export const PanelTabContext = createContext<[Accessor<string>, Setter<string>]>();

export function createPanelTab() {
  return createSignal("overview");
}

let ids = 0;

export function PanelTabs(props: { label: string; tabs: PanelTab[] }) {
  const own = createSignal("overview");
  const [chosen, choose] = useContext(PanelTabContext) ?? own;
  const id = `panel-tabs-${++ids}`;
  // Block bodies: StyleX evaluates an expression-bodied arrow read inside `attrs`.
  const usable = (t: PanelTab) => {
    return t.count !== 0;
  };
  // Read once per change: a place builds its tabs (and their counts) afresh on each read of
  // `props.tabs`, and every button reads which tab is on.
  const tabs = createMemo(() => props.tabs);
  const on = createMemo(() => {
    const all = tabs();
    return all.find((t) => t.key === chosen() && usable(t)) ?? all.find(usable) ?? all[0]!;
  });
  const roam = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    // By key: a place may build its tabs afresh on each read.
    const open = tabs().filter(usable);
    const at = open.findIndex((t) => t.key === on().key);
    const n = open.length;
    const to = e.key === "ArrowRight" ? (at + 1) % n : e.key === "ArrowLeft" ? (at - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    choose(open[to]!.key);
    document.getElementById(`${id}-${open[to]!.key}`)?.focus();
  };
  return (
    <div {...stylex.attrs(s.wrap)} data-perf="panel-tabs">
      <div role="tablist" aria-label={props.label} {...stylex.attrs(s.tabs)} onKeyDown={roam}>
        <For each={tabs()} keyed={(t) => t.key}>
          {(t) => (
            <button
              type="button"
              role="tab"
              id={`${id}-${t().key}`}
              aria-selected={on().key === t().key ? "true" : "false"}
              aria-controls={on().key === t().key ? `${id}-panel` : undefined}
              tabindex={on().key === t().key ? 0 : -1}
              disabled={!usable(t())}
              {...stylex.attrs(s.tab, on().key === t().key && s.tabOn)}
              data-perf="panel-tab"
              data-tab={t().key}
              onClick={() => choose(t().key)}
            >
              {t().label}
              <Show when={t().count !== undefined}>
                <span {...stylex.attrs(s.count, t().danger && (t().count ?? 0) > 0 && s.countDanger)} data-perf="panel-tab-count">
                  {t().count}
                </span>
              </Show>
            </button>
          )}
        </For>
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${on().key}`} {...stylex.attrs(s.body)} data-perf="panel-tab-body" data-tab={on().key}>
        <Show when={on().key} keyed>
          {(key) => untrack(() => tabs().find((t) => t.key === key)!.body())}
        </Show>
      </div>
    </div>
  );
}

const s = stylex.create({
  wrap: { marginTop: 14 },
  tabs: {
    gap: 2,
    display: "flex",
    flexWrap: "wrap",
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
  },
  tab: {
    font: "inherit",
    borderWidth: 0,
    gap: 5,
    paddingBlock: 6,
    paddingInline: 8,
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover:not(:disabled)": colors.hover },
    color: colors.muted,
    cursor: { default: "pointer", ":disabled": "default" },
    display: "flex",
    fontWeight: 600,
    // Faded, still readable: an empty tab says it holds 0.
    opacity: { default: 1, ":disabled": 0.55 },
    borderBottomColor: "transparent",
    borderBottomStyle: "solid",
    borderBottomWidth: 2,
    marginBottom: -1,
  },
  tabOn: { color: colors.fg, borderBottomColor: colors.accent, },
  count: { borderRadius: 999, paddingInline: 6, backgroundColor: colors.hover, fontSize: 11, fontVariantNumeric: "tabular-nums" },
  countDanger: { backgroundColor: colors.dangerBg, color: colors.accentFg },
  body: { paddingTop: 2 },
});
