// PROTOTYPE (#253). An image in a diff: added, removed, or changed in three ways.
import * as stylex from "@stylexjs/stylex";
import { createMemo, createSignal, For, Loading, Show } from "solid-js";
import { colors, fonts } from "../../../tokens.stylex";
import { b } from "../bits";
import { picks } from "./opts";
import type { Case, Img } from "./rows";

const size = (i: Img) => `${i.w} × ${i.h} · ${i.bytes < 10000 ? `${(i.bytes / 1000).toFixed(1)} KB` : `${Math.round(i.bytes / 1000)} KB`}`;

export function Picture(p: { c: Case; phone?: boolean }) {
  const both = () => (p.c.img!.old && p.c.img!.new ? { old: p.c.img!.old, new: p.c.img!.new } : undefined);
  return (
    <div {...stylex.attrs(s.box, p.phone && s.boxPhone)}>
      <Show
        when={both()}
        fallback={
          <figure {...stylex.attrs(s.fig)}>
            <figcaption {...stylex.attrs(s.cap)}><b {...stylex.attrs(p.c.img!.new ? b.add : b.rem)}>{p.c.img!.new ? "Added" : "Removed"}</b> <span {...stylex.attrs(b.muted)}>{size((p.c.img!.new ?? p.c.img!.old)!)}</span></figcaption>
            <One i={(p.c.img!.new ?? p.c.img!.old)!} tone={p.c.img!.new ? "add" : "del"} />
          </figure>
        }
      >
        {(x) => (
          <>
            <Show when={picks().image === "a"}>
              <div {...stylex.attrs(s.two, p.phone && s.stack)}>
                <figure {...stylex.attrs(s.fig)}><figcaption {...stylex.attrs(s.cap)}><b {...stylex.attrs(b.rem)}>Before</b> <span {...stylex.attrs(b.muted)}>{size(x().old)}</span></figcaption><One i={x().old} tone="del" /></figure>
                <figure {...stylex.attrs(s.fig)}><figcaption {...stylex.attrs(s.cap)}><b {...stylex.attrs(b.add)}>After</b> <span {...stylex.attrs(b.muted)}>{size(x().new)}</span></figcaption><One i={x().new} tone="add" /></figure>
              </div>
            </Show>
            <Show when={picks().image === "b"}><Slider a={x().old} z={x().new} /></Show>
            <Show when={picks().image === "c"}><Flip a={x().old} z={x().new} phone={p.phone} /></Show>
          </>
        )}
      </Show>
    </div>
  );
}

function One(p: { i: Img; tone: "add" | "del" }) {
  return (
    <a href={p.i.url} target="_blank" rel="noreferrer" title="Open at full size" style={{ "--ar": `${p.i.w} / ${p.i.h}`, "--mw": `${Math.max(320, p.i.w)}px` }} {...stylex.attrs(s.frame, p.tone === "add" ? s.add : s.del)}>
      <img src={p.i.url} alt="" {...stylex.attrs(s.img)} />
    </a>
  );
}

function Slider(p: { a: Img; z: Img }) {
  const [at, setAt] = createSignal(50);
  return (
    <figure {...stylex.attrs(s.fig)}>
      <figcaption {...stylex.attrs(s.cap, s.between)}>
        <span><b {...stylex.attrs(b.rem)}>Before</b> <span {...stylex.attrs(b.muted)}>{size(p.a)}</span></span>
        <span><b {...stylex.attrs(b.add)}>After</b> <span {...stylex.attrs(b.muted)}>{size(p.z)}</span></span>
      </figcaption>
      <div style={{ "--ar": `${p.z.w} / ${p.z.h}`, "--mw": `${Math.max(320, p.z.w)}px`, "--at": `${at()}%` }} {...stylex.attrs(s.frame, s.plain)}>
        <img src={p.z.url} alt="After" {...stylex.attrs(s.img)} />
        <img src={p.a.url} alt="Before" {...stylex.attrs(s.img, s.clip)} />
        <span {...stylex.attrs(s.rule)}><span {...stylex.attrs(s.knob)}>‹ ›</span></span>
        <input type="range" min="0" max="100" step="0.1" value={at()} aria-label="How much of the image is the old one" {...stylex.attrs(s.range)} onInput={(e) => setAt(Number(e.currentTarget.value))} />
      </div>
    </figure>
  );
}

/** Where two images differ, as boxes in percent: cells of the picture, neighbours joined. */
async function differ(a: Img, z: Img): Promise<{ x: number; y: number; w: number; h: number }[]> {
  const W = 720, H = Math.round((W * z.h) / z.w), C = 6;
  const read = async (i: Img) => {
    const el = new Image();
    el.src = i.url;
    await el.decode();
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const g = cv.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(el, 0, 0, W, (W * i.h) / i.w);
    return g.getImageData(0, 0, W, H).data;
  };
  const [p, q] = await Promise.all([read(a), read(z)]);
  const cols = Math.ceil(W / C), rows = Math.ceil(H / C), hit = new Uint8Array(cols * rows);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = (y * W + x) * 4;
    if (Math.abs(p[k]! - q[k]!) + Math.abs(p[k + 1]! - q[k + 1]!) + Math.abs(p[k + 2]! - q[k + 2]!) + Math.abs(p[k + 3]! - q[k + 3]!) > 40) hit[Math.floor(y / C) * cols + Math.floor(x / C)] = 1;
  }
  const out = [], R = 2;
  for (let i = 0; i < hit.length; i++) {
    if (hit[i] !== 1) continue;
    let x0 = 1e9, x1 = 0, y0 = 1e9, y1 = 0;
    const todo = [i];
    hit[i] = 2;
    while (todo.length) {
      const c = todo.pop()!, cx = c % cols, cy = Math.floor(c / cols);
      x0 = Math.min(x0, cx), x1 = Math.max(x1, cx), y0 = Math.min(y0, cy), y1 = Math.max(y1, cy);
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const nx = cx + dx, ny = cy + dy, n = ny * cols + nx;
        if (nx >= 0 && nx < cols && ny >= 0 && ny < rows && hit[n] === 1) (hit[n] = 2), todo.push(n);
      }
    }
    out.push({ x: (x0 / cols) * 100, y: (y0 / rows) * 100, w: ((x1 - x0 + 1) / cols) * 100, h: ((y1 - y0 + 1) / rows) * 100 });
  }
  return out;
}

