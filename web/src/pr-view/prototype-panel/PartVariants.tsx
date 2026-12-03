// PROTOTYPE — throwaway (branch t3/prototype-pr-panel). Not for main.
//
// Question: how should the panel lay out a part's information? Today (A) the walk and its
// purposes come first, then "How it's built", "What it now does", Conflicts, and everything else
// (questions, responsibilities, connections, files) folded under "Questions, facets, files and
// evidence" at the very bottom. The owner wants responsibilities right after the purposes,
// questions tidier, conflicts in a section of their own, and asks whether tabs would help.
//
// Four variants of a part's place, switched with `?panel=A|B|C|D` (the bar at the bottom):
//   A  Today's panel, for comparison.
//   B  One scroll, reordered: purposes → what it does → changes → conflicts (boxed) → questions
//      (compact) → inside → connections → files, with a sticky jump bar of counts.
//   C  Tabs: the summary stays on top; Overview · Conflicts · Questions · Connections · Files.
//   D  Purpose spine: each purpose a card holding its role, the responsibilities its flow uses
//      here and the conflicts it has here; leftovers after; the rest as one-line folds.
// Only a part's place switches; the PR, purposes, lines and the rest stay as they are.
import * as stylex from "@stylexjs/stylex";
import { createSignal, For, Show, type Element } from "solid-js";
import type { Conflict, Node, Question } from "../../bindings/analysis";
import { colors } from "../../tokens.stylex";
import { ClaimList } from "../claims";
import { Conflicts } from "../Conflicts";
import { part, useNav } from "../nav";
import { FilesGrid, Lines, Responsibilities } from "../Panel";
import { PurposeDot } from "../PurposeDot";
import { purposesOf, partWalk, type Role } from "../purposes";
import { BUILT, InPurposes, NextList, partRow, prCrumb, Top, WalkText, type Crumb } from "../Walk";
import { ChangeWord, Cue, Fold, Mark, Pick, Ticks, ui } from "../ui";

// ---- The switch --------------------------------------------------------------------------------

export const VARIANTS = [
  { key: "A", name: "Today" },
  { key: "B", name: "Reordered scroll + jump bar" },
  { key: "C", name: "Tabs" },
  { key: "D", name: "Purpose spine" },
] as const;
export type VariantKey = (typeof VARIANTS)[number]["key"];

const first = (): VariantKey => {
  const v = new URLSearchParams(globalThis.location?.search ?? "").get("panel");
  return VARIANTS.some((x) => x.key === v) ? (v as VariantKey) : "C";
};
const [variant, setVariantSignal] = createSignal<VariantKey>(first());
export { variant };

export function setVariant(v: VariantKey) {
  setVariantSignal(v);
  const u = new URL(location.href);
  u.searchParams.set("panel", v);
  history.replaceState(history.state, "", u);
}

/** The floating bar: one button per variant. Dev builds only. */
export function VariantBar() {
  const i = () => VARIANTS.findIndex((x) => x.key === variant());
  const go = (d: number) => setVariant(VARIANTS[(i() + d + VARIANTS.length) % VARIANTS.length]!.key);
  return (
    <Show when={import.meta.env.DEV}>
      <div {...stylex.attrs(s.bar)} role="toolbar" aria-label="Prototype: panel variant">
        <button type="button" {...stylex.attrs(s.barBtn)} onClick={() => go(-1)} aria-label="Previous variant">
          ‹
        </button>
        <For each={VARIANTS}>
          {(v) => (
            <button type="button" {...stylex.attrs(s.barBtn, v.key === variant() && s.barOn)} onClick={() => setVariant(v.key)} title={v.name}>
              {v.key}
            </button>
          )}
        </For>
        <span {...stylex.attrs(s.barName)}>{VARIANTS[i()]!.name}</span>
        <button type="button" {...stylex.attrs(s.barBtn)} onClick={() => go(1)} aria-label="Next variant">
          ›
        </button>
      </div>
    </Show>
  );
}

