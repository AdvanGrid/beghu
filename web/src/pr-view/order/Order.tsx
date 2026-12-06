// The order of actions (#185, #146): each scenario as a sequence diagram. Once a lens drawn in the
// Canvas tab under the canvas's toolbar; since #219 §5 a tab of its own, Order (`tab=order`), with
// only its own bar above it; on a phone the map's "Order of actions" (the drawer's Map switch)
// draws it in the map's place. Its own chunk, loaded the first time it's shown
// (canvas/Canvas.tsx `OrderTab`), and mounted only while it's shown (its keys are the canvas's
// area's, so the canvas's drawing isn't mounted under it, and the two never both take a key).
//
// - **The bar:** the scenario picker (each by its title, with its trigger; `scenario` in the
//   URL), how the flow starts and its size, the lifelines' zoom level (top-level parts, one or
//   two levels in, as written), "Time runs ↓ / Time runs →" (not on a phone, where time runs
//   across, #186; there the bar wraps, the scenario picker on a line of its own), Open all /
//   Fold all for the
//   chapters (`chapter` in the URL), a chip per split lifeline that joins it back, and the Lines
//   menu, which follows the scenario's steps (greyed): when each happens, and their kinds. The
//   menu and the key's samples are this chunk's since #219 (they were the view's while the
//   canvas's toolbar and legend drew them before the lens loaded).
// - **History** (#219, nav.ts): Order's opens are depth, as the canvas's are. Opening or folding
//   a chapter or a pill, Open all and Fold all are each a new entry; a pill's opens are kept in
//   the entry's snapshot (View.tsx, with the canvas's: `OrderState.snapshot`), the chapters in
//   its URL. The zoom level, the direction and the split lanes are projection: they make no entry
//   and nothing resets them. `scenario` and `chapter` written as a setting (the picker, a step
//   revealed) replace the entry.
// - **The drawing** (sequence.ts lays it out): a flow opens folded to its chapters, each a band
//   with its title and step count; opening one shows its steps, numbered as the scenario numbers
//   them. Lifelines roll up to the zoom level; steps that stay inside one lifeline fold into a
//   "N steps inside" pill that opens in place, and a double-click (a finger's double tap) on a
//   lifeline's head splits it into its children. Time runs down (lifelines across the top, held
//   there while the page scrolls) or across (lifelines down a first column, held while the rest
//   scrolls sideways).
//   Every row (column) stays mounted in a fixed order: an opening chapter or pill grows its steps
//   out of itself and what follows slides along, closing runs backwards, over 320 ms, snapping
//   under `prefers-reduced-motion`.
// - **Steps are coloured by their change** (the change tokens), the word in the hover card.
//   Hover cards are styled cards, as the canvas's: a step's from → to, action, what it carries,
//   change, when and its line; a lifeline's part; a pill's steps; a chapter's moment. The legend
//   lists only what's drawn, and hovering a row fades the rest, as on the canvas. On a phone it
//   starts folded behind its Key button (#186). It says "double-tap" for a finger: on a phone
//   from the start, and wherever the last press on the lens was a finger's (a touch screen at
//   desktop width); else "double-click".
// - **A step is a selection** (`sel=step:…`): the panel's step panel. Picking one from outside
//   Order (the panel, a conflict, Path) switches to this tab in the same entry (View.tsx); a cold
//   link with no `tab` stays on the canvas. Shown, a step's scenario is drawn, its chapter opened
//   (`chapter`, in place of the entry) and its pill.
//   Picking another scenario drops a step of the one before from the selection, in the same
//   entry, so the panel and the drawing always show the same scenario.
// - **Keys** (the `canvas` area, keys.ts): j / k the next and previous step (opening what holds
//   it). Enter (and Space, as on a button) opens what has the focus, as the canvas's opens a
//   block: a chapter or pill opens or folds, a lifeline splits into its children; what can't open
//   (a step, a lifeline that doesn't split) is selected, as a click would. Backspace folds the pill
//   or chapter round the selected step, as the canvas's folds the frame round its selection; a
//   chapter or pill isn't a selection, so the selection clears to the scenario and the focus goes
//   to what folded. Escape clears the selection.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, untrack, type Element } from "solid-js";
import type { Scenario } from "../../bindings/analysis";
import { keysIn, touch, type Action } from "../../keys";
import { showBinding } from "../../keyNames";
import { colors, fonts, graph, media } from "../../tokens.stylex";
import type { DrawnAs, Placed } from "../canvas/Cards";
import type { KeyRow } from "../canvas/key";
import type { Legend } from "../canvas/Legend";
import type { changeKey, ChangeKey, kindWord, sizeLine } from "../canvas/look";
import type { CanvasStore } from "../canvas/store";
import type { Nav } from "../nav";
import type { Sel } from "../state";
import type { Ticks, unticked } from "../ui";
import { chaptersParam, LEVELS, parseChapters, scenarioParam } from "./params";
import { chaptersOf, CHAR, DOWN, ACROSS, LINE, placeOf, sequence, type Row, type SeqInput, type Sequence } from "./sequence";
import type { scenarioOf, scenarioWhen, stepWhen } from "./state";

/**
 * What the lens takes from the view's chunk, handed over by the canvas (canvas/Canvas.tsx). Its
 * chunk imports nothing of the view's: any import back into it makes Rolldown wrap the view's
 * exports in a namespace object, whose helper it keeps in highlight.js's chunk, which the view
 * would then load on every open (8 KB of `browser.pr-view.kb`).
 */
export interface Kit {
  nav: Nav;
  canvas: CanvasStore;
  Legend: typeof Legend;
  Placed: typeof Placed;
  DrawnAs: typeof DrawnAs;
  changeKey: typeof changeKey;
  kindWord: typeof kindWord;
  sizeLine: typeof sizeLine;
  scenarioOf: typeof scenarioOf;
  scenarioWhen: typeof scenarioWhen;
  stepWhen: typeof stepWhen;
  Ticks: typeof Ticks;
  unticked: typeof unticked;
}

/** A change in words (ui.tsx's `CHANGE`, canvas/look.ts's `CHANGE_WORD`). */
const CHANGE = { added: "added", removed: "removed", modified: "changed", unchanged: "unchanged" } as const;
const CHANGE_WORD: Record<ChangeKey, string> = { added: "added", modified: "changed", inside: "changed inside", removed: "removed", unchanged: "unchanged", none: "" };

