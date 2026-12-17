// PROTOTYPE (#241). The PR view's Files tab at PR 191's full size: every changed file's complete
// diff in one scroll, drawn three ways (`?files=a|b|c`), arriving as #238/#239 measured
// (`?arrive=kept|select|slow`), coloured by highlight workers. A bar at the foot switches the
// drawing and shows what it costs: time to the first rows, elements, long tasks, memory.
import * as stylex from "@stylexjs/stylex";
import { defaultRangeExtractor, elementScroll, observeElementOffset, observeElementRect, Virtualizer, type VirtualItem } from "@tanstack/virtual-core";
import { createEffect, createMemo, createSignal, For, Loading, onCleanup, onSettled, Show, untrack, type Element } from "solid-js";
import { cx } from "../../../cx";
import { hl } from "../../../md/tokens.stylex";
import { colors, fonts } from "../../../tokens.stylex";
import { b, Chevron, FileStatus, Kbd, Lines } from "../bits";
import { areas, setFile, setSplit, split, toggleViewed, totals, viewed, type PFile } from "../data";
import { useKey } from "../keys";
import { FileRow, FilterBox, sorted, type PurposeFiles, type VP } from "../shell";
import { createPainter, cutFor, drawing, KINDS, paged, setWrapOn, wrapOn, loadPr, pairsOf, plainBecause, type DFile, type Painter, type Pr, type Rows } from "./model";

const ROW = 20;
const HEAD = 40;
const PAGE_END = 64;
const GUTTER = 46 * 2 + 14;

// ---- Live numbers ------------------------------------------------------------------------------

const long: { at: number; ms: number }[] = [];
new PerformanceObserver((l) => l.getEntries().forEach((e) => long.push({ at: e.startTime, ms: e.duration }))).observe({ type: "longtask", buffered: true });
const [firstRows, setFirstRows] = createSignal<{ load: number; nav: number }>();
const [since, setSince] = createSignal(0);
declare global {
  interface Window {
    __files?: Record<string, unknown>;
  }
}

export function FilesScroll(p: VP & { purposes?: PurposeFiles[] }) {
  const [by, setBy] = createSignal<"purpose" | "folder">(p.purposes ? "purpose" : "folder");
  const groupsOf = (fs: DFile[], q: string) => {
    const all = sorted(fs as unknown as PFile[], q) as unknown as DFile[];
    if (!p.purposes || by() === "folder") return areas(all as unknown as PFile[]).map((a) => ({ name: a.path, under: a.path as string | undefined, list: sorted(a.list) as unknown as DFile[] }));
    const left = new Set(all);
    const out = p.purposes.map((x) => {
      const mine = new Set(x.files);
      const list = [...left].filter((f) => mine.has(f.path));
      for (const f of list) left.delete(f);
      return { name: x.name, under: undefined as string | undefined, list };
    });
    return [...out, { name: "No purpose named", under: undefined, list: [...left] }].filter((g) => g.list.length);
  };
  // The first screen: the files that fill the first ~100 rows, in folder order and purpose order.
  const firstScreen = (fs: DFile[]) => {
    const pick = new Set<number>();
    for (const order of [groupsOf(fs, "").flatMap((g) => g.list)]) {
      let n = 0;
      for (const f of order) {
        if (n >= 100) break;
        pick.add(f.i);
        n += f.rows + 2;
      }
    }
    return [...pick];
  };
  const pr = createMemo(() => loadPr(p.number, firstScreen));
  return (
    <Loading fallback={<div {...stylex.attrs(s.loading)}>Loading the list…</div>}>
      <Show when={pr()} keyed>
        {(x) => <Files pr={x} by={by} setBy={setBy} groupsOf={groupsOf} purposes={!!p.purposes} />}
      </Show>
    </Loading>
  );
}

type Group = { name: string; under?: string; list: DFile[] };

function Files(p: { pr: Pr; by: () => "purpose" | "folder"; setBy: (v: "purpose" | "folder") => void; groupsOf: (fs: DFile[], q: string) => Group[]; purposes: boolean }) {
  const pr = p.pr;
  const dir = `/proto-files/${pr.files.length > 100 ? 191 : 220}`;
  const [paint, setPaint] = createSignal(0);
  const painter = createPainter(pr, dir, () => setPaint((n) => n + 1));
  const [q, setQ] = createSignal("");
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set<string>());
  const allGroups = createMemo(() => p.groupsOf(pr.files, q()));
  const allOrder = createMemo(() => allGroups().flatMap((g) => g.list.map((f) => f.i)));
  // Find searches every file, and while it's open the list shows only the files that match.
  const find = useFind(pr, allOrder);
  const finding = () => find.open() && find.pattern() instanceof RegExp;
  const groups = createMemo(() => {
    const gs = allGroups();
    if (!finding()) return gs;
    const pf = find.perFile();
    return gs.map((g) => ({ ...g, list: g.list.filter((f) => pf.has(f.i)) })).filter((g) => g.list.length);
  });
  const order = createMemo(() => groups().flatMap((g) => g.list.map((f) => f.i)));
  const fold = (name: string) => setFolded((v) => { const n = new Set(v); if (!n.delete(name)) n.add(name); return n; });
  const [cur, setCur] = createSignal(untrack(() => order()[0] ?? 0));
  createEffect(cur, (i) => { setFile(pr.files[i]!.path); });
  let side!: HTMLDivElement, box!: HTMLInputElement;
  const showInList = (i: number) => requestAnimationFrame(() => side.querySelector(`[data-file="${CSS.escape(pr.files[i]!.path)}"]`)?.scrollIntoView({ block: "nearest" }));
  let go: (i: number) => void = () => {};
  const setGo = (f: (i: number) => void) => (go = f);
  const pick = (i: number) => (go(i), setCur(i), showInList(i));
  const step = (d: 1 | -1) => { const o = order(); const n = o[o.indexOf(cur()) + d]; if (n !== undefined) pick(n); };
  // Pages: only the current file is drawn; the scroll ends where it ends.
  const shown = createMemo(() => (paged() ? [cur()] : order()));

  useKey("Files", "j", "Next file", () => step(1));
  useKey("Files", "k", "Previous file", () => step(-1));
  useKey("Files", "w", "Viewed, and the next file", () => {
    const f = pr.files[cur()]!;
    const was = viewed().has(f.path);
    toggleViewed(f.path);
    if (!was) step(1);
  });
  useKey("Files", "\\", "Side by side / one column", () => setSplit(!split()));
  // Wrap redraws the window; the row at the top stays at the top.
  const place: Place = {};
  const toggleWrap = () => ((place.start = place.get?.()), setWrapOn(!wrapOn()));
  useKey("Files", "z", "Wrap long lines", toggleWrap, () => drawing() !== "c");
  const onFindKey = (e: KeyboardEvent) => {
    if (drawing() === "c" || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f") return;
    if (find.open() && document.activeElement?.getAttribute("aria-label") === "Find in the diffs") return;
    e.preventDefault();
    e.stopPropagation();
    find.setOpen(true);
  };
  window.addEventListener("keydown", onFindKey, true);
  onCleanup(() => window.removeEventListener("keydown", onFindKey, true));
  const pane = (wrap: boolean) => <Windowed pr={pr} order={shown} all={order} step={step} painter={painter} paint={paint} cur={cur} setCur={(i) => (setCur(i), showInList(i))} setGo={setGo} find={find} wrap={wrap} toggleWrap={toggleWrap} place={place} />;
  useKey("Files", "/", "Filter files", () => box.focus());
  useKey("Files", "f", "Group by purpose / folder", () => p.setBy(p.by() === "purpose" ? "folder" : "purpose"), () => p.purposes);
  useKey("Files", "c", "Fold / unfold this group", () => { const g = groups().find((x) => x.list.some((f) => f.i === cur())); if (g) fold(g.name); });

  return (
    <div {...stylex.attrs(s.code)}>
      <div {...stylex.attrs(s.side)}>
        <FilterBox ref={(el) => (box = el)} q={q()} set={setQ} done={() => {}} />
        <div {...stylex.attrs(s.sideBar)}>
          <Show when={p.purposes} fallback={<span {...stylex.attrs(b.muted, b.small)}>By folder</span>}>
            <div role="radiogroup" aria-label="Group files by" {...stylex.attrs(s.by)}>
              <For each={["purpose", "folder"] as const}>
                {(x) => (
                  <button type="button" role="radio" aria-checked={p.by() === x ? "true" : "false"} {...stylex.attrs(s.byOne, p.by() === x && s.byOn)} onClick={() => p.setBy(x)}>
                    {x === "purpose" ? "Purpose" : "Folder"}
                  </button>
                )}
              </For>
            </div>
            <Kbd k="f" />
          </Show>
          <span {...stylex.attrs(b.grow)} />
          <button type="button" {...stylex.attrs(b.button)} onClick={() => setSplit(!split())}>
            {split() ? "One column" : "Side by side"} <Kbd k={"\\"} />
          </button>
        </div>
        <Show when={finding()}>
          <div {...stylex.attrs(s.listNote)}>
            {order().length ? `${order().length} of ${allOrder().length} files match “${find.q()}”` : `No file matches “${find.q()}”`}
            {find.searched() < allOrder().length ? ` · ${find.searched()} searched so far` : ""}
          </div>
        </Show>
        <div ref={side} {...stylex.attrs(s.list)}>
          <For each={groups()}>
            {(g) => (
              <>
                <button type="button" aria-expanded={folded().has(g.name) ? "false" : "true"} {...stylex.attrs(s.gName)} onClick={() => fold(g.name)}>
                  <Chevron open={!folded().has(g.name)} />
                  <span {...stylex.attrs(b.grow)}>{g.name} <span {...stylex.attrs(b.muted)}>{g.list.length}</span></span>
                  <Lines add={totals(g.list as unknown as PFile[]).add} rem={totals(g.list as unknown as PFile[]).rem} />
                </button>
                <Show when={!folded().has(g.name)}>
                  <For each={g.list}>
                    {(f) => (
                      <div {...stylex.attrs(s.hitRow)}>
                        <FileRow f={f as unknown as PFile} under={g.under} on={cur() === f.i} pick={() => pick(f.i)} />
                        <Show when={finding() && find.perFile().get(f.i)}>{(n) => <span {...stylex.attrs(s.hitN)} title="Matches in this file">{n().n.toLocaleString("en")}</span>}</Show>
                      </div>
                    )}
                  </For>
                </Show>
              </>
            )}
          </For>
        </div>
      </div>
      <Show when={drawing() === "c"} fallback={<Show when={wrapOn()} fallback={pane(false)}>{pane(true)}</Show>}>
        <Whole pr={pr} order={order} all={order} step={step} painter={painter} paint={paint} cur={cur} setCur={(i) => (setCur(i), showInList(i))} setGo={setGo} />
      </Show>
      <Hud pr={pr} painter={painter} paint={paint} />
    </div>
  );
}

