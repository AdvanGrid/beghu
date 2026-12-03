// The panel's walkthrough (#183, layout A "Reader" of #159): at the whole PR (nothing selected), a
// purpose or sub-purpose, a part, a line and the unclaimed parts, the panel reads as a walk
// through the PR's purposes. A step, a boundary and a group keep their reference panels.
//
// - Top, everywhere: where the reader came from, when they followed a link here ("← ‹place›",
//   "Back to ‹place›" to screen readers), unless the trail names it already; a trail back up
//   ("Up from here": the PR › purpose, or the part's parents; the place itself isn't in it, its
//   title names it), a kind line ("The whole
//   PR · 4 purposes", "Purpose · feature", "Sub-purpose · process", "Part · 2 purposes" counting
//   top-level purposes, "Connection") and the title, a purpose's with its dot.
// - The walk: intro, journey and destination as one paragraph, its source chips at the end, one
//   per kind (`PR`, `#N`, `code ×n`, counted from the graph's stubs before the claims arrive),
//   then "Stated, not found in code" when no claim behind it has code evidence, the walk resting
//   on what the description or an issue says; when some do and others don't, a quiet "N claims
//   only stated ›". Either opens those claims with their quotes; hovering, focusing or opening
//   it says why. "N couldn't be determined ›" opens the claims with no evidence at all, each
//   with where it looked, so every claim behind a walk is reachable from it. A chip opens its
//   sources under the paragraph. A part or line with no
//   written walk gets one built from the code view's one-liners, and says so.
// - Then, by place: a purpose's "Rules it sets"; a part's or line's "In this PR's purposes",
//   grouped by top-level purpose; a line's What flows, When and Needed by; a part's "How it's
//   built" and "What it now does"; the next level, numbered ("Its purposes, in order", "The
//   journey", "Inside it", "The connections"), each row lighting what it names on the canvas
//   while hovered and standing on it when clicked; at the PR, "N changed parts serve no purpose
//   ›"; Conflicts (n); and the reference folded at the end ("All changes, by kind" at the PR,
//   "Questions, facets, files and evidence" elsewhere).
// - The fallback: with `unbacked`, its sentence leads the PR's panel in the walk's place, "All
//   changes, by kind" unfolded under it, then Conflicts (n), then the rest of the reference.
import * as stylex from "@stylexjs/stylex";
import { createSignal, For, Show, type Element } from "solid-js";
import type { BuiltKind, Edge, Node, Purpose, Rule, Walk } from "../bindings/analysis";
import { colors } from "../tokens.stylex";
import { useLight } from "./canvas/store";
import { ClaimList, SourceBox } from "./claims";
import { Conflicts } from "./Conflicts";
import type { Model } from "./model";
import { line, part, useNav } from "./nav";
import { issueLabel, lineWalk, partWalk, purposesOf, sourcesOf, type Purposes, type Role, type Walked } from "./purposes";
import { PurposeDot } from "./PurposeDot";
import { sameSel, type Sel } from "./state";
import { Cue, Fold, Mark, Pick, Reveal, Ticks, ui } from "./ui";
import { Tabbed, variant } from "./prototype-panel/PartVariants";

/** A crumb of the trail: what it names and where it goes (undefined: the PR). */
export interface Crumb {
  label: string;
  to: Sel | undefined;
  purpose?: string;
}

/**
 * A place's name, as "← ‹place›" says it: the PR, a purpose, a part, a line or several (as
 * `LineWalk`'s title), the unclaimed parts; anything else (a conflict, several parts, a place
 * this analysis doesn't have), "Back".
 */
function placeName(m: Model, sel: Sel | undefined): string {
  if (!sel) return "The whole PR";
  const ids = "ids" in sel ? sel.ids : [];
  const one = ids.length === 1 ? ids[0]! : "";
  const e = sel.kind === "line" ? m.edges.get(one) : undefined;
  const name =
    sel.kind === "purpose" ? m.purposes.get(one)?.name
    : sel.kind === "part" ? m.nodes.get(one) && m.name(one)
    : e ? `${m.name(e.from)} → ${m.name(e.to)}`
    : sel.kind === "line" && ids.length > 1 ? `${ids.length} connections`
    : sel.kind === "unclaimed" ? "Unclaimed parts"
    : undefined;
  return name || "Back";
}

/**
 * The top of every place: "← ‹place›", where the reader came from when they followed a link here
 * (the panel's, Path's) and the way back there (`Nav.came`), unless the trail names it already;
 * the trail, the kind line and the title.
 */
