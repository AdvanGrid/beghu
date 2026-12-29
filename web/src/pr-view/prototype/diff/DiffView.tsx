// PROTOTYPE (#253). One file's page in Files: its bar, its rows and its end. The rows come from
// rows.ts for the candidates picked in the bar at the foot, and are built as plain elements: how
// they're windowed is #241's, settled.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, For, Loading, onCleanup, onSettled, Show, untrack, type Element } from "solid-js";
import { cx } from "../../../cx";
import { hl } from "../../../md/tokens.stylex";
import { colors, fonts } from "../../../tokens.stylex";
import { b, FileStatus, Kbd, Lines } from "../bits";
import { split, setSplit, toggleViewed, viewed, type PFile } from "../data";
import { KINDS, setWrapOn, wrapOn } from "../files/model";
import { useKey } from "../keys";
import { FileRow, FilterBox, type VP } from "../shell";
import { CANDIDATES, hideSpace, loadCases, openIn, optsNow, pick, picks, QUESTIONS, setHideSpace, step, TITLE } from "./opts";
import { Picture } from "./Picture";
import { build, type Built, type Case, type Marks, type Question, type Row } from "./rows";

// ---- The desktop's Files ------------------------------------------------------------------------

export function DiffFiles(_p: VP) {
  const cases = createMemo(() => loadCases());
  return (
    <Loading fallback={<div {...stylex.attrs(s.loading)}>Loading…</div>}>
      <Show when={cases()} keyed>{(cs) => <Files cs={cs} />}</Show>
    </Loading>
  );
}

const [at, setAt] = createSignal(0);
export const asFile = (c: Case): PFile => ({ path: c.path, status: c.status, add: c.add, rem: c.rem, rows: [] });

function Files(p: { cs: Case[] }) {
  const [q, setQ] = createSignal("");
  const groups = () => QUESTIONS.map((x) => ({ x, list: p.cs.filter((c) => c.q === x && c.path.toLowerCase().includes(q().toLowerCase())) })).filter((g) => g.list.length);
  const cur = () => p.cs[at()]!;
  const move = (d: 1 | -1) => setAt(Math.max(0, Math.min(p.cs.length - 1, at() + d)));
  let box!: HTMLInputElement;
  useKey("Files", "j", "Next file", () => move(1));
  useKey("Files", "k", "Previous file", () => move(-1));
  useKey("Files", "/", "Filter files", () => box.focus());
  useKey("Files", "\\", "Side by side / one column", () => setSplit(!split()));
  useKey("Files", "z", "Wrap long lines", () => setWrapOn(!wrapOn()));
  useKey("Files", "w", "Viewed, and the next file", () => { const was = viewed().has(cur().path); toggleViewed(cur().path); if (!was) move(1); });
  return (
    <div {...stylex.attrs(s.files)}>
      <div {...stylex.attrs(s.side)}>
        <FilterBox ref={(el) => (box = el)} q={q()} set={setQ} done={() => {}} />
        <div {...stylex.attrs(s.list)}>
          <For each={groups()}>
            {(g) => (
              <>
                <div {...stylex.attrs(s.group)}>{TITLE[g.x]}</div>
                <For each={g.list}>{(c) => <FileRow f={asFile(c)} on={cur() === c} pick={() => setAt(p.cs.indexOf(c))} />}</For>
              </>
            )}
          </For>
        </div>
      </div>
      <Show when={cur()} keyed>{(c) => <Page c={c} at={at() + 1} n={p.cs.length} go={move} />}</Show>
      <Bar q={cur().q} what={cur().what} />
    </div>
  );
}

// ---- The prototype's bar ------------------------------------------------------------------------