/** Where the reader is, kept across a redraw. */
interface Place {
  get?: () => { fi: number; r: number } | undefined;
  start?: { fi: number; r: number };
}

interface PaneProps {
  pr: Pr;
  /** The files drawn: every file, or in pages only the current one. */
  order: () => number[];
  /** Every file, in the list's order. */
  all: () => number[];
  step: (d: 1 | -1) => void;
  find?: Find;
  wrap?: boolean;
  toggleWrap?: () => void;
  place?: Place;
  painter: Painter;
  paint: () => number;
  cur: () => number;
  setCur: (i: number) => void;
  setGo: (f: (i: number) => void) => void;
}

// ---- Painting a row's text ---------------------------------------------------------------------


/** Fills `el` with `text`, coloured by line `line` of `c`, cut at `cut`, with `hits` ([col, len]…) marked and the one at `on` outlined. */
function fill(el: HTMLElement, text: string, c: { start: Int32Array; runs: Int32Array } | undefined, line: number, hits: number[], on: number, more: (full: string) => void, cut: number) {
  el.textContent = "";
  const shown = text.length > cut ? text.slice(0, cut) : text;
  if (hits.length) {
    let at = 0;
    for (let k = 0; k < hits.length; k += 2) {
      const h = hits[k]!, len = hits[k + 1]!;
      if (h >= shown.length) break;
      if (h < at) continue;
      if (h > at) el.append(shown.slice(at, h));
      const m = document.createElement("mark");
      m.className = h === on ? MARK_ON : MARK;
      m.textContent = shown.slice(h, h + len);
      el.append(m);
      at = h + len;
    }
    if (at < shown.length) el.append(shown.slice(at));
  } else if (c && line >= 0 && line + 1 < c.start.length) {
    let at = 0;
    for (let r = c.start[line]!; r < c.start[line + 1]! && at < shown.length; r += 2) {
      const k = c.runs[r]!, len = c.runs[r + 1]!;
      const t = shown.slice(at, at + len);
      at += len;
      if (k < 0) el.append(t);
      else {
        const sp = document.createElement("span");
        sp.className = TOK[k]!;
        sp.textContent = t;
        el.append(sp);
      }
    }
    if (at < shown.length) el.append(shown.slice(at));
  } else el.textContent = shown;
  if (text.length > cut) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = MORE;
    btn.textContent = `⋯ ${(text.length - cut).toLocaleString("en")} more characters`;
    btn.onclick = () => more(text);
    el.append(btn);
  }
}

/** The colours and line of row r's side. */
function colourOf(painter: Painter, fi: number, rows: Rows, r: number) {
  const k = rows.kind[r]!;
  if (k === 2) return { c: painter.get(fi, "old"), line: rows.a[r]! - 1 };
  return { c: painter.get(fi, "new"), line: rows.b[r]! - 1 };
}

// ---- Find --------------------------------------------------------------------------------------

interface Hit { fi: number; r: number; col: number; len: number }
const FIND_CAP = 20000;
function useFind(pr: Pr, order: () => number[]) {
  const [q, setQ] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [at, setAt] = createSignal(-1);
  const [caseOn, setCase] = createSignal(false);
  const [word, setWord] = createSignal(false);
  const [re, setRe] = createSignal(false);
  /** The pattern, or the regular expression's error. */
  const pattern = createMemo((): RegExp | string | undefined => {
    const s = q();
    if (s.length < (re() ? 1 : 2)) return undefined;
    let src = re() ? s : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (word()) src = `\\b(?:${src})\\b`;
    try { return new RegExp(src, caseOn() ? "g" : "gi"); } catch (e) { return (e as Error).message; }
  });
  const hits = createMemo(() => {
    pr.tick();
    const rx = pattern();
    if (!(rx instanceof RegExp)) return [] as Hit[];
    const out: Hit[] = [];
    for (const fi of order()) {
      const rows = pr.rows[fi];
      if (!rows) continue;
      for (let r = 0; r < rows.text.length && out.length < FIND_CAP; r++) {
        if (rows.kind[r] === 3) continue;
        const t = rows.text[r]!;
        rx.lastIndex = 0;
        for (let m = rx.exec(t); m; m = rx.exec(t)) {
          if (!m[0].length) { rx.lastIndex++; continue; }
          out.push({ fi, r, col: m.index, len: m[0].length });
        }
      }
    }
    return out;
  });
  /** Each row's matches, as [col, len] pairs. */
  const byRow = createMemo(() => {
    const m = new Map<number, number[]>();
    for (const h of hits()) {
      const k = h.fi * 1e7 + h.r;
      const l = m.get(k);
      if (l) l.push(h.col, h.len);
      else m.set(k, [h.col, h.len]);
    }
    return m;
  });
  /** Each matching file's first match and count, in the list's order. */
  const perFile = createMemo(() => {
    const m = new Map<number, { first: number; n: number }>();
    hits().forEach((h, i) => {
      const e = m.get(h.fi);
      if (e) e.n++;
      else m.set(h.fi, { first: i, n: 1 });
    });
    return m;
  });
  const current = createMemo(() => hits()[at()]);
  const searched = () => (pr.tick(), order().filter((i) => pr.rows[i]).length);
  return { order, q, setQ, open, setOpen, at, setAt, caseOn, setCase, word, setWord, re, setRe, pattern, hits, byRow, perFile, current, searched };
}
type Find = ReturnType<typeof useFind>;