/** How long opening and closing take (ms): the styles' transitions say it too. */
const MOTION_MS = 320;
const WHEN = { runtime: "run time", build: "build", test: "tests" } as const;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, Math.max(1, n - 1)).trimEnd()}…` : t);
const keysFor = (action: Action): string => keysIn(action, "canvas").map(showBinding).join(" or ");

/** What the pointer is over in the drawing, and where (in the frame's px). */
type Hover = { kind: "step" | "lane" | "pill" | "chapter"; id: string; x: number; y: number };

export function Order(props: { kit: Kit }) {
  const kit = props.kit;
  const { nav, canvas: c, scenarioOf, Legend } = kit;
  const o = c.order;
  const m = () => nav.model();
  const scenarioId = createMemo(() => scenarioOf(m(), nav.state().scenario));
  const sc = createMemo((): Scenario | undefined => {
    const id = scenarioId();
    return id === undefined ? undefined : m().scenarios.get(id);
  });
  const chapters = createMemo(() => {
    const s = sc();
    return s ? chaptersOf(s.steps.length, s.chapters) : [];
  });
  // The URL's `chapter` alone, so a selection's change (j, k) doesn't lay the drawing out again.
  const chapterParam = createMemo(() => nav.state().chapter);
  const open = createMemo(() => parseChapters(chapterParam(), chapters().length));
  /** The pills opened in this scenario (their keys are kept per scenario). */
  const pills = createMemo(() => {
    const id = scenarioId();
    const pre = `${id} `;
    return new Set([...o.pills()].filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length)));
  });
  const chain = (id: string): string[] => {
    const mm = m();
    if (!mm.nodes.has(id)) return [id];
    const sys = mm.system?.id;
    return [...mm.ancestors(id).filter((x) => x !== sys && mm.nodes.has(x)).reverse(), id];
  };
  const name = (id: string) => m().nodes.get(id)?.name ?? id;
  const input = createMemo((): SeqInput | undefined => {
    const s = sc();
    if (!s) return undefined;
    return { steps: s.steps, chapters: s.chapters, chain, name, level: o.level(), split: o.split(), open: open(), pills: pills() };
  });
  const seq = createMemo((): Sequence | undefined => {
    const i = input();
    return i && sequence(i, o.dir());
  });

  // Leaving a scenario joins its lifelines back and folds its pills; the pill a step it's reached
  // by is in (reveal) is the next one's, and stays open.
  createEffect(scenarioId, (id, was) => {
    if (was !== undefined && id !== was) o.reset(was);
  });

  /** The selected step's 0-based index, when it's this scenario's. */
  const selStep = createMemo(() => {
    const s = nav.sel();
    return s?.kind === "step" && s.scenario === scenarioId() ? s.n - 1 : undefined;
  });
  const selPart = createMemo(() => {
    const s = nav.sel();
    return s?.kind === "part" ? s.ids : [];
  });

  /**
   * Sets the scenario and its open chapters, in place of the current entry; with `sel`, the
   * selection too. `push`: as a new entry (an open or fold, depth: nav.ts).
   */
  const show = (scenario: string | undefined, chs: ReadonlySet<number>, also: { sel?: Sel | undefined } = {}, push = false) => {
    const first = m().a.scenarios[0]?.id;
    nav.setAll({ scenario: scenario === undefined || scenario === first ? undefined : scenarioParam(scenario), chapter: chaptersParam(chs), ...also }, push);
  };
  /** The picker: another scenario, folded, a step of another dropped from the focus (back to the scope's). */
  const pick = (id: string) => {
    const now = untrack(nav.sel);
    show(id, new Set(), now?.kind === "step" && now.scenario !== id ? { sel: undefined } : {});
  };
  /** A chapter opened or folded, Open all, Fold all: each a new entry. */
  const setOpen = (chs: ReadonlySet<number>) => show(untrack(scenarioId), chs, {}, true);
  const toggleChapter = (k: number) => {
    const now = new Set(untrack(open));
    if (!now.delete(k)) now.add(k);
    setOpen(now);
  };
  /** A pill opened or folded: a new entry, the pills as they were kept for Back. */
  const togglePill = (key: string) => {
    nav.entry();
    o.togglePill(`${untrack(scenarioId)} ${key}`);
  };

  // A step picked anywhere is shown: its scenario, its chapter open, and its pill.
  createEffect(nav.sel, (s) => {
    if (s?.kind !== "step") return;
    untrack(() => reveal(s));
  });
  const reveal = (s: Extract<Sel, { kind: "step" }>) => {
    const target = m().scenarios.get(s.scenario);
    if (!target) return;
    const same = s.scenario === scenarioId();
    const at = placeOf({ steps: target.steps, chapters: target.chapters, chain, name, level: o.level(), split: same ? o.split() : new Set(), open: new Set(), pills: new Set() }, s.n - 1);
    if (!at) return;
    if (at.pill) o.openPill(`${s.scenario} ${at.pill}`);
    const chs = same ? open() : new Set<number>();
    const one = chaptersOf(target.steps.length, target.chapters).length <= 1;
    if (!same || (!one && !chs.has(at.chapter))) show(s.scenario, one ? chs : new Set([...chs, at.chapter]));
    afterMotion(() => scrollToStep(s.n - 1));
  };

  // ---- The drawing's elements, hover and focus ------------------------------------------------

  let frame!: HTMLDivElement;
  let root!: HTMLDivElement;
  const els = new Map<string, SVGGElement>();
  const [hover, setHover] = createSignal<Hover>();
  /** Where the pointer is over the drawing (client px), so a scroll can say what's under it now. */
  let pointer: { clientX: number; clientY: number } | undefined;
  /** Whether the reader's pointer is a finger: a phone's from the start, then the last press's on the lens. */
  const [finger, setFinger] = createSignal(untrack(c.phone));
  const [keyHover, setKeyHover] = createSignal<string>();
  const [keyPin, setKeyPin] = createSignal<string>();
  let motion: ReturnType<typeof setTimeout> | undefined;
  const afterMotion = (f: () => void) => {
    clearTimeout(motion);
    motion = setTimeout(f, reduced() ? 0 : MOTION_MS + 20);
  };
  onCleanup(() => clearTimeout(motion));
  const scrollToStep = (i: number) => {
    const el = els.get(`s:${i}`);
    if (el && frame?.contains(el)) el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduced() ? "auto" : "smooth" });
  };
  /** The keyboard's focus follows the selected step while the drawing has it. */
  createEffect(selStep, (i) => {
    if (i === undefined || !frame?.contains(document.activeElement)) return;
    queueMicrotask(() => els.get(`s:${i}`)?.focus({ preventScroll: true }));
  });

  // ---- The legend -------------------------------------------------------------------------------

  const rows = createMemo((): KeyRow[] => {
    const s = seq();
    const scn = sc();
    if (!s || !scn) return [];
    const out: KeyRow[] = [];
    const add = (id: string, section: string, words: string, sample: KeyRow["sample"], items: Set<string>) => {
      if (items.size) out.push({ id, section, words, sample, count: items.size, items, lines: new Set(), trunks: new Set() });
    };
    const shown = s.rows.filter((r) => r.shown);
    const steps = shown.filter((r) => r.kind === "step" || r.kind === "inner");
    const colour = "Colour: how the PR changed the step";
    for (const ch of ["added", "modified", "removed", "unchanged"] as const) add(`change:${ch}`, colour, CHANGE_ROW[ch], own(() => <ArrowSample change={ch} />), new Set(steps.filter((r) => scn.steps[r.steps[0]!]!.change === ch).map((r) => r.key)));
    const section = "Order of actions";
    add("lifeline", section, "Lifeline: a part (or a group of parts at this zoom)", own(LifelineSample), new Set(s.lanes.map((l) => laneKey(l.id))));
    add("split", section, `Splits into its parts: ${finger() ? "double-tap" : "double-click"} its head`, { kind: "text", text: "⊞" }, new Set(s.lanes.filter((l) => l.splits).map((l) => laneKey(l.id))));
    add("arrow", section, "Arrow: a step, coloured by its change", own(() => <ArrowSample />), new Set(shown.filter((r) => r.kind === "step").map((r) => r.key)));
    add("loop", section, "Loop: a step within one part", own(() => <ArrowSample loop />), new Set(shown.filter((r) => r.kind === "inner").map((r) => r.key)));
    add("pill", section, "N steps inside: steps within one part, folded", own(PillSample), new Set(shown.filter((r) => r.kind === "pill").map((r) => r.key)));
    const folded = s.rows.filter((r) => r.kind === "chapter" && !r.open);
    const opened = s.chaptered ? (s.dir === "down" ? s.rows.filter((r) => r.kind === "chapter" && r.open).map((r) => r.key) : s.spans.map((sp) => sp.key)) : [];
    add("chapter", section, "Chapter: one moment of the flow, folded", own(ChapterSample), new Set(folded.map((r) => r.key)));
    add("chapter:open", section, s.dir === "down" ? "Open chapter: its steps follow" : "Open chapter: its steps under it", own(ChapterSample), new Set(opened));
    return out;
  });
  /** What a legend row hovered or pinned keeps unfaded. */
  const keyFocus = createMemo((): ReadonlySet<string> | undefined => {
    const id = keyHover() ?? keyPin();
    return id === undefined ? undefined : rows().find((r) => r.id === id)?.items;
  });
  const faded = (key: string) => {
    const f = keyFocus();
    return f !== undefined && !f.has(key);
  };

  // ---- Gestures ---------------------------------------------------------------------------------

  const hit = (t: EventTarget | null) => (t instanceof window.Element ? t.closest<SVGGElement>("[data-order]") : null);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = root.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const act = (el: SVGGElement, dbl: boolean) => {
    const kind = el.dataset.order!;
    const id = el.dataset.id!;
    const scn = untrack(sc);
    if (!scn) return;
    if (kind === "step") {
      if (!dbl) nav.select({ kind: "step", scenario: scn.id, n: Number(id) + 1 });
    } else if (kind === "lane") {
      if (dbl) split(id);
      else nav.select({ kind: "part", ids: [id] });
    } else if (kind === "chapter") {
      if (!dbl) toggleChapter(Number(id));
    } else if (kind === "pill") {
      if (!dbl) togglePill(id);
    }
  };
  const split = (id: string) => {
    const l = untrack(seq)?.lanes.find((x) => x.id === id);
    if (l?.splits) o.toggleSplit(id);
  };
  const onClick = (e: MouseEvent) => {
    if (e.target instanceof window.Element && e.target.closest("[data-chrome]")) return;
    const el = hit(e.target);
    if (!el) {
      nav.clear();
      return;
    }
    // A double-click's second click is the double-click's.
    if (e.detail > 1) return;
    act(el, false);
  };
  const onDblClick = (e: MouseEvent) => {
    const el = hit(e.target);
    if (el) act(el, true);
  };
  /** What the pointer is over, unchanged while it moves across it: its card's key. */
  const hovered = createMemo(() => {
    const h = hover();
    return h ? `${h.kind}\u0000${h.id}` : undefined;
  });
  const hoverOn = (el: SVGGElement | null, at: { clientX: number; clientY: number }) => {
    if (!el) return setHover(undefined);
    setHover({ kind: el.dataset.order as Hover["kind"], id: el.dataset.id!, ...local(at) });
  };
  const onOver = (e: PointerEvent) => {
    pointer = { clientX: e.clientX, clientY: e.clientY };
    hoverOn(hit(e.target), e);
  };
  const onMove = (e: PointerEvent) => void (pointer = { clientX: e.clientX, clientY: e.clientY });
  // A scroll moves the drawing under a pointer that stays put, with no pointer event to say so:
  // the card is for what's under it now.
  const onScroll = () => {
    const at = pointer;
    const el = at && hit(document.elementFromPoint(at.clientX, at.clientY));
    hoverOn(el && frame.contains(el) ? el : null, at ?? { clientX: 0, clientY: 0 });
  };

  // ---- Keys -------------------------------------------------------------------------------------

  const stepTo = (dir: 1 | -1) => {
    const scn = untrack(sc);
    if (!scn || !scn.steps.length) return;
    const i = untrack(selStep);
    const n = i === undefined ? (dir > 0 ? 0 : scn.steps.length - 1) : Math.max(0, Math.min(scn.steps.length - 1, i + dir));
    // The run of steps the panel's Previous and Next make too (nav.ts `STEPS`, not imported: the
    // Kit's note): its first a new entry, the rest replace it.
    if (n !== i) nav.select({ kind: "step", scenario: scn.id, n: n + 1 }, "steps");
  };
  touch("nextStep", () => stepTo(1));
  touch("previousStep", () => stepTo(-1));
  /** Opens what has the focus: a chapter or pill opens or folds, a lifeline splits; else selects it. */
  const enter = () => {
    const a = document.activeElement;
    if (!(a instanceof SVGGElement) || !a.dataset.order || !frame.contains(a)) return;
    const l = a.dataset.order === "lane" ? untrack(seq)?.lanes.find((x) => x.id === a.dataset.id) : undefined;
    if (l?.splits) o.toggleSplit(l.id);
    else act(a, false);
  };
  touch("openFold", enter, undefined, "Open or fold a chapter or pill, split a lifeline, or select a step");
  /** Focuses a target once the drawing has drawn what changed. */
  const focusSoon = (key: string) => requestAnimationFrame(() => els.get(key)?.focus({ preventScroll: true }));
  touch(
    "outLevel",
    () => {
      // Folds the pill, else the chapter, round the selected step: neither is a selection, so the
      // focus goes back to the scope's (and a reload keeps the chapter folded); keyboard focus
      // goes to what folded.
      const s = untrack(seq);
      const i = untrack(selStep);
      if (!s || i === undefined) return;
      const pill = s.rows.find((r) => r.kind === "pill" && r.open && r.shown && r.steps.includes(i));
      if (pill) {
        togglePill(pill.key);
        nav.clear();
        focusSoon(pill.key);
        return;
      }
      const k = s.rows.find((r) => r.steps.includes(i))?.chapter;
      if (k === undefined || !s.chaptered || !untrack(open).has(k)) return;
      const now = new Set(untrack(open));
      now.delete(k);
      show(untrack(scenarioId), now, { sel: undefined }, true);
      focusSoon(`c:${k}`);
    },
    undefined,
    "Fold the chapter or pill round the step",
  );
  touch("canvasEscape", () => {
    if (untrack(keyPin) !== undefined) return setKeyPin(undefined);
    nav.clear();
  });

  // The drawing on screen, for the tests: its scenario and direction once the DOM holds them.
  createEffect(
    () => [scenarioId(), o.dir(), seq()] as const,
    ([id, d]) => {
      if (!frame) return;
      frame.dataset.drawn = id ?? "";
      frame.dataset.dir = d;
    },
  );

  const label = createMemo(() => {
    const next = keysFor("nextStep"), prev = keysFor("previousStep"), openK = keysFor("openFold");
    const steps = next && prev ? `${next} and ${prev} step through it` : "";
    return `The scenario's steps in order${steps ? `: ${steps}` : ""}${openK ? `, ${openK} or Space opens or folds a chapter or pill, splits a lifeline, or selects a step` : ""}`;
  });
  /** The one tab stop among the steps: the selected one, else the first drawn. */
  const stop = createMemo(() => {
    const i = selStep();
    const s = seq();
    if (i !== undefined && s?.rows.some((r) => r.shown && r.steps.length === 1 && r.steps[0] === i && (r.kind === "step" || r.kind === "inner"))) return `s:${i}`;
    return s?.rows.find((r) => r.shown && (r.kind === "step" || r.kind === "inner"))?.key;
  });

  const ctx: Ctx = { kit, nav, seq: () => seq()!, sc: () => sc()!, els, selStep, selPart, faded, stop };

  return (
    <div ref={root} {...stylex.attrs(s.root)} data-perf="order" onPointerDown={(e) => setFinger(e.pointerType === "touch")}>
      <Bar kit={kit} sc={sc()} chapters={chapters().length} open={open()} setOpen={setOpen} pick={pick} seq={seq()} />
      <Show
        when={sc() && seq()}
        fallback={
          <p {...stylex.attrs(s.empty)} data-perf="order-empty">
            This analysis has no scenarios: its agent found no flow the PR adds or changes.
          </p>
        }
      >
        <div
          ref={frame}
          {...stylex.attrs(s.frame)}
          role="group"
          aria-roledescription="sequence diagram"
          aria-label={label()}
          tabindex={-1}
          data-keys="canvas"
          data-perf="order-drawing"
          onClick={onClick}
          onDblClick={onDblClick}
          onKeyDown={(e) => {
            // Space on a target is Enter's, as on a button.
            if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || hit(e.target) !== document.activeElement) return;
            e.preventDefault();
            enter();
          }}
          onPointerOver={onOver}
          onPointerMove={onMove}
          onPointerLeave={() => {
            pointer = undefined;
            setHover(undefined);
          }}
          onScroll={onScroll}
        >
          <Show when={o.dir() === "down"} fallback={<Across ctx={ctx} />}>
            <Down ctx={ctx} />
          </Show>
        </div>
        {/* Across, clear of the lifelines' heads pinned down the left. */}
        <Legend hover={setKeyHover} pin={keyPin} setPin={setKeyPin} rows={rows} left={o.dir() === "across" && !o.fixed() ? ACROSS.head + 12 : undefined} folded={untrack(c.phone)} />
        <Show when={hovered()} keyed>
          {(what) => <Card what={what} x={hover()?.x ?? 0} y={hover()?.y ?? 0} ctx={ctx} rows={rows()} />}
        </Show>
      </Show>
    </div>
  );
}