// ---- Shared bits -------------------------------------------------------------------------------

function H3(props: { children: Element; id?: string; danger?: boolean }) {
  return (
    <h3 id={props.id} {...stylex.attrs(ui.h3, props.danger && s.dangerText)}>
      {props.children}
    </h3>
  );
}

/** The part's top: trail, kind line ("Module in esg · 3 purposes"), title, then the walk paragraph. */
function Head(props: { n: Node }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const n = props.n;
  const sys = () => m().system?.id;
  const trail = (): Crumb[] => [prCrumb(m()), ...[...m().ancestors(n.id)].reverse().filter((x) => x !== sys()).map((x) => ({ label: m().nodes.get(x)?.name ?? x, to: part(x) }))];
  const tops = () => p().servedBy(n.id).length;
  const kind = () => `${n.kind[0]!.toUpperCase()}${n.kind.slice(1)} · ${n.change} · ${tops()} ${tops() === 1 ? "purpose" : "purposes"}`;
  return (
    <>
      <Top trail={trail()} kind={kind()} title={n.name} />
      <WalkText walked={partWalk(p(), n)} />
    </>
  );
}

/** "What it now does" and "How it's built", as one block of facts. */
function Changes(props: { n: Node }) {
  const n = props.n;
  return (
    <Show when={n.changeSummary || (n.built ?? []).length > 0}>
      <dl {...stylex.attrs(s.facts)}>
        <Show when={n.changeSummary}>
          {(t) => (
            <>
              <dt {...stylex.attrs(s.factKey)}>
                <ChangeWord change={n.change} />
              </dt>
              <dd {...stylex.attrs(s.factValue)}>
                <Ticks text={t()} />
              </dd>
            </>
          )}
        </Show>
        <For each={n.built ?? []}>
          {(b) => (
            <>
              <dt {...stylex.attrs(s.factKey)}>{BUILT[b.kind]}</dt>
              <dd {...stylex.attrs(s.factValue)}>
                <Ticks text={b.text} />
              </dd>
            </>
          )}
        </For>
      </dl>
    </Show>
  );
}

/** Conflicts in a box of their own, so they read as "look here", apart from the facts. */
function ConflictBox(props: { list: readonly Conflict[] }) {
  return (
    <Show when={props.list.length > 0}>
      <div {...stylex.attrs(s.conflictBox)}>
        <Conflicts list={props.list} />
      </div>
    </Show>
  );
}

/**
 * Questions, compact: each question one quiet line with its answer under it at reading size, the
 * claims one click further ("N sources ›"). No bands, no rules.
 */
export function QuestionsCompact(props: { qs: Question[] }) {
  const nav = useNav();
  return (
    <Show when={props.qs.length > 0} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>No questions were answered for it.</p>}>
      <dl {...stylex.attrs(s.qa)}>
        <For each={props.qs}>
          {(q) => {
            const [open, setOpen] = createSignal(false);
            return (
              <div {...stylex.attrs(s.qaRow)} data-perf="question">
                <dt {...stylex.attrs(s.q)}>
                  <Ticks text={q.question} />
                </dt>
                <dd {...stylex.attrs(s.a)}>
                  <Ticks text={q.answer} />{" "}
                  <Show when={q.claims.length > 0}>
                    <button type="button" {...stylex.attrs(ui.pick, ui.muted, ui.small)} aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
                      {q.claims.length} {q.claims.length === 1 ? "source" : "sources"}
                      <Cue open={open()} />
                    </button>
                  </Show>
                  <Show when={open()}>
                    <ClaimList m={nav.model()} ids={q.claims} />
                  </Show>
                </dd>
              </div>
            );
          }}
        </For>
      </dl>
    </Show>
  );
}