export function Top(props: { trail: Crumb[]; kind: string; title: Element; purpose?: string }) {
  const nav = useNav();
  const came = () => {
    const f = nav.came();
    return f && !props.trail.some((t) => sameSel(t.to, f.sel)) ? f : undefined;
  };
  return (
    <header {...stylex.attrs(s.top)} data-perf="walk-top">
      <Show when={came()}>
        {(f) => (
          <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} aria-label={`Back to ${placeName(nav.model(), f().sel)}`} data-perf="came-from" onClick={() => f().back()}>
            ← {placeName(nav.model(), f().sel)}
          </button>
        )}
      </Show>
      <Show when={props.trail.length > 0}>
        <nav {...stylex.attrs(s.trail)} aria-label="Up from here" data-perf="walk-trail">
          <For each={props.trail}>
            {(t, i) => (
              <>
                <Show when={i() > 0}>
                  <span {...stylex.attrs(ui.muted)} aria-hidden="true">
                    {" › "}
                  </span>
                </Show>
                <Pick to={t.to} accent perf="crumb">
                  <Show when={t.purpose}>{(id) => <PurposeDot id={id()} />}</Show>
                  {t.label}
                </Pick>
              </>
            )}
          </For>
        </nav>
      </Show>
      <p {...stylex.attrs(ui.p, ui.muted, ui.small)} data-perf="walk-kind">
        {props.kind}
      </p>
      <h2 {...stylex.attrs(ui.h2)} data-perf="walk-title">
        <Show when={props.purpose}>{(id) => <PurposeDot id={id()} big />}</Show>
        {props.title}
      </h2>
    </header>
  );
}

/** The PR's own crumb, first in every trail but its own. */
export const prCrumb = (m: Model): Crumb => ({ label: `#${m.a.pr.number}`, to: undefined });

/**
 * A walk's paragraph, its chips, "Stated, not found in code" (or "N claims only stated ›"), "N
 * couldn't be determined ›" for the claims with no evidence, and what's opened under it.
 */
export function WalkText(props: { walked: Walked }) {
  const nav = useNav();
  const m = () => nav.model();
  const w = (): Walk => props.walked.walk;
  const src = () => sourcesOf(m(), w().claims);
  const [open, setOpen] = createSignal<string>();
  const [why, setWhy] = createSignal(false);
  const toggle = (k: string) => setOpen(open() === k ? undefined : k);
  const chip = (k: string, label: string) => (
    <button type="button" {...stylex.attrs(s.chip, open() === k && s.chipOn)} aria-expanded={open() === k ? "true" : "false"} data-perf="source-chip" data-chip={k} onClick={() => toggle(k)}>
      {label}
    </button>
  );
  return (
    <div {...stylex.attrs(s.walk)} data-perf="walk">
      <p {...stylex.attrs(s.para)} data-perf="walk-text">
        <Ticks text={w().intro} /> <Ticks text={w().journey} /> <Ticks text={w().destination} />{" "}
        <Show when={src().description > 0}>{chip("description", "PR")} </Show>
        <For each={src().issues}>{(x) => <>{chip(`issue:${x.ref}`, issueLabel(m(), x.ref))} </>}</For>
        <Show when={src().unnamedIssues > 0}>{chip("issue", src().unnamedIssues === 1 ? "issue" : `issue ×${src().unnamedIssues}`)} </Show>
        <Show when={src().code > 0}>{chip("code", src().code === 1 ? "code" : `code ×${src().code}`)}</Show>
        <Show when={src().stated.length > 0}>
          {" "}
          <button
            type="button"
            {...stylex.attrs(ui.pick, ui.small, src().coded ? ui.muted : s.stated)}
            aria-expanded={open() === "stated" ? "true" : "false"}
            aria-describedby="walk-stated-why"
            data-perf={src().coded ? "only-stated" : "stated"}
            onClick={() => toggle("stated")}
            onPointerEnter={() => setWhy(true)}
            onPointerLeave={() => setWhy(false)}
            onFocus={() => setWhy(true)}
            onBlur={() => setWhy(false)}
          >
            {src().coded ? `${src().stated.length} ${src().stated.length === 1 ? "claim" : "claims"} only stated` : "Stated, not found in code"}
            <Cue open={open() === "stated"} />
          </button>
        </Show>
        <Show when={src().none.length > 0}>
          {" "}
          <button type="button" {...stylex.attrs(ui.pick, ui.small, ui.muted)} aria-expanded={open() === "none" ? "true" : "false"} data-perf="undetermined" onClick={() => toggle("none")}>
            {src().none.length} couldn't be determined
            <Cue open={open() === "none"} />
          </button>
        </Show>
      </p>
      <Show when={src().stated.length > 0}>
        <p id="walk-stated-why" {...stylex.attrs(ui.p, ui.small, ui.muted, !(why() || open() === "stated") && s.hidden)} data-perf="stated-why" role="note">
          The description or an issue says {src().coded ? "these" : "so"}; the analysis found no code that shows {src().coded ? "them" : "it"}.
        </p>
      </Show>
      <Show when={props.walked.built}>
        <p {...stylex.attrs(ui.p, ui.small, ui.muted)} data-perf="walk-built">
          No walkthrough was written for this; it's built from the code view's one-liners.
        </p>
      </Show>
      <Show when={open()} keyed>
        {(k) => (
          <SourceBox
            m={m()}
            ids={k === "stated" ? src().stated : k === "none" ? src().none : w().claims}
            kind={k === "description" || k === "code" || k === "stated" || k === "none" ? k : "issue"}
            issue={k.startsWith("issue:") ? k.slice("issue:".length) : undefined}
          />
        )}
      </Show>
    </div>
  );
}