const CHANGE_ROW = { added: "Added", modified: "Changed", removed: "Removed", unchanged: "Unchanged" } as const;
const laneKey = (id: string) => `lane:${id}`;

/** What the two drawings share. */
interface Ctx {
  kit: Kit;
  nav: Nav;
  seq: () => Sequence;
  sc: () => Scenario;
  els: Map<string, SVGGElement>;
  selStep: () => number | undefined;
  selPart: () => string[];
  faded: (key: string) => boolean;
  stop: () => string | undefined;
}

// ---- The bar -------------------------------------------------------------------------------------

function Bar(props: { kit: Kit; sc: Scenario | undefined; chapters: number; open: ReadonlySet<number>; setOpen: (o: ReadonlySet<number>) => void; pick: (sc: string) => void; seq: Sequence | undefined }) {
  const nav = props.kit.nav;
  const o = props.kit.canvas.order;
  const m = () => nav.model();
  const splits = () => [...o.split()].filter((id) => props.seq?.lanes.some((l) => l.from.includes(id)) || props.seq?.lanes.some((l) => l.id === id));
  return (
    <div {...stylex.attrs(s.bar)} data-perf="order-bar">
      <label {...stylex.attrs(s.picker, s.pickerWide)}>
        <span {...stylex.attrs(s.label)}>Scenario</span>
        <select
          {...stylex.attrs(s.select, s.wide)}
          data-perf="scenario-picker"
          value={props.sc?.id ?? ""}
          disabled={m().a.scenarios.length === 0}
          onChange={(e) => props.pick(e.currentTarget.value)}
        >
          <For each={m().a.scenarios}>
            {(x) => (
              <option value={x.id}>
                {props.kit.unticked(x.title)} · starts when {props.kit.unticked(x.trigger)}
              </option>
            )}
          </For>
        </select>
      </label>
      <label {...stylex.attrs(s.picker)}>
        <span {...stylex.attrs(s.label)}>Lifelines</span>
        <select {...stylex.attrs(s.select)} data-perf="order-level" value={String(o.level())} onChange={(e) => o.setLevel(Number(e.currentTarget.value))}>
          <For each={LEVELS}>{(l) => <option value={String(l.level)}>{l.name}</option>}</For>
        </select>
      </label>
      <Show when={!o.fixed()}>
        <span {...stylex.attrs(s.switch)} role="group" aria-label="Which way time runs">
          <button type="button" {...stylex.attrs(s.seg, o.dir() === "down" && s.segOn)} aria-pressed={o.dir() === "down" ? "true" : "false"} data-perf="time-down" onClick={() => o.setDir("down")}>
            Time runs ↓
          </button>
          <button type="button" {...stylex.attrs(s.seg, o.dir() === "across" && s.segOn)} aria-pressed={o.dir() === "across" ? "true" : "false"} data-perf="time-across" onClick={() => o.setDir("across")}>
            Time runs →
          </button>
        </span>
      </Show>
      <Show when={props.chapters > 1}>
        <button type="button" {...stylex.attrs(s.button)} data-perf="open-chapters" disabled={props.open.size === props.chapters} onClick={() => props.setOpen(new Set(Array.from({ length: props.chapters }, (_, k) => k)))}>
          Open all chapters
        </button>
        <button type="button" {...stylex.attrs(s.button)} data-perf="fold-chapters" disabled={props.open.size === 0} onClick={() => props.setOpen(new Set())}>
          Fold all
        </button>
      </Show>
      <For each={splits()}>
        {(id) => (
          <button
            type="button"
            {...stylex.attrs(s.chip)}
            data-perf="split-chip"
            data-id={id}
            aria-label={`Join ${m().name(id)} back into one lifeline`}
            onClick={() => o.toggleSplit(id, (x) => m().within(x, id))}
          >
            {m().nodes.get(id)?.name ?? id} split ✕
          </button>
        )}
      </For>
      <StepLines kit={props.kit} />
      <Show when={props.sc}>
        {(x) => (
          <span {...stylex.attrs(s.muted)} data-perf="order-trigger">
            Starts when <props.kit.Ticks text={x().trigger} /> · {x().steps.length} {x().steps.length === 1 ? "step" : "steps"}
            {props.chapters > 1 ? ` in ${props.chapters} chapters` : ""}
          </span>
        )}
      </Show>
    </div>
  );
}