function Flip(p: { a: Img; z: Img; phone?: boolean }) {
  const [old, setOld] = createSignal(false);
  const [marks, setMarks] = createSignal(true);
  const boxes = createMemo(() => differ(p.a, p.z));
  return (
    <figure {...stylex.attrs(s.fig)}>
      <figcaption {...stylex.attrs(s.cap, s.tools)}>
        <span role="radiogroup" aria-label="Which image" {...stylex.attrs(s.seg)}>
          <button type="button" role="radio" aria-checked={old() ? "true" : "false"} {...stylex.attrs(s.segOne, p.phone && s.tall, old() && s.segOn)} onClick={() => setOld(true)}>Before</button>
          <button type="button" role="radio" aria-checked={old() ? "false" : "true"} {...stylex.attrs(s.segOne, p.phone && s.tall, !old() && s.segOn)} onClick={() => setOld(false)}>After</button>
        </span>
        <span {...stylex.attrs(b.muted)}>{size(old() ? p.a : p.z)}</span>
        <span {...stylex.attrs(b.grow)} />
        <label {...stylex.attrs(s.label)}><input type="checkbox" checked={marks()} onChange={() => setMarks(!marks())} /> Outline what changed</label>
      </figcaption>
      <button type="button" aria-label={old() ? "Show the new image" : "Show the old image"} title="Click to flip" onClick={() => setOld(!old())} style={{ "--ar": `${p.z.w} / ${p.z.h}`, "--mw": `${Math.max(320, p.z.w)}px` }} {...stylex.attrs(s.frame, s.flip, old() ? s.del : s.add)}>
        <img src={p.z.url} alt="After" {...stylex.attrs(s.img)} />
        <img src={p.a.url} alt="Before" {...stylex.attrs(s.img, !old() && s.gone)} />
        <Show when={marks()}>
          <Loading fallback={null}>
            <For each={boxes()}>{(r) => <span style={{ "--x": `${r.x}%`, "--y": `${r.y}%`, "--w": `${r.w}%`, "--h": `${r.h}%` }} {...stylex.attrs(s.mark)} />}</For>
          </Loading>
        </Show>
      </button>
    </figure>
  );
}

const CHECKER = `repeating-conic-gradient(${colors.hover} 0 25%, transparent 0 50%)`;
const s = stylex.create({
  box: { padding: 16, fontFamily: fonts.ui, fontSize: 12.5 },
  boxPhone: { padding: 10 },
  two: { gap: 16, display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" },
  stack: { gridTemplateColumns: "minmax(0, 1fr)" },
  fig: { margin: 0, minWidth: 0 },
  cap: { gap: 6, alignItems: "baseline", display: "flex", marginBottom: 8 },
  between: { justifyContent: "space-between" },
  tools: { gap: 10, alignItems: "center", flexWrap: "wrap" },
  frame: { padding: 0, borderRadius: 6, borderStyle: "solid", borderWidth: 1, overflow: "hidden", aspectRatio: "var(--ar)", backgroundColor: colors.bg, backgroundImage: CHECKER, backgroundSize: "16px 16px", display: "block", position: "relative", maxWidth: "var(--mw)", width: "100%" },
  add: { borderColor: colors.open },
  del: { borderColor: colors.danger },
  plain: { borderColor: colors.line },
  img: { inset: 0, display: "block", objectFit: "contain", objectPosition: "top", position: "absolute", height: "100%", width: "100%" },
  clip: { backgroundColor: colors.bg, clipPath: "inset(0 calc(100% - var(--at)) 0 0)" },
  gone: { visibility: "hidden" },
  flip: { cursor: "pointer" },
  rule: { insetBlock: 0, backgroundColor: colors.accent, pointerEvents: "none", position: "absolute", left: "calc(var(--at) - 1px)", width: 2 },
  knob: { borderRadius: 999, alignItems: "center", backgroundColor: colors.accentBg, color: colors.accentFg, display: "flex", fontSize: 13, fontWeight: 700, justifyContent: "center", position: "absolute", transform: "translate(-50%, -50%)", whiteSpace: "nowrap", height: 32, left: 1, top: "50%", width: 32 },
  range: { inset: 0, margin: 0, cursor: "ew-resize", opacity: 0, position: "absolute", touchAction: "pan-y", height: "100%", width: "100%" },
  seg: { borderColor: colors.line, borderRadius: 6, borderStyle: "solid", borderWidth: 1, overflow: "hidden", display: "inline-flex" },
  segOne: { borderWidth: 0, paddingInline: 10, backgroundColor: "transparent", color: colors.muted, cursor: "pointer", fontSize: 12, height: 26 },
  segOn: { backgroundColor: colors.selected, color: colors.fg, fontWeight: 600 },
  tall: { fontSize: 14, height: 38, paddingInline: 16 },
  label: { gap: 5, alignItems: "center", cursor: "pointer", display: "flex" },
  mark: { borderColor: colors.accent, borderRadius: 4, borderStyle: "solid", borderWidth: 2, boxSizing: "border-box", pointerEvents: "none", position: "absolute", height: "var(--h)", left: "var(--x)", top: "var(--y)", width: "var(--w)" },
});
