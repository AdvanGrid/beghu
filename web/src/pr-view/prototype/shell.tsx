// PROTOTYPE. What the variants' view shares: what they're given, the explorers' mount, the keys
// every variant has, and the three ways of showing code.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Errored, Loading, onSettled, Show, untrack, type Accessor, type Element } from "solid-js";
import type { Graph } from "../../analysis";
import { colors, fonts } from "../../tokens.stylex";
import { buildModel } from "../model";
import type { Nav } from "../nav";
import { purposesOf } from "../purposes";
import type { Tab } from "../state";
import { b, DiffBody, FileHead, FileStatus, Kbd, Lines } from "./bits";
import { file, load, setFile, setSplit, setWhere, split, toggleViewed, viewed, where, type PFile, type PrData } from "./data";
import { useKey } from "./keys";

export interface VP {
  data: PrData;
  title: string;
  repo: string;
  number: number;
  head: string;
  base: string;
  back: string;
  /** The description, as the panel renders it. */
  description: () => Element;
  /** Back to the PR's side panel. */
  leave: () => void;
  /** Canvas, Path and Order, as they are today. */
  explorers: () => Element;
  nav: Accessor<Nav | undefined>;
  graph: Accessor<Graph>;
}

/** A move asked of the explorers before they were there. */
const [want, setWant] = createSignal<(n: Nav) => void>();
export function explore(nav: Nav | undefined, to: (n: Nav) => void) {
  if (nav) to(nav);
  else setWant(() => to);
  setWhere("graph");
}

/** The explorers: mounted the first time they're shown, hidden after. */
export function Explorers(p: VP) {
  const [been, setBeen] = createSignal(untrack(where) === "graph");
  createEffect(where, (w) => {
    if (w === "graph") setBeen(true);
  });
  createEffect(
    () => [p.nav(), want()] as const,
    ([n, w]) => {
      if (n && w) {
        setWant(undefined);
        w(n);
      }
    },
  );
  return (
    <div {...stylex.attrs(s.slot, where() !== "graph" && s.gone)}>
      <Show when={been()}>{p.explorers()}</Show>
    </div>
  );
}

export const EXPLORERS: { id: Tab; name: string; key: string }[] = [
  { id: "canvas", name: "Canvas", key: "2" },
  { id: "path", name: "Path", key: "3" },
  { id: "order", name: "Order", key: "4" },
];
export const onTab = (p: VP, id: Tab) => where() === "graph" && (p.nav()?.state().tab ?? "canvas") === id;

// ---- Purposes ----------------------------------------------------------------------------------

export interface PurposeFiles {
  id: string;
  name: string;
  intro: string;
  files: string[];
}
/** The analysis's top purposes with the changed files their parts hold; none without an analysis. */
export function WithPurposes(props: { graph: Accessor<Graph>; children: (ps: PurposeFiles[]) => Element; none: Element }) {
  return (
    <Errored fallback={<>{props.none}</>}>
      <Loading fallback={<>{props.none}</>}>
        <Got {...props} />
      </Loading>
    </Errored>
  );
}
function Got(props: { graph: Accessor<Graph>; children: (ps: PurposeFiles[]) => Element }) {
  const ps = createMemo(() => {
    const m = buildModel(props.graph());
    const p = purposesOf(m);
    return p.tops.map((q): PurposeFiles => ({
      id: q.id,
      name: q.name,
      intro: q.walk.intro,
      files: [...new Set([...p.members({ kind: "purpose", id: q.id })].flatMap((id) => (m.nodes.get(id)?.files ?? []).map((f) => f.path)))],
    }));
  });
  return <>{props.children(ps())}</>;
}

// ---- Code --------------------------------------------------------------------------------------

/** n and Shift+n: the next or previous hunk in the scrolled `el`. */
export function hunk(el: HTMLElement | undefined, d: 1 | -1) {
  if (!el) return;
  const top = el.getBoundingClientRect().top + 40;
  const hs = [...el.querySelectorAll<HTMLElement>("[data-hunk]")].map((h) => h.getBoundingClientRect().top - top);
  const to = d > 0 ? hs.find((y) => y > 4) : hs.findLast((y) => y < -4);
  if (to !== undefined) el.scrollBy({ top: to });
}

/** The files in folder order, filtered by `q`. */
export const sorted = (fs: readonly PFile[], q = "") => fs.filter((f) => f.path.toLowerCase().includes(q.toLowerCase())).sort((x, y) => (x.path < y.path ? -1 : 1));

export function useCodeKeys(o: { step: (d: 1 | -1) => void; scroller: () => HTMLElement | undefined; filter?: () => void; on?: () => boolean }) {
  const on = o.on ?? (() => where() === "files");
  useKey("Files", "j", "Next file", () => o.step(1), on);
  useKey("Files", "k", "Previous file", () => o.step(-1), on);
  useKey("Files", "n", "Next change", () => hunk(o.scroller(), 1), on);
  useKey("Files", "Shift+n", "Previous change", () => hunk(o.scroller(), -1), on);
  useKey("Files", "w", "Viewed, and the next file", () => {
    const f = file();
    if (!f) return;
    const was = viewed().has(f);
    toggleViewed(f);
    if (!was) o.step(1);
  }, on);
  useKey("Files", "\\", "Side by side / one column", () => setSplit(!split()), on);
  if (o.filter) useKey("Files", "/", "Filter files", o.filter, on);
}

