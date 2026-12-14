// The panel's Conflicts section (#183): two facts about the PR that don't agree, side by side,
// with no verdict anywhere. Each question one card; no card holds another.
//
// - A question: its heading, with its kind as a small label ("stated vs code", "purpose vs
//   purpose", "purpose vs code outside the diff"); then its sides as a two-column comparison, who
//   says it on the left (the purpose with its dot, "PR description", "#N", "The code", "Code
//   outside the diff"), the few-word answer (`says`) on the right, larger, the answers aligned. A
//   source is named once per question: a second side from the same source (the same purpose,
//   the same issue) leaves its name to the first (screen readers still hear it).
// - Opening a side shows, flat below it, the whole fact (`text`) and its source: the quotes (not
//   naming again the source the side names), or the claims. A purpose's side adds "Go to the
//   purpose ›"; code outside the diff lists its first break sites with their evidence, then "and N
//   more", with the search that found them.
// - Hovering a question (or a shared cause) lights everything it touches on the canvas.
// - Each question is a card of its own, numbered across the list ("Conflict 2 of 16"), so
//   conflicts read as separate things.
// - Conflicts with the same cause form one group: the cause first, on a raised band at reading
//   weight ("Shared cause · 3 conflicts below"), with its claims, as context rather than another
//   conflict; then each question's card, a level under it (h5 under the cause's h4). Cause
//   groups come first, then lone conflicts, each in reading order (purposes.ts `cards`).
// - Each question ends in "Copy agent prompt": the conflict written out whole for a coding agent
//   to investigate (conflictPrompt.ts, a lazy chunk), claims and evidence included, so it waits
//   on the claims file; "Copied", or "Couldn't copy" when the claims or the clipboard fail,
//   shows for a moment.
// - Under a panel tab named Conflicts, without a heading of its own (`heading={false}`).
import * as stylex from "@stylexjs/stylex";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Dynamic } from "@solidjs/web";
import type { Conflict, Side } from "../bindings/analysis";
import { copy } from "../clipboard";
import { colors, fonts } from "../tokens.stylex";
import { useLight } from "./canvas/store";
import { ClaimList, SourceBox, useClaimsLoad } from "./claims";
import { CONFLICT_KIND, issueOf } from "./conflictWords";
import type { Model } from "./model";
import { useNav } from "./nav";
import { issueLabel, purposesOf, type Card } from "./purposes";
import { PurposeDot } from "./PurposeDot";
import { Ticks, ui } from "./ui";

/** How long "Copied" or "Couldn't copy" shows in the button's place. */
const COPIED_MS = 1500;

/** "Conflicts (n)" with its groups, or nothing when there are none. */
export function Conflicts(props: { list: readonly Conflict[]; heading?: boolean }) {
  const nav = useNav();
  const cards = () => purposesOf(nav.model()).cards(props.list);
  // Each conflict's number, in the order the cards show them.
  const nums = createMemo(() => new Map(cards().flatMap((c) => (c.kind === "one" ? [c.conflict] : c.conflicts)).map((k, i) => [k.id, i + 1])));
  return (
    <Show when={props.list.length > 0}>
      <section data-perf="conflicts">
        <Show when={props.heading !== false}>
          <h3 {...stylex.attrs(ui.h3)}>Conflicts ({props.list.length})</h3>
        </Show>
        <div {...stylex.attrs(s.groups)}>
          <For each={cards()}>{(card) => <ConflictGroup card={card} n={(id) => nums().get(id) ?? 0} of={props.list.length} />}</For>
        </div>
      </section>
    </Show>
  );
}

/** A lone conflict, or a cause's conflicts under the cause. */
function ConflictGroup(props: { card: Card; n: (id: string) => number; of: number }) {
  const nav = useNav();
  const lit = useLight();
  const m = () => nav.model();
  const conflicts = () => (props.card.kind === "one" ? [props.card.conflict] : props.card.conflicts);
  const what = () => {
    const cs = conflicts();
    return { nodes: cs.flatMap((x) => x.touches.nodes), edges: cs.flatMap((x) => x.touches.edges) };
  };
  const cause = () => (props.card.kind === "cause" ? m().a.causes.find((x) => x.id === (props.card as { cause: string }).cause) : undefined);
  return (
    <section
      {...stylex.attrs(s.group)}
      data-perf={props.card.kind === "cause" ? "cause-card" : "conflict-card"}
      data-id={props.card.kind === "cause" ? props.card.cause : props.card.conflict.id}
      onPointerEnter={(e) => lit.hover(e, what())}
      onPointerLeave={() => lit.off()}
      onFocusIn={() => lit.on(what())}
      onFocusOut={() => lit.off()}
    >
      <Show when={cause()}>
        {(x) => (
          <div {...stylex.attrs(s.cause)} data-perf="cause">
            <span {...stylex.attrs(s.label)} data-perf="cause-label">
              Shared cause · {conflicts().length} {conflicts().length === 1 ? "conflict" : "conflicts"} below
            </span>
            <h4 {...stylex.attrs(s.causeText)}><Ticks text={x().text} /></h4>
            <ClaimList m={m()} ids={x().claims} />
          </div>
        )}
      </Show>
      <For each={conflicts()}>{(k) => <Question k={k} sub={!!cause()} n={props.n(k.id)} of={props.of} />}</For>
    </section>
  );
}