/** A heading of the walkthrough. */
function H3(props: { children: Element }) {
  return <h3 {...stylex.attrs(ui.h3)}>{props.children}</h3>;
}

/** One row of the next level: a number, a name and one line; hovering lights it, a click stands on it. */
export interface Next {
  to: Sel;
  name: Element;
  line: string;
  light: { nodes: string[]; edges: string[] };
  purpose?: string;
}

export function NextList(props: { title: string; rows: Next[]; note?: string }) {
  return (
    <Show when={props.rows.length > 0}>
      <section data-perf="walk-next">
        <H3>{props.title}</H3>
        <Show when={props.note}>{(n) => <p {...stylex.attrs(ui.p, ui.small, ui.muted, s.note)}>{n()}</p>}</Show>
        <ol {...stylex.attrs(s.next)}>
          <For each={props.rows}>{(r, i) => <NextRow r={r} n={i() + 1} />}</For>
        </ol>
      </section>
    </Show>
  );
}

function NextRow(props: { r: Next; n: number }) {
  const nav = useNav();
  const lit = useLight();
  const r = props.r;
  return (
    <li>
      <button
        type="button"
        {...stylex.attrs(s.stop)}
        data-perf="next-row"
        onClick={() => {
          lit.off();
          nav.select(r.to);
        }}
        onPointerEnter={() => lit.on(r.light)}
        onPointerLeave={() => lit.off()}
        onFocus={() => lit.on(r.light)}
        onBlur={() => lit.off()}
      >
        <span {...stylex.attrs(s.num)}>{props.n}</span>
        <span {...stylex.attrs(s.stopBody)}>
          <span {...stylex.attrs(s.stopName)}>
            <Show when={r.purpose}>{(id) => <PurposeDot id={id()} />}</Show>
            {r.name}
          </span>
          <span {...stylex.attrs(ui.muted, ui.small)}><Ticks text={r.line} /></span>
        </span>
        <span {...stylex.attrs(ui.muted)} aria-hidden="true">
          ›
        </span>
      </button>
    </li>
  );
}

/** What a purpose lights on the canvas: its parts and its lines (its sub-purposes' too). */
export const purposeLight = (p: Purposes, id: string) => ({ nodes: [...p.members({ kind: "purpose", id })], edges: [...p.carries({ kind: "purpose", id })] });

/** A purpose as a row of the next level. */
const purposeRow = (p: Purposes, q: Purpose): Next => ({ to: { kind: "purpose", ids: [q.id] }, name: q.name, line: q.walk.intro, light: purposeLight(p, q.id), purpose: q.id });

/** A part as a row. */
export const partRow = (m: Model, id: string, text: string): Next => ({ to: part(id), name: m.name(id), line: text, light: { nodes: [id], edges: [] } });

/** A line as a row. */
const lineRow = (m: Model, e: Edge, text: string): Next => ({ to: line(e.id), name: `${m.name(e.from)} → ${m.name(e.to)}`, line: text, light: { nodes: [e.from, e.to], edges: [e.id] } });

/** The folded reference at the end of a place. */
function Reference(props: { title: string; children: Element; open?: boolean }) {
  return (
    <section {...stylex.attrs(s.reference)} data-perf="walk-reference">
      <Fold summary={<span {...stylex.attrs(s.referenceTitle)}>{props.title}</span>} open={props.open} perf="reference">
        {props.children}
      </Fold>
    </section>
  );
}