function FindBar(p: { f: Find; cur: () => number; all: () => number[]; jump: (h: Hit) => void }) {
  let input!: HTMLInputElement;
  createEffect(p.f.open, (o) => { if (o) requestAnimationFrame(() => (input.focus(), input.select())); });
  const go = (i: number) => {
    const h = p.f.hits()[i];
    if (!h) return;
    p.f.setAt(i);
    p.jump(h);
  };
  /** The first match in the current file or after it, for the first Enter after typing. */
  const fromHere = () => {
    const o = p.f.hits(), pf = p.f.perFile();
    const here = pf.get(p.cur());
    if (here) return here.first;
    const all = p.f.order(), from = all.indexOf(p.cur());
    for (let k = from + 1; k < all.length; k++) { const e = pf.get(all[k]!); if (e) return e.first; }
    return o.length ? 0 : -1;
  };
  const match = (d: 1 | -1) => {
    const n = p.f.hits().length;
    if (!n) return;
    if (p.f.at() < 0) return go(d > 0 ? fromHere() : (fromHere() - 1 + n) % n);
    go((p.f.at() + d + n) % n);
  };
  const file = (d: 1 | -1) => {
    const files = [...p.f.perFile().entries()];
    if (!files.length) return;
    const fi = p.f.current()?.fi ?? p.cur();
    let k = files.findIndex(([i]) => i === fi);
    if (k < 0) {
      const o = p.f.order(), from = o.indexOf(p.cur());
      k = files.findIndex(([i]) => o.indexOf(i) > from) - (d > 0 ? 1 : 0);
      if (k < -1) k = files.length - 1;
    }
    go(files[(k + d + files.length) % files.length]![1].first);
  };
  const close = () => (p.f.setOpen(false), p.f.setQ(""), p.f.setAt(-1));
  const status = () => {
    const pat = p.f.pattern();
    if (typeof pat === "string") return pat;
    if (!pat) return "";
    const n = p.f.hits().length, files = p.f.perFile().size;
    if (!n) return "No matches";
    const all = `${n.toLocaleString("en")}${n >= FIND_CAP ? "+" : ""} in ${files} file${files === 1 ? "" : "s"}`;
    const h = p.f.current();
    if (!h) return all;
    const e = p.f.perFile().get(h.fi)!;
    return `${p.f.at() - e.first + 1} of ${e.n} in this file · ${all}`;
  };
  const opt = (label: string, title: string, on: () => boolean, set: (v: boolean) => void) => (
    <button type="button" title={title} aria-pressed={on() ? "true" : "false"} {...stylex.attrs(s.tog, on() && s.togOn)} onClick={() => (set(!on()), p.f.setAt(-1), input.focus())}>{label}</button>
  );
  const tool = (label: string, title: string, run: () => void) => (
    <button type="button" title={title} aria-label={title} {...stylex.attrs(s.tool)} onClick={() => (run(), input.focus())}>{label}</button>
  );
  return (
    <Show when={p.f.open()}>
      <div {...stylex.attrs(s.find)} role="search">
        <div {...stylex.attrs(s.findLine)}>
          <input
            ref={input}
            type="search"
            aria-label="Find in the diffs"
            placeholder="Find in the diffs"
            value={p.f.q()}
            {...stylex.attrs(s.findInput)}
            onInput={(e) => (p.f.setQ(e.currentTarget.value), p.f.setAt(-1))}
            onKeyDown={(e) => {
              const k = e.key;
              if (k === "Enter") (e.preventDefault(), e.ctrlKey || e.metaKey ? file(e.shiftKey ? -1 : 1) : match(e.shiftKey ? -1 : 1));
              else if (e.altKey && k === "ArrowDown") (e.preventDefault(), file(1));
              else if (e.altKey && k === "ArrowUp") (e.preventDefault(), file(-1));
              else if (e.altKey && e.code === "KeyC") (e.preventDefault(), p.f.setCase(!p.f.caseOn()), p.f.setAt(-1));
              else if (e.altKey && e.code === "KeyW") (e.preventDefault(), p.f.setWord(!p.f.word()), p.f.setAt(-1));
              else if (e.altKey && e.code === "KeyR") (e.preventDefault(), p.f.setRe(!p.f.re()), p.f.setAt(-1));
              else if (k === "Escape") (e.preventDefault(), close());
            }}
          />
          {opt("Aa", "Match case (Alt+C)", p.f.caseOn, p.f.setCase)}
          {opt("ab", "Whole words (Alt+W)", p.f.word, p.f.setWord)}
          {opt(".*", "Regular expression (Alt+R)", p.f.re, p.f.setRe)}
          <span {...stylex.attrs(s.findGap)} />
          {tool("↑", "Previous match (Shift+Enter)", () => match(-1))}
          {tool("↓", "Next match (Enter)", () => match(1))}
          {tool("⇞", "Previous file with a match (Alt+↑)", () => file(-1))}
          {tool("⇟", "Next file with a match (Alt+↓)", () => file(1))}
          {tool("×", "Close (Escape)", close)}
        </div>
        <div {...stylex.attrs(s.findLine, b.muted, b.small)}>
          <span {...stylex.attrs(b.grow, typeof p.f.pattern() === "string" && b.bad)}>{status()}</span>
          <span>{p.f.searched() < p.f.order().length ? `searched ${p.f.searched()} of ${p.f.order().length} files so far · ` : ""}Ctrl+F again: the browser's</span>
        </div>
      </div>
    </Show>
  );
}

// ---- A and B: rows windowed --------------------------------------------------------------------

/** The window's items: a file's header, then its rows (or pairs), or one blank block while it comes. */
interface Items {
  fi: Int32Array;
  /** -1 header, -2 blank block (waiting, retrying, failed, binary), -3 a page's end, else the row or pair. */
  r: Int32Array;
  count: number;
  /** Each file's header's index. */
  start: Map<number, number>;
  pairs: Map<number, Int32Array>;
}