/** A question, numbered `n` of `of`; `sub`, under its shared cause's heading. */
function Question(props: { k: Conflict; sub: boolean; n: number; of: number }) {
  const nav = useNav();
  const [open, setOpen] = createSignal<"a" | "b">();
  const toggle = (x: "a" | "b") => setOpen(open() === x ? undefined : x);
  // The second side names its source only when the first didn't name the same one.
  const same = () => source(nav.model(), props.k.a) === source(nav.model(), props.k.b);
  return (
    <div {...stylex.attrs(s.question)} data-perf="conflict" data-id={props.k.id}>
      {/* A lone conflict needs no number. */}
      <Show when={props.of > 1}>
        <span {...stylex.attrs(s.label)} data-perf="conflict-number">
          Conflict {props.n} of {props.of}
        </span>
      </Show>
      <Dynamic component={props.sub ? "h5" : "h4"} {...stylex.attrs(s.asked)}>
        <span data-perf="conflict-question"><Ticks text={props.k.question} /></span>{" "}
        <span {...stylex.attrs(ui.chip)} data-perf="conflict-kind">
          {CONFLICT_KIND[props.k.kind]}
        </span>
      </Dynamic>
      <div {...stylex.attrs(s.sides)}>
        <Row k={props.k} side={props.k.a} named open={open() === "a"} toggle={() => toggle("a")} />
        <Row k={props.k} side={props.k.b} named={!same()} open={open() === "b"} toggle={() => toggle("b")} />
      </div>
      <CopyPrompt k={props.k} />
    </div>
  );
}

/** "Copy agent prompt": the conflict for an agent to investigate, once the claims are in. */
function CopyPrompt(props: { k: Conflict }) {
  const nav = useNav();
  const load = useClaimsLoad();
  const [shown, setShown] = createSignal<"copied" | "failed">();
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const show = (x: "copied" | "failed") => {
    setShown(x);
    clearTimeout(timer);
    timer = setTimeout(() => setShown(undefined), COPIED_MS);
  };
  const run = async () => {
    const m = nav.model();
    const k = props.k;
    try {
      // Handed to the clipboard in the click's own gesture, still on its way (Safari needs it).
      // The prompt's builder is a chunk of its own, fetched alongside the claims.
      await copy(Promise.all([import("./conflictPrompt"), load()]).then(([p, claims]) => p.conflictPrompt(m, k, claims)));
      show("copied");
    } catch {
      show("failed");
    }
  };
  return (
    <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent, ui.small, s.go)} data-perf="conflict-prompt" onClick={() => void run()}>
      {shown() === "copied" ? "Copied" : shown() === "failed" ? "Couldn't copy" : "Copy agent prompt"}
    </button>
  );
}

/** Which source says it: its kind, and which purpose or issue. */
const source = (m: Model, side: Side) => `${side.who} ${side.who === "purpose" ? side.purpose : side.who === "issue" ? issueOf(m, side) : ""}`;

/** Who says it, in a word or two. */
function who(m: Model, side: Side): string {
  switch (side.who) {
    case "purpose":
      return (side.purpose !== undefined && purposesOf(m).byId.get(side.purpose)?.name) || "A purpose";
    case "description":
      return "PR description";
    case "issue": {
      const ref = issueOf(m, side);
      return ref ? issueLabel(m, ref) : "An issue";
    }
    case "code":
      return "The code";
    case "outside":
      return "Code outside the diff";
  }
}