// ---- The PR ------------------------------------------------------------------------------------

/**
 * The PR's place. `changes` is the reference's "All changes, by kind", `rest` the rest of it (the
 * PR's description, coverage, the facets found, Since the last analysis): both folded at the end,
 * after Conflicts. In the fallback (`unbacked`), its sentence leads instead of the walk, "All
 * changes, by kind" unfolded under it, then Conflicts, then the rest of the reference, folded.
 */
export function PrWalk(props: { changes: Element; rest: Element }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const n = () => p().tops.length;
  const unclaimed = () => m().a.unclaimed.length;
  const overview = () => (
    <>
      <NextList title="Its purposes, in order" rows={p().tops.map((q) => purposeRow(p(), q))} />
      <Show when={unclaimed() > 0}>
        <p {...stylex.attrs(ui.p, s.gap)}>
          <Pick to={{ kind: "unclaimed" }} accent perf="to-unclaimed">
            {unclaimed()} changed {unclaimed() === 1 ? "part serves" : "parts serve"} no purpose ›
          </Pick>
        </p>
      </Show>
    </>
  );
  return (
    <div data-perf="walk-pr">
      <Top trail={[]} kind={n() ? `The whole PR · ${n()} ${n() === 1 ? "purpose" : "purposes"}` : "The whole PR · no purposes"} title={m().a.pr.title} />
      <Show
        when={m().a.unbacked}
        fallback={
          <>
            <WalkText walked={{ walk: m().a.walk, built: false }} />
            {/* PROTOTYPE: C's tabs (`prototype-panel`). */}
            <Show
              when={variant() === "C"}
              fallback={
                <>
                  {overview()}
                  <Conflicts list={p().conflictsAt({ kind: "pr" })} />
                  <Reference title="All changes, by kind">
                    {props.changes}
                    {props.rest}
                  </Reference>
                </>
              }
            >
              <Tabbed
                tabs={[
                  { key: "overview", label: "Purposes", body: overview },
                  { key: "conflicts", label: "Conflicts", count: p().conflictsAt({ kind: "pr" }).length, danger: true, body: () => <Conflicts list={p().conflictsAt({ kind: "pr" })} /> },
                  { key: "changes", label: "All changes", body: () => props.changes },
                  { key: "about", label: "Description and coverage", body: () => props.rest },
                ]}
              />
            </Show>
          </>
        }
      >
        {(why) => (
          <>
            <p {...stylex.attrs(ui.note, s.gap)} data-perf="unbacked">
              <Ticks text={why()} />
            </p>
            <Reference title="All changes, by kind" open>
              {props.changes}
            </Reference>
            <Conflicts list={p().conflictsAt({ kind: "pr" })} />
            <Reference title="The PR, coverage and the facets found">{props.rest}</Reference>
          </>
        )}
      </Show>
    </div>
  );
}

// ---- A purpose ---------------------------------------------------------------------------------

export function PurposeWalk(props: { id: string; reference: Element }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const q = () => p().byId.get(props.id)!;
  const sub = () => q().parent != null && p().byId.has(q().parent!);
  const trail = (): Crumb[] => [
    prCrumb(m()),
    ...p().ancestors(props.id).map((a) => ({ label: p().byId.get(a)!.name, to: { kind: "purpose", ids: [a] } as Sel, purpose: a })),
  ];
  // The journey: its stops; without any written, its sub-purposes, then the parts that serve it.
  const stops = (): Next[] =>
    q().stops.flatMap((st): Next[] => {
      const sp = p().byId.get(st.ref);
      if (sp) return [{ ...purposeRow(p(), sp), line: st.line }];
      if (m().nodes.has(st.ref)) return [partRow(m(), st.ref, st.line)];
      const e = m().edges.get(st.ref);
      return e ? [lineRow(m(), e, st.line)] : [];
    });
  const overview = () => <PurposeOverview q={q()} stops={stops()} fallback={fallback()} />;
  const fallback = (): Next[] => [...p().subs(props.id).map((sp) => purposeRow(p(), sp)), ...q().serves.filter((x) => m().nodes.has(x.node)).map((x) => partRow(m(), x.node, x.role))];
  return (
    <div data-perf="walk-purpose" data-id={props.id}>
      <Top trail={trail()} kind={`${sub() ? "Sub-purpose" : "Purpose"} · ${q().kind}`} title={q().name} purpose={props.id} />
      <WalkText walked={{ walk: q().walk, built: false }} />
      <Show
        when={variant() === "C"}
        fallback={
          <>
            {overview()}
            <Conflicts list={p().conflictsAt({ kind: "purpose", id: props.id })} />
            <Reference title="Questions, facets, files and evidence">{props.reference}</Reference>
          </>
        }
      >
        <Tabbed
          tabs={[
            { key: "overview", label: "Overview", body: overview },
            { key: "conflicts", label: "Conflicts", count: p().conflictsAt({ kind: "purpose", id: props.id }).length, danger: true, body: () => <Conflicts list={p().conflictsAt({ kind: "purpose", id: props.id })} /> },
            { key: "parts", label: "Parts and lines", count: q().serves.length + q().carries.length, body: () => props.reference },
          ]}
        />
      </Show>
    </div>
  );
}