/** The question the current file is for, with its candidates; ‹ and › (or ← and →) change them. */
export function Bar(p: { q: Question; what: string; phone?: boolean }) {
  const [q, setQ] = createSignal<Question>(untrack(() => p.q));
  createEffect(() => p.q, (x) => { setQ(x); });
  // A function, not a const: StyleX reads consts used in attrs() at compile time.
  function now() { return CANDIDATES[q()].find(([l]) => l === picks()[q()])!; }
  const onKey = (e: KeyboardEvent) => {
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.ctrlKey || e.metaKey || (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))) return;
    e.preventDefault(), e.stopImmediatePropagation();
    step(q(), e.key === "ArrowRight" ? 1 : -1);
  };
  window.addEventListener("keydown", onKey, true);
  onCleanup(() => window.removeEventListener("keydown", onKey, true));
  return (
    <div data-proto-dv {...stylex.attrs(s.bar, p.phone && s.barPhone)}>
      <div {...stylex.attrs(s.barLine)}>
        <select aria-label="The question" {...stylex.attrs(s.barSelect)} onChange={(e) => (setQ(e.currentTarget.value as Question), e.currentTarget.blur())}>
          <For each={QUESTIONS}>{(x) => <option value={x} selected={x === q()}>{TITLE[x]}</option>}</For>
        </select>
        <button type="button" aria-label="Previous candidate" {...stylex.attrs(s.barBtn)} onClick={() => step(q(), -1)}>‹</button>
        <For each={CANDIDATES[q()]}>{([l, name]) => <button type="button" aria-pressed={now()[0] === l ? "true" : "false"} title={name} {...stylex.attrs(s.barBtn, now()[0] === l && s.barOn)} onClick={() => pick(q(), l)}>{l.toUpperCase()}</button>}</For>
        <button type="button" aria-label="Next candidate" {...stylex.attrs(s.barBtn)} onClick={() => step(q(), 1)}>›</button>
        <Show when={!p.phone}><b {...stylex.attrs(s.barName)}>{now()[1]}</b></Show>
      </div>
      <div {...stylex.attrs(s.barSays)}><Show when={p.phone}><b>{now()[1]}. </b></Show>{now()[2]}</div>
      <Show when={!p.phone}><div {...stylex.attrs(s.barSays, s.barWhat)}>This file: {p.what}</div></Show>
    </div>
  );
}

// ---- A file's page ------------------------------------------------------------------------------