function Inside(props: { n: Node }) {
  const nav = useNav();
  const m = () => nav.model();
  const kids = () => m().children.get(props.n.id) ?? [];
  return (
    <NextList
      title={`Inside it (${kids().length})`}
      rows={kids().map((k) => ({
        ...partRow(m(), k.id, k.changeSummary ?? k.summary),
        name: (
          <>
            <Mark change={k.change} /> {k.name}
          </>
        ),
      }))}
    />
  );
}

function Connections(props: { n: Node }) {
  const nav = useNav();
  const conn = () => nav.model().connections(props.n.id);
  return (
    <Show when={conn().out.length + conn().into.length > 0} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>No connections.</p>}>
      <p {...stylex.attrs(ui.p, ui.muted, ui.small)}>Out ({conn().out.length})</p>
      <Lines edges={conn().out} from={props.n.id} />
      <p {...stylex.attrs(ui.p, ui.muted, ui.small)}>In ({conn().into.length})</p>
      <Lines edges={conn().into} from={props.n.id} />
    </Show>
  );
}

function Paths(props: { n: Node }) {
  return (
    <Show when={props.n.paths.length > 0}>
      <p {...stylex.attrs(ui.p, ui.muted, ui.small, ui.mono)}>{props.n.paths.join(" · ")}</p>
    </Show>
  );
}

/** The counts every variant names: what it does, conflicts, questions, connections, files. */
function counts(m: ReturnType<ReturnType<typeof useNav>["model"]>, n: Node) {
  const conn = m.connections(n.id);
  return {
    does: n.responsibilities.length,
    conflicts: purposesOf(m).conflictsAt(part(n.id)).length,
    questions: n.questions.length,
    lines: conn.out.length + conn.into.length,
    files: m.files(n.id).length,
    inside: (m.children.get(n.id) ?? []).length,
  };
}

// ---- B: one scroll, reordered, with a jump bar -------------------------------------------------

export function PartB(props: { n: Node }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const n = props.n;
  const c = () => counts(m(), n);
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const chip = (id: string, label: string, k: number, danger = false) => (
    <Show when={k > 0}>
      <button type="button" {...stylex.attrs(s.jump, danger && s.jumpDanger)} onClick={() => jump(id)}>
        {label} <b>{k}</b>
      </button>
    </Show>
  );
  return (
    <div data-perf="walk-part" data-id={n.id} data-variant="B">
      <Head n={n} />
      <nav {...stylex.attrs(s.jumpBar)} aria-label="Jump to">
        {chip("pb-does", "Does", c().does)}
        {chip("pb-conflicts", "Conflicts", c().conflicts, true)}
        {chip("pb-questions", "Questions", c().questions)}
        {chip("pb-inside", "Inside", c().inside)}
        {chip("pb-lines", "Lines", c().lines)}
        {chip("pb-files", "Files", c().files)}
      </nav>
      <InPurposes roles={p().roles(n.id)} />
      <Show when={n.responsibilities.length > 0}>
        <H3 id="pb-does">What it does ({n.responsibilities.length})</H3>
        <Responsibilities n={n} />
      </Show>
      <H3>What changed</H3>
      <Changes n={n} />
      <div id="pb-conflicts">
        <ConflictBox list={p().conflictsAt(part(n.id))} />
      </div>
      <Show when={n.questions.length > 0}>
        <H3 id="pb-questions">Questions ({n.questions.length})</H3>
        <QuestionsCompact qs={n.questions} />
      </Show>
      <div id="pb-inside">
        <Inside n={n} />
      </div>
      <H3 id="pb-lines">Connections ({c().lines})</H3>
      <Connections n={n} />
      <H3 id="pb-files">Files ({c().files})</H3>
      <Paths n={n} />
      <Fold summary={`${c().files} changed files`}>
        <FilesGrid n={n} />
      </Fold>
    </div>
  );
}

// ---- C: tabs -----------------------------------------------------------------------------------

/** One tab: its key (shared across places, so moving keeps the tab you're on), label, count and body. */
export interface TabDef {
  key: string;
  label: string;
  count?: number;
  danger?: boolean;
  body: () => Element;
}