function PurposeOverview(props: { q: Purpose; stops: Next[]; fallback: Next[] }) {
  return (
    <>
      <Show when={(props.q.rules ?? []).length > 0}>
        <section data-perf="rules">
          <H3>Rules it sets</H3>
          <ul {...stylex.attrs(ui.list, s.rules)}>
            <For each={props.q.rules ?? []}>{(r) => <RuleRow r={r} />}</For>
          </ul>
        </section>
      </Show>
      <Show
        when={props.stops.length > 0}
        fallback={<NextList title="The journey" rows={props.fallback} note="No journey was written for it: these are its sub-purposes, then the parts that serve it, each with its role." />}
      >
        <NextList title="The journey" rows={props.stops} />
      </Show>
    </>
  );
}

/** One rule: its text, its scope muted, and the result of its check; how it was checked opens under it. */
function RuleRow(props: { r: Rule }) {
  const nav = useNav();
  const m = () => nav.model();
  const ck = () => props.r.checked;
  const conflict = () => m().a.conflicts.find((c) => c.rule === props.r.id);
  return (
    <li {...stylex.attrs(s.rule)} data-perf="rule" data-id={props.r.id}>
      <p {...stylex.attrs(ui.p)}>
        <Ticks text={props.r.text} /> <span {...stylex.attrs(ui.muted, ui.small)}>· {props.r.scope}</span>
      </p>
      <p {...stylex.attrs(ui.p, ui.small)} data-perf="rule-result">
        <Show
          when={ck().breaks > 0}
          fallback={
            <span {...stylex.attrs(s.holds)}>
              Checked {ck().found} {ck().found === 1 ? "site" : "sites"}: {ck().holds === ck().found ? (ck().found === 1 ? "it holds" : "all hold") : `${ck().holds} hold`}
            </span>
          }
        >
          <span>
            Checked {ck().found} {ck().found === 1 ? "site" : "sites"}: {ck().holds} hold,{" "}
            <Show when={conflict()} fallback={<span {...stylex.attrs(s.breaks)}>{ck().breaks} break</span>}>
              {(c) => (
                <button type="button" {...stylex.attrs(ui.pick, s.breaks)} data-perf="rule-breaks" onClick={() => nav.select({ kind: "conflict", id: c().id })}>
                  {ck().breaks} break ›
                </button>
              )}
            </Show>
          </span>
        </Show>
        <Show when={ck().undetermined > 0}>
          <span {...stylex.attrs(ui.muted)}> · {ck().undetermined} not determined</span>
        </Show>
      </p>
      <Reveal line={<span {...stylex.attrs(ui.muted, ui.small)}>How it was checked</span>} perf="rule-how">
        <p {...stylex.attrs(ui.p, ui.small)} data-perf="rule-searched">
          <Ticks text={ck().searched} />
        </p>
        <ClaimList m={m()} ids={props.r.sources} />
      </Reveal>
    </li>
  );
}

// ---- A part and a line: "In this PR's purposes" ------------------------------------------------