/**
 * A file in a list: its folder, quieter, then its name. `under` is the folder its group's heading
 * already says, left out; a folder too long for the row loses its start, never the name.
 */
export function FileRow(props: { f: PFile; on: boolean; pick: () => void; under?: string }) {
  const name = () => props.f.path.slice(props.f.path.lastIndexOf("/") + 1);
  const dir = () => {
    const d = props.f.path.slice(0, -name().length);
    return props.under && d.startsWith(`${props.under}/`) ? d.slice(props.under.length + 1) : d;
  };
  return (
    <button type="button" data-row data-file={props.f.path} title={props.f.path} aria-current={props.on ? "true" : undefined} {...stylex.attrs(b.row, s.file, props.on && b.rowOn, viewed().has(props.f.path) && s.seen)} onClick={() => props.pick()}>
      <FileStatus s={props.f.status} />
      <span {...stylex.attrs(s.path)}>
        <Show when={dir()}>
          <span {...stylex.attrs(s.prefix)}><bdi>{dir()}</bdi></span>
        </Show>
        <span {...stylex.attrs(s.name)}>{name()}</span>
      </span>
      <Show when={viewed().has(props.f.path)} fallback={<Lines add={props.f.add} rem={props.f.rem} />}>
        <span {...stylex.attrs(b.muted)}>✓</span>
      </Show>
    </button>
  );
}

export function SplitToggle() {
  return (
    <button type="button" {...stylex.attrs(b.button)} onClick={() => setSplit(!split())}>
      {split() ? "One column" : "Side by side"} <Kbd k={"\\"} />
    </button>
  );
}

export function FilterBox(props: { ref: (el: HTMLInputElement) => void; q: string; set: (v: string) => void; done: () => void }) {
  return (
    <div {...stylex.attrs(s.filter)}>
      <input
        ref={props.ref}
        type="search"
        placeholder="Filter files"
        aria-label="Filter files"
        value={props.q}
        {...stylex.attrs(s.input)}
        onInput={(e) => props.set(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== "Escape") return;
          if (e.key === "Escape") props.set("");
          e.currentTarget.blur();
          props.done();
        }}
      />
      <Kbd k="/" />
    </div>
  );
}

/** A diff that draws itself once it's near the screen: for a page of many. */
export function LazyDiff(props: { f: PFile; current?: boolean }) {
  const [near, setNear] = createSignal(false);
  let el!: HTMLDivElement;
  onSettled(() => {
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && (setNear(true), io.disconnect()), { rootMargin: "900px" });
    io.observe(el);
    return () => io.disconnect();
  });
  const folded = () => viewed().has(props.f.path);
  return (
    <section ref={el} data-section={props.f.path} {...stylex.attrs(s.section)}>
      <FileHead f={props.f} current={props.current} fold={() => toggleViewed(props.f.path)} folded={folded()} />
      <Show when={!folded()}>
        <Show when={near()} fallback={<div style={{ "--h": `${props.f.rows.length * 19 + (props.f.more ? 38 : 0)}px` }} {...stylex.attrs(s.ghost)} />}>
          <DiffBody f={props.f} />
        </Show>
      </Show>
    </section>
  );
}

/** The number's data, then `children`. */
export function WithData(props: { number: number; children: (d: PrData) => Element }) {
  const data = createMemo(() => load(props.number));
  return <Loading fallback={<div {...stylex.attrs(s.loading)}>Loading…</div>}><Show when={data()} keyed>{(d) => props.children(d)}</Show></Loading>;
}

/** The first file, unless one's picked. */
export function useFirst(fs: () => PFile[]) {
  createEffect(
    () => [fs(), file()] as const,
    ([l, f]) => {
      if (l.length && !l.some((x) => x.path === f)) setFile(l[0]!.path);
    },
  );
}



export const s = stylex.create({
  slot: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0, minWidth: 0 },
  gone: { display: "none" },
  file: { paddingBlock: 3, flexShrink: 0 },
  path: { alignItems: "baseline", display: "flex", flexBasis: 0, flexGrow: 1, fontSize: 12.5, minWidth: 0 },
  prefix: { overflow: "hidden", color: colors.muted, direction: "rtl", flexShrink: 1, fontSize: 11.5, opacity: 0.8, textAlign: "start", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  name: { overflow: "hidden", flexShrink: 0, textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" },
  seen: { opacity: 0.55 },
  filter: { padding: 8, gap: 6, alignItems: "center", display: "flex", },
  input: { borderColor: colors.line, borderRadius: 6, borderStyle: "solid", borderWidth: 1, paddingInline: 8, backgroundColor: colors.bg, color: colors.fg, flexGrow: 1, fontFamily: fonts.ui, fontSize: 12.5, height: 28, minWidth: 0 },
  section: { borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1 },
  ghost: { height: "var(--h)" },
  loading: { padding: 24, color: colors.muted },
  chip: { borderColor: colors.line, borderRadius: 999, borderStyle: "solid", borderWidth: 1, gap: 7, paddingInline: 4, alignItems: "center", backgroundColor: { default: colors.bg, ":hover": colors.hover }, color: colors.fg, cursor: "pointer", display: "inline-flex", fontFamily: fonts.ui, fontSize: 12, fontWeight: 600, paddingInlineEnd: 10, whiteSpace: "nowrap", height: 28 },
});