const WHEN_WORD = { runtime: "Run time", build: "Build", test: "Tests" } as const;
const KIND_WORD = { call: "Calls", data: "Data", event: "Events" } as const;

/**
 * The Lines menu (#185): it follows the shown scenario's steps, greyed. When: each step's line's
 * (a step with no line, the scenario's: `build` for a flow a deploy starts, else run time), with
 * the steps at each; Kind: the steps' lines' kinds.
 */
function StepLines(props: { kit: Kit }) {
  const nav = props.kit.nav;
  const [open, setOpen] = createSignal(false);
  let root!: HTMLDivElement;
  const counts = createMemo(() => {
    const m = nav.model();
    const id = props.kit.scenarioOf(m, nav.state().scenario);
    const sc = id === undefined ? undefined : m.scenarios.get(id);
    const when = new Map<string, number>(), kind = new Map<string, number>();
    sc?.steps.forEach((st, i) => {
      const w = props.kit.stepWhen(m, sc.id, i);
      when.set(w, (when.get(w) ?? 0) + 1);
      const e = st.edge === undefined || st.edge === null ? undefined : m.edges.get(st.edge);
      if (e) kind.set(e.kind, (kind.get(e.kind) ?? 0) + 1);
    });
    return { when, kind, of: id === undefined ? "runtime" : props.kit.scenarioWhen(m, id) };
  });
  const close = (e: PointerEvent) => {
    if (!root.contains(e.target as Node)) setOpen(false);
  };
  onSettled(() => {
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  });
  const row = (words: Record<string, string>, n: Map<string, number>) => (
    <For each={Object.keys(words)}>
      {(k) => (
        <label {...stylex.attrs(s.check)} data-perf="lines-option" data-value={k} aria-disabled="true">
          <input type="checkbox" checked={(n.get(k) ?? 0) > 0} disabled />
          <span {...stylex.attrs(s.grow)}>{words[k]}</span>
          <span {...stylex.attrs(s.count)} data-perf="lines-count">{n.get(k) ?? 0}</span>
        </label>
      )}
    </For>
  );
  return (
    <div ref={root} {...stylex.attrs(s.menuRoot)}>
      <button type="button" {...stylex.attrs(s.button)} aria-expanded={open() ? "true" : "false"} aria-haspopup="true" data-perf="lines-menu" onClick={() => setOpen(!open())}>
        Lines ▾
      </button>
      <Show when={open()}>
        <div {...stylex.attrs(s.menu)} role="group" aria-label="Lines shown" data-perf="lines-when" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
          <p {...stylex.attrs(s.fixed)} data-perf="lines-fixed">
            {counts().of === "build" ? "A deploy starts this flow: the order of actions draws its every step, at build time and after." : "The order of actions draws every step of the flow, at run time."}
          </p>
          <div {...stylex.attrs(s.menuHead)}>When</div>
          {row(WHEN_WORD, counts().when)}
          <div {...stylex.attrs(s.menuHead)}>Kind</div>
          {row(KIND_WORD, counts().kind)}
        </div>
      </Show>
    </div>
  );
}

// ---- The key's samples ----------------------------------------------------------------------------

/** A legend row's sample, drawn here (canvas/key.ts `Sample`'s `own`). */
const own = (view: () => Element): KeyRow["sample"] => ({ kind: "own", view });

/** A lifeline's head and its line. */
const LifelineSample = () => (
  <svg width="36" height="16" viewBox="0 0 36 16" {...stylex.attrs(sm.svg)} aria-hidden="true">
    <rect x="6" y="1" width="24" height="7" rx="2" {...stylex.attrs(sm.lifeHead)} />
    <path d="M18,8 L18,16" {...stylex.attrs(sm.lifeLine)} />
  </svg>
);

/** A step's arrow in its change's colour, or a loop: a step within one part. */
function ArrowSample(props: { change?: keyof typeof arrowStroke; loop?: boolean }) {
  const ch = props.change ?? "unchanged";
  return (
    <svg width="36" height="16" viewBox="0 0 36 16" {...stylex.attrs(sm.svg)} aria-hidden="true">
      <Show
        when={props.loop}
        fallback={
          <>
            <path d="M2,8 L27,8" {...stylex.attrs(sm.arrow, arrowStroke[ch])} />
            <path d="M34,8 L25,3.5 L25,12.5 Z" {...stylex.attrs(arrowFill[ch])} />
          </>
        }
      >
        <path d="M12,3 h14 v10 h-8" {...stylex.attrs(sm.arrow, arrowStroke[ch])} />
        <path d="M12,13 L19,9 L19,17 Z" {...stylex.attrs(arrowFill[ch])} />
      </Show>
    </svg>
  );
}

const PillSample = () => <span {...stylex.attrs(sm.pill)} aria-hidden="true" />;
const ChapterSample = () => <span {...stylex.attrs(sm.chapter)} aria-hidden="true" />;

// ---- Time runs down -------------------------------------------------------------------------------

function Down(props: { ctx: Ctx }) {
  const q = () => props.ctx.seq();
  return (
    <div {...stylex.attrs(s.down)} style={{ "--w": `${q().breadth}px` }}>
      <svg {...stylex.attrs(s.headsTop)} width={q().breadth} height={DOWN.head} data-perf="order-heads">
        <For each={q().lanes} keyed={(l) => l.id}>
          {(l) => <Head ctx={props.ctx} id={l().id} splits={l().splits} x={l().at - DOWN.lane / 2 + 8} y={8} w={DOWN.lane - 16} h={DOWN.head - 14} />}
        </For>
      </svg>
      <svg {...stylex.attrs(s.bodyDown)} width={q().breadth} style={{ "--h": `${q().length}px` }} data-perf="order-body">
        <For each={q().lanes} keyed={(l) => l.id}>{(l) => <line x1={l().at} x2={l().at} y1={0} y2="100%" {...stylex.attrs(s.lifeline)} />}</For>
        <For each={q().rows} keyed={(r) => r.key}>
          {(r) => (
            <g {...stylex.attrs(s.rowDown, s.enter, !r().shown && s.hidden)} aria-hidden={r().shown ? undefined : "true"} style={{ "--t": `${r().pos}px`, "--s": r().shown ? 1 : 0.1 }}>
              <RowDown ctx={props.ctx} r={r()} />
            </g>
          )}
        </For>
      </svg>
    </div>
  );
}