function Windowed(p: PaneProps) {
  const wrap = !!p.wrap;
  const cut = cutFor(wrap);
  const pages = paged();
  const pr = p.pr;
  const pairCache = new Map<number, Int32Array>();
  let scroller!: HTMLDivElement;
  const [width, setWidth] = createSignal(900);
  const [chW, setChW] = createSignal(7.2);
  const items = createMemo((): Items => {
    pr.tick();
    const sp = split();
    const seen = viewed();
    const o = p.order();
    const fi: number[] = [], r: number[] = [], start = new Map<number, number>(), pairs = new Map<number, Int32Array>();
    for (const i of o) {
      start.set(i, fi.length);
      fi.push(i), r.push(-1);
      const f = pr.files[i]!;
      if (!pages && seen.has(f.path)) continue;
      const rows = pr.rows[i];
      if (!rows || f.binary) { fi.push(i), r.push(-2); continue; }
      if (sp && f.add && f.rem) {
        let pp = pairCache.get(i);
        if (!pp) pairCache.set(i, (pp = pairsOf(rows)));
        pairs.set(i, pp);
        for (let k = 0; k < pp.length / 2; k++) fi.push(i), r.push(k);
      } else for (let k = 0; k < rows.kind.length; k++) fi.push(i), r.push(k);
    }
    if (pages && o.length) fi.push(o[0]!), r.push(-3);
    return { fi: Int32Array.from(fi), r: Int32Array.from(r), count: fi.length, start, pairs };
  });
  const keyOf = (it: Items, i: number) => it.fi[i]! * 1e7 + it.r[i]! + 3;
  const lenOf = (it: Items, i: number) => {
    const f = it.fi[i]!, r = it.r[i]!;
    const rows = pr.rows[f]!;
    const pp = it.pairs.get(f);
    if (!pp) return Math.min(cut + 30, rows.text[r]!.length);
    const l = pp[2 * r]!, rr = pp[2 * r + 1]!;
    return Math.min(cut + 30, Math.max(l >= 0 ? rows.text[l]!.length : 0, rr >= 0 ? rows.text[rr]!.length : 0)) * 2;
  };
  const sizeOf = (it: Items, i: number, w: number, cw: number) => {
    const r = it.r[i]!;
    if (r === -1) return HEAD;
    if (r === -3) return PAGE_END;
    if (r === -2) { const f = pr.files[it.fi[i]!]!; return f.binary ? 2 * ROW : Math.max(2, f.add + f.rem) * ROW; }
    if (!wrap) return ROW;
    const cols = Math.max(20, Math.floor((w - GUTTER - 24) / cw));
    return Math.max(1, Math.ceil(lenOf(it, i) / cols)) * ROW;
  };
  // A pinned row stays drawn: the selection's start, so a drag past the window keeps its anchor.
  const [pin, setPin] = createSignal(-1);
  const v = new Virtualizer<HTMLDivElement, HTMLElement>({
    count: 0,
    getScrollElement: () => scroller,
    estimateSize: () => ROW,
    overscan: 12,
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange: () => publish(),
  });
  const [rawVis, setVis] = createSignal<VirtualItem[]>([]);
  // The window is published a frame late: drop the items that belong to the list before this one.
  const vis = createMemo(() => {
    const it = items();
    return rawVis().filter((x) => x.index < it.count && keyOf(it, x.index) === x.key);
  });
  const [total, setTotal] = createSignal(0);
  const publishNow = () => {
    setVis(v.getVirtualItems());
    setTotal(v.getTotalSize());
  };
  // B measures rows: every measured row makes virtual-core place all 195k items again, so the
  // changes of a frame are taken together, once.
  let queued = false;
  const publish = () => {
    if (!wrap) return publishNow();
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => ((queued = false), publishNow()));
  };
  let anchors = 0;
  let pendingHit: Hit | undefined;
  let last: Items | undefined;
  createEffect(
    () => [items(), width(), pin(), chW()] as const,
    ([it, w, pi0, cw]) => {
      // Keep the reader's place: the item at the top stays where it was, whatever changed above.
      let keep: { key: number; off: number; fi: number } | undefined;
      if (last && scroller) {
        const top = v.scrollOffset ?? 0;
        const at = v.getVirtualItems().find((x) => x.end > top);
        if (at) keep = { key: keyOf(last, at.index), off: top - at.start, fi: last.fi[at.index]! };
      }
      v.setOptions({
        ...v.options,
        count: it.count,
        estimateSize: (i) => sizeOf(it, i, w, cw),
        getItemKey: (i) => keyOf(it, i),
        rangeExtractor: (r) => {
          const out = defaultRangeExtractor(r);
          const pi = pi0;
          if (pi >= 0 && pi < it.count && !out.includes(pi)) out.push(pi), out.sort((x, y) => x - y);
          return out;
        },
      });
      v._willUpdate();
      if (pages && last && last.fi[0] !== it.fi[0]) {
        // A new page opens at its top, or at the match find went to.
        const h = pendingHit;
        pendingHit = undefined;
        if (h && h.fi === it.fi[0]) requestAnimationFrame(() => jumpTo(h));
        else v.scrollToOffset(0);
      } else if (keep && last !== it) {
        let idx = -1;
        const fs = it.start.get(keep.fi);
        if (fs !== undefined) {
          const want = keep.key - keep.fi * 1e7 - 3;
          if (want === -1) idx = fs;
          else for (let k = fs + 1; k < it.count && it.fi[k] === keep.fi; k++) if (it.r[k] === want) { idx = k; break; }
          if (idx < 0) idx = fs + 1 < it.count && it.fi[fs + 1] === keep.fi ? fs + 1 : fs;
        }
        if (idx >= 0) {
          const m = (v as unknown as { getMeasurements: () => VirtualItem[] }).getMeasurements()[idx];
          if (m && Math.abs(m.start + keep.off - (v.scrollOffset ?? 0)) > 1) (anchors++, v.scrollToOffset(m.start + keep.off));
        }
      }
      last = it;
      publish();
      if (wrap) requestAnimationFrame(recheck);
    },
  );
  // A new width or font changes every guess, so the rows already drawn are measured again.
  const recheck = () => {
    const at = new Map(v.getVirtualItems().map((m) => [m.index, m.size]));
    for (const el of scroller.querySelectorAll<HTMLElement>("[data-index]")) {
      const size = at.get(Number(el.dataset.index));
      if (size !== undefined && Math.abs(el.getBoundingClientRect().height - size) > 0.5) v.measureElement(el);
    }
  };
  onSettled(() => {
    const cleanup = v._didMount();
    const probe = document.createElement("span");
    probe.className = TEXT;
    probe.textContent = "x".repeat(100);
    scroller.append(probe);
    setChW(probe.getBoundingClientRect().width / 100 || 7.2);
    probe.remove();
    scroller.addEventListener("copy", onCopy);
    const ro = new ResizeObserver(() => setWidth(scroller.clientWidth));
    ro.observe(scroller);
    v._willUpdate();
    publish();
    return () => (cleanup(), ro.disconnect());
  });

  // The file at the top follows the scroll; the files near the window are fetched and coloured first.
  const near = createMemo(() => {
    const it = items();
    const set = new Set<number>();
    for (const x of vis()) set.add(it.fi[x.index]!);
    const list = [...set];
    const o = p.all();
    const first = o.indexOf(list[0] ?? o[0]!);
    const last = o.indexOf(list.at(-1) ?? o[0]!);
    for (let k = 1; k <= 3; k++) if (o[last + k] !== undefined) list.push(o[last + k]!);
    if (pages && o[first - 1] !== undefined) list.push(o[first - 1]!);
    return list;
  });
  let jumped = 0;
  createEffect(near, (l) => {
    pr.want(l);
    p.painter.want(l);
  });
  createEffect(
    () => {
      const it = items();
      const top = v.scrollOffset ?? 0;
      vis();
      const first = vis().find((x) => x.end > top + 8);
      return first ? it.fi[first.index]! : -1;
    },
    (fi) => { if (fi >= 0 && Date.now() - jumped > 400 && fi !== untrack(p.cur)) p.setCur(fi); },
  );
  // First rows on screen, once.
  createEffect(() => [vis(), items()] as const, ([l, it]) => {
    if (untrack(firstRows) || !l.some((x) => it.r[x.index]! >= 0)) return;
    requestAnimationFrame(() => setFirstRows({ load: performance.now() - pr.t0, nav: performance.now() }));
  });
  const goTo = (i: number) => {
    if (pages) return void (i !== untrack(p.cur) && p.setCur(i));
    const at = items().start.get(i);
    if (at === undefined) return;
    jumped = Date.now();
    pr.want([i]);
    p.painter.want([i]);
    v.scrollToIndex(at, { align: "start" });
  };
  p.setGo(goTo);

  // N and Shift+N: the next change below (or above) the top of the pane.
  const change = (d: 1 | -1) => {
    const it = items();
    const top = v.scrollOffset ?? 0;
    const here = v.getVirtualItems().find((x) => x.start >= top + 4)?.index ?? 0;
    const changed = (k: number) => {
      const r = it.r[k]!;
      if (r < 0) return false;
      const rows = pr.rows[it.fi[k]!]!;
      const pp = it.pairs.get(it.fi[k]!);
      return pp ? pp[2 * r] !== pp[2 * r + 1] : rows.kind[r] === 1 || rows.kind[r] === 2;
    };
    for (let k = d > 0 ? here + 1 : here - 2; k >= 0 && k < it.count; k += d) {
      if (changed(k) && !changed(k - 1)) {
        jumped = Date.now();
        v.scrollToIndex(Math.max(0, k - 3), { align: "start" });
        return;
      }
    }
    // Past a page's last change, N goes on to the next page.
    if (pages) p.step(d);
  };
  useKey("Files", "n", "Next change", () => change(1));
  useKey("Files", "Shift+n", "Previous change", () => change(-1));

  // Find: beghu's own over the rows' data, on Ctrl+F; a second Ctrl+F is the browser's.
  const find = p.find!;
  const jumpTo = (h: Hit) => {
    const it = items();
    const fs = it.start.get(h.fi);
    if (fs === undefined) {
      if (pages) (pendingHit = h), p.setCur(h.fi);
      return;
    }
    let idx = fs + 1 + h.r;
    const pp = it.pairs.get(h.fi);
    if (pp) for (let k = 0; k < pp.length / 2; k++) if (pp[2 * k] === h.r || pp[2 * k + 1] === h.r) { idx = fs + 1 + k; break; }
    jumped = Date.now();
    v.scrollToIndex(idx, { align: "center" });
  };
  // The row at the top, for a redraw (Wrap) to come back to.
  if (p.place) p.place.get = () => {
    const it = items();
    const top = v.scrollOffset ?? 0;
    const at = v.getVirtualItems().find((m) => m.end > top + 4);
    return at ? { fi: it.fi[at.index]!, r: it.r[at.index]! } : undefined;
  };
  onSettled(() => {
    const st = p.place?.start;
    if (!st || !p.place) return;
    p.place.start = undefined;
    requestAnimationFrame(() => {
      const it = items();
      for (let k = it.start.get(st.fi) ?? 0; k < it.count && it.fi[k] === st.fi; k++)
        if (it.r[k] === st.r) return void ((jumped = Date.now()), v.scrollToIndex(k, { align: "start" }));
    });
  });

  // Selection: pin the anchor row, and copy whole lines from the data.
  const rowOf = (n: Node | null) => (n instanceof HTMLElement ? n : n?.parentElement)?.closest<HTMLElement>("[data-index]");
  const onSel = () => {
    const sel = document.getSelection();
    const a = sel && !sel.isCollapsed ? rowOf(sel.anchorNode) : undefined;
    setPin(a && scroller.contains(a) ? Number(a.dataset.index) : -1);
  };
  document.addEventListener("selectionchange", onSel);
  onCleanup(() => document.removeEventListener("selectionchange", onSel));
  const [copied, setCopied] = createSignal("");
  const onCopy = (e: ClipboardEvent) => {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed) return;
    const a = rowOf(sel.anchorNode), f = rowOf(sel.focusNode);
    if (!a || !f || a === f) return;
    let x = Number(a.dataset.index), y = Number(f.dataset.index);
    if (x > y) [x, y] = [y, x];
    const it = items();
    const out: string[] = [];
    for (let k = x; k <= y; k++) {
      const r = it.r[k]!;
      const fi = it.fi[k]!;
      if (r === -1) { out.push(`--- ${pr.files[fi]!.path}`); continue; }
      if (r < 0) continue;
      const rows = pr.rows[fi]!;
      const pp = it.pairs.get(fi);
      if (pp) { const nr = pp[2 * r + 1]! >= 0 ? pp[2 * r + 1]! : pp[2 * r]!; out.push(rows.text[nr]!); }
      else out.push(rows.kind[r] === 3 ? rows.text[r]! : rows.text[r]!);
    }
    e.clipboardData?.setData("text/plain", out.join("\n"));
    e.preventDefault();
    setCopied(`Copied ${out.length.toLocaleString("en")} lines from the data`);
    setTimeout(() => setCopied(""), 2500);
  };

  const [full, setFull] = createSignal<string>();
  const top = createMemo(() => p.cur());
  window.__files = { go: goTo, items: () => items().count, anchors: () => anchors, scroller: () => scroller, v };
  const widest = createMemo(() => p.order().reduce((m, i) => Math.max(m, Math.min(cut + 30, pr.files[i]!.widest)), 0));

  return (
    <div {...stylex.attrs(s.paneBox)}>
      <div {...stylex.attrs(s.over)}><FileBar f={pr.files[top()]!} pr={pr} painter={p.painter} paint={p.paint} page={pages ? { at: p.all().indexOf(top()) + 1, n: p.all().length, step: p.step } : undefined} wrap={{ on: wrap, toggle: p.toggleWrap! }} /></div>
      <FindBar f={find} cur={p.cur} all={p.all} jump={jumpTo} />
      <Show when={copied()}><div {...stylex.attrs(s.toast)}>{copied()}</div></Show>
      <div
        ref={scroller}
        role="table"
        aria-label="Changes"
        aria-rowcount={items().count}
        tabindex={0}
        {...stylex.attrs(s.pane, wrap && s.paneWrap)}
      >
        <div style={{ "--h": `${total()}px`, "--w": `calc(${widest()}ch + ${GUTTER + 40}px)` }} {...stylex.attrs(s.inner, !wrap && s.innerWide)}>
          <For each={vis()} keyed={(x) => x.key}>
            {(x) => <Item x={x()} it={items()} pr={pr} painter={p.painter} paint={p.paint} find={find} wrap={wrap} cut={cut} measure={(el) => { if (wrap && Math.abs(el.getBoundingClientRect().height - x().size) > 0.5) v.measureElement(el); }} more={setFull} end={(fi) => <PageEnd fi={fi} all={p.all} step={p.step} pr={pr} />} />}
          </For>
        </div>
      </div>
      <Show when={full()}>
        <div {...stylex.attrs(s.scrim)} onClick={() => setFull(undefined)}>
          <div role="dialog" aria-label="The whole line" {...stylex.attrs(s.dialog)} onClick={(e) => e.stopPropagation()}>
            <div {...stylex.attrs(b.muted, b.small)}>{full()!.length.toLocaleString("en")} characters · Escape or click outside to close</div>
            <pre {...stylex.attrs(s.whole)}>{full()!.slice(0, 200000)}</pre>
          </div>
        </div>
      </Show>
    </div>
  );
}