export function Page(p: { c: Case; at: number; n: number; go: (d: 1 | -1) => void; phone?: boolean; noBar?: boolean }) {
  const { c, phone } = untrack(() => ({ c: p.c, phone: !!p.phone }));
  const [rev, setRev] = createSignal(0);
  const [code, setCode] = createSignal(false);
  const open = openIn(c.path);
  const side = () => !phone && split() && c.status !== "added" && c.status !== "removed";
  const built = createMemo(() => (rev(), c.hunks ? build(c, optsNow(), open, side()) : undefined));
  const [look, setLook] = createSignal(false);
  const same = () => c.status === "renamed" && !c.hunks?.length && !look() && !(rev(), open.whole);
  const drawn = () => !!c.hunks && (!c.img || code()) && !same();
  let el!: HTMLDivElement, box: HTMLDivElement | undefined;
  // What to hold still while rows are added: the row pressed, or the one at the top.
  let hold: string | undefined;
  const change = (f: () => void, key?: string) => { hold = key; f(); setRev((n) => n + 1); };
  const act = (kind: string, id: string) => {
    if (kind === "move" || kind === "jump") {
      const m = built()?.moves.find((x) => x.id === Number(id));
      if (!m) return;
      if (kind === "move") return change(() => void (open.moves.has(m.id) ? open.moves.delete(m.id) : open.moves.add(m.id)), `from${id}`);
      return;
    }
    const g = built()?.rows.find((r) => r.gap?.id === id)?.gap;
    if (!g) return;
    const st = open.gaps.get(id) ?? { top: 0, bot: 0 };
    const set = (top: number, bot: number) => change(() => void open.gaps.set(id, { top: st.top + top, bot: st.bot + bot }), id);
    if (kind === "hide") change(() => void open.gaps.delete(id));
    else if (kind === "all") set(g.n, 0);
    else if (kind === "down") set(Math.min(20, g.n), 0);
    else if (kind === "up") set(0, Math.min(20, g.n));
    else if (kind === "fdown") set(g.down!.n, 0);
    else if (kind === "fup") set(0, g.up!.n);
  };
  const jump = (to: string) => {
    const r = box?.querySelector<HTMLElement>(`[data-k="${to}"]`);
    if (!r) return;
    r.scrollIntoView({ block: "center" });
    r.animate?.([{ outline: `2px solid ${getComputedStyle(r).color}` }, { outline: "2px solid transparent" }], { duration: 1200 });
  };
  const click = (e: MouseEvent) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!t) return;
    if (t.dataset.act === "jump") jump(t.dataset.id!);
    else act(t.dataset.act!, t.dataset.id!);
  };
  createEffect(
    () => [built(), wrapOn() || side(), box && drawn(), rev(), picks()] as const,
    ([bt, wrap]) => {
      if (!box || !bt) return;
      const top = el.getBoundingClientRect().top;
      const kids = () => [...box!.children] as HTMLElement[];
      const old = kids().find((x) => (hold ? x.dataset.k === hold : x.getBoundingClientRect().bottom > top + 1));
      const was = old && { k: old.dataset.k!, y: old.getBoundingClientRect().top, next: (old.nextElementSibling as HTMLElement | null)?.dataset.k, prev: (old.previousElementSibling as HTMLElement | null)?.dataset.k };
      const prevY = old?.previousElementSibling?.getBoundingClientRect().top;
      const pressed = document.activeElement instanceof HTMLElement && box.contains(document.activeElement) ? { act: document.activeElement.dataset.act, id: document.activeElement.dataset.id } : undefined;
      box.replaceChildren(draw(c, bt, side(), wrap, phone, untrack(optsNow).expand));
      box.className = wrap ? BOX_WRAP : BOX;
      if (was) {
        // A gap that's gone leaves the row above it where it was, so what opens reads on from there.
        let now = box.querySelector<HTMLElement>(`[data-k="${was.k}"]`), y = was.y;
        if (!now && was.prev) (now = box.querySelector(`[data-k="${was.prev}"]`)), (y = prevY!);
        if (now && el.scrollTop > 0) el.scrollTop += now.getBoundingClientRect().top - y;
      }
      if (pressed) (box.querySelector<HTMLElement>(`[data-act="${pressed.act}"][data-id="${pressed.id}"]`) ?? el).focus({ preventScroll: true });
      hold = undefined;
    },
  );
  onSettled(() => { setRev((n) => n + 1); });
  const nextChange = (d: 1 | -1) => {
    const top = el.getBoundingClientRect().top + 70;
    const ys = [...el.querySelectorAll<HTMLElement>("[data-start]")].map((x) => x.getBoundingClientRect().top - top);
    const to = d > 0 ? ys.find((y) => y > 4) : ys.findLast((y) => y < -4);
    if (to === undefined) p.go(d);
    else el.scrollBy({ top: to });
  };
  if (!phone) {
    useKey("Files", "n", "Next change", () => nextChange(1));
    useKey("Files", "Shift+n", "Previous change", () => nextChange(-1));
  }
  const whole = () => change(() => void (open.whole = !open.whole));
  if (!phone) useKey("Files", "s", "Show the whole file", whole, () => !!c.hunks);
  const isWhole = () => (rev(), !!open.whole);
  const ws = () => (c.hunks ? untrack(() => build(c, { ...optsNow(), space: "quiet", words: "d" }, open, false).ws) : 0);
  const btn = (on: boolean) => stylex.attrs(b.button, phone && s.tall, on && s.on);
  return (
    <div ref={el} tabindex={0} {...stylex.attrs(s.page, phone && s.pagePhone)}>
      <div {...stylex.attrs(s.head, phone && s.headPhone)}>
        <FileStatus s={c.status} />
        <Name c={c} />
        <Lines add={c.add} rem={c.rem} />
        <Show when={picks().space !== "c" && ws() > 0}><span {...stylex.attrs(b.muted, b.small)}>{ws()} only whitespace</span></Show>
        <span {...stylex.attrs(b.grow)} />
        <Show when={c.img && c.hunks}>
          <button type="button" {...btn(code())} aria-pressed={code() ? "true" : "false"} onClick={() => (setCode(!code()), setRev((n) => n + 1))}>{code() ? "Picture" : "Code"}</button>
        </Show>
        <Show when={picks().space === "b" && c.hunks}>
          <button type="button" {...btn(hideSpace())} aria-pressed={hideSpace() ? "true" : "false"} onClick={() => setHideSpace(!hideSpace())}>Hide whitespace</button>
        </Show>
        <Show when={drawn()}>
          <button type="button" {...btn(isWhole())} aria-pressed={isWhole() ? "true" : "false"} onClick={whole}>Whole file <Show when={!phone}><Kbd k="s" /></Show></button>
        </Show>
        <Show when={!phone}>
          <button type="button" {...btn(split())} aria-pressed={split() ? "true" : "false"} onClick={() => setSplit(!split())}>Side by side <Kbd k={"\\"} /></button>
          <button type="button" {...btn(wrapOn())} aria-pressed={wrapOn() ? "true" : "false"} onClick={() => setWrapOn(!wrapOn())}>Wrap <Kbd k="z" /></button>
          <span {...stylex.attrs(b.muted, b.small, s.pageNo)}>{p.at} of {p.n}</span>
          <label {...stylex.attrs(s.viewed)}><input type="checkbox" checked={viewed().has(c.path)} onChange={() => toggleViewed(c.path)} /> Viewed</label>
        </Show>
      </div>
      <Show when={c.img && !code()}><Picture c={c} phone={phone} /></Show>
      <Show when={same()}>
        <div {...stylex.attrs(s.same)}>
          <div>This file moved. Nothing in it changed.</div>
          <button type="button" {...btn(false)} onClick={() => (setLook(true), whole())}>Show the file ({c.new!.length} lines)</button>
        </div>
      </Show>
      <Show when={drawn()}><div ref={(x) => (box = x)} onClick={click} /></Show>
      <Show when={!phone}>
        <div {...stylex.attrs(s.end)}>
          <button type="button" {...stylex.attrs(b.button)} disabled={p.at === 1} onClick={() => p.go(-1)}>‹ Previous <Kbd k="k" /></button>
          <span {...stylex.attrs(b.grow)} />
          <span {...stylex.attrs(b.muted, b.small)}>End of file {p.at} of {p.n}</span>
          <span {...stylex.attrs(b.grow)} />
          <button type="button" {...stylex.attrs(b.button)} disabled={p.at === p.n} onClick={() => p.go(1)}>Next › <Kbd k="j" /></button>
        </div>
      </Show>
    </div>
  );
}