function Row(props: { k: Conflict; side: Side; named: boolean; open: boolean; toggle: () => void }) {
  const nav = useNav();
  const m = () => nav.model();
  const side = () => props.side;
  const rule = () => (props.k.rule == null ? undefined : m().a.purposes.flatMap((p) => p.rules ?? []).find((r) => r.id === props.k.rule));
  return (
    <div {...stylex.attrs(s.side)} data-perf="conflict-side" data-who={side().who}>
      <button type="button" {...stylex.attrs(s.row)} aria-expanded={props.open ? "true" : "false"} data-perf="conflict-row" onClick={() => props.toggle()}>
        <span {...stylex.attrs(s.who)} data-perf="conflict-who">
          <span {...stylex.attrs(s.whoName, !props.named && s.unseen)}>
            <Show when={side().who === "purpose" && side().purpose}>{(id) => <PurposeDot id={id()} />}</Show>
            {who(m(), side())}
          </span>
        </span>
        <span {...stylex.attrs(s.says)} data-perf="conflict-says">
          <Ticks text={side().says} />
        </span>
        <span {...stylex.attrs(s.chevron)} aria-hidden="true">
          {props.open ? "⌄" : "›"}
        </span>
      </button>
      <Show when={props.open}>
        <div {...stylex.attrs(s.detail)} data-perf="conflict-detail">
          <p {...stylex.attrs(ui.p)} data-perf="conflict-text">
            <Ticks text={side().text} />
          </p>
          <Show when={side().who === "purpose" && side().purpose}>
            {(id) => (
              <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent, ui.small, s.go)} data-perf="go-to-purpose" onClick={() => nav.select({ kind: "purpose", ids: [id()] })}>
                Go to the purpose ›
              </button>
            )}
          </Show>
          {/* Its source: what the description or the issue says, quoted (the row names the
              description, so its quotes don't again; an issue's link out); else its claims. */}
          <Show when={side().who === "description" || side().who === "issue"} fallback={<ClaimList m={m()} ids={side().claims} />}>
            <SourceBox
              m={m()}
              ids={side().claims}
              kind={side().who === "issue" ? "issue" : "description"}
              flat
            />
          </Show>
          <Show when={side().sites}>
            {(sites) => (
              <div {...stylex.attrs(ui.stack)} data-perf="conflict-sites">
                <span {...stylex.attrs(ui.muted, ui.small)} data-perf="conflict-sites-count">
                  {sites().claims.length + sites().more} {sites().claims.length + sites().more === 1 ? "site" : "sites"} where it breaks{sites().more > 0 ? `: the first ${sites().claims.length}` : ""}
                </span>
                <ClaimList m={m()} ids={sites().claims} />
                <Show when={sites().more > 0}>
                  <p {...stylex.attrs(ui.p, ui.small)} data-perf="conflict-more">
                    and {sites().more} more
                  </p>
                </Show>
                <Show when={rule()}>
                  {(r) => (
                    <p {...stylex.attrs(ui.p, ui.small, ui.muted)} data-perf="conflict-search">
                      Found by: <Ticks text={r().checked.searched} />
                    </p>
                  )}
                </Show>
              </div>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}

const s = stylex.create({
  groups: { gap: 18, display: "flex", flexDirection: "column" },
  // A group: no box, a rule between groups.
  group: {
    gap: 14,
    display: "flex",
    flexDirection: "column",
    borderTopColor: colors.line,
    borderTopStyle: { default: "solid", ":first-child": "none" },
    borderTopWidth: 1,
    paddingTop: { default: 14, ":first-child": 0 },
  },
  // The cause: context for the conflicts under it, not another one.
  cause: { borderRadius: 6, gap: 4, paddingBlock: 8, paddingInline: 10, backgroundColor: colors.bgRaised, display: "flex", flexDirection: "column", },
  label: { color: colors.muted, fontSize: 10.5, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase" },
  causeText: { margin: 0, fontSize: 13, fontWeight: 400, lineHeight: 1.45, overflowWrap: "anywhere" },
  // A conflict: a card of its own.
  question: {
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 6,
    paddingBlock: 10,
    paddingInline: 10,
    display: "flex",
    flexDirection: "column",
  },
  asked: { margin: 0, fontSize: 13.5, fontWeight: 650, lineHeight: 1.4, overflowWrap: "anywhere" },
  // The comparison: each side a row of the same two columns, so the answers line up.
  sides: { display: "flex", flexDirection: "column" },
  side: {
    borderBottomColor: colors.line,
    borderBottomStyle: { default: "none", ":last-child": "solid" },
    borderBottomWidth: 1,
    borderTopColor: colors.line,
    borderTopStyle: "solid",
    borderTopWidth: 1,
  },
  row: {
    borderWidth: 0,
    paddingBlock: 7,
    paddingInline: 6,
    alignItems: "baseline",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: colors.fg,
    columnGap: 12,
    cursor: "pointer",
    display: "grid",
    fontFamily: fonts.ui,
    gridTemplateColumns: "minmax(0, 2fr) minmax(0, 3fr) 10px",
    textAlign: "start",
    width: "100%",
  },
  who: { color: colors.muted, fontSize: 12, lineHeight: 1.35, overflowWrap: "anywhere" },
  whoName: { alignItems: "baseline", display: "flex" },
  // A source the side above named: still there for screen readers.
  unseen: { overflow: "hidden", clipPath: "inset(50%)", position: "absolute", whiteSpace: "nowrap", height: 1, width: 1 },
  says: { fontSize: 15, fontWeight: 650, lineHeight: 1.3, overflowWrap: "anywhere" },
  chevron: { color: colors.muted },
  detail: { gap: 8, paddingInline: 6, display: "flex", flexDirection: "column", fontSize: 12.5, paddingBottom: 10, paddingTop: 4, },
  go: { alignSelf: "flex-start" },
});
