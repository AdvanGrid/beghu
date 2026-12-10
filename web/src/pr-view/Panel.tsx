// The PR view's panel: the walkthrough (Walk.tsx, #183) at the PR, a purpose, a part, a line and
// the unclaimed parts, each place's content split into tabs under its summary (PanelTabs.tsx); a
// step, a group and a boundary keep their reference panels. What this file gives the tabs, by
// place:
//
// - The PR (nothing selected): "All changes" (the stated-rule list), and "Description and
//   coverage": the description (verbatim, folded), coverage, the facets found, and "Since the
//   last analysis" (folded).
// - A part: what it does (each responsibility with its change and how many parts use it, from
//   the lines' `uses`), what changed and how it's built (Overview); its questions; its
//   connections (the ones the Lines menu hides listed faded, "hidden: test"); its files.
// - A line: "Questions and evidence": each connection's questions, facets, what it carries, when,
//   mode, boundaries crossed and evidence.
// - A step: previous and next, and the whole flow.
// - A group (a column, a box, the Shared box; slice 8): its name and what groups it, "N parts · N
//   changed", its lines to other blocks grouped by neighbour with counts, its members to pick
//   from, and for a box each member's placement with its claims (for the Shared box, each
//   member's values with theirs).
// - A boundary: what it is, its claims, and every line crossing it.
//
// Every claim sits in its own boundary (claims.tsx). Answers are short; depth is pulled one level
// at a time, without a fold in a fold: a question's answer shows with it and its claims one click
// further ("N sources ›"), each claim one line opening its evidence in place, and a
// responsibility, facet or how-it's-built row opens its claims in place, one step in.
import * as stylex from "@stylexjs/stylex";
import { createMemo, createSignal, Errored, For, Loading, Show, type Element } from "solid-js";
import { Dynamic } from "@solidjs/web";
import type { BuiltKind, Carried, CarriedCause, Edge, FacetAssignment, Node, Question } from "../bindings/analysis";
import { claimCount, ClaimList, useEvidencePaths } from "./claims";
import { standing, UNASSIGNED, UNKNOWN, UNSETTLED } from "./facets";
import type { Model } from "./model";
import { line, part, selOf, STEPS, useNav } from "./nav";
import { hiddenBy, parseLines, type Sel } from "./state";
import { ChangeWord, changeText, Cue, Fold, githubBlob, githubTree, Mark, Pick, Reveal, Ticks, ui, unticked } from "./ui";
import { colors } from "../tokens.stylex";
import { touched } from "./canvas/look";
import { useCanvas, useLight, type Stepping } from "./canvas/store";
import { ConflictWalk, DIRECTION, LineWalk, WHEN, PartWalk, PrWalk, PurposeWalk, UnclaimedWalk } from "./Walk";
import { createPanelTab, PanelTabContext } from "./PanelTabs";

export function Panel(props: { note?: string; dismiss: () => void }) {
  // The tab the reader chose, kept as they move from place to place (PanelTabs.tsx).
  const tab = createPanelTab();
  return (
    <PanelTabContext value={tab}>
      <PanelBody note={props.note} dismiss={props.dismiss} />
    </PanelTabContext>
  );
}

function PanelBody(props: { note?: string; dismiss: () => void }) {
  const nav = useNav();
  const c = useCanvas();
  return (
    <div {...stylex.attrs(s.panel)} data-perf="view-panel">
      <Show when={c.stepping()}>{(st) => <Stepper st={st()} />}</Show>
      <Show when={props.note}>
        {(n) => (
          <p role="status" {...stylex.attrs(ui.note, s.forward)} data-perf="forward-note">
            <span>{n()}</span>
            <button type="button" {...stylex.attrs(ui.pick, ui.muted)} aria-label="Dismiss" onClick={() => props.dismiss()}>
              ×
            </button>
          </p>
        )}
      </Show>
      {/* Keyed on the analysis as well as the selection: after Show it, a place whose ID
          survived shows the newer analysis's words, with its claims' boundaries afresh. */}
      <Show when={nav.model()} keyed>
        {(_model) => (
          <Show when={nav.sel()} keyed fallback={<PrWalk changes={<PrChanges />} rest={<PrRest />} />}>
            {(sel) => <Place sel={sel} />}
          </Show>
        )}
      </Show>
    </div>
  );
}

/**
 * Stepping through a responsibility's users (#170 §6): its "used by" row, kept lit above the
 * user selected (and the users lit on the canvas and in Path), "2 of 5", and ‹ › to the previous
 * and next. A click on the row itself steps to the next, as the row's first click picked the
 * first; both wrap. × ends it, as does any other selection.
 */
function Stepper(props: { st: Stepping }) {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const st = () => props.st;
  const n = () => st().users.length;
  const text = () => m().nodes.get(st().owner)?.responsibilities.find((r) => r.id === st().resp)?.text ?? st().resp;
  const go = (d: number) => c.step({ ...st(), at: st().at + d });
  return (
    <div role="group" aria-label="Stepping through a responsibility's users" {...stylex.attrs(ui.row, s.stepper)} data-perf="used-by-step">
      <button type="button" {...stylex.attrs(ui.pick, s.stepRow)} aria-label={`${m().name(st().owner)}: ${unticked(text())}, used by ${n()} parts: the next`} data-perf="used-by-row" onClick={() => go(1)}>
        {m().name(st().owner)}: <Ticks text={text()} /> · used by {n()} {n() === 1 ? "part" : "parts"}
      </button>
      <span {...stylex.attrs(ui.muted, ui.small, s.grow)} aria-live="polite" data-perf="used-by-at">
        {st().at + 1} of {n()}
      </span>
      <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} aria-label="The previous user" data-perf="used-by-prev" onClick={() => go(-1)}>
        ‹
      </button>
      <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} aria-label="The next user" data-perf="used-by-next" onClick={() => go(1)}>
        ›
      </button>
      <button type="button" {...stylex.attrs(ui.pick, ui.muted)} aria-label="Stop stepping through them" data-perf="used-by-stop" onClick={() => c.step(undefined)}>
        ×
      </button>
    </div>
  );
}

function Place(props: { sel: Sel }) {
  const nav = useNav();
  const m = () => nav.model();
  const sel = props.sel;
  switch (sel.kind) {
    case "part": {
      const nodes = sel.ids.map((id) => m().nodes.get(id)).filter((n): n is Node => n !== undefined);
      if (nodes.length !== 1) return <PartsPanel nodes={nodes} />;
      const n = nodes[0]!;
      return (
        <PartWalk
          n={n}
          tabs={{
            does: () => <Responsibilities n={n} />,
            facts: () => <PartFacts n={n} />,
            questions: () => <Questions m={m()} qs={n.questions} />,
            lines: () => <PartConnections n={n} />,
            files: () => <PartFiles n={n} />,
          }}
        />
      );
    }
    case "line": {
      const edges = sel.ids.map((id) => m().edges.get(id)).filter((e): e is Edge => e !== undefined);
      return edges.length ? <LineWalk edges={edges} reference={<LinePanel edges={edges} />} /> : <LinePanel edges={edges} />;
    }
    case "step":
      return <StepPanel scenario={sel.scenario} n={sel.n} />;
    case "purpose": {
      const ids = sel.ids.filter((id) => m().purposes.has(id));
      return ids.length === 1 ? <PurposeWalk id={ids[0]!} reference={<PurposePanel id={ids[0]!} />} /> : <PurposesPanel ids={ids} />;
    }
    case "conflict":
      return <ConflictWalk id={sel.id} />;
    case "unclaimed":
      return <UnclaimedWalk />;
    case "group":
      return <GroupPanel id={sel.id} />;
    case "boundary":
      return <BoundaryPanel id={sel.id} />;
  }
}