/** The path; a moved file's old one before it, the parts that differ in bold. */
function Name(p: { c: Case }): Element {
  const parts = () => {
    const o = p.c.from!.split("/"), n = p.c.path.split("/");
    let i = 0, j = 0;
    while (i < o.length - 1 && i < n.length - 1 && o[i] === n[i]) i++;
    while (j < o.length - i && j < n.length - i && o.at(-1 - j) === n.at(-1 - j)) j++;
    const cut = (x: string[]) => ({ a: x.slice(0, i).map((q) => `${q}/`).join(""), m: x.slice(i, x.length - j).join("/"), z: (x.length - j > i && j ? "/" : "") + x.slice(x.length - j).join("/") });
    return [cut(o), cut(n)] as const;
  };
  const one = (x: { a: string; m: string; z: string }) => <span><span {...stylex.attrs(b.muted)}>{x.a}</span><b>{x.m}</b><span {...stylex.attrs(b.muted)}>{x.z}</span></span>;
  return (
    <Show when={p.c.from} fallback={<span {...stylex.attrs(s.path, s.strong)}>{p.c.path}</span>}>
      <span {...stylex.attrs(s.path, s.moved)}>{one(parts()[0])} <span {...stylex.attrs(b.muted)}>→</span> {one(parts()[1])}</span>
    </Show>
  );
}