function Item(p: { x: VirtualItem; it: Items; pr: Pr; painter: Painter; paint: () => number; find: Find; wrap: boolean; cut: number; measure: (el: HTMLElement) => void; more: (t: string) => void; end: (fi: number) => Element }) {
  // An item's file and row never change for its key: read once.
  const { fi, r, f, rows, pp } = untrack(() => {
    const fi = p.it.fi[p.x.index]!;
    return { fi, r: p.it.r[p.x.index]!, f: p.pr.files[fi]!, rows: p.pr.rows[fi], pp: p.it.pairs.get(fi) };
  });
  const pos = () => ({ "--y": `${p.x.start}px` });
  if (r === -1)
    return (
      <div data-index={p.x.index} role="row" aria-rowindex={p.x.index + 1} style={pos()} {...stylex.attrs(x.abs)} ref={(el) => queueMicrotask(() => p.measure(el))}>
        <FileBar f={f} pr={p.pr} painter={p.painter} paint={p.paint} />
      </div>
    );
  if (r === -2) return <Blank x={p.x} f={f} pr={p.pr} />;
  if (r === -3)
    return (
      <div data-index={p.x.index} role="row" aria-rowindex={p.x.index + 1} style={pos()} {...stylex.attrs(x.abs)}>
        {p.end(fi)}
      </div>
    );
  if (!rows) return null;
  // Each text cell is filled by an effect the row owns, again when its colours or matches change.
  const cell = (row: number) => {
    let el: HTMLElement | undefined;
    createEffect(
      () => {
        const h = p.find.current();
        return [p.paint(), p.find.byRow().get(fi * 1e7 + row), h && h.fi === fi && h.r === row ? h.col : -1] as const;
      },
      ([, hits, on]) => {
        if (!el) return;
        const { c, line } = colourOf(p.painter, fi, rows, row);
        fill(el, rows.text[row]!, c, line, hits ?? [], on, p.more, p.cut);
      },
    );
    return (e: HTMLElement) => (el = e);
  };
  if (pp) {
    const l = pp[2 * r]!, rr = pp[2 * r + 1]!;
    if (l === rr && rows.kind[l] === 3)
      return <div data-index={p.x.index} role="row" aria-rowindex={p.x.index + 1} style={pos()} class={ROW_CLASS[3]}>{`⋯ ${rows.text[l]!.replace(/^@@[^@]*@@ ?/, "")}`}</div>;
    const half = (k: number, no: number) => {
      const ref = k >= 0 ? cell(k) : () => {};
      return (
        <div class={HALF[k < 0 ? 4 : rows.kind[k] === 0 ? 0 : rows.kind[k]!]}>
          <span class={NO}>{k >= 0 && no > 0 ? no : ""}</span>
          <span class={p.wrap ? TEXT_WRAP : TEXT} ref={ref} />
        </div>
      );
    };
    return (
      <div data-index={p.x.index} role="row" aria-rowindex={p.x.index + 1} style={pos()} {...stylex.attrs(x.abs, x.pair)} ref={(el) => queueMicrotask(() => p.measure(el))}>
        {half(l, l >= 0 ? rows.a[l]! : 0)}
        {half(rr, rr >= 0 ? rows.b[rr]! : 0)}
      </div>
    );
  }
  const k = rows.kind[r]!;
  const ref = k === 3 ? undefined : cell(r);
  if (k === 3)
    return <div data-index={p.x.index} role="row" aria-rowindex={p.x.index + 1} style={pos()} class={ROW_CLASS[3]} ref={(el) => queueMicrotask(() => p.measure(el))}>{`⋯ ${rows.text[r]!.replace(/^@@[^@]*@@ ?/, "")}`}</div>;
  return (
    <div data-index={p.x.index} role="row" aria-rowindex={p.x.index + 1} style={pos()} class={(p.wrap ? ROW_WRAP : ROW_CLASS)[k]} ref={(el) => queueMicrotask(() => p.measure(el))}>
      <span class={NO}>{k !== 1 ? rows.a[r] : ""}</span>
      <span class={NO}>{k !== 2 ? rows.b[r] : ""}</span>
      <span class={SIGN}>{k === 1 ? "+" : k === 2 ? "-" : " "}</span>
      <span class={p.wrap ? TEXT_WRAP : TEXT} ref={ref} />
    </div>
  );
}