// Kept across places: moving to another part (or the PR, a purpose, a line) keeps the tab you were
// reading, when that place has it and it isn't empty; else Overview.
const [tab, setTab] = createSignal("overview");

/** C's tab strip and the chosen tab's body. */
export function Tabbed(props: { tabs: TabDef[] }) {
  // Block bodies: StyleX evaluates an expression-bodied arrow read inside `attrs`.
  const usable = (t: TabDef) => {
    return t.count !== 0;
  };
  const current = () => {
    return props.tabs.find((t) => t.key === tab() && usable(t)) ?? props.tabs[0]!;
  };
  return (
    <>
      <div role="tablist" {...stylex.attrs(s.tabs)}>
        <For each={props.tabs}>
          {(t) => (
            <button
              type="button"
              role="tab"
              aria-selected={current().key === t.key ? "true" : "false"}
              disabled={!usable(t)}
              {...stylex.attrs(s.tab, current().key === t.key && s.tabOn)}
              onClick={() => setTab(t.key)}
            >
              {t.label}
              <Show when={t.count !== undefined}>
                <span {...stylex.attrs(s.count, t.danger && (t.count ?? 0) > 0 && s.countDanger)}>{t.count}</span>
              </Show>
            </button>
          )}
        </For>
      </div>
      <div role="tabpanel" {...stylex.attrs(s.tabBody)}>
        <Show when={current()} keyed>
          {(t) => t.body()}
        </Show>
      </div>
    </>
  );
}

export function PartC(props: { n: Node }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const n = props.n;
  const c = () => counts(m(), n);
  return (
    <div data-perf="walk-part" data-id={n.id} data-variant="C">
      <Head n={n} />
      <Tabbed
        tabs={[
          {
            key: "overview",
            label: "Overview",
            body: () => (
              <>
                <InPurposes roles={p().roles(n.id)} />
                <Show when={n.responsibilities.length > 0}>
                  <H3>What it does ({n.responsibilities.length})</H3>
                  <Responsibilities n={n} />
                </Show>
                <H3>What changed</H3>
                <Changes n={n} />
                <Inside n={n} />
              </>
            ),
          },
          { key: "conflicts", label: "Conflicts", count: c().conflicts, danger: true, body: () => <Conflicts list={p().conflictsAt(part(n.id))} /> },
          { key: "questions", label: "Questions", count: c().questions, body: () => <QuestionsCompact qs={n.questions} /> },
          { key: "lines", label: "Connections", count: c().lines, body: () => <Connections n={n} /> },
          {
            key: "files",
            label: "Files",
            count: c().files,
            body: () => (
              <>
                <Paths n={n} />
                <FilesGrid n={n} />
              </>
            ),
          },
        ]}
      />
    </div>
  );
}

// ---- D: the purposes as the spine --------------------------------------------------------------