// ---- Rows ---------------------------------------------------------------------------------------

const el = (tag: string, cls: string, ...kids: (Node | string)[]) => { const e = document.createElement(tag); e.className = cls; e.append(...kids); return e; };
const press = (act: string, id: string, label: string, title?: string) => {
  const x = el("button", BTN, label) as HTMLButtonElement;
  x.type = "button"; x.dataset.act = act; x.dataset.id = id;
  if (title) x.title = title;
  return x;
};

/** A line's text, coloured, with its changed words marked. */
function text(line: string, runs: number[] | undefined, marks: [number, number][] | undefined, cls: string, wrap: boolean): HTMLElement {
  const out = el("span", wrap ? TEXT_WRAP : TEXT);
  let col = 0, m = 0, box: HTMLElement | undefined;
  const put = (t: string, kind: number) => {
    while (t) {
      while (marks?.[m] && col >= marks[m]![0] + marks[m]![1]) m++, (box = undefined);
      const k = marks?.[m], on = !!k && col >= k[0];
      const n = !k ? t.length : on ? Math.min(t.length, k[0] + k[1] - col) : Math.min(t.length, k[0] - col);
      const bit = kind < 0 ? document.createTextNode(t.slice(0, n)) : el("span", TOK[kind]!, t.slice(0, n));
      if (on) { if (!box) out.append((box = el("span", cls))); box.append(bit); } else out.append(bit);
      col += n;
      t = t.slice(n);
    }
  };
  if (runs) for (let i = 0, c = 0; i < runs.length; i += 2) put(line.slice(c, (c += runs[i + 1]!)), runs[i]!);
  if (col < line.length) put(line.slice(col), -1);
  return out;
}