function RowDown(props: { ctx: Ctx; r: Row }) {
  const ctx = props.ctx;
  const r = () => props.r;
  const q = () => ctx.seq();
  const at = (id: string) => q().lanes.find((l) => l.id === id)?.at ?? 0;
  const ly = (k: number) => r().label.y - r().pos + 11 + k * LINE;
  return (
    <Show when={r().kind} keyed>
      {(kind) => {
        if (kind === "chapter")
          return (
            <Target ctx={ctx} kind="chapter" id={String(r().chapter)} k={r().key} hidden={!r().shown} label={`Chapter ${r().chapter + 1}: ${chapterTitle(ctx, r().chapter)}, ${r().open ? "open" : "folded"}`} expanded={r().open}>
              <rect x={DOWN.pad} y={2} width={q().breadth - 2 * DOWN.pad} height={r().size - 4} rx={6} {...stylex.attrs(s.band, props.r.open && s.bandOpen)} />
              <text x={DOWN.pad + 10} y={ly(0)} {...stylex.attrs(s.text, s.strong)}>
                {r().open ? "▾" : "▸"}
              </text>
              <Lines lines={r().label.lines} x={r().label.x} y={ly(0)} look={[s.text, s.strong]} />
              <text x={q().breadth - DOWN.pad - 10} y={ly(0)} text-anchor="end" {...stylex.attrs(s.small)}>
                {stepCount(r().steps.length)}
              </text>
              <Show when={!r().open && r().lanes.length > 0}>
                {/* The lifelines the folded chapter touches: a rail along its foot. */}
                <line x1={Math.min(...r().lanes.map(at))} x2={Math.max(...r().lanes.map(at))} y1={r().size - 8} y2={r().size - 8} {...stylex.attrs(s.rail)} />
                <For each={r().lanes}>{(id) => <circle cx={at(id)} cy={r().size - 8} r={3.5} {...stylex.attrs(s.railDot)} />}</For>
              </Show>
            </Target>
          );
        if (kind === "pill")
          return (
            <Target ctx={ctx} kind="pill" id={r().key} k={r().key} hidden={!r().shown} label={`${r().steps.length} steps inside ${ctx.nav.model().nodes.get(r().from)?.name ?? r().from}, ${r().open ? "open" : "folded"}`} expanded={r().open}>
              <rect x={r().label.x} y={r().label.y - r().pos} width={r().label.w} height={r().label.h} rx={12} {...stylex.attrs(s.pill)} />
              <text x={r().label.x + r().label.w / 2} y={r().label.y - r().pos + 16} text-anchor="middle" {...stylex.attrs(s.text)}>
                {r().label.lines[0]}
              </text>
            </Target>
          );
        const i = r().steps[0]!;
        const st = () => ctx.sc().steps[i]!;
        const sel = () => ctx.selStep() === i;
        if (kind === "inner") {
          const x = () => at(r().from);
          const cy = () => r().size / 2;
          const left = () => r().label.x < x();
          const dx = () => (left() ? -22 : 22);
          return (
            <Target ctx={ctx} kind="step" id={String(i)} k={r().key} hidden={!r().shown} label={stepLabel(ctx, i)} selected={sel()}>
              <rect x={Math.min(x(), r().label.x) - 4} y={2} width={Math.abs(r().label.x - x()) + r().label.w + 8} height={r().size - 4} {...stylex.attrs(s.hitBox, sel() && s.hitSel)} />
              <path d={`M${x()},${cy() - 6} h${dx()} v12 h${-dx() + (left() ? -1 : 1) * 6}`} {...stylex.attrs(s.arrow, arrowStroke[st().change], sel() && s.arrowSel)} />
              <path d={`M${x()},${cy() + 6} l${left() ? -7 : 7},-4 l0,8 z`} {...stylex.attrs(arrowFill[st().change])} />
              <Lines lines={r().label.lines} x={r().label.x + 3} y={ly(0)} look={[s.stepText, labelTone[st().change]]} />
            </Target>
          );
        }
        const x1 = () => at(r().from), x2 = () => at(r().to);
        const y = () => r().size - 12;
        const d = () => (x2() >= x1() ? 1 : -1);
        return (
          <Target ctx={ctx} kind="step" id={String(i)} k={r().key} hidden={!r().shown} label={stepLabel(ctx, i)} selected={sel()}>
            <rect x={Math.min(x1(), x2()) - 6} y={2} width={Math.abs(x2() - x1()) + 12} height={r().size - 4} {...stylex.attrs(s.hitBox, sel() && s.hitSel)} />
            <line x1={x1()} x2={x2() - 9 * d()} y1={y()} y2={y()} {...stylex.attrs(s.arrow, arrowStroke[st().change], sel() && s.arrowSel)} />
            <path d={`M${x2()},${y()} l${-10 * d()},-5 l0,10 z`} {...stylex.attrs(arrowFill[st().change])} />
            <circle cx={x1()} cy={y()} r={2.5} {...stylex.attrs(arrowFill[st().change])} />
            <Lines lines={r().label.lines} x={r().label.x} y={ly(0)} look={[s.stepText, labelTone[st().change]]} />
          </Target>
        );
      }}
    </Show>
  );
}

// ---- Time runs across -----------------------------------------------------------------------------

function Across(props: { ctx: Ctx }) {
  const q = () => props.ctx.seq();
  return (
    <div {...stylex.attrs(s.across)}>
      <svg {...stylex.attrs(s.headsLeft)} width={ACROSS.head} height={q().breadth} data-perf="order-heads">
        <For each={q().lanes} keyed={(l) => l.id}>
          {(l) => <Head ctx={props.ctx} id={l().id} splits={l().splits} x={6} y={l().at - 24} w={ACROSS.head - 12} h={48} />}
        </For>
      </svg>
      <svg {...stylex.attrs(s.bodyAcross)} height={q().breadth} style={{ "--w": `${q().length}px` }} data-perf="order-body">
        <For each={q().lanes} keyed={(l) => l.id}>{(l) => <line x1={0} x2="100%" y1={l().at} y2={l().at} {...stylex.attrs(s.lifeline)} />}</For>
        <For each={q().spans} keyed={(sp) => sp.key}>
          {(sp) => (
            <g {...stylex.attrs(s.rowAcross, s.enter)} style={{ "--t": `${sp().pos}px`, "--s": 1 }}>
              <Target ctx={props.ctx} kind="chapter" id={String(sp().chapter)} k={sp().key} label={`Chapter ${sp().chapter + 1}: ${chapterTitle(props.ctx, sp().chapter)}, open`} expanded>
                <rect x={2} y={4} width={sp().size - 4} height={ACROSS.band - 10} rx={6} {...stylex.attrs(s.band, s.bandOpen)} />
                <text x={10} y={sp().label.y + 11} {...stylex.attrs(s.text, s.strong)}>
                  ▾
                </text>
                <Lines lines={sp().label.lines} x={sp().label.x - sp().pos + 8} y={sp().label.y + 11} look={[s.text, s.strong]} />
              </Target>
            </g>
          )}
        </For>
        <For each={q().rows} keyed={(r) => r.key}>
          {(r) => (
            <g {...stylex.attrs(s.rowAcross, s.enter, !r().shown && s.hidden)} aria-hidden={r().shown ? undefined : "true"} style={{ "--t": `${r().pos}px`, "--s": r().shown ? 1 : 0.1 }}>
              <RowAcross ctx={props.ctx} r={r()} />
            </g>
          )}
        </For>
      </svg>
    </div>
  );
}