/** A file whose rows aren't here: its height is its changed lines, and it says why. */
function Blank(p: { x: VirtualItem; f: DFile; pr: Pr }) {
  const [late, setLate] = createSignal(false);
  const t = setTimeout(() => setLate(true), 500);
  onCleanup(() => clearTimeout(t));
  const says = (): Element => {
    p.pr.tick();
    if (p.f.binary) return `Binary file, ${p.f.bytes.toLocaleString("en")} bytes`;
    const st = p.pr.state[p.f.i];
    if (st === 3)
      return (
        <>
          Couldn't load this file's diff.{" "}
          <button type="button" {...stylex.attrs(b.button)} onClick={() => p.pr.retryFile(p.f.i)}>Retry</button>
        </>
      );
    if (st === 2) return `GitHub is slow to send this file, retrying (${p.pr.retry[p.f.i]} of 5)`;
    return late() ? "Loading from GitHub…" : "";
  };
  return (
    <div data-index={p.x.index} role="row" aria-rowindex={p.x.index + 1} style={{ "--y": `${p.x.start}px`, "--h": `${p.x.size}px` }} {...stylex.attrs(x.abs, x.blank)}>
      <span {...stylex.attrs(x.blankText)}>{says()}</span>
    </div>
  );
}

function FileBar(p: { f: DFile; pr: Pr; painter: Painter; paint: () => number; sticky?: boolean; page?: { at: number; n: number; step: (d: 1 | -1) => void }; wrap?: { on: boolean; toggle: () => void } }) {
  const plain = () => plainBecause(p.f);
  const coloured = () => (p.paint(), !!p.painter.get(p.f.i, p.f.status === "removed" ? "old" : "new"));
  return (
    <div {...stylex.attrs(x.head, p.sticky && x.headSticky)}>
      <FileStatus s={p.f.status === "renamed" ? "renamed" : p.f.status} />
      <span {...stylex.attrs(x.path)} title={p.f.path}>{p.f.path}</span>
      <Lines add={p.f.add} rem={p.f.rem} />
      <span {...stylex.attrs(b.muted, b.small)}>{plain() ?? (coloured() ? "" : "colouring…")}</span>
      <span {...stylex.attrs(b.grow)} />
      <Show when={p.wrap}>
        {(w) => (
          <button type="button" aria-pressed={w().on ? "true" : "false"} title="Wrap long lines: your choice, kept in this browser" {...stylex.attrs(b.button, x.wrapBtn, w().on && x.wrapOn)} onClick={() => w().toggle()}>
            Wrap <Kbd k="z" />
          </button>
        )}
      </Show>
      <Show when={p.page}>
        {(g) => (
          <span {...stylex.attrs(x.pager)}>
            <button type="button" aria-label="Previous file" disabled={g().at <= 1} {...stylex.attrs(b.button)} onClick={() => g().step(-1)}>‹</button>
            <span {...stylex.attrs(b.muted, b.small)} title={g().at ? undefined : "This file isn't in the list as it's filtered"}>{g().at || "–"} of {g().n}</span>
            <button type="button" aria-label="Next file" disabled={g().at >= g().n} {...stylex.attrs(b.button)} onClick={() => g().step(1)}>›</button>
          </span>
        )}
      </Show>
      <label {...stylex.attrs(x.viewed)}>
        <input type="checkbox" checked={viewed().has(p.f.path)} onChange={() => toggleViewed(p.f.path)} /> Viewed
      </label>
    </div>
  );
}

/** A page's end: the way on, and back. */
function PageEnd(p: { fi: number; all: () => number[]; step: (d: 1 | -1) => void; pr: Pr }) {
  const at = () => p.all().indexOf(p.fi);
  const name = (i: number | undefined) => (i === undefined ? "" : p.pr.files[i]!.path.split("/").pop());
  const prev = () => p.all()[at() - 1];
  const next = () => p.all()[at() + 1];
  const path = () => p.pr.files[p.fi]!.path;
  return (
    <div {...stylex.attrs(x.pageEnd)}>
      <Show when={prev() !== undefined} fallback={<span />}>
        <button type="button" {...stylex.attrs(b.button)} onClick={() => p.step(-1)}>‹ {name(prev())} <Kbd k="k" /></button>
      </Show>
      <span {...stylex.attrs(b.grow)} />
      <span {...stylex.attrs(b.muted, b.small)}>End of file {at() + 1} of {p.all().length}</span>
      <span {...stylex.attrs(b.grow)} />
      <Show when={next() !== undefined}>
        <button type="button" {...stylex.attrs(b.button)} onClick={() => { if (!viewed().has(path())) toggleViewed(path()); p.step(1); }}>Viewed, next <Kbd k="w" /></button>
        <button type="button" {...stylex.attrs(b.button)} onClick={() => p.step(1)}>{name(next())} › <Kbd k="j" /></button>
      </Show>
    </div>
  );
}