function draw(c: Case, bt: Built, split: boolean, wrap: boolean, phone: boolean, expand: string): DocumentFragment {
  const f = document.createDocumentFragment();
  const O = c.old!, N = c.new!;
  const old = (a: number, m?: Marks) => text(O[a]!, c.co?.[a], m?.get(a), DEL_WORD, wrap);
  const neu = (x: number, m?: Marks) => text(N[x]!, c.cn?.[x], m?.get(x), ADD_WORD, wrap);
  const no = (n: number) => el("span", NO, n >= 0 ? String(n + 1) : "");
  // An indented line's new space, tinted: what changed in a whitespace row.
  const space = (r: Row) => {
    const o = O[r.a]!, n = N[r.b]!;
    const io = /^\s*/.exec(o)![0].length, i = /^\s*/.exec(n)![0].length;
    const t = neu(r.b);
    if (i > io) return text(n, c.cn?.[r.b], [[io, i - io]], ADD_WORD, wrap);
    if (i < io) { const gone = el("span", DEL_WORD, " "); gone.title = `${io - i} fewer spaces`; t.prepend(gone); }
    return t;
  };
  const add = (r: Row, e: HTMLElement) => { e.dataset.k = r.k; if (r.start) e.dataset.start = ""; f.append(e); };
  for (const r of bt.rows) {
    if (r.t === "gap") { add(r, gapRow(r, expand, phone)); continue; }
    if (r.t === "shown") { add(r, el("div", phone ? GAP_PHONE : GAP, press("hide", r.gap!.id, `▴ Hide these ${r.gap!.n.toLocaleString("en")} unchanged lines`))); continue; }
    if (r.t === "from" || r.t === "to") {
      const m = r.move!, from = r.t === "from";
      const lines = (x: number, y: number) => `lines ${x + 1}–${y}`;
      const edited = m.edited ? `, ${m.edited} changed on the way` : "";
      const shut = from && picks().move === "c" && !openIn(c.path).moves.has(m.id);
      const e = el("div", phone ? MOVE_PHONE : MOVE, el("span", GROW, from ? `${m.a1 - m.a0} lines moved to ${lines(m.b0, m.b1)}${edited}` : `${from ? "" : "Moved from "}${lines(m.a0, m.a1)}${edited}`));
      if (from && picks().move === "c") e.append(press("move", String(m.id), shut ? "Show" : "Hide"));
      e.append(press("jump", `${from ? "to" : "from"}${m.id}`, from ? (m.b0 > m.a0 ? "Go there ↓" : "Go there ↑") : m.b0 > m.a0 ? "Go back ↑" : "Go back ↓"));
      add(r, e);
      continue;
    }
    const da = r.a >= 0 && bt.movedA.has(r.a), db = r.b >= 0 && bt.movedB.has(r.b);
    if (split) {
      const l = r.t === "add" ? -1 : r.a, x = r.t === "del" ? -1 : r.b, ch = r.t === "pair" || r.t === "add" || r.t === "del";
      const half = (n: number, cls: string, t?: HTMLElement) => el("div", cls, no(n), t ?? "");
      add(r, el("div", PAIR,
        half(l, HALF[l < 0 ? "none" : !ch ? "same" : da ? "move" : "del"], l < 0 ? undefined : ch ? old(l, bt.ma) : old(l)),
        half(x, HALF[x < 0 ? "none" : !ch ? "same" : db ? "move" : "add"], x < 0 ? undefined : ch ? neu(x, bt.mb) : r.t === "ws" ? space(r) : neu(x))));
      continue;
    }
    const cls = (wrap ? ROW_WRAP : ROW)[r.t === "del" ? (da ? "move" : "del") : r.t === "add" ? (db ? "move" : "add") : "same"];
    const sign = el("span", SIGN, r.t === "del" ? "−" : r.t === "add" ? "+" : r.t === "ws" ? "⇥" : " ");
    if (r.t === "ws") sign.title = "Only the whitespace changed";
    const t = r.t === "del" ? old(r.a, bt.ma) : r.t === "add" ? neu(r.b, bt.mb) : r.t === "ws" ? space(r) : neu(r.b);
    if (phone) add(r, el("div", cls, no(r.t === "del" ? r.a : r.b), sign, t));
    else add(r, el("div", cls, no(r.a), no(r.b), sign, t));
  }
  return f;
}

/** Hidden unchanged lines, and how to open them. */
function gapRow(r: Row, expand: string, phone: boolean): HTMLElement {
  const g = r.gap!, n = g.n.toLocaleString("en"), e = el("div", phone ? GAP_PHONE : GAP);
  const lines = `${n} unchanged ${g.n === 1 ? "line" : "lines"}`;
  if (expand === "b") {
    const x = press("all", g.id, `▾ ${lines}`, "Show them");
    x.className = phone ? WIDE_PHONE : WIDE;
    if (g.label) x.append(el("span", LABEL, g.label));
    e.append(x);
    e.className = phone ? GAP_BARE_PHONE : GAP_BARE;
    return e;
  }
  if (expand === "a") {
    if (!g.first && g.n > 20) e.append(press("down", g.id, "↓ 20", "20 more lines below the change above"));
    if (!g.last && g.n > 20) e.append(press("up", g.id, "↑ 20", "20 more lines above the change below"));
    e.append(press("all", g.id, `All ${n}`, "Show all of them"));
    e.append(el("span", LABEL, g.label || lines));
    return e;
  }
  if (g.down) e.append(press("fdown", g.id, `↓ Rest of ${g.down.name}`, `${g.down.n} lines`), el("span", COUNT, String(g.down.n)));
  if (g.up) e.append(press("fup", g.id, `↑ From ${g.up.name}`, `${g.up.n} lines`), el("span", COUNT, String(g.up.n)));
  e.append(press("all", g.id, g.up || g.down ? `All ${n}` : `All ${lines}`));
  if (!g.up && g.label && !g.down) e.append(el("span", LABEL, `in ${g.label}`));
  return e;
}