function RowAcross(props: { ctx: Ctx; r: Row }) {
  const ctx = props.ctx;
  const r = () => props.r;
  const q = () => ctx.seq();
  const at = (id: string) => q().lanes.find((l) => l.id === id)?.at ?? 0;
  const lx = () => r().label.x - r().pos;
  const ly = (k: number) => r().label.y + 11 + k * LINE;
  return (
    <Show when={r().kind} keyed>
      {(kind) => {
        if (kind === "chapter")
          return (
            <Target ctx={ctx} kind="chapter" id={String(r().chapter)} k={r().key} hidden={!r().shown} label={`Chapter ${r().chapter + 1}: ${chapterTitle(ctx, r().chapter)}, folded`} expanded={false}>
              <rect x={4} y={4} width={r().size - 8} height={q().breadth - 8} rx={6} {...stylex.attrs(s.band)} />
              <text x={12} y={ly(0)} {...stylex.attrs(s.text, s.strong)}>
                ▸
              </text>
              <Lines lines={r().label.lines} x={lx()} y={ly(0)} look={[s.text, s.strong]} />
              <Show when={r().lanes.length > 0}>
                <line x1={r().size - 16} x2={r().size - 16} y1={Math.min(...r().lanes.map(at))} y2={Math.max(...r().lanes.map(at))} {...stylex.attrs(s.rail)} />
                <For each={r().lanes}>{(id) => <circle cx={r().size - 16} cy={at(id)} r={3.5} {...stylex.attrs(s.railDot)} />}</For>
              </Show>
              <text x={12} y={q().breadth - 14} {...stylex.attrs(s.small)}>
                {stepCount(r().steps.length)}
              </text>
            </Target>
          );
        if (kind === "pill")
          return (
            <Target ctx={ctx} kind="pill" id={r().key} k={r().key} hidden={!r().shown} label={`${r().steps.length} steps inside ${ctx.nav.model().nodes.get(r().from)?.name ?? r().from}, ${r().open ? "open" : "folded"}`} expanded={r().open}>
              <rect x={lx()} y={r().label.y} width={r().label.w} height={r().label.h} rx={12} {...stylex.attrs(s.pill)} />
              <text x={lx() + r().label.w / 2} y={r().label.y + 16} text-anchor="middle" {...stylex.attrs(s.text)}>
                {r().label.lines[0]}
              </text>
            </Target>
          );
        const i = r().steps[0]!;
        const st = () => ctx.sc().steps[i]!;
        const sel = () => ctx.selStep() === i;
        if (kind === "inner") {
          const y = () => at(r().from);
          return (
            <Target ctx={ctx} kind="step" id={String(i)} k={r().key} hidden={!r().shown} label={stepLabel(ctx, i)} selected={sel()}>
              <rect x={2} y={y() - 16} width={r().size - 4} height={r().label.y + r().label.h - y() + 20} {...stylex.attrs(s.hitBox, sel() && s.hitSel)} />
              <path d={`M14,${y()} v-10 h18 v4`} {...stylex.attrs(s.arrow, arrowStroke[st().change], sel() && s.arrowSel)} />
              <path d={`M32,${y()} l-4,-7 l8,0 z`} {...stylex.attrs(arrowFill[st().change])} />
              <Lines lines={r().label.lines} x={lx() + 2} y={ly(0)} look={[s.stepText, labelTone[st().change]]} />
            </Target>
          );
        }
        const y1 = () => at(r().from), y2 = () => at(r().to);
        const d = () => (y2() >= y1() ? 1 : -1);
        const lo = () => Math.min(y1(), y2(), r().label.y), hi = () => Math.max(y1(), y2(), r().label.y + r().label.h);
        return (
          <Target ctx={ctx} kind="step" id={String(i)} k={r().key} hidden={!r().shown} label={stepLabel(ctx, i)} selected={sel()}>
            <rect x={2} y={lo() - 6} width={r().size - 4} height={hi() - lo() + 12} {...stylex.attrs(s.hitBox, sel() && s.hitSel)} />
            <line x1={14} x2={14} y1={y1()} y2={y2() - 9 * d()} {...stylex.attrs(s.arrow, arrowStroke[st().change], sel() && s.arrowSel)} />
            <path d={`M14,${y2()} l-5,${-10 * d()} l10,0 z`} {...stylex.attrs(arrowFill[st().change])} />
            <circle cx={14} cy={y1()} r={2.5} {...stylex.attrs(arrowFill[st().change])} />
            <rect x={lx() - 4} y={r().label.y - 2} width={r().label.w + 8} height={r().label.h + 2} rx={3} {...stylex.attrs(s.labelBg)} />
            <Lines lines={r().label.lines} x={lx()} y={ly(0) - 2} look={[s.stepText, labelTone[st().change]]} />
          </Target>
        );
      }}
    </Show>
  );
}

// ---- Shared pieces --------------------------------------------------------------------------------

/** One thing the drawing's gestures and keys reach: a step, a lifeline's head, a pill or a chapter. */
function Target(props: { ctx: Ctx; kind: Hover["kind"]; id: string; k: string; label: string; selected?: boolean; expanded?: boolean; hidden?: boolean; children: Element }) {
  // Only the step with the drawing's one tab stop is in the Tab order; heads, chapters and pills
  // are each one. A hidden row's is in none.
  const tab = () => (props.hidden ? -1 : props.kind !== "step" || props.ctx.stop() === props.k ? 0 : -1);
  let mine: SVGGElement | undefined;
  // Its entry goes with it (a lane joined back, another scenario's rows).
  onCleanup(() => {
    const k = untrack(() => props.k);
    if (mine && props.ctx.els.get(k) === mine) props.ctx.els.delete(k);
  });
  return (
    <g
      ref={(el: SVGGElement) => {
        mine = el;
        props.ctx.els.set(untrack(() => props.k), el);
      }}
      role="button"
      tabindex={tab()}
      aria-label={props.label}
      aria-current={props.selected ? "true" : undefined}
      aria-expanded={props.expanded === undefined ? undefined : props.expanded ? "true" : "false"}
      data-order={props.kind}
      data-id={props.id}
      data-key={props.k}
      data-perf={`order-${props.kind}`}
      {...stylex.attrs(s.target, props.ctx.faded(props.kind === "lane" ? laneKey(props.id) : props.k) && s.faded)}
    >
      {props.children}
    </g>
  );
}

/** A lifeline's head: its part's kind and change, its name, and ⊞ when it splits. */
function Head(props: { ctx: Ctx; id: string; splits: boolean; x: number; y: number; w: number; h: number }) {
  const m = () => props.ctx.nav.model();
  const n = () => m().nodes.get(props.id);
  const key = () => (n() ? props.ctx.kit.changeKey(m(), n()!) : "none");
  const sel = () => props.ctx.selPart().some((p) => p === props.id || m().within(p, props.id));
  const chars = () => Math.floor((props.w - 18) / CHAR);
  /** The name's room, less the ⊞ beside it. */
  const nameChars = () => Math.floor((props.w - (props.splits ? 34 : 18)) / CHAR);
  /** Its top-level part's name, inside one (two lanes may both be `src`). */
  const top = () => {
    const sys = m().system?.id;
    const up = m().ancestors(props.id).filter((x) => x !== sys && m().nodes.has(x));
    return up.length ? `${m().nodes.get(up.at(-1)!)!.name} › ` : "";
  };
  const words = () => `${top()}${n() ? props.ctx.kit.kindWord(n()!) : "part"}${key() === "none" ? "" : ` · ${CHANGE_WORD[key()]}`}`;
  return (
    <Target ctx={props.ctx} kind="lane" id={props.id} k={laneKey(props.id)} label={`${words()}: ${n()?.name ?? props.id}${props.splits ? `, ${[keysFor("openFold"), "Space"].filter(Boolean).join(" or ")} splits it into its parts` : ""}`} selected={sel()}>
      <rect x={props.x} y={props.y} width={props.w} height={props.h} rx={6} {...stylex.attrs(s.head, sel() && s.headSel)} />
      <text x={props.x + 10} y={props.y + 17} {...stylex.attrs(s.small, headTone[key()])}>
        {clip(words(), chars())}
      </text>
      <text x={props.x + 10} y={props.y + 35} {...stylex.attrs(s.text, s.strong)}>
        {clip(n()?.name ?? props.id, nameChars())}
      </text>
      <Show when={props.splits}>
        <text x={props.x + props.w - 20} y={props.y + 35} {...stylex.attrs(s.split)}>
          ⊞
        </text>
      </Show>
    </Target>
  );
}

/** Wrapped lines of text, one under another. */
function Lines(props: { lines: string[]; x: number; y: number; look: stylex.StyleXStyles }) {
  return <For each={props.lines}>{(l, k) => <text x={props.x} y={props.y + k() * LINE} {...stylex.attrs(props.look)}>{l}</text>}</For>;
}

const stepCount = (n: number) => `${n} ${n === 1 ? "step" : "steps"}`;
const stepRange = (steps: number[]) => (steps.length === 1 ? `step ${steps[0]! + 1}` : `steps ${steps[0]! + 1}–${steps.at(-1)! + 1}`);
const chapterTitle = (ctx: Ctx, k: number) => chaptersOf(ctx.sc().steps.length, ctx.sc().chapters)[k]?.title ?? "";
function stepLabel(ctx: Ctx, i: number): string {
  const st = ctx.sc().steps[i]!;
  const m = ctx.nav.model();
  return `Step ${i + 1}, ${CHANGE[st.change]}: ${m.name(st.from)} → ${m.name(st.to)}, ${ctx.kit.unticked(st.action)}`;
}

// ---- Hover cards ----------------------------------------------------------------------------------

/** The card for what the pointer is over (`kind\0id`), at `x`, `y` in the lens's px. */
function Card(props: { what: string; x: number; y: number; ctx: Ctx; rows: KeyRow[] }) {
  const ctx = props.ctx;
  const [kind, id] = untrack(() => props.what.split("\u0000")) as [Hover["kind"], string];
  const drawn = (key: string) => props.rows.filter((r) => r.items.has(key));
  return (
    <ctx.kit.Placed x={props.x} y={props.y} interactive={false} perf="hover-card" onEnter={() => {}} onLeave={() => {}}>
      {kind === "step" ? (
        <StepCard ctx={ctx} i={Number(id)} rows={drawn(`s:${id}`)} />
      ) : kind === "lane" ? (
        <LaneCard ctx={ctx} id={id} rows={drawn(laneKey(id))} />
      ) : kind === "pill" ? (
        <PillCard ctx={ctx} k={id} rows={drawn(id)} />
      ) : (
        <ChapterCard ctx={ctx} k={Number(id)} rows={drawn(`c:${id}`)} />
      )}
    </ctx.kit.Placed>
  );
}