// ---- C: everything drawn, content-visibility per file ------------------------------------------

function Whole(p: PaneProps) {
  const pr = p.pr;
  let scroller!: HTMLDivElement;
  const goTo = (i: number) => scroller.querySelector(`[data-fi="${i}"]`)?.scrollIntoView({ block: "start" });
  p.setGo(goTo);
  // Everything is wanted at once: there is no window.
  onSettled(() => {
    pr.want(p.order());
    const io = new IntersectionObserver((es) => p.painter.want(es.filter((e) => e.isIntersecting).map((e) => Number((e.target as HTMLElement).dataset.fi))), { root: scroller, rootMargin: "800px" });
    for (const el of scroller.querySelectorAll("[data-fi]")) io.observe(el);
    return () => io.disconnect();
  });
  const onScroll = () => {
    const t = scroller.getBoundingClientRect().top + 50;
    const at = [...scroller.querySelectorAll<HTMLElement>("[data-fi]")].findLast((e) => e.getBoundingClientRect().top <= t);
    if (at && Number(at.dataset.fi) !== p.cur()) p.setCur(Number(at.dataset.fi));
  };
  return (
    <div {...stylex.attrs(s.paneBox)}>
      <div ref={scroller} {...stylex.attrs(s.pane)} onScroll={onScroll}>
        <For each={p.order()}>
          {(i) => {
            const f = pr.files[i]!;
            const h = () => HEAD + (f.binary ? 2 : pr.rows[f.i] ? pr.rows[f.i]!.kind.length : Math.max(2, f.add + f.rem)) * ROW;
            return (
              <section data-fi={i} style={{ "--h": `${h()}px` }} {...stylex.attrs(x.section)}>
                <FileBar f={f} pr={pr} painter={p.painter} paint={p.paint} sticky />
                <WholeRows f={f} pr={pr} painter={p.painter} paint={p.paint} />
              </section>
            );
          }}
        </For>
      </div>
    </div>
  );
}

/** One file's rows, built in one go when they arrive and again when their colours do. */
function WholeRows(p: { f: DFile; pr: Pr; painter: Painter; paint: () => number }) {
  let el!: HTMLDivElement;
  let first = true;
  createEffect(
    () => (p.pr.tick(), p.paint(), [p.pr.rows[p.f.i], p.painter.get(p.f.i, "new"), p.painter.get(p.f.i, "old"), split()] as const),
    ([rows, cn, co]) => {
      if (!rows) return;
      if (!first && !cn && !co) return;
      first = false;
      const frag = document.createDocumentFragment();
      for (let r = 0; r < rows.kind.length; r++) {
        const k = rows.kind[r]!;
        const row = document.createElement("div");
        row.className = ROW_CLASS_FLOW[k]!;
        if (k === 3) row.textContent = `⋯ ${rows.text[r]!.replace(/^@@[^@]*@@ ?/, "")}`;
        else {
          const a = document.createElement("span");
          a.className = NO;
          a.textContent = k !== 1 ? String(rows.a[r]) : "";
          const bb = document.createElement("span");
          bb.className = NO;
          bb.textContent = k !== 2 ? String(rows.b[r]) : "";
          const sg = document.createElement("span");
          sg.className = SIGN;
          sg.textContent = k === 1 ? "+" : k === 2 ? "-" : " ";
          const t = document.createElement("span");
          t.className = TEXT;
          const { c, line } = colourOf(p.painter, p.f.i, rows, r);
          fill(t, rows.text[r]!, c, line, [], -1, () => {}, cutFor(false));
          row.append(a, bb, sg, t);
        }
        frag.append(row);
      }
      el.replaceChildren(frag);
      if (!untrack(firstRows)) requestAnimationFrame(() => setFirstRows({ load: performance.now() - p.pr.t0, nav: performance.now() }));
    },
  );
  return <div ref={el} {...stylex.attrs(x.flow)} />;
}

// ---- The bar at the foot -----------------------------------------------------------------------