const R = 20;
const tok = stylex.create({ attr: { color: hl.attr }, comment: { color: hl.comment }, keyword: { color: hl.keyword }, number: { color: hl.number }, string: { color: hl.string }, title: { color: hl.title }, type: { color: hl.type } });
const x = stylex.create({
  box: { fontFamily: fonts.mono, fontSize: 12, minWidth: "100%", width: "max-content" },
  boxWrap: { minWidth: 0, width: "auto" },
  row: { display: "flex", lineHeight: `${R}px`, minHeight: R },
  add: { backgroundColor: colors.diffAddBg },
  del: { backgroundColor: colors.diffDelBg },
  move: { backgroundColor: colors.diffMoveBg },
  none: { backgroundColor: colors.bgRaised },
  no: { paddingInline: 6, boxSizing: "border-box", color: colors.muted, flexShrink: 0, textAlign: "end", userSelect: "none", width: 46 },
  sign: { color: colors.muted, flexShrink: 0, textAlign: "center", userSelect: "none", width: 18 },
  text: { whiteSpace: "pre" },
  textWrap: { flexGrow: 1, overflowWrap: "anywhere", whiteSpace: "pre-wrap", minWidth: 0 },
  pair: { display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", lineHeight: `${R}px`, minHeight: R, width: "100%" },
  half: { overflow: "hidden", display: "flex", minWidth: 0 },
  wordAdd: { borderRadius: 3, backgroundColor: colors.diffAddWord },
  wordDel: { borderRadius: 3, backgroundColor: colors.diffDelWord },
  gap: { gap: 4, paddingInline: 8, alignItems: "center", backgroundColor: colors.bgRaised, boxSizing: "border-box", color: colors.muted, display: "flex", fontFamily: fonts.ui, fontSize: 12, position: "sticky", height: 28, left: 0, maxWidth: "100cqw" },
  bare: { paddingInline: 0 },
  gapPhone: { fontSize: 13, overflowX: "auto", height: 44 },
  moveRow: { backgroundColor: colors.diffMoveBg, color: colors.fg },
  btn: { font: "inherit", borderRadius: 5, borderWidth: 0, paddingInline: 8, alignItems: "center", backgroundColor: { default: "transparent", ":hover": colors.hover }, color: colors.accent, cursor: "pointer", display: "inline-flex", flexShrink: 0, minHeight: "calc(100% - 4px)", whiteSpace: "nowrap" },
  wide: { borderRadius: 0, gap: 8, flexGrow: 1, minHeight: "100%", paddingInline: 16 },
  label: { overflow: "hidden", color: colors.muted, fontFamily: fonts.mono, fontSize: 11.5, marginInlineStart: 8, textOverflow: "ellipsis", whiteSpace: "nowrap" },
  count: { fontSize: 11, fontVariantNumeric: "tabular-nums", marginInlineEnd: 10, marginInlineStart: -6 },
  grow: { paddingInline: 8, flexGrow: 1, minWidth: 0 },
});
const TOK = KINDS.map((k) => cx(tok[k]));
const BOX = cx(x.box), BOX_WRAP = cx(x.box, x.boxWrap);
const ROW = { same: cx(x.row), add: cx(x.row, x.add), del: cx(x.row, x.del), move: cx(x.row, x.move) };
const ROW_WRAP = ROW;
const HALF = { same: cx(x.half), add: cx(x.half, x.add), del: cx(x.half, x.del), move: cx(x.half, x.move), none: cx(x.half, x.none) };
const PAIR = cx(x.pair), NO = cx(x.no), SIGN = cx(x.sign), TEXT = cx(x.text), TEXT_WRAP = cx(x.textWrap);
const ADD_WORD = cx(x.wordAdd), DEL_WORD = cx(x.wordDel);
const GAP = cx(x.gap), GAP_PHONE = cx(x.gap, x.gapPhone), GAP_BARE = cx(x.gap, x.bare), GAP_BARE_PHONE = cx(x.gap, x.gapPhone, x.bare);
const MOVE = cx(x.gap, x.moveRow), MOVE_PHONE = cx(x.gap, x.gapPhone, x.moveRow);
const BTN = cx(x.btn), WIDE = cx(x.btn, x.wide), WIDE_PHONE = WIDE, LABEL = cx(x.label), COUNT = cx(x.count), GROW = cx(x.grow);

const s = stylex.create({
  loading: { padding: 24, color: colors.muted },
  files: { display: "grid", flexGrow: 1, gridTemplateColumns: "300px minmax(0, 1fr)", minHeight: 0, minWidth: 0 },
  side: { borderInlineEndColor: colors.line, borderInlineEndStyle: "solid", borderInlineEndWidth: 1, display: "flex", flexDirection: "column", minHeight: 0 },
  list: { paddingInline: 6, display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0, overflowY: "auto", paddingBottom: 90 },
  group: { paddingBlock: 6, paddingInline: 8, fontSize: 12.5, fontWeight: 600, marginTop: 6 },
  page: { overflow: "auto", outline: "none", backgroundColor: colors.bg, containerType: "inline-size", display: "flex", flexDirection: "column", overflowAnchor: "none", minHeight: 0, minWidth: 0, paddingBottom: 90 },
  pagePhone: { flexBasis: 0, flexGrow: 1, paddingBottom: 150 },
  head: { gap: 8, paddingInline: 12, alignItems: "center", backgroundColor: colors.bgRaised, boxSizing: "border-box", display: "flex", flexShrink: 0, fontFamily: fonts.ui, fontSize: 12.5, position: "sticky", zIndex: 3, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1, height: 40, left: 0, top: 0 },
  headPhone: { paddingBlock: 6, flexWrap: "wrap", fontSize: 13, height: "auto", minHeight: 48 },
  path: { overflow: "hidden", fontFamily: fonts.mono, textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  strong: { fontWeight: 600 },
  moved: { overflowWrap: "anywhere" },
  tall: { fontSize: 13, height: 36 },
  on: { borderColor: colors.accent, backgroundColor: colors.selected },
  pageNo: { whiteSpace: "nowrap" },
  viewed: { gap: 5, alignItems: "center", color: colors.muted, cursor: "pointer", display: "flex", flexShrink: 0, fontSize: 12 },
  same: { gap: 12, padding: 32, alignItems: "center", display: "flex", flexDirection: "column", fontFamily: fonts.ui, fontSize: 13.5 },
  end: { gap: 8, paddingInline: 12, alignItems: "center", backgroundColor: colors.bgRaised, boxSizing: "border-box", display: "flex", flexShrink: 0, fontFamily: fonts.ui, fontSize: 12.5, position: "sticky", borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, height: 56, left: 0 },
  bar: { borderRadius: 12, gap: 2, paddingBlock: 8, paddingInline: 12, backgroundColor: colors.fg, boxShadow: `0 6px 24px ${colors.popShadow}`, color: colors.bg, display: "flex", flexDirection: "column", fontFamily: fonts.ui, fontSize: 12.5, position: "fixed", transform: "translateX(-50%)", zIndex: 60, bottom: 44, left: "50%", maxWidth: "min(680px, 94vw)" },
  barPhone: { bottom: 74, width: "94vw", boxSizing: "border-box" },
  barLine: { gap: 4, alignItems: "center", display: "flex" },
  barSelect: { font: "inherit", borderRadius: 6, borderWidth: 0, backgroundColor: colors.fg, color: colors.bg, fontWeight: 650, height: 28 },
  barBtn: { font: "inherit", borderRadius: 6, borderWidth: 0, backgroundColor: "transparent", color: "inherit", cursor: "pointer", height: 28, minWidth: 28 },
  barOn: { backgroundColor: colors.accentBg, color: colors.accentFg, fontWeight: 700 },
  barName: { marginInlineStart: 6, whiteSpace: "nowrap" },
  barSays: { opacity: 0.85 },
  barWhat: { opacity: 0.65 },
});