function StepCard(props: { ctx: Ctx; i: number; rows: KeyRow[] }) {
  const m = () => props.ctx.nav.model();
  const sc = () => props.ctx.sc();
  const st = () => sc().steps[props.i]!;
  const line = () => {
    const e = st().edge;
    return e === undefined || e === null ? undefined : m().edges.get(e);
  };
  const r = () => props.ctx.seq().rows.find((x) => x.key === `s:${props.i}`);
  const rolled = () => {
    const x = r();
    return x && (x.from !== st().from || x.to !== st().to) ? (x.from === x.to ? `drawn inside ${m().nodes.get(x.from)?.name ?? x.from}` : `drawn ${m().nodes.get(x.from)?.name ?? x.from} → ${m().nodes.get(x.to)?.name ?? x.to}`) : undefined;
  };
  return (
    <div data-perf="step-card">
      <div {...stylex.attrs(card.kind)}>
        Step {props.i + 1} of {sc().steps.length} · <span {...stylex.attrs(card.badge, badge[st().change])}>{CHANGE[st().change]}</span>
      </div>
      <div {...stylex.attrs(card.name)}>
        {m().name(st().from)} → {m().name(st().to)}
      </div>
      <p {...stylex.attrs(card.p)}><props.ctx.kit.Ticks text={st().action} /></p>
      <Show when={st().data}>{(d) => <div {...stylex.attrs(card.small)} data-perf="card-carries">carries <props.ctx.kit.Ticks text={d()} /></div>}</Show>
      <div {...stylex.attrs(card.small)} data-perf="card-when">
        when: {WHEN[props.ctx.kit.stepWhen(m(), sc().id, props.i)]}
      </div>
      <Show when={line()}>
        {(e) => (
          <div {...stylex.attrs(card.small)} data-perf="card-line">
            its line: {m().name(e().from)} → {m().name(e().to)}: <props.ctx.kit.Ticks text={e().label} /> ({e().kind})
          </div>
        )}
      </Show>
      <Show when={rolled()}>{(t) => <div {...stylex.attrs(card.small)}>{t()}, at this zoom</div>}</Show>
      <props.ctx.kit.DrawnAs rows={props.rows} />
    </div>
  );
}

function LaneCard(props: { ctx: Ctx; id: string; rows: KeyRow[] }) {
  const m = () => props.ctx.nav.model();
  const n = () => m().nodes.get(props.id);
  const key = () => (n() ? props.ctx.kit.changeKey(m(), n()!) : "none");
  /** The parts the steps name that this lifeline stands for at this zoom, itself aside. */
  const holds = () => {
    const out = new Set<string>();
    for (const st of props.ctx.sc().steps) for (const x of [st.from, st.to]) if (x !== props.id && m().within(x, props.id)) out.add(x);
    return [...out];
  };
  const lane = () => props.ctx.seq().lanes.find((l) => l.id === props.id);
  return (
    <div data-perf="lane-card">
      <div {...stylex.attrs(card.kind)}>
        {n() ? props.ctx.kit.kindWord(n()!) : "part"}
        <Show when={key() !== "none"}>
          {" "}
          <span {...stylex.attrs(card.badge, badge[key()])}>{CHANGE_WORD[key()]}</span>
        </Show>
      </div>
      <div {...stylex.attrs(card.name)}>{m().name(props.id)}</div>
      <Show when={n()}>
        {(x) => (
          <>
            <p {...stylex.attrs(card.p)}>
              <props.ctx.kit.Ticks text={x().summary} />
            </p>
            <Show when={x().changeSummary}>
              {(t) => (
                <p {...stylex.attrs(card.p, card.changeLine, bar[key()])}>
                  <props.ctx.kit.Ticks text={t()} />
                </p>
              )}
            </Show>
            <Show when={props.ctx.kit.sizeLine(m(), x().id)}>{(t) => <div {...stylex.attrs(card.small)}>{t()}</div>}</Show>
          </>
        )}
      </Show>
      <Show when={holds().length > 0}>
        <div {...stylex.attrs(card.small)} data-perf="lane-holds">
          At this zoom it holds {holds().length} {holds().length === 1 ? "part" : "parts"} the steps name: {holds().slice(0, 5).map((x) => m().nodes.get(x)?.name ?? x).join(", ")}
          {holds().length > 5 ? `, and ${holds().length - 5} more` : ""}
        </div>
      </Show>
      <Show when={lane()?.splits}>
        <div {...stylex.attrs(card.small)}>Double-click its head to split it into its parts.</div>
      </Show>
      <props.ctx.kit.DrawnAs rows={props.rows} />
    </div>
  );
}

function PillCard(props: { ctx: Ctx; k: string; rows: KeyRow[] }) {
  const m = () => props.ctx.nav.model();
  const r = () => props.ctx.seq().rows.find((x) => x.key === props.k);
  return (
    <Show when={r()}>
      {(x) => (
        <div data-perf="pill-card">
          <div {...stylex.attrs(card.name)}>
            {x().steps.length} steps inside {m().nodes.get(x().from)?.name ?? x().from}
          </div>
          <ul {...stylex.attrs(card.list)}>
            <For each={x().steps}>
              {(i) => {
                const st = props.ctx.sc().steps[i]!;
                return (
                  <li {...stylex.attrs(card.small)} data-perf="pill-step">
                    {i + 1}. <span {...stylex.attrs(labelTone[st.change])}>{CHANGE[st.change]}</span> {m().name(st.from)} → {m().name(st.to)}: <props.ctx.kit.Ticks text={st.action} />
                  </li>
                );
              }}
            </For>
          </ul>
          <div {...stylex.attrs(card.small)}>Click to {x().open ? "fold them" : "open them in place"}.</div>
          <props.ctx.kit.DrawnAs rows={props.rows} />
        </div>
      )}
    </Show>
  );
}

function ChapterCard(props: { ctx: Ctx; k: number; rows: KeyRow[] }) {
  const m = () => props.ctx.nav.model();
  const c = () => chaptersOf(props.ctx.sc().steps.length, props.ctx.sc().chapters)[props.k];
  const lanes = () => props.ctx.seq().rows.find((x) => x.key === `c:${props.k}`)?.lanes ?? [];
  return (
    <Show when={c()}>
      {(x) => (
        <div data-perf="chapter-card">
          <div {...stylex.attrs(card.kind)}>
            Chapter {props.k + 1} · {stepRange(x().steps)}
          </div>
          <div {...stylex.attrs(card.name)}>{x().title}</div>
          <Show when={lanes().length > 0}>
            <div {...stylex.attrs(card.small)}>Through {lanes().map((id) => m().nodes.get(id)?.name ?? id).join(", ")}</div>
          </Show>
          <props.ctx.kit.DrawnAs rows={props.rows} />
        </div>
      )}
    </Show>
  );
}

// ---- Styles ---------------------------------------------------------------------------------------

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });

/** A step's colour by its change (the change tokens). */
const arrowStroke = stylex.create({
  added: { stroke: colors.open },
  modified: { stroke: colors.warn },
  removed: { stroke: colors.danger },
  unchanged: { stroke: colors.muted },
});
const arrowFill = stylex.create({
  added: { fill: colors.open },
  modified: { fill: colors.warn },
  removed: { fill: colors.danger },
  unchanged: { fill: colors.muted },
});

/** The hover cards' words, as the canvas's cards (canvas/Cards.tsx) set them. */
const card = stylex.create({
  kind: { color: colors.muted, fontSize: 11.5 },
  name: { marginBlock: 2, fontSize: 14, fontWeight: 650, overflowWrap: "anywhere" },
  p: { marginBlock: 4, lineHeight: 1.4, overflowWrap: "anywhere" },
  changeLine: { borderInlineStartStyle: "solid", borderInlineStartWidth: 3, paddingInlineStart: 8 },
  small: { color: colors.muted, fontSize: 11.5, lineHeight: 1.4 },
  badge: { borderRadius: 999, borderStyle: "solid", borderWidth: 1, paddingInline: 6, fontSize: 10.5, fontWeight: 600 },
  list: { margin: 0, padding: 0, gap: 6, listStyle: "none", display: "flex", flexDirection: "column", marginTop: 4 },
});
const badge = stylex.create({
  added: { borderColor: colors.open, color: colors.open },
  modified: { borderColor: colors.warn, color: colors.warn },
  inside: { borderColor: colors.warn, color: colors.warn },
  removed: { borderColor: colors.danger, color: colors.danger },
  unchanged: { borderColor: colors.line, color: colors.muted },
  none: { borderColor: colors.line, color: colors.muted },
});
const bar = stylex.create({
  added: { borderInlineStartColor: colors.open },
  modified: { borderInlineStartColor: colors.warn },
  inside: { borderInlineStartColor: colors.warn },
  removed: { borderInlineStartColor: colors.danger },
  unchanged: { borderInlineStartColor: colors.line },
  none: { borderInlineStartColor: colors.line },
});