/** Roles grouped by top-level purpose: one dot and its name, its own role, its sub-purposes' under it. */
export function InPurposes(props: { roles: Role[] }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const groups = () => {
    const out: { top: string; roles: Role[] }[] = [];
    for (const r of props.roles) {
      const t = p().top(r.purpose);
      const g = out.find((x) => x.top === t);
      if (g) g.roles.push(r);
      else out.push({ top: t, roles: [r] });
    }
    return out;
  };
  const via = (r: Role) => (r.via ? <span {...stylex.attrs(ui.muted, ui.small)}> (through {m().nodes.get(r.via)?.name ?? r.via})</span> : null);
  return (
    <section data-perf="in-purposes">
      <H3>In this PR's purposes</H3>
      <Show when={props.roles.length > 0} fallback={<p {...stylex.attrs(ui.p, ui.muted)} data-perf="in-none">None: the PR's purposes don't pass through it.</p>}>
        <ul {...stylex.attrs(ui.list, s.roles)}>
          <For each={groups()}>
            {(g) => {
              const lit = useLight();
              return (
                <li
                  {...stylex.attrs(s.role)}
                  data-perf="in-purpose"
                  data-id={g.top}
                  onPointerEnter={() => lit.on(purposeLight(p(), g.top))}
                  onPointerLeave={() => lit.off()}
                >
                  <div {...stylex.attrs(s.roleHead)}>
                    <PurposeDot id={g.top} />
                    <Pick to={{ kind: "purpose", ids: [g.top] }} accent>
                      <strong>{p().byId.get(g.top)?.name ?? g.top}</strong>
                    </Pick>
                  </div>
                  <For each={g.roles.filter((r) => r.purpose === g.top)}>
                    {(r) => (
                      <p {...stylex.attrs(ui.p, s.roleLine)} data-perf="role">
                        <Ticks text={r.role} />
                        {via(r)}
                      </p>
                    )}
                  </For>
                  <Show when={g.roles.some((r) => r.purpose !== g.top)}>
                    <ul {...stylex.attrs(ui.list, s.subRoles)}>
                      <For each={g.roles.filter((r) => r.purpose !== g.top)}>
                        {(r) => (
                          <li data-perf="sub-role" data-id={r.purpose}>
                            <Pick to={{ kind: "purpose", ids: [r.purpose] }} accent>
                              {p().byId.get(r.purpose)?.name ?? r.purpose}
                            </Pick>
                            <p {...stylex.attrs(ui.p, s.roleLine)} data-perf="role">
                              <Ticks text={r.role} />
                              {via(r)}
                            </p>
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </section>
  );
}

// ---- A part ------------------------------------------------------------------------------------

export const BUILT: Record<BuiltKind, string> = { decision: "Decision", constraint: "Constraint", assumption: "Assumption" };

export function PartWalk(props: { n: Node; reference: Element }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const n = props.n;
  const sys = () => m().system?.id;
  const trail = (): Crumb[] => [prCrumb(m()), ...[...m().ancestors(n.id)].reverse().filter((x) => x !== sys()).map((x) => ({ label: m().nodes.get(x)?.name ?? x, to: part(x) }))];
  const tops = () => p().servedBy(n.id).length;
  const kids = () => m().children.get(n.id) ?? [];
  return (
    <div data-perf="walk-part" data-id={n.id}>
      <Top trail={trail()} kind={`Part · ${tops()} ${tops() === 1 ? "purpose" : "purposes"}`} title={n.name} />
      <WalkText walked={partWalk(p(), n)} />
      <InPurposes roles={p().roles(n.id)} />
      <Show when={(n.built ?? []).length > 0}>
        <section data-perf="built">
          <H3>How it's built</H3>
          <ul {...stylex.attrs(ui.list)}>
            <For each={n.built ?? []}>
              {(b) => (
                <li {...stylex.attrs(s.fact)} data-perf="built-row" data-kind={b.kind}>
                  <span {...stylex.attrs(s.factKey)}>{BUILT[b.kind]}</span>
                  <span><Ticks text={b.text} /></span>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
      <Show when={n.changeSummary}>
        {(t) => (
          <section data-perf="now-does">
            <H3>What it now does</H3>
            <p {...stylex.attrs(ui.p)}><Ticks text={t()} /></p>
          </section>
        )}
      </Show>
      <NextList
        title="Inside it"
        rows={kids().map((k) => ({
          ...partRow(m(), k.id, k.changeSummary ?? k.summary),
          name: (
            <>
              <Mark change={k.change} /> {k.name}
            </>
          ),
        }))}
      />
      <Conflicts list={p().conflictsAt(part(n.id))} />
      <Reference title="Questions, facets, files and evidence">{props.reference}</Reference>
    </div>
  );
}

// ---- A line ------------------------------------------------------------------------------------

export const WHEN = { runtime: "At run time", build: "At build time", test: "In tests" } as const;
export const DIRECTION = { forward: "from the caller to the callee", back: "back to the caller", both: "both ways" } as const;

export function LineWalk(props: { edges: Edge[]; reference: Element }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const e = () => props.edges[0]!;
  const many = () => props.edges.length > 1;
  const title = () => (many() ? `${props.edges.length} connections` : `${m().name(e().from)} → ${m().name(e().to)}`);
  const ids = () => props.edges.map((x) => x.id);
  const sel = (): Sel => ({ kind: "line", ids: ids() });
  const overview = () => <LineOverview edges={props.edges} />;
  return (
    <div data-perf="walk-line">
      <Top trail={[prCrumb(m())]} kind={many() ? `Connection · ${props.edges.length} lines` : "Connection"} title={title()} />
      <WalkText walked={lineWalk(m(), props.edges)} />
      <Show
        when={variant() === "C"}
        fallback={
          <>
            {overview()}
            <Conflicts list={p().conflictsAt(sel())} />
            <Reference title="Questions, facets, files and evidence">{props.reference}</Reference>
          </>
        }
      >
        <Tabbed
          tabs={[
            { key: "overview", label: "Overview", body: overview },
            { key: "conflicts", label: "Conflicts", count: p().conflictsAt(sel()).length, danger: true, body: () => <Conflicts list={p().conflictsAt(sel())} /> },
            { key: "details", label: "Questions and evidence", body: () => props.reference },
          ]}
        />
      </Show>
    </div>
  );
}

function LineOverview(props: { edges: Edge[] }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const e = () => props.edges[0]!;
  const many = () => props.edges.length > 1;
  const ids = () => props.edges.map((x) => x.id);
  return (
    <>
      <InPurposes roles={p().lineRoles(ids())} />
      <Show when={!many()}>
        <dl {...stylex.attrs(s.facts)} data-perf="line-facts">
          <dt {...stylex.attrs(s.factKey)}>What flows</dt>
          <dd {...stylex.attrs(s.factValue)} data-perf="line-flows">
            <Show when={e().data} fallback={<>Nothing crosses it as data: <Ticks text={e().label} /></>}>
              {(d) => (
                <>
                  <Ticks text={d().what} />, {DIRECTION[d().direction]}
                </>
              )}
            </Show>
          </dd>
          <dt {...stylex.attrs(s.factKey)}>When</dt>
          <dd {...stylex.attrs(s.factValue)} data-perf="line-when">
            {WHEN[e().when]}
            <Show when={e().occurs}>{(o) => <>: <Ticks text={o()} /></>}</Show>
          </dd>
          <Show when={(e().neededBy ?? []).length > 0}>
            <dt {...stylex.attrs(s.factKey)}>Needed by</dt>
            <dd {...stylex.attrs(s.factValue)} data-perf="line-needed">
              <For each={e().neededBy ?? []}>
                {(d, i) => (
                  <>
                    {i() > 0 ? "; " : ""}
                    <Show
                      when={d.purpose != null && p().byId.has(d.purpose) ? d.purpose : undefined}
                      fallback={
                        <Show when={d.node != null && m().nodes.has(d.node) ? d.node : undefined} fallback={<Ticks text={d.text} />}>
                          {(id) => (
                            <Pick to={part(id())} accent>
                              <Ticks text={d.text} />
                            </Pick>
                          )}
                        </Show>
                      }
                    >
                      {(id) => (
                        <Pick to={{ kind: "purpose", ids: [id()] }} accent>
                          <PurposeDot id={id()} />
                          <Ticks text={d.text} />
                        </Pick>
                      )}
                    </Show>
                  </>
                )}
              </For>
            </dd>
          </Show>
        </dl>
      </Show>
      <NextList title="The connections" rows={many() ? props.edges.map((x) => lineRow(m(), x, x.label)) : []} />
    </>
  );
}

// ---- The unclaimed parts -----------------------------------------------------------------------

export function UnclaimedWalk() {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const n = () => m().a.unclaimed.length;
  const title = () => `${n()} changed ${n() === 1 ? "part serves" : "parts serve"} no purpose`;
  return (
    <div data-perf="unclaimed-panel">
      <Top trail={[prCrumb(m())]} kind="Changed parts no purpose names" title={title()} />
      <p {...stylex.attrs(ui.p, s.gap)}>Each changed part no purpose passes through, with why.</p>
      <ol {...stylex.attrs(s.next, s.gap)}>
        <For each={m().a.unclaimed.filter((u) => m().nodes.has(u.node))}>
          {(u, i) => {
            const lit = useLight();
            return (
              <li>
                <button
                  type="button"
                  {...stylex.attrs(s.stop)}
                  data-perf="unclaimed-row"
                  data-id={u.node}
                  onClick={() => {
                    lit.off();
                    nav.select(part(u.node));
                  }}
                  onPointerEnter={() => lit.on({ nodes: [u.node], edges: [] })}
                  onPointerLeave={() => lit.off()}
                >
                  <span {...stylex.attrs(s.num)}>{i() + 1}</span>
                  <span {...stylex.attrs(s.stopBody)}>
                    <span {...stylex.attrs(s.stopName)}>
                      <Mark change={m().nodes.get(u.node)!.change} /> {m().name(u.node)}
                    </span>
                    <span {...stylex.attrs(ui.muted, ui.small)} data-perf="unclaimed-reason">
                      <Ticks text={u.reason} />
                    </span>
                  </span>
                  <span {...stylex.attrs(ui.muted)} aria-hidden="true">
                    ›
                  </span>
                </button>
              </li>
            );
          }}
        </For>
      </ol>
      <Conflicts list={p().conflictsAt({ kind: "unclaimed" })} />
    </div>
  );
}

// ---- A conflict (`sel=conflict:…`): its card, with the trail back -----------------------------

export function ConflictWalk(props: { id: string }) {
  const nav = useNav();
  const m = () => nav.model();
  const p = () => purposesOf(m());
  const k = () => m().conflicts.get(props.id);
  return (
    <div data-perf="conflict-panel">
      <Show when={k()} fallback={<p {...stylex.attrs(ui.p, ui.muted)}>This conflict isn't in this analysis.</p>}>
        {(x) => (
          <>
            <Top trail={[prCrumb(m())]} kind={`Conflict · ${x().touches.purposes.length} ${x().touches.purposes.length === 1 ? "purpose" : "purposes"}`} title={<Ticks text={x().question} />} />
            <Conflicts list={[x()]} />
            <NextList title="The purposes it touches" rows={x().touches.purposes.filter((id) => p().byId.has(id)).map((id) => purposeRow(p(), p().byId.get(id)!))} />
          </>
        )}
      </Show>
    </div>
  );
}

const s = stylex.create({
  top: { gap: 4, display: "flex", flexDirection: "column" },
  trail: { alignItems: "baseline", columnGap: 2, display: "flex", flexWrap: "wrap", fontSize: 12, },
  walk: { marginTop: 10 },
  para: { margin: 0, fontSize: 14, lineHeight: 1.55, overflowWrap: "anywhere" },
  chip: {
    font: "inherit",
    borderColor: colors.line,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 0,
    paddingInline: 7,
    backgroundColor: { default: colors.bg, ":hover": colors.hover },
    color: colors.muted,
    cursor: "pointer",
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1.6,
    marginInlineEnd: 2,
    verticalAlign: "1px",
    whiteSpace: "nowrap",
  },
  chipOn: { borderColor: colors.accent, backgroundColor: { default: colors.selected, ":hover": colors.selected }, color: colors.accent },
  stated: { color: colors.warn, fontStyle: "italic" },
  hidden: { display: "none" },
  gap: { marginTop: 10 },
  note: { marginBottom: 6 },
  next: { margin: 0, padding: 0, gap: 2, listStyle: "none", display: "flex", flexDirection: "column" },
  stop: {
    font: "inherit",
    borderRadius: 6,
    borderWidth: 0,
    gap: 10,
    paddingBlock: 6,
    paddingInline: 6,
    alignItems: "baseline",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: colors.fg,
    cursor: "pointer",
    display: "flex",
    textAlign: "start",
    width: "100%",
  },
  num: { color: colors.muted, flexShrink: 0, fontSize: 12, fontVariantNumeric: "tabular-nums", textAlign: "end", width: 16 },
  stopBody: { gap: 1, display: "flex", flexDirection: "column", flexGrow: 1, minWidth: 0 },
  stopName: { alignItems: "baseline", display: "flex", fontWeight: 600, overflowWrap: "anywhere" },
  rules: { gap: 10 },
  rule: { gap: 3, display: "flex", flexDirection: "column" },
  holds: { color: colors.open },
  breaks: { color: colors.danger, fontWeight: 600 },
  roles: { gap: 10 },
  role: { lineHeight: 1.45 },
  roleHead: { alignItems: "baseline", display: "flex" },
  roleLine: { marginInlineStart: 14 },
  subRoles: { gap: 6, paddingInlineStart: 14, marginTop: 4, },
  fact: { gap: 8, alignItems: "baseline", display: "flex", lineHeight: 1.45 },
  facts: { margin: 0, gap: "4px 12px", display: "grid", gridTemplateColumns: "max-content 1fr", marginTop: 12 },
  factKey: { color: colors.muted, flexShrink: 0, fontSize: 12, fontWeight: 650, minWidth: 82 },
  factValue: { margin: 0, overflowWrap: "anywhere" },
  reference: { marginTop: 22 },
  referenceTitle: { fontWeight: 650 },
});