export function PartD(props: { n: Node }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const n = props.n;
  const c = () => counts(m(), n);
  const all = () => p().conflictsAt(part(n.id));
  const tops = () => p().servedBy(n.id);
  const roles = () => p().roles(n.id);
  // A responsibility is on a purpose's path when a line the purpose carries uses it.
  const respsOf = (top: string) => {
    const carried = p().carries({ kind: "purpose", id: top });
    const used = new Set(
      m()
        .a.edges.filter((e) => e.uses !== undefined && carried.has(e.id) && m().ownerOf(e) === n.id)
        .map((e) => e.uses!),
    );
    return n.responsibilities.filter((r) => used.has(r.id));
  };
  const onSome = () => new Set(tops().flatMap((t) => respsOf(t).map((r) => r.id)));
  const others = () => n.responsibilities.filter((r) => !onSome().has(r.id));
  const conflictsOf = (top: string) => {
    const tree = new Set(p().tree(top));
    return all().filter((x) => x.touches.purposes.some((id) => tree.has(id)));
  };
  const loose = () => all().filter((x) => !tops().some((t) => conflictsOf(t).includes(x)));
  return (
    <div data-perf="walk-part" data-id={n.id} data-variant="D">
      <Head n={n} />
      <Changes n={n} />
      <H3>Its purposes, and what it does for each</H3>
      <Show when={tops().length > 0} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>None: the PR's purposes don't pass through it.</p>}>
        <div {...stylex.attrs(s.spine)}>
          <For each={tops()}>
            {(top) => (
              <PurposeCard
                n={n}
                top={top}
                roles={roles().filter((r) => p().top(r.purpose) === top)}
                resps={respsOf(top).map((r) => r.id)}
                conflicts={conflictsOf(top)}
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={others().length > 0}>
        <H3>Also does, on no purpose's path ({others().length})</H3>
        <Responsibilities n={{ ...n, responsibilities: others() }} />
      </Show>
      <ConflictBox list={loose()} />
      <div {...stylex.attrs(s.folds)}>
        <Fold summary={`Questions (${c().questions})`}>
          <QuestionsCompact qs={n.questions} />
        </Fold>
        <Fold summary={`Inside it (${c().inside})`}>
          <Inside n={n} />
        </Fold>
        <Fold summary={`Connections (${c().lines})`}>
          <Connections n={n} />
        </Fold>
        <Fold summary={`Files (${c().files})`}>
          <Paths n={n} />
          <FilesGrid n={n} />
        </Fold>
      </div>
    </div>
  );
}

function PurposeCard(props: { n: Node; top: string; roles: Role[]; resps: string[]; conflicts: Conflict[] }) {
  const nav = useNav();
  const p = () => purposesOf(nav.model());
  const [showConflicts, setShowConflicts] = createSignal(false);
  const resps = () => props.n.responsibilities.filter((r) => props.resps.includes(r.id));
  return (
    <section {...stylex.attrs(s.card)}>
      <div {...stylex.attrs(s.cardHead)}>
        <PurposeDot id={props.top} />
        <Pick to={{ kind: "purpose", ids: [props.top] }} accent>
          <strong>{p().byId.get(props.top)?.name ?? props.top}</strong>
        </Pick>
      </div>
      <For each={props.roles}>
        {(r) => (
          <p {...stylex.attrs(ui.p, s.cardRole)}>
            <Show when={r.purpose !== props.top}>
              <span {...stylex.attrs(ui.muted)}>{p().byId.get(r.purpose)?.name}: </span>
            </Show>
            <Ticks text={r.role} />
          </p>
        )}
      </For>
      <Show when={resps().length > 0}>
        <p {...stylex.attrs(ui.p, ui.muted, ui.small, s.cardSub)}>Uses here</p>
        <Responsibilities n={{ ...props.n, responsibilities: resps() }} />
      </Show>
      <Show when={props.conflicts.length > 0}>
        <button type="button" {...stylex.attrs(ui.pick, ui.small, s.dangerText, s.cardSub)} aria-expanded={showConflicts() ? "true" : "false"} onClick={() => setShowConflicts(!showConflicts())}>
          {props.conflicts.length} {props.conflicts.length === 1 ? "conflict" : "conflicts"}
          <Cue open={showConflicts()} />
        </button>
        <Show when={showConflicts()}>
          <ConflictBox list={props.conflicts} />
        </Show>
      </Show>
    </section>
  );
}

const s = stylex.create({
  bar: {
    borderRadius: 999,
    gap: 4,
    paddingBlock: 4,
    paddingInline: 6,
    alignItems: "center",
    backgroundColor: colors.fg,
    boxShadow: `0 4px 16px ${colors.popShadow}`,
    color: colors.bg,
    display: "flex",
    fontSize: 12,
    position: "fixed",
    transform: "translateX(-50%)",
    zIndex: 1000,
    bottom: 16,
    left: "50%",
  },
  barBtn: {
    font: "inherit",
    borderRadius: 999,
    borderWidth: 0,
    paddingBlock: 3,
    paddingInline: 9,
    backgroundColor: { default: "transparent", ":hover": colors.muted },
    color: "inherit",
    cursor: "pointer",
    fontWeight: 650,
  },
  barOn: { backgroundColor: { default: colors.accent, ":hover": colors.accent }, color: colors.accentFg },
  barName: { paddingInline: 8, opacity: 0.8 },
  dangerText: { color: colors.danger },
  facts: { margin: 0, gap: "4px 12px", display: "grid", gridTemplateColumns: "max-content 1fr", marginTop: 4 },
  factKey: { color: colors.muted, fontSize: 12, fontWeight: 650 },
  factValue: { margin: 0, lineHeight: 1.45, overflowWrap: "anywhere" },
  conflictBox: {
    borderColor: colors.danger,
    borderRadius: 4,
    borderStyle: "solid",
    borderWidth: 0,
    paddingInline: 12,
    backgroundColor: colors.cueLeave,
    borderInlineStartWidth: 3,
    marginTop: 18,
    paddingBottom: 8,
  },
  qa: { margin: 0, display: "flex", flexDirection: "column", marginTop: 4 },
  // Each question its own row, a rule between rows; the question bold, the answer under it on a rule of its own.
  qaRow: {
    gap: 6,
    paddingBlock: 12,
    display: "flex",
    flexDirection: "column",
    borderTopColor: colors.line,
    borderTopStyle: { default: "solid", ":first-child": "none" },
    borderTopWidth: 1,
  },
  q: { color: colors.fg, fontSize: 13.5, fontWeight: 650, lineHeight: 1.35 },
  a: {
    margin: 0,
    borderInlineStartColor: colors.accent,
    borderInlineStartStyle: "solid",
    borderInlineStartWidth: 2,
    color: colors.context,
    lineHeight: 1.5,
    overflowWrap: "anywhere",
    paddingInlineStart: 10,
  },
  jumpBar: {
    gap: 4,
    paddingBlock: 6,
    backgroundColor: colors.bg,
    display: "flex",
    flexWrap: "wrap",
    position: "sticky",
    zIndex: 2,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    marginTop: 12,
    top: 0,
  },
  jump: {
    font: "inherit",
    borderColor: colors.line,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 1,
    paddingInline: 8,
    backgroundColor: { default: colors.bg, ":hover": colors.hover },
    color: colors.muted,
    cursor: "pointer",
    fontSize: 12,
  },
  jumpDanger: { borderColor: colors.danger, color: colors.danger },
  tabs: {
    gap: 2,
    display: "flex",
    flexWrap: "wrap",
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    marginTop: 14,
  },
  tab: {
    font: "inherit",
    borderWidth: 0,
    gap: 5,
    paddingBlock: 6,
    paddingInline: 8,
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.muted, ":disabled": colors.line },
    cursor: { default: "pointer", ":disabled": "default" },
    display: "flex",
    fontWeight: 600,
    borderBottomColor: "transparent",
    borderBottomStyle: "solid",
    borderBottomWidth: 2,
    marginBottom: -1,
  },
  tabOn: { color: colors.fg, borderBottomColor: colors.accent, },
  count: { borderRadius: 999, paddingInline: 6, backgroundColor: colors.hover, fontSize: 11, fontVariantNumeric: "tabular-nums" },
  countDanger: { backgroundColor: colors.dangerBg, color: colors.accentFg },
  tabBody: { paddingTop: 2 },
  spine: { gap: 10, display: "flex", flexDirection: "column" },
  card: {
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 4,
    paddingBlock: 8,
    paddingInline: 10,
    display: "flex",
    flexDirection: "column",
  },
  cardHead: { alignItems: "baseline", display: "flex" },
  cardRole: { marginInlineStart: 14 },
  cardSub: { marginInlineStart: 14, marginTop: 4 },
  folds: { gap: 4, display: "flex", flexDirection: "column", marginTop: 22 },
});