function Hud(p: { pr: Pr; painter: Painter; paint: () => number }) {
  const [now, setNow] = createSignal(0);
  const t = setInterval(() => setNow(performance.now()), 500);
  onCleanup(() => clearInterval(t));
  const [els, setEls] = createSignal(0);
  const t2 = setInterval(() => setEls(document.querySelector("main, body")!.getElementsByTagName("*").length), 1000);
  onCleanup(() => clearInterval(t2));
  const lt = () => (now(), long.filter((l) => l.at >= since()));
  const heap = () => (now(), (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize);
  const ready = () => (p.pr.tick(), p.pr.state.reduce((n, s) => n + (s === 1 ? 1 : 0), 0));
  window.__files = { ...window.__files, stats: () => ({ firstRows: firstRows(), long: long.filter((l) => l.at >= since()).map((l) => l.ms), elements: document.body.getElementsByTagName("*").length, heap: heap(), ready: ready(), coloured: p.painter.done(), workerMs: p.painter.busyMs() }), reset: () => setSince(performance.now()) };
  return (
    <div {...stylex.attrs(s.hud)}>
      <span>Files {drawing().toUpperCase()}{wrapOn() && drawing() !== "c" ? " wrapped" : ""} · first rows {firstRows() ? `${Math.round(firstRows()!.load)} ms` : "…"}</span>
      <span>· {els().toLocaleString("en")} elements</span>
      <span>· long tasks {lt().length}{lt().length ? ` (max ${Math.round(Math.max(...lt().map((l) => l.ms)))} ms)` : ""}</span>
      <button type="button" {...stylex.attrs(s.hudBtn)} onClick={() => setSince(performance.now())}>reset</button>
      <Show when={heap()}>{(h) => <span>· heap {Math.round(h() / 1e6)} MB</span>}</Show>
      <span>· arrived {ready()}/{p.pr.files.length}</span>
      <span>· coloured {(p.paint(), p.painter.done())} ({p.painter.plain()} plain)</span>
    </div>
  );
}

const tok = stylex.create({
  attr: { color: hl.attr },
  comment: { color: hl.comment },
  keyword: { color: hl.keyword },
  number: { color: hl.number },
  string: { color: hl.string },
  title: { color: hl.title },
  type: { color: hl.type },
});

const x = stylex.create({
  abs: { position: "absolute", transform: "translateY(var(--y))", left: 0, right: 0, top: 0, },
  row: { display: "flex", lineHeight: `${ROW}px`, position: "absolute", transform: "translateY(var(--y))", whiteSpace: "pre", height: ROW, left: 0, right: 0, top: 0, },
  rowWrap: { height: "auto", minHeight: ROW },
  add: { backgroundColor: colors.diffAddBg },
  del: { backgroundColor: colors.diffDelBg },
  hunk: { paddingInline: 12, backgroundColor: colors.bgRaised, color: colors.muted, fontSize: 11.5 },
  none: { backgroundColor: colors.bgRaised },
  no: { paddingInline: 6, boxSizing: "border-box", color: colors.muted, flexShrink: 0, textAlign: "end", userSelect: "none", width: 46 },
  sign: { color: colors.muted, flexShrink: 0, userSelect: "none", width: 14 },
  text: { fontFamily: fonts.mono, fontSize: 12, whiteSpace: "pre" },
  textWrap: { overflowWrap: "anywhere", whiteSpace: "pre-wrap", minWidth: 0, },
  pair: { display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", lineHeight: `${ROW}px`, minHeight: ROW, },
  half: { overflow: "hidden", display: "flex", minWidth: 0, },
  more: { borderRadius: 4, borderWidth: 0, paddingInline: 6, backgroundColor: colors.bgRaised, color: colors.accent, cursor: "pointer", fontFamily: fonts.ui, fontSize: 11, marginInlineStart: 8, },
  mark: { backgroundColor: colors.mark, color: "inherit" },
  markOn: { outline: `2px solid ${colors.accent}`, backgroundColor: colors.mark, color: "inherit" },
  wrapBtn: { marginInlineEnd: 10 },
  wrapOn: { backgroundColor: colors.selected },
  blank: { alignItems: "center", display: "flex", justifyContent: "center", height: "var(--h)", },
  blankText: { color: colors.muted, fontFamily: fonts.ui, fontSize: 12, position: "sticky", top: 60 },
  head: { gap: 8, paddingInline: 12, alignItems: "center", backgroundColor: colors.bgRaised, boxSizing: "border-box", display: "flex", fontFamily: fonts.ui, fontSize: 12.5, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1, borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, height: HEAD },
  headSticky: { position: "sticky", zIndex: 2, top: 0 },
  pager: { gap: 6, alignItems: "center", display: "inline-flex", marginInlineEnd: 12 },
  pageEnd: { gap: 8, paddingInline: 12, alignItems: "center", backgroundColor: colors.bgRaised, boxSizing: "border-box", display: "flex", fontFamily: fonts.ui, fontSize: 12.5, borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, height: PAGE_END },
  path: { overflow: "hidden", fontFamily: fonts.mono, fontWeight: 600, textOverflow: "ellipsis", whiteSpace: "nowrap" },
  viewed: { gap: 5, alignItems: "center", color: colors.muted, cursor: "pointer", display: "flex", flexShrink: 0, fontSize: 12 },
  section: { containIntrinsicHeight: "auto var(--h)", contentVisibility: "auto" },
  flow: { fontFamily: fonts.mono, fontSize: 12 },
  flowRow: { display: "flex", lineHeight: `${ROW}px`, whiteSpace: "pre", height: ROW, },
});

const s = stylex.create({
  loading: { padding: 24, color: colors.muted },
  code: { display: "grid", flexGrow: 1, gridTemplateColumns: "300px minmax(0, 1fr)", height: "100%", minHeight: 0, minWidth: 0, width: "100%" },
  side: { display: "flex", flexDirection: "column", borderRightColor: colors.line, borderRightStyle: "solid", borderRightWidth: 1, minHeight: 0, },
  sideBar: { gap: 6, paddingBlock: 6, paddingInline: 8, alignItems: "center", display: "flex" },
  by: { borderColor: colors.line, borderRadius: 6, borderStyle: "solid", borderWidth: 1, overflow: "hidden", display: "flex", },
  byOne: { borderWidth: 0, paddingBlock: 2, paddingInline: 8, backgroundColor: "transparent", color: colors.muted, cursor: "pointer", fontSize: 12, },
  byOn: { backgroundColor: colors.selected, color: colors.fg },
  list: { flexGrow: 1, minHeight: 0, overflowY: "auto", paddingBottom: 40 },
  gName: { borderWidth: 0, gap: 6, paddingBlock: 6, paddingInline: 8, alignItems: "center", backgroundColor: "transparent", color: colors.fg, cursor: "pointer", display: "flex", fontSize: 12.5, fontWeight: 600, textAlign: "start", width: "100%", },
  paneBox: { display: "flex", flexDirection: "column", position: "relative", minHeight: 0, minWidth: 0, },
  pane: { overflow: "auto", backgroundColor: colors.bg, flexGrow: 1, overflowAnchor: "none", position: "relative", minHeight: 0, paddingBottom: 40, },
  over: { position: "absolute", zIndex: 3, left: 0, right: 14, top: 0 },
  paneWrap: { overflowX: "hidden" },
  inner: { fontFamily: fonts.mono, fontSize: 12, position: "relative", height: "var(--h)", },
  innerWide: { minWidth: "100%", width: "var(--w)" },
  find: { padding: 6, borderColor: colors.line, borderRadius: 8, borderStyle: "solid", borderWidth: 1, gap: 4, backgroundColor: colors.pop, boxShadow: colors.popShadow, display: "flex", flexDirection: "column", position: "absolute", zIndex: 5, right: 16, top: 48, width: 520, },
  findLine: { gap: 4, alignItems: "center", display: "flex" },
  findGap: { width: 6 },
  tog: { borderColor: "transparent", borderRadius: 4, borderStyle: "solid", borderWidth: 1, paddingBlock: 2, paddingInline: 5, backgroundColor: "transparent", color: colors.muted, cursor: "pointer", fontFamily: fonts.mono, fontSize: 11.5 },
  togOn: { borderColor: colors.accent, backgroundColor: colors.selected, color: colors.fg },
  tool: { borderRadius: 4, borderWidth: 0, paddingBlock: 2, paddingInline: 6, backgroundColor: { default: "transparent", ":hover": colors.hover }, color: colors.fg, cursor: "pointer", fontSize: 13 },
  hitRow: { alignItems: "center", display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto" },
  hitN: { borderRadius: 999, paddingInline: 6, backgroundColor: colors.mark, fontSize: 11, fontVariantNumeric: "tabular-nums", marginInlineEnd: 6 },
  listNote: { paddingBlock: 4, paddingInline: 10, color: colors.muted, fontSize: 12 },
  findInput: { borderColor: colors.line, borderRadius: 6, borderStyle: "solid", borderWidth: 1, paddingBlock: 4, paddingInline: 8, backgroundColor: colors.bg, color: colors.fg, width: 220, },
  toast: { borderRadius: 6, paddingBlock: 6, paddingInline: 12, backgroundColor: colors.pop, boxShadow: colors.popShadow, fontSize: 12.5, position: "absolute", transform: "translateX(-50%)", zIndex: 6, left: "50%", top: 50, },
  scrim: { inset: 0, alignItems: "center", backgroundColor: colors.popShadow, display: "flex", justifyContent: "center", position: "fixed", zIndex: 20, },
  dialog: { padding: 14, borderRadius: 10, overflow: "auto", backgroundColor: colors.bg, maxHeight: "80vh", width: "min(1000px, 90vw)", },
  whole: { fontFamily: fonts.mono, fontSize: 12, overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
  hud: { borderRadius: 10, gap: 6, paddingBlock: 5, paddingInline: 10, alignItems: "center", backgroundColor: colors.pop, boxShadow: colors.popShadow, color: colors.fg, display: "flex", flexWrap: "wrap", fontFamily: fonts.ui, fontSize: 11.5, position: "fixed", zIndex: 30, bottom: 92, left: 8, maxWidth: 270, },
  hudBtn: { borderRadius: 999, borderWidth: 0, paddingBlock: 1, paddingInline: 7, textDecoration: "none", backgroundColor: colors.hover, color: "inherit", cursor: "pointer", fontSize: 11.5, },
});

const TOK = KINDS.map((k) => cx(tok[k]));
const MARK = cx(x.mark);
const MARK_ON = cx(x.markOn);
const ROW_CLASS = [0, 1, 2, 3].map((k) => cx(x.row, k === 1 && x.add, k === 2 && x.del, k === 3 && x.hunk));
const ROW_WRAP = [0, 1, 2, 3].map((k) => cx(x.row, x.rowWrap, k === 1 && x.add, k === 2 && x.del, k === 3 && x.hunk));
const NO = cx(x.no);
const SIGN = cx(x.sign);
const TEXT = cx(x.text);
const TEXT_WRAP = cx(x.text, x.textWrap);
const HALF = [0, 1, 2, 3, 4].map((k) => cx(x.half, k === 1 && x.add, k === 2 && x.del, k === 3 && x.hunk, k === 4 && x.none));
const MORE = cx(x.more);
const ROW_CLASS_FLOW = [0, 1, 2, 3].map((k) => cx(x.flowRow, k === 1 && x.add, k === 2 && x.del, k === 3 && x.hunk));