const labelTone = stylex.create({
  added: { fill: colors.open, color: colors.open },
  modified: { fill: colors.warn, color: colors.warn },
  removed: { fill: colors.danger, color: colors.danger },
  unchanged: { fill: colors.fg, color: colors.muted },
});
const headTone = stylex.create({
  added: { fill: colors.open },
  modified: { fill: colors.warn },
  inside: { fill: colors.warn },
  removed: { fill: colors.danger },
  unchanged: { fill: colors.muted },
  none: { fill: colors.muted },
});

/** The key's samples, as the drawing draws them (canvas/Legend.tsx's own, for the canvas). */
const sm = stylex.create({
  svg: { flexShrink: 0 },
  lifeHead: { fill: graph.part, stroke: graph.partEdge, strokeWidth: 1.2 },
  lifeLine: { stroke: graph.partEdge, strokeDasharray: "2 2", strokeWidth: 1.2 },
  arrow: { fill: "none", strokeWidth: 1.8 },
  pill: { borderColor: graph.partEdge, borderRadius: 999, borderStyle: "dashed", borderWidth: 1.4, backgroundColor: graph.part, boxSizing: "border-box", display: "inline-block", flexShrink: 0, height: 14, width: 36 },
  chapter: { borderColor: colors.line, borderRadius: 4, borderStyle: "solid", borderWidth: 1, backgroundColor: graph.outsideFill, boxSizing: "border-box", display: "inline-block", flexShrink: 0, height: 14, width: 36 },
});

const s = stylex.create({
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
  menuHead: { color: colors.muted, fontSize: 11, fontWeight: 650, letterSpacing: "0.04em", textTransform: "uppercase", marginTop: 4 },
  check: { gap: 6, paddingBlock: 2, alignItems: "center", color: colors.muted, cursor: "default", display: "flex", fontSize: 12.5, opacity: 0.6 },
  grow: { flexGrow: 1 },
  count: { color: colors.muted, fontSize: 11.5, fontVariantNumeric: "tabular-nums" },
  fixed: { margin: 0, color: colors.muted, fontSize: 11.5 },
  root: { backgroundColor: graph.canvas, display: "flex", flexDirection: "column", flexGrow: 1, fontFamily: fonts.ui, position: "relative", minHeight: 0 },
  bar: {
    paddingBlock: 6,
    paddingInline: 12,
    alignItems: "center",
    backgroundColor: colors.bg,
    columnGap: 12,
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    rowGap: 6,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
  },
  picker: { gap: 5, alignItems: "center", display: "inline-flex" },
  label: { color: colors.muted, fontSize: 11.5, fontWeight: 600 },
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
  // On a phone the scenario picker has a line of its own, the select taking what the label leaves.
  pickerWide: { flexBasis: { default: "auto", [media.phone]: "100%" }, minWidth: 0 },
  wide: { flexGrow: { default: 0, [media.phone]: 1 }, maxWidth: { default: 360, [media.phone]: "100%" }, minWidth: 0 },
  switch: { borderColor: colors.line, borderRadius: 6, borderStyle: "solid", borderWidth: 1, overflow: "hidden", display: "inline-flex" },
  seg: {
    borderWidth: 0,
    paddingBlock: 3,
    paddingInline: 10,
    backgroundColor: { default: colors.bg, ":hover": colors.hover },
    color: colors.muted,
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontSize: 12,
    fontWeight: 600,
  },
  segOn: { backgroundColor: { default: colors.selected, ":hover": colors.selected }, color: colors.fg },
  button: {
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 3,
    paddingInline: 10,
    backgroundColor: { default: colors.bg, ":hover": colors.hover },
    color: { default: colors.fg, ":disabled": colors.muted },
    cursor: { default: "pointer", ":disabled": "default" },
    fontFamily: fonts.ui,
    fontSize: 12,
    opacity: { default: 1, ":disabled": 0.6 },
  },
  chip: {
    borderColor: colors.accent,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 2,
    paddingInline: 9,
    backgroundColor: { default: colors.bg, ":hover": colors.hover },
    color: colors.accent,
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontSize: 11.5,
  },
  muted: { overflow: "hidden", color: colors.muted, fontSize: 12, textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, },
  empty: { margin: 0, padding: 24, color: colors.muted, fontSize: 13 },
  frame: {
    outline: { default: "none", ":focus-visible": `2px solid ${colors.accent}` },
    overflow: "auto",
    flexGrow: 1,
    outlineOffset: -2,
    position: "relative",
    userSelect: "none",
    minHeight: 0,
  },
  down: { position: "relative", width: "var(--w)" },
  headsTop: { backgroundColor: graph.canvas, display: "block", position: "sticky", zIndex: 2, top: 0 },
  bodyDown: { transition: { default: "height 320ms cubic-bezier(0.4, 0, 0.2, 1)", "@media (prefers-reduced-motion: reduce)": "none" }, display: "block", height: "var(--h)", },
  across: { alignItems: "flex-start", display: "flex", width: "max-content", },
  headsLeft: { backgroundColor: graph.canvas, display: "block", flexShrink: 0, position: "sticky", zIndex: 2, left: 0 },
  bodyAcross: { transition: { default: "width 320ms cubic-bezier(0.4, 0, 0.2, 1)", "@media (prefers-reduced-motion: reduce)": "none" }, display: "block", flexShrink: 0, width: "var(--w)", },
  lifeline: { stroke: graph.partEdge, strokeDasharray: "3 4", strokeWidth: 1.2 },
  rowDown: {
    transition: { default: "transform 320ms cubic-bezier(0.4, 0, 0.2, 1), opacity 240ms", "@media (prefers-reduced-motion: reduce)": "none" },
    opacity: 1,
    transform: "translateY(var(--t)) scaleY(var(--s))",
    transformOrigin: "0 0",
  },
  rowAcross: {
    transition: { default: "transform 320ms cubic-bezier(0.4, 0, 0.2, 1), opacity 240ms", "@media (prefers-reduced-motion: reduce)": "none" },
    opacity: 1,
    transform: "translateX(var(--t)) scaleX(var(--s))",
    transformOrigin: "0 0",
  },
  enter: { animationDuration: { default: "240ms", "@media (prefers-reduced-motion: reduce)": "0s" }, animationFillMode: "backwards", animationName: fadeIn },
  hidden: { opacity: 0, pointerEvents: "none" },
  // The focus ring, on each target's own shape (its band, pill, head or step's box): `--ring`, read
  // by those shapes' strokes.
  target: { "--ring": { default: null, ":focus-visible": colors.accent }, "--ring-w": { default: null, ":focus-visible": "3" }, outline: "none", cursor: "pointer", },
  faded: { opacity: 0.2 },
  band: { fill: graph.outsideFill, stroke: { default: `var(--ring, ${colors.line})`, ":hover": `var(--ring, ${graph.partEdge})` }, strokeWidth: "var(--ring-w, 1)" },
  bandOpen: { fill: graph.part },
  rail: { stroke: graph.partEdge, strokeDasharray: "3 3", strokeWidth: 1.5 },
  railDot: { fill: graph.partEdge },
  pill: { fill: graph.part, stroke: `var(--ring, ${graph.partEdge})`, strokeDasharray: "4 3", strokeWidth: "var(--ring-w, 1.4)" },
  head: { fill: graph.part, stroke: `var(--ring, ${graph.partEdge})`, strokeWidth: "var(--ring-w, 1.2)" },
  headSel: { fill: colors.selected, stroke: colors.accent, strokeWidth: "var(--ring-w, 2)" },
  hitBox: { fill: "transparent", stroke: "var(--ring, none)", strokeWidth: "var(--ring-w, 0)" },
  hitSel: { fill: colors.selected },
  arrow: { fill: "none", strokeWidth: 1.8 },
  arrowSel: { strokeWidth: 3 },
  labelBg: { fill: graph.canvas, opacity: 0.9 },
  text: { fill: colors.fg, fontSize: 12 },
  strong: { fontWeight: 650 },
  small: { fill: colors.muted, fontSize: 11 },
  stepText: { fontSize: 11.5 },
  split: { fill: colors.accent, fontSize: 13 },
});