function H3(props: { children: Element }) {
  return <h3 {...stylex.attrs(ui.h3)}>{props.children}</h3>;
}

// ---- The PR ------------------------------------------------------------------------------------

/** "All changes, by kind": the PR's size, then the stated order's four groups. */
function PrChanges() {
  const nav = useNav();
  const m = () => nav.model();
  const a = () => m().a;
  return (
    <div data-perf="pr-panel">
      <p {...stylex.attrs(ui.p, ui.muted)}>
        {a().pr.repo}#{a().pr.number} · {a().pr.stats.files} files · <span {...stylex.attrs(changeText.added)}>+{a().pr.stats.additions.toLocaleString("en")}</span>{" "}
        <span {...stylex.attrs(changeText.removed)}>−{a().pr.stats.deletions.toLocaleString("en")}</span>
      </p>
      <For each={m().ranked()}>
        {(g) => (
          <section data-perf="rank-group">
            <H3>
              {g.title} ({g.items.length})
            </H3>
            <p {...stylex.attrs(ui.p, ui.muted, ui.small, s.rule)}>{g.rule}</p>
            <Show when={g.items.length > 0} fallback={<p {...stylex.attrs(ui.p, ui.muted, ui.small)}>None.</p>}>
              <ul {...stylex.attrs(ui.list)}>
                <For each={g.items}>
                  {(it) => (
                    <li {...stylex.attrs(ui.item)} data-perf="rank-item" data-kind={it.kind} data-id={it.id}>
                      <Mark change={it.change} />
                      <Pick to={it.kind === "line" ? line(it.id) : part(it.id)}><Ticks text={it.text} /></Pick>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </section>
        )}
      </For>
    </div>
  );
}

/** The rest of the PR's reference, after "All changes, by kind": the PR's description, coverage, the facets found, Since the last analysis. */
function PrRest() {
  const nav = useNav();
  const m = () => nav.model();
  const a = () => m().a;
  const partlyDrawn = () => a().nodes.filter((n) => n.drawn);
  return (
    <div data-perf="pr-rest">
      <H3>The PR</H3>
      <Fold summary="The PR's description" perf="description">
        <Show when={a().pr.description.trim()} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>The PR has no description.</p>}>
          <div {...stylex.attrs(s.description)}>{a().pr.description}</div>
        </Show>
      </Fold>

      <H3>Coverage</H3>
      <div {...stylex.attrs(ui.stack)} data-perf="coverage">
        <p {...stylex.attrs(ui.p)}><Ticks text={a().coverage.summary} /></p>
        <Show when={a().coverage.skipped.length > 0}>
          <Fold summary={`Skipped: ${a().coverage.skipped.reduce((n, k) => n + k.files, 0)} files not read line by line`}>
            <ul {...stylex.attrs(ui.list)}>
              <For each={a().coverage.skipped}>
                {(k) => (
                  <li>
                    <Ticks text={k.what} /> ({k.files} {k.files === 1 ? "file" : "files"}): <span {...stylex.attrs(ui.muted)}><Ticks text={k.reason} /></span>
                  </li>
                )}
              </For>
            </ul>
          </Fold>
        </Show>
        <Show when={a().coverage.notes.length > 0}>
          <Fold summary={`Notes (${a().coverage.notes.length})`}>
            <ul {...stylex.attrs(ui.list)}>
              <For each={a().coverage.notes}>{(n) => <li>{n}</li>}</For>
            </ul>
          </Fold>
        </Show>
        <Show when={a().coverage.references.length > 0}>
          <Fold summary={`References the run didn't serve (${a().coverage.references.length})`}>
            <ul {...stylex.attrs(ui.list)}>
              <For each={a().coverage.references}>
                {(r) => (
                  <li>
                    <span {...stylex.attrs(ui.mono)}>{r.ref}</span>:{" "}
                    <span {...stylex.attrs(ui.muted)}>{r.how === "own-tools" ? "read with the agent's own tools, never as evidence" : "unreached"}</span>
                  </li>
                )}
              </For>
            </ul>
          </Fold>
        </Show>
        <Show when={partlyDrawn().length > 0}>
          <Fold summary={`Partly drawn parts (${partlyDrawn().length})`}>
            <ul {...stylex.attrs(ui.list)}>
              <For each={partlyDrawn()}>
                {(n) => (
                  <li>
                    <Pick to={part(n.id)}>{n.name}</Pick>: <span {...stylex.attrs(ui.muted)}>
                      <DrawnLine n={n} />
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Fold>
        </Show>
      </div>

      <H3>Facets found</H3>
      <div {...stylex.attrs(ui.stack)} data-perf="facets-found">
        <For each={a().facets}>
          {(f) => (
            <Fold
              summary={
                <>
                  {f.name} <span {...stylex.attrs(ui.muted, ui.small)}>({f.appliesTo === "node" ? "parts" : "lines"})</span>
                </>
              }
            >
              <p {...stylex.attrs(ui.p, ui.muted)}><Ticks text={f.question} /></p>
              <ul {...stylex.attrs(ui.list)}>
                <For each={f.values.filter((v) => v.id !== UNKNOWN)}>
                  {(v) => (
                    <li data-perf="facet-value">
                      {v.label}: <span {...stylex.attrs(ui.muted)}><Ticks text={v.description} /></span>
                    </li>
                  )}
                </For>
                <Valueless facet={f.id} lines={f.appliesTo === "edge"} />
              </ul>
            </Fold>
          )}
        </For>
      </div>

      {/* `previous` names the analysis this one replaced; one stored before it said so may
          still have a `carried`. */}
      <Show when={m().g.previous || a().carried.length > 0}>
        <H3>Since the last analysis</H3>
        <SinceLast />
      </Show>
    </div>
  );
}

/** How many of a facet key's grey parts (or lines) show before "+N more". */
const VALUELESS_SHOWN = 8;

/**
 * The facet key's last entries, each only when some part (or line) is in it: those the code
 * doesn't settle (the facet's `unknown`), then those the analysis gives no value at all, both
 * drawn grey on the canvas. Each says how many, and names the first few as picks, with "+N more"
 * for the rest ("Couldn't tell from the code: 2 parts (instructions, sample)").
 */
function Valueless(props: { facet: string; lines: boolean }) {
  const nav = useNav();
  const m = () => nav.model();
  const which = (none: "unsettled" | "unassigned"): { sel: Sel; name: string }[] =>
    props.lines
      ? m()
          .a.edges.filter((e) => standing(e.facets, props.facet).none === none)
          .map((e) => ({ sel: line(e.id), name: `${m().name(e.from)} → ${m().name(e.to)}` }))
      : m()
          .a.nodes.filter((n) => n.kind !== "system" && standing(n.facets, props.facet).none === none)
          .map((n) => ({ sel: part(n.id), name: m().name(n.id) }));
  const unsettled = createMemo(() => which("unsettled"));
  const unassigned = createMemo(() => which("unassigned"));
  return (
    <>
      <Grey words={UNSETTLED} list={unsettled()} lines={props.lines} perf="facet-unknown" />
      <Grey words={UNASSIGNED} list={unassigned()} lines={props.lines} perf="facet-unassigned" />
    </>
  );
}

function Grey(props: { words: string; list: { sel: Sel; name: string }[]; lines: boolean; perf: string }) {
  const [all, setAll] = createSignal(false);
  const n = () => props.list.length;
  // One more than the bound shows whole: "+1 more" would take a name's room to hide one name.
  const cut = () => !all() && n() > VALUELESS_SHOWN + 1;
  const shown = () => (cut() ? props.list.slice(0, VALUELESS_SHOWN) : props.list);
  let item: HTMLLIElement | undefined;
  // The button goes with the click, so focus moves to the first name it shows.
  const more = () => {
    setAll(true);
    requestAnimationFrame(() => item?.querySelectorAll<HTMLElement>("a, button")[VALUELESS_SHOWN]?.focus());
  };
  const what = () => (props.lines ? (n() === 1 ? "line" : "lines") : n() === 1 ? "part" : "parts");
  return (
    <Show when={n() > 0}>
      <li ref={item} data-perf={props.perf}>
        {props.words}: <span {...stylex.attrs(ui.muted)}>{n()} {what()} (</span>
        <For each={shown()}>
          {(x, i) => (
            <>
              {i() > 0 ? ", " : ""}
              <Pick to={x.sel} accent>
                {x.name}
              </Pick>
            </>
          )}
        </For>
        <Show when={cut()}>
          {", "}
          <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} data-perf="facet-more" onClick={more}>
            +{n() - VALUELESS_SHOWN} more
          </button>
        </Show>
        <span {...stylex.attrs(ui.muted)}>)</span>
      </li>
    </Show>
  );
}

const CAUSES: { cause: CarriedCause; title: string }[] = [
  { cause: "code", title: "Code changed" },
  { cause: "correction", title: "Corrected" },
  { cause: "scope", title: "No longer drawn" },
];

/**
 * The upload's `carried`, folded, by cause: each entry with its reason and claims, flat under the
 * one fold. An empty one: every ID of the last analysis is still here.
 */
function SinceLast() {
  const nav = useNav();
  const m = () => nav.model();
  return (
    <Show
      when={m().a.carried.length > 0}
      fallback={
        <p {...stylex.attrs(ui.p, ui.muted)} data-perf="since-last">
          Every part, line and purpose of the last analysis is still here, under the same ID.
        </p>
      }
    >
    <Fold summary={`${m().a.carried.length} IDs of the last analysis went`} perf="since-last">
      <For each={CAUSES}>
        {(c) => {
          const entries = () => m().a.carried.filter((x) => x.cause === c.cause);
          return (
            <Show when={entries().length > 0}>
              <section data-perf={`since-${c.cause}`}>
                <h4 {...stylex.attrs(ui.h3)}>
                  {c.title} ({entries().length})
                </h4>
                <ul {...stylex.attrs(ui.list)}>
                  <For each={entries()}>{(x) => <CarriedItem x={x} />}</For>
                </ul>
              </section>
            </Show>
          );
        }}
      </For>
    </Fold>
    </Show>
  );
}

function CarriedItem(props: { x: Carried }) {
  const nav = useNav();
  const m = () => nav.model();
  return (
    <li {...stylex.attrs(ui.stack)} data-perf="carried">
      <p {...stylex.attrs(ui.p)}>
        <span {...stylex.attrs(ui.mono)}>{props.x.was}</span> <span {...stylex.attrs(ui.muted)}>{props.x.kind}</span>
        <Show when={props.x.now.length > 0}>
          {" → "}
          <For each={props.x.now}>
            {(id, i) => (
              <>
                {i() > 0 ? ", " : ""}
                <Pick to={selOf(m(), [id])} accent>
                  {m().name(id)}
                </Pick>
              </>
            )}
          </For>
        </Show>
      </p>
      <p {...stylex.attrs(ui.p, ui.muted)}><Ticks text={props.x.reason} /></p>
      <ClaimList m={m()} ids={props.x.claims} />
    </li>
  );
}

// ---- A part ------------------------------------------------------------------------------------

/** The paths a list of claims' code evidence shows (`useEvidencePaths`). */
type EvidencePaths = (ids: readonly string[]) => string[];

/**
 * Whether `p`, one of `d`'s paths, is a file: what the graph says (`Model.pathIs`), else `d`'s own
 * claims' code evidence, lines of `p` itself making it a file and of a path under it a folder.
 * Without `evidence` (the claims not in, or failed), or with neither, a folder, as a module
 * mostly is.
 */
function isFile(m: Model, d: Node, p: string, evidence?: EvidencePaths): boolean {
  const known = m.pathIs(p);
  if (known !== undefined) return known === "file";
  if (!evidence) return false;
  const shown = evidence([...d.responsibilities.flatMap((r) => r.claims), ...d.questions.flatMap((q) => q.claims)]);
  return shown.includes(p) && !shown.some((x) => x.startsWith(`${p}/`));
}

/**
 * The folders inside a part's paths that its drawing reaches, relative to the path they're in
 * and sorted: every folder, at any depth, on the way to a part drawn inside it (a folder part is
 * one itself; a file part's folders are), counted as `drawn.folders` counts them (the part's own
 * paths aside).
 */
export function drawnFolders(m: Model, n: Node, evidence?: EvidencePaths): string[] {
  const bases = n.paths.map((p) => p.replace(/\/+$/, ""));
  const inside = new Set<string>();
  for (const id of m.subtree(n.id)) {
    if (id === n.id) continue;
    const d = m.nodes.get(id);
    if (!d) continue;
    for (const raw of d.paths) {
      const p = raw.replace(/\/+$/, "");
      const base = bases.find((b) => b === "" || b === "." || p.startsWith(`${b}/`));
      if (base === undefined) continue;
      const rel = base === "" || base === "." ? p : p.slice(base.length + 1);
      const segs = rel.split("/");
      // A file part reaches its folders; a folder part, itself too.
      const folders = isFile(m, d, p, evidence) ? segs.length - 1 : segs.length;
      for (let i = 1; i <= folders; i++) inside.add(segs.slice(0, i).join("/"));
    }
  }
  return [...inside].sort();
}

/** "6 of 20 folders drawn (src, tests): …", for a partly drawn part. */
function drawnLine(m: Model, n: Node, evidence?: EvidencePaths): string {
  const total = n.drawn?.folders ?? 0;
  const drawn = drawnFolders(m, n, evidence);
  const rest = Math.max(0, total - drawn.length);
  const which = drawn.length ? ` (${drawn.join(", ")})` : "";
  return `${drawn.length} of ${total} folders drawn${which}: no line, step, purpose or conflict in this PR reaches the other ${rest}.`;
}

/**
 * `drawnLine`, the claims' evidence deciding the paths the graph can't: a moment's placeholder
 * while they're on their way, and the graph's word alone if they failed.
 */
function DrawnLine(props: { n: Node }) {
  const nav = useNav();
  const evidence = useEvidencePaths();
  return (
    <Errored fallback={drawnLine(nav.model(), props.n)}>
      <Loading fallback="counting the folders drawn…">{drawnLine(nav.model(), props.n, evidence)}</Loading>
    </Errored>
  );
}

function PartsPanel(props: { nodes: Node[] }) {
  return (
    <div data-perf="parts-panel">
      <p {...stylex.attrs(ui.p, ui.muted)}>{props.nodes.length} parts, selected together</p>
      <ul {...stylex.attrs(ui.list, s.gap)}>
        <For each={props.nodes}>
          {(n) => (
            <li {...stylex.attrs(ui.stack)}>
              <span {...stylex.attrs(ui.row)}>
                <Mark change={n.change} />
                <Pick to={part(n.id)} accent>
                  {n.name}
                </Pick>
              </span>
              <span {...stylex.attrs(ui.p, ui.muted)}><Ticks text={n.summary} /></span>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}

/**
 * What a part is, for the top of its Overview: its kind and the part it's in, its one-line
 * summary, and its paths, each a link to GitHub.
 */
function PartIs(props: { n: Node }) {
  const nav = useNav();
  const m = () => nav.model();
  const n = props.n;
  const parent = () => (n.parent !== undefined && m().nodes.get(n.parent)?.kind !== "system" ? n.parent : undefined);
  const sha = () => (n.change === "removed" ? m().g.mergeBase : m().g.headSha);
  return (
    <div data-perf="part-is">
      <H3>What it is</H3>
      <p {...stylex.attrs(ui.p, ui.muted, ui.small, s.isKind)}>
        {KIND[n.kind] ?? n.kind}
        <Show when={parent()}>
          {(p) => (
            <>
              {" in "}
              <Pick to={part(p())} accent>
                {m().name(p())}
              </Pick>
            </>
          )}
        </Show>
      </p>
      <p {...stylex.attrs(ui.p)} data-perf="part-summary">
        <Ticks text={n.summary} />
      </p>
      <Show when={n.paths.length > 0}>
        <div {...stylex.attrs(ui.row, s.gap)} data-perf="part-paths">
          <For each={n.paths}>
            {(p) => (
              <a href={githubTree(m().g.repo, sha(), p)} target="_blank" rel="noreferrer external" {...stylex.attrs(ui.link, ui.mono, ui.small)}>
                {p}
              </a>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

const KIND: Record<string, string> = {
  system: "System",
  service: "Service",
  app: "App",
  library: "Library",
  module: "Module",
  store: "Store",
  external: "External system",
  actor: "Person or caller",
};

/**
 * A part's facts for its Overview: what it is (`PartIs`), partly drawn, what changed (its change
 * and `changeSummary`; or, when it didn't change, how many of its connections did), and how it's
 * built (decisions, constraints and assumptions, then its facets), each row opening its claims.
 */
function PartFacts(props: { n: Node }) {
  const nav = useNav();
  const m = () => nav.model();
  const n = props.n;
  const conn = createMemo(() => m().connections(n.id));
  const outside = n.kind === "external" || n.kind === "actor" || n.kind === "store";
  const newLines = () => [...conn().out, ...conn().into].filter((e) => e.change !== "unchanged").length;
  return (
    <div data-perf="part-facts" data-id={n.id}>
      <PartIs n={n} />
      <Show when={n.drawn}>
        <p {...stylex.attrs(ui.p, ui.muted, ui.small, s.gap)} data-perf="partly-drawn">
          Partly drawn: <DrawnLine n={n} />
        </p>
      </Show>
      <Show
        when={n.change !== "unchanged"}
        fallback={
          <Show when={newLines() > 0}>
            <H3>What changed</H3>
            <p {...stylex.attrs(ui.p)}>
              {outside ? `${newLines()} of its connections are new or changed in this PR.` : `Its own code didn't change in this PR; ${newLines()} of its connections are new or changed.`}
            </p>
          </Show>
        }
      >
        <H3>What changed</H3>
        <p {...stylex.attrs(ui.p)} data-perf="now-does">
          <ChangeWord change={n.change} />
          <Show when={n.changeSummary}>{(t) => <>: <Ticks text={t()} /></>}</Show>
        </p>
      </Show>
      <Show when={n.facets.length > 0 || (n.built ?? []).length > 0}>
        <section data-perf="built">
          <H3>How it's built</H3>
          <ul {...stylex.attrs(ui.table)}>
            <For each={n.built ?? []}>
              {(b) => (
                <li {...stylex.attrs(ui.tableRow)} data-perf="built-row" data-kind={b.kind}>
                  <Reveal
                    line={
                      <>
                        <span {...stylex.attrs(ui.muted)}>{BUILT[b.kind]}: </span>
                        <Ticks text={b.text} />
                      </>
                    }
                  >
                    <ClaimList m={m()} ids={b.claims} />
                  </Reveal>
                </li>
              )}
            </For>
          </ul>
          <Facets m={m()} list={n.facets} />
        </section>
      </Show>
    </div>
  );
}

const BUILT: Record<BuiltKind, string> = { decision: "Decision", constraint: "Constraint", assumption: "Assumption" };

/** A part's responsibilities: each with its change, "used by N parts" (stepping) and its claims. */
function Responsibilities(props: { n: Node }) {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const n = props.n;
  return (
    <ul {...stylex.attrs(ui.table)} data-perf="responsibilities">
      <For each={n.responsibilities}>
        {(r) => {
          const users = () => m().usersOf(n.id, r.id);
          // "Used by N parts": hovering the row lights its users on the canvas and in Path's
          // current column; a click selects the first and steps through them (`Stepper`).
          const lit = useLight();
          const light = () => {
            if (users().length) lit.on(users());
          };
          return (
            <li
              {...stylex.attrs(ui.tableRow)}
              data-perf="responsibility"
              onPointerEnter={(e) => users().length && lit.hover(e, users())}
              onPointerLeave={() => lit.off()}
              onFocusIn={light}
              onFocusOut={() => lit.off()}
            >
              <Reveal
                line={
                  <>
                    <Mark change={r.change} /> <Ticks text={r.text} />
                  </>
                }
                aside={
                  <Show when={users().length > 0}>
                    <button
                      type="button"
                      {...stylex.attrs(ui.pick, ui.muted, ui.small)}
                      aria-label={`Used by ${users().length} ${users().length === 1 ? "part" : "parts"}: select the first, then step through them`}
                      data-perf="used-by"
                      onClick={() => c.step({ owner: n.id, resp: r.id, users: users(), at: 0 })}
                    >
                      used by {users().length} {users().length === 1 ? "part" : "parts"}
                    </button>
                  </Show>
                }
              >
                <Show when={users().length > 0}>
                  <p {...stylex.attrs(ui.p, ui.small)}>
                    <span {...stylex.attrs(ui.muted)}>Used by </span>
                    <For each={users()}>
                      {(u, i) => (
                        <>
                          {i() > 0 ? ", " : ""}
                          <Pick to={part(u)} accent>
                            {m().name(u)}
                          </Pick>
                        </>
                      )}
                    </For>
                  </p>
                </Show>
                <ClaimList m={m()} ids={r.claims} />
              </Reveal>
            </li>
          );
        }}
      </For>
    </ul>
  );
}

/** A part's connections, out then in. */
function PartConnections(props: { n: Node }) {
  const nav = useNav();
  const conn = createMemo(() => nav.model().connections(props.n.id));
  return (
    <div data-perf="part-connections">
      <Show when={conn().out.length > 0}>
        <H3>Out ({conn().out.length})</H3>
        <Lines edges={conn().out} from={props.n.id} />
      </Show>
      <Show when={conn().into.length > 0}>
        <H3>In ({conn().into.length})</H3>
        <Lines edges={conn().into} from={props.n.id} />
      </Show>
    </div>
  );
}

/** A part's changed files, one grid so the counts line up. */
function PartFiles(props: { n: Node }) {
  const nav = useNav();
  const m = () => nav.model();
  const files = () => m().files(props.n.id);
  return (
    <div data-perf="part-files">
      <div {...stylex.attrs(s.files)} data-perf="files">
        <For each={files()}>
          {(f) => (
            <>
              <span {...stylex.attrs(s.count, f.added > 0 ? changeText.added : s.zero)}>+{f.added.toLocaleString("en")}</span>
              <span {...stylex.attrs(s.count, f.removed > 0 ? changeText.removed : s.zero)}>−{f.removed.toLocaleString("en")}</span>
              <span {...stylex.attrs(s.fileCell)} data-perf="file">
                <a
                  href={githubBlob(m().g.repo, f.status === "removed" ? m().g.mergeBase : m().g.headSha, f.path)}
                  target="_blank"
                  rel="noreferrer external"
                  {...stylex.attrs(ui.link, ui.mono)}
                >
                  {f.path}
                </a>
                <Show when={f.status !== "modified"}>
                  <span {...stylex.attrs(ui.muted)}> ({f.status === "added" ? "new" : f.status === "removed" ? "deleted" : "renamed"})</span>
                </Show>
                <Show when={f.generated}>
                  <span {...stylex.attrs(ui.muted)}> (generated)</span>
                </Show>
                <Show when={f.summary}>{(t) => <span {...stylex.attrs(s.fileSummary)}><Ticks text={t()} /></span>}</Show>
              </span>
            </>
          )}
        </For>
      </div>
    </div>
  );
}

/** A part's lines, each a pick: the other end, its label, what it crosses; hidden ones faded. */
function Lines(props: { edges: Edge[]; from: string }) {
  const nav = useNav();
  const m = () => nav.model();
  const lines = () => parseLines(nav.state().lines);
  return (
    <ul {...stylex.attrs(ui.list, s.lines)}>
      <For each={props.edges}>
        {(e) => {
          // A block body: StyleX evaluates an expression-bodied arrow read inside `attrs`.
          const hidden = () => {
            return hiddenBy(e, lines());
          };
          const out = m().within(e.from, props.from);
          return (
            <li {...stylex.attrs(ui.item, hidden() !== undefined && ui.faded)} data-perf="connection" data-hidden={hidden() ? "" : undefined}>
              <Mark change={e.change} />
              <span>
                <Pick to={line(e.id)}>
                  {out ? "→ " : "← "}
                  {m().name(out ? e.to : e.from)}: <Ticks text={e.label} />
                </Pick>
                <Show when={e.boundaries.length > 0}>
                  <span {...stylex.attrs(ui.muted)}> ⟂ {e.boundaries.map((b) => m().boundaries.get(b)?.name ?? b).join(", ")}</span>
                </Show>
                <Show when={hidden()}>{(h) => <span {...stylex.attrs(ui.muted, ui.small)}> ({h()})</span>}</Show>
              </span>
            </li>
          );
        }}
      </For>
    </ul>
  );
}

/**
 * A place's questions: each a heading of its own, the answer under it on a rule in the accent,
 * and its claims one click further ("N sources ›"); a rule between one question and the next.
 * Outside a tab (a line's, with its connection's other facts) under a "Questions" heading.
 */
function Questions(props: { m: Model; qs: Question[]; heading?: boolean }) {
  return (
    <Show when={props.qs.length > 0}>
      <Show when={props.heading}>
        <H3>Questions</H3>
      </Show>
      <ul {...stylex.attrs(ui.list, s.questions)} data-perf="questions">
        <For each={props.qs}>{(q) => <QuestionRow m={props.m} q={q} level={props.heading ? "h4" : "h3"} />}</For>
      </ul>
    </Show>
  );
}

/** One question; `level`, h3 straight under a tab, h4 under a "Questions" heading. */
function QuestionRow(props: { m: Model; q: Question; level: "h3" | "h4" }) {
  const [open, setOpen] = createSignal(false);
  const n = () => props.q.claims.length;
  return (
    <li {...stylex.attrs(s.questionRow)} data-perf="question">
      <Dynamic component={props.level} {...stylex.attrs(s.question)} data-perf="question-text">
        <Ticks text={props.q.question} />
      </Dynamic>
      <div {...stylex.attrs(s.answered)}>
        <p {...stylex.attrs(ui.p)}>
          <span data-perf="answer">
            <Ticks text={props.q.answer} />
          </span>
          <Show when={n() > 0}>
            {" "}
            <button type="button" {...stylex.attrs(ui.pick, ui.muted, ui.small)} aria-expanded={open() ? "true" : "false"} data-perf="question-sources" onClick={() => setOpen(!open())}>
              {n()} {n() === 1 ? "source" : "sources"}
              <Cue open={open()} />
            </button>
          </Show>
        </p>
        <Show when={open()}>
          <ClaimList m={props.m} ids={props.q.claims} />
        </Show>
      </div>
    </li>
  );
}

/** Facet assignments in words, each value with its claims. */
function Facets(props: { m: Model; list: FacetAssignment[] }) {
  return (
    <ul {...stylex.attrs(ui.table)} data-perf="facets">
      <For each={props.list}>
        {(f) => {
          const def = props.m.facets.get(f.facet);
          const label = (v: string) => (v === UNKNOWN ? UNSETTLED.toLowerCase() : (def?.values.find((x) => x.id === v)?.label ?? v));
          return (
            <li {...stylex.attrs(ui.tableRow)}>
              <Reveal
                line={
                  <>
                    <span {...stylex.attrs(ui.muted)}>{def?.name ?? f.facet}: </span>
                    {f.values.map((v) => label(v.value)).join(", ")}
                    <Show when={f.was}>{(was) => <span {...stylex.attrs(changeText.modified)}> (was {was().map(label).join(", ")})</span>}</Show>
                  </>
                }
              >
                <For each={f.values}>
                  {(v) => (
                    <div {...stylex.attrs(ui.stack)}>
                      <span {...stylex.attrs(ui.small, ui.muted)}>{label(v.value)}</span>
                      <ClaimList m={props.m} ids={v.claims} />
                    </div>
                  )}
                </For>
              </Reveal>
            </li>
          );
        }}
      </For>
    </ul>
  );
}

// ---- A line ------------------------------------------------------------------------------------


function LinePanel(props: { edges: Edge[] }) {
  return (
    <div data-perf="line-panel">
      <Show when={props.edges.length > 1}>
        <p {...stylex.attrs(ui.p, ui.muted, s.gap)}>{props.edges.length} connections, selected together</p>
      </Show>
      <For each={props.edges}>{(e) => <LineDetail e={e} />}</For>
    </div>
  );
}

function LineDetail(props: { e: Edge }) {
  const nav = useNav();
  const m = () => nav.model();
  const e = props.e;
  const hidden = () => hiddenBy(e, parseLines(nav.state().lines));
  const uses = () => {
    if (e.uses === undefined) return undefined;
    const queue = [e.to];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const r = m().nodes.get(id)?.responsibilities.find((x) => x.id === e.uses);
      if (r) return { node: id, text: r.text };
      queue.push(...(m().children.get(id) ?? []).map((c) => c.id));
    }
    return undefined;
  };
  return (
    <section {...stylex.attrs(s.connection)} data-perf="line" data-id={e.id}>
      <p {...stylex.attrs(ui.p, ui.muted)}>
        {e.kind} · {WHEN[e.when].toLowerCase()} · {e.mode}
        <Show when={hidden()}>{(h) => <> · {h()}</>}</Show>
      </p>
      {/* Its ends as picks, and its label: the walk above names it in plain text, and its
          own walk, when it has one, may not say the label. */}
      <h2 {...stylex.attrs(ui.h2)}>
        <Pick to={part(e.from)} accent>
          {m().name(e.from)}
        </Pick>
        {" → "}
        <Pick to={part(e.to)} accent>
          {m().name(e.to)}
        </Pick>
      </h2>
      <p {...stylex.attrs(ui.p, s.gap)}><Ticks text={e.label} /></p>
      <p {...stylex.attrs(ui.p, s.gap)} data-perf="change">
        <ChangeWord change={e.change} />
      </p>
      <dl {...stylex.attrs(s.props)}>
        <Show when={e.data}>
          {(d) => (
            <>
              <dt {...stylex.attrs(s.key)}>Carries</dt>
              <dd {...stylex.attrs(s.value)} data-perf="carries">
                <Ticks text={d().what} />, {DIRECTION[d().direction]}
              </dd>
            </>
          )}
        </Show>
        <Show when={uses()}>
          {(u) => (
            <>
              <dt {...stylex.attrs(s.key)}>Uses</dt>
              <dd {...stylex.attrs(s.value)}>
                <Ticks text={u().text} /> <span {...stylex.attrs(ui.muted)}>of {m().name(u().node)}</span>
              </dd>
            </>
          )}
        </Show>
        <dt {...stylex.attrs(s.key)}>When</dt>
        <dd {...stylex.attrs(s.value)} data-perf="when">
          {WHEN[e.when]}
          <Show when={e.occurs}>{(o) => <>: <Ticks text={o()} /></>}</Show>
        </dd>
        <dt {...stylex.attrs(s.key)}>Mode</dt>
        <dd {...stylex.attrs(s.value)}>{e.mode === "n/a" ? "not a call" : e.mode === "sync" ? "synchronous" : "asynchronous"}</dd>
        <Show when={e.boundaries.length > 0}>
          <dt {...stylex.attrs(s.key)}>Crosses</dt>
          <dd {...stylex.attrs(s.value)} data-perf="crosses">
            <For each={e.boundaries}>
              {(b, i) => {
                const x = m().boundaries.get(b);
                return (
                  <>
                    {i() > 0 ? ", " : ""}
                    <Pick to={{ kind: "boundary", id: b }} accent perf="boundary-pick">
                      {x ? `${x.name} (${x.kind})` : b}
                    </Pick>
                  </>
                );
              }}
            </For>
          </dd>
        </Show>
      </dl>
      <Questions m={m()} qs={e.questions} heading />
      <Show when={e.facets.length > 0}>
        <H3>How it's built</H3>
        <Facets m={m()} list={e.facets} />
      </Show>
      <H3>Evidence</H3>
      <Show when={e.claims.length > 0} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>None.</p>}>
        <span {...stylex.attrs(ui.muted, ui.small)}>{claimCount(m(), e.claims)}</span>
        <ClaimList m={m()} ids={e.claims} />
      </Show>
    </section>
  );
}

// ---- A step ------------------------------------------------------------------------------------

function StepPanel(props: { scenario: string; n: number }) {
  const nav = useNav();
  const m = () => nav.model();
  const sc = () => m().scenarios.get(props.scenario)!;
  const st = () => sc().steps[props.n - 1]!;
  const step = (n: number): Sel => ({ kind: "step", scenario: props.scenario, n });
  const chapterAt = (i: number) => sc().chapters.find((c) => c.from === i);
  return (
    <div data-perf="step-panel">
      <p {...stylex.attrs(ui.p, ui.muted)}>
        <Ticks text={sc().title} /> · step {props.n} of {sc().steps.length}
      </p>
      <div {...stylex.attrs(ui.row, s.gap)}>
        <button type="button" {...stylex.attrs(ui.button)} disabled={props.n <= 1} onClick={() => nav.select(step(props.n - 1), STEPS)}>
          ← Previous
        </button>
        <button type="button" {...stylex.attrs(ui.button)} disabled={props.n >= sc().steps.length} onClick={() => nav.select(step(props.n + 1), STEPS)}>
          Next →
        </button>
      </div>
      <h2 {...stylex.attrs(ui.h2, s.gap)}><Ticks text={st().action} /></h2>
      <p {...stylex.attrs(ui.p, s.gap)}>
        <Pick to={part(st().from)} accent>
          {m().name(st().from)}
        </Pick>
        {" → "}
        <Pick to={part(st().to)} accent>
          {m().name(st().to)}
        </Pick>
      </p>
      <Show when={st().data}>{(d) => <p {...stylex.attrs(ui.p, s.gap)}>Carries: <Ticks text={d()} /></p>}</Show>
      <p {...stylex.attrs(ui.p, s.gap)}>
        <ChangeWord change={st().change} />
      </p>
      <Show when={st().edge}>
        {(e) => (
          <div {...stylex.attrs(ui.row, s.gap)}>
            <button type="button" {...stylex.attrs(ui.button)} onClick={() => nav.select(line(e()))}>
              The line it travels
            </button>
          </div>
        )}
      </Show>
      <H3>Evidence</H3>
      <ClaimList m={m()} ids={st().claims} />
      <H3>The whole flow</H3>
      <p {...stylex.attrs(ui.p, ui.muted)}>Starts when <Ticks text={sc().trigger} />.</p>
      <ol {...stylex.attrs(s.flow)} data-perf="flow">
        <For each={sc().steps}>
          {(x, i) => (
            <>
              <Show when={chapterAt(i())}>{(c) => <li {...stylex.attrs(s.chapter)}><Ticks text={c().title} /></li>}</Show>
              <li {...stylex.attrs(ui.item)} aria-current={i() + 1 === props.n ? "step" : undefined}>
                <span {...stylex.attrs(ui.muted, s.stepNo)}>{i() + 1}.</span>
                <Mark change={x.change} />
                <button type="button" {...stylex.attrs(ui.pick, i() + 1 === props.n && s.current)} onClick={() => nav.select(step(i() + 1))}>
                  {m().name(x.from)} → {m().name(x.to)}: <Ticks text={x.action} />
                </button>
              </li>
            </>
          )}
        </For>
      </ol>
    </div>
  );
}

// ---- A purpose's reference: its parts and lines, with their claims -----------------------------
// Each part that serves it is a card: its name and role, then its claims under a rule, so where
// one part ends and the next begins reads at a glance. Each line its flow passes along is a card
// too. Hovering or focusing a card lights its part (or line) on the canvas, as Conflicts' cards do.

function PurposePanel(props: { id: string }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => m().purposes.get(props.id)!;
  return (
    <div data-perf="purpose-panel">
      <H3>Parts that serve it ({p().serves.length})</H3>
      <ul {...stylex.attrs(s.cards)}>
        <For each={p().serves}>
          {(x) => (
            <LitCard what={{ nodes: [x.node], edges: [] }} perf="serving-part" id={x.node}>
              <div {...stylex.attrs(s.cardHead)}>
                <Pick to={part(x.node)} accent>
                  <span {...stylex.attrs(s.cardName)}>{m().name(x.node)}</span>
                </Pick>
                <Show when={x.claims.length > 0}>
                  <span {...stylex.attrs(ui.muted, ui.small, s.cardCount)}>
                    {x.claims.length} {x.claims.length === 1 ? "claim" : "claims"}
                  </span>
                </Show>
              </div>
              <p {...stylex.attrs(ui.p)}>
                <Ticks text={x.role} />
              </p>
              <Show when={x.claims.length > 0}>
                <div {...stylex.attrs(s.cardClaims)}>
                  <ClaimList m={m()} ids={x.claims} />
                </div>
              </Show>
            </LitCard>
          )}
        </For>
      </ul>
      <Show when={p().carries.length > 0}>
        <H3>Lines its flow passes along ({p().carries.length})</H3>
        <ul {...stylex.attrs(s.cards)}>
          <For each={p().carries}>
            {(x) => {
              const e = m().edges.get(x.edge);
              return (
                <LitCard what={{ nodes: [], edges: [x.edge] }} perf="carried-line" id={x.edge}>
                  <div {...stylex.attrs(s.cardHead)}>
                    <Pick to={line(x.edge)} accent>
                      <span {...stylex.attrs(s.cardName)}>{e ? `${m().name(e.from)} → ${m().name(e.to)}` : x.edge}</span>
                    </Pick>
                  </div>
                  <p {...stylex.attrs(ui.p)}>
                    <Ticks text={x.why} />
                  </p>
                </LitCard>
              );
            }}
          </For>
        </ul>
      </Show>
    </div>
  );
}

/** A card of a purpose's reference, lighting `what` on the canvas while hovered or focused. */
function LitCard(props: { what: { nodes: string[]; edges: string[] }; perf: string; id: string; children: Element }) {
  const lit = useLight();
  return (
    <li
      {...stylex.attrs(s.card)}
      data-perf={props.perf}
      data-id={props.id}
      onPointerEnter={(e) => lit.hover(e, props.what)}
      onPointerLeave={() => lit.off()}
      onFocusIn={() => lit.on(props.what)}
      onFocusOut={() => lit.off()}
    >
      {props.children}
    </li>
  );
}

/** A split purpose's halves, selected together. */
function PurposesPanel(props: { ids: string[] }) {
  const nav = useNav();
  const m = () => nav.model();
  return (
    <div data-perf="purposes-panel">
      <p {...stylex.attrs(ui.p, ui.muted)}>{props.ids.length} purposes, selected together</p>
      <ul {...stylex.attrs(ui.list, s.gap)}>
        <For each={props.ids}>
          {(id) => (
            <li {...stylex.attrs(ui.stack)}>
              <Pick to={{ kind: "purpose", ids: [id] }} accent>
                {m().purposes.get(id)!.name}
              </Pick>
              <span {...stylex.attrs(ui.p, ui.muted)}>
                {m().purposes.get(id)!.kind} · serves {m().purposes.get(id)!.serves.length} parts
              </span>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}

// ---- A group -----------------------------------------------------------------------------------

function GroupPanel(props: { id: string }) {
  const nav = useNav();
  const c = useCanvas();
  const m = () => nav.model();
  const g = () => c.scene().groups.get(props.id);
  return (
    <div data-perf="group-panel" data-id={props.id}>
      <Show
        when={g()}
        fallback={
          <>
            <p {...stylex.attrs(ui.p, ui.muted)}>Group</p>
            <p {...stylex.attrs(ui.p, s.gap)}>This group isn't drawn with the canvas's current Boxes and lens.</p>
          </>
        }
      >
        {(gr) => {
          const members = () => gr().members.map((id) => m().nodes.get(id)).filter((n): n is Node => n !== undefined);
          const changed = () => members().filter((n) => touched(m(), n.id) && n.kind !== "actor" && n.kind !== "external" && n.kind !== "store").length;
          const what = () => {
            const x = gr();
            if (x.kind === "column") return COLUMN_WHAT[x.column];
            if (x.kind === "shared") return `Parts with several values of ${x.by}, in one box rather than in each value's.`;
            if (x.facet === undefined) return `Parts whose paths share the folder ${x.value}.`;
            return `Parts whose ${x.by} is ${x.title}.`;
          };
          // Lines to other blocks, by neighbour: the drawn block holding each line's other end.
          const neighbours = createMemo(() => {
            const sc = c.scene();
            const inside = new Set<string>();
            for (const top of gr().members) for (const x of m().subtree(top)) inside.add(x);
            const by = new Map<string, { out: string[]; into: string[] }>();
            for (const e of sc.edges) {
              const a = inside.has(e.from), b = inside.has(e.to);
              if (a === b) continue;
              const other = a ? e.to : e.from;
              const h = sc.holder(other) ?? other;
              const row = by.get(h) ?? { out: [], into: [] };
              (a ? row.out : row.into).push(e.id);
              by.set(h, row);
            }
            return [...by].map(([id, r]) => ({ id, name: sc.groups.get(id)?.title ?? m().name(id), ...r })).sort((x, y) => y.out.length + y.into.length - (x.out.length + x.into.length));
          });
          return (
            <>
              <p {...stylex.attrs(ui.p, ui.muted)}>{gr().kind === "column" ? "Column" : gr().kind === "shared" ? `Shared box · ${gr().by}` : `Box · grouped by ${gr().by}`}</p>
              <h2 {...stylex.attrs(ui.h2)}>{gr().title}</h2>
              <p {...stylex.attrs(ui.p, s.gap)}>{what()}</p>
              <p {...stylex.attrs(ui.p, ui.muted, s.gap)} data-perf="group-counts">
                {members().length} {members().length === 1 ? "part" : "parts"} · {changed()} changed
              </p>
              <H3>Lines to other blocks</H3>
              <Show when={neighbours().length > 0} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>None in this lens.</p>}>
                <ul {...stylex.attrs(ui.list)} data-perf="group-neighbours">
                  <For each={neighbours()}>
                    {(r) => (
                      <li {...stylex.attrs(ui.item)} data-perf="group-neighbour">
                        <Pick to={{ kind: "line", ids: [...r.out, ...r.into] }}>{r.name}</Pick>
                        <span {...stylex.attrs(ui.muted, ui.small)}>
                          {[r.out.length ? `${r.out.length} out` : "", r.into.length ? `${r.into.length} in` : ""].filter(Boolean).join(" · ")}
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <H3>{gr().kind === "column" ? "Its parts" : "Its parts, and why each is here"}</H3>
              <ul {...stylex.attrs(ui.list)} data-perf="group-members">
                <For each={members()}>
                  {(n) => (
                    <li data-perf="group-member" data-id={n.id}>
                      <div {...stylex.attrs(ui.item)}>
                        <Mark change={n.change} />
                        <Pick to={part(n.id)} accent>
                          {n.name}
                        </Pick>
                      </div>
                      <Show when={gr().kind !== "column"}>
                        <Show when={gr().facet} fallback={<p {...stylex.attrs(ui.p, ui.muted, ui.small)}>Its paths: {n.paths.join(", ")}</p>}>
                          {(f) => <Facets m={m()} list={n.facets.filter((x) => x.facet === f())} />}
                        </Show>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </>
          );
        }}
      </Show>
    </div>
  );
}

const COLUMN_WHAT: Record<string, string> = {
  people: "People and callers that reach the system: they never change, and their lines carry the change.",
  changed: "Parts whose own code changed in this PR, or a part inside them did.",
  unchanged: "Parts this PR leaves alone: their code and everything inside them is as it was.",
  outside: "External systems and stores the system talks to. The PR never changes them; their lines carry the change.",
};

// ---- A boundary --------------------------------------------------------------------------------

function BoundaryPanel(props: { id: string }) {
  const nav = useNav();
  const m = () => nav.model();
  const b = () => m().boundaries.get(props.id);
  const crossing = () => m().a.edges.filter((e) => e.boundaries.includes(props.id));
  return (
    <div data-perf="boundary-panel" data-id={props.id}>
      <Show when={b()} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>This boundary isn't in this analysis.</p>}>
        {(x) => (
          <>
            <p {...stylex.attrs(ui.p, ui.muted)}>Boundary · {x().kind}</p>
            <h2 {...stylex.attrs(ui.h2)}>{x().name}</h2>
            <H3>Evidence</H3>
            <Show when={x().claims.length > 0} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>None.</p>}>
              <span {...stylex.attrs(ui.muted, ui.small)}>{claimCount(m(), x().claims)}</span>
              <ClaimList m={m()} ids={x().claims} />
            </Show>
            <H3>What crosses it ({crossing().length})</H3>
            <ul {...stylex.attrs(ui.list)} data-perf="boundary-crossing">
              <For each={crossing()}>
                {(e) => (
                  <li {...stylex.attrs(ui.item)} data-perf="crossing">
                    <Mark change={e.change} />
                    <Pick to={line(e.id)}>
                      {m().name(e.from)} → {m().name(e.to)}: <Ticks text={e.label} />
                    </Pick>
                  </li>
                )}
              </For>
            </ul>
          </>
        )}
      </Show>
    </div>
  );
}

const s = stylex.create({
  panel: { padding: 16, fontSize: 13 },
  // A purpose's reference: a card per part or line, its claims under a rule.
  cards: { margin: 0, padding: 0, gap: 8, listStyle: "none", display: "flex", flexDirection: "column" },
  card: {
    borderColor: { default: colors.line, ":focus-within": colors.accent, ":hover": colors.accent, },
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 4,
    paddingBlock: 8,
    paddingInline: 10,
    backgroundColor: { default: colors.bg, ":hover": colors.bgRaised },
    display: "flex",
    flexDirection: "column",
    transitionDuration: "120ms",
    transitionProperty: "border-color, background-color",
  },
  cardHead: { gap: 8, alignItems: "baseline", display: "flex", justifyContent: "space-between" },
  cardName: { fontWeight: 600 },
  cardCount: { flexShrink: 0, whiteSpace: "nowrap" },
  cardClaims: { marginInline: -4, borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, marginTop: 4, paddingTop: 2, },
  stepper: { borderRadius: 6, paddingBlock: 4, paddingInline: 6, alignItems: "center", backgroundColor: colors.bgRaised, marginBottom: 12 },
  // The "used by" row, kept lit while its users are stepped through.
  stepRow: { borderRadius: 4, paddingInline: 4, backgroundColor: colors.selected, textAlign: "start" },
  grow: { flexGrow: 1 },
  forward: { gap: 8, alignItems: "flex-start", display: "flex", justifyContent: "space-between", marginBottom: 12 },
  gap: { marginTop: 6 },
  rule: { marginBottom: 4 },
  description: {
    padding: 8,
    borderRadius: 6,
    backgroundColor: colors.bgRaised,
    lineHeight: 1.5,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
  },
  lines: { marginBottom: 6 },
  connection: {
    borderBottomColor: colors.line,
    borderBottomStyle: { default: "solid", ":last-child": "none" },
    borderBottomWidth: 1,
    marginBottom: 16,
    paddingBottom: 16,
  },
  props: { margin: 0, gap: "4px 12px", display: "grid", gridTemplateColumns: "max-content 1fr", marginTop: 10, },
  key: { color: colors.muted },
  value: { margin: 0, overflowWrap: "anywhere" },
  files: { gap: "2px 10px", display: "grid", fontSize: 12, gridTemplateColumns: "max-content max-content 1fr", },
  count: { fontVariantNumeric: "tabular-nums", textAlign: "end" },
  zero: { color: colors.muted },
  fileCell: { overflowWrap: "anywhere", minWidth: 0, },
  fileSummary: { color: colors.muted, display: "block" },
  flow: { margin: 0, padding: 0, gap: 3, listStyle: "none", display: "flex", flexDirection: "column" },
  chapter: { color: colors.muted, fontSize: 11, fontWeight: 650, marginTop: 6 },
  stepNo: { fontVariantNumeric: "tabular-nums", textAlign: "end", minWidth: 20 },
  current: { fontWeight: 650 },
  questions: { marginTop: 4 },
  // One question and its answer: a rule above every one but the first.
  questionRow: {
    gap: 6,
    paddingBlock: 12,
    display: "flex",
    flexDirection: "column",
    borderTopColor: colors.line,
    borderTopStyle: { default: "solid", ":first-child": "none" },
    borderTopWidth: 1,
  },
  question: { margin: 0, color: colors.fg, fontSize: 13.5, fontWeight: 650, lineHeight: 1.35, overflowWrap: "anywhere" },
  // The answer and its claims, under the question on a rule of their own.
  answered: {
    gap: 6,
    borderInlineStartColor: colors.accent,
    borderInlineStartStyle: "solid",
    borderInlineStartWidth: 2,
    color: colors.context,
    display: "flex",
    flexDirection: "column",
    lineHeight: 1.5,
    paddingInlineStart: 10,
  },
  isKind: { marginBottom: 2 },
});
