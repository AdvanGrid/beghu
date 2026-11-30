// The order of actions lens's drawing rules (#185), checked through its pure module's seam
// (scenario in, lanes and rows out) on every scenario the committed analyses hold (the recorded
// v1 and v2 of AdvanGrid/beghu#191, and the hand-written cases), at every zoom level, in both
// directions, folded, opened and fully opened, and with lanes split: every step is drawn exactly
// once, step numbers are the scenario's own, shown rows never overlap and run in order, hidden
// rows wait where they grow out of, every row keeps its key and place in the list whatever is
// open (so the view's elements only move), lanes roll up to the level and a split lane's children
// take its place side by side (the other lanes' order kept), a top-level part's lanes stay
// together, each row's lanes are its step's ends at this zoom, a pill is a run of two or more
// steps in a row inside one lane, every label lies in its row and in the drawing, wrapped lines fit
// their width, and the same input always lays out the same; on random scenarios too. An exception
// to "tests go through public seams" (AGENTS.md): the rules are geometry no HTTP answer or page
// shows. Whether it reads well is the browser suite's and the owner's. `npm run test:lint`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { chaptersOf, laneOf, placeOf, sequence, wrap, type Dir, type Label, type Row, type SeqInput, type SeqStep, type Sequence } from "./sequence.ts";

type Json = Record<string, any>;
const root = new URL("../../../../fixtures/pr-view/", import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, root), "utf8")) as Json;
const analyses: [string, Json][] = [
  ["v1", read("beghu-191/analysis-v1.json")],
  ["v2", read("beghu-191/analysis-v2.json")],
  ...readdirSync(new URL("cases/", root))
    .filter((f) => f.endsWith(".json"))
    .map((f): [string, Json] => [f, read(`cases/${f}`)])
    .filter(([, a]) => Array.isArray(a.scenarios)),
];

const EPS = 0.5;
const LEVELS = [1, 2, 3, 0];
const DIRS: Dir[] = ["down", "across"];

/** The hierarchy as the view reads it: each node's chain from its top-level part, the system left out. */
function chainOf(a: Json): (id: string) => string[] {
  const nodes = new Map<string, Json>(a.nodes.map((n: Json) => [n.id, n]));
  return (id) => {
    const out: string[] = [];
    for (let x: string | undefined = id; x !== undefined && x !== null && nodes.has(x) && nodes.get(x)!.kind !== "system"; x = nodes.get(x)!.parent ?? undefined) out.unshift(x);
    return out.length ? out : [id];
  };
}

function inputOf(a: Json, sc: Json, over: Partial<SeqInput> = {}): SeqInput {
  const names = new Map<string, string>(a.nodes.map((n: Json) => [n.id, n.name]));
  return { steps: sc.steps, chapters: sc.chapters, chain: chainOf(a), name: (id) => names.get(id) ?? id, level: 1, split: new Set(), open: new Set(), pills: new Set(), ...over };
}

const allChapters = (sc: Json) => new Set(chaptersOf(sc.steps.length, sc.chapters).map((_, k) => k));
const allPills = (s: Sequence) => new Set(s.rows.filter((r) => r.kind === "pill").map((r) => r.key));
const inside = (l: Label, x0: number, y0: number, x1: number, y1: number) => l.x >= x0 - EPS && l.y >= y0 - EPS && l.x + l.w <= x1 + EPS && l.y + l.h <= y1 + EPS;

/** Every rule a drawing holds, whatever is open. */
function check(what: string, input: SeqInput, s: Sequence): void {
  const n = input.steps.length;
  // Every step is drawn exactly once, as a step or a loop, with its own number.
  const drawn = s.rows.filter((r) => r.kind === "step" || r.kind === "inner").flatMap((r) => r.steps);
  assert.deepEqual([...drawn].sort((x, y) => x - y), Array.from({ length: n }, (_, i) => i), `${what}: every step once`);
  for (const r of s.rows) if (r.kind === "step" || r.kind === "inner") assert.ok(r.label.lines[0]!.startsWith(`${r.steps[0]! + 1}.`), `${what}: ${r.key} keeps its number`);
  // Keys are unique.
  assert.equal(new Set(s.rows.map((r) => r.key)).size, s.rows.length, `${what}: keys`);
  // Lanes: one per rolled-up end, at distinct places, each a step's end at this zoom.
  const lanes = new Set(s.lanes.map((l) => l.id));
  assert.equal(lanes.size, s.lanes.length, `${what}: lanes once`);
  for (const st of input.steps) for (const id of [st.from, st.to]) assert.ok(lanes.has(laneOf(input, id)), `${what}: ${id}'s lane is drawn`);
  for (let k = 1; k < s.lanes.length; k++) assert.ok(s.lanes[k]!.at > s.lanes[k - 1]!.at, `${what}: lanes in order`);
  if (input.level > 0 && input.split.size === 0) for (const l of s.lanes) assert.ok(input.chain(l.id).length <= input.level, `${what}: ${l.id} is at the level`);
  // A top-level part's lanes stay together, whatever the zoom or split.
  const tops = s.lanes.map((l) => input.chain(l.id)[0] ?? l.id);
  for (let k = 1; k < tops.length; k++) assert.ok(tops[k] === tops[k - 1] || !tops.slice(0, k - 1).includes(tops[k]!), `${what}: ${tops[k]}'s lanes together`);
  // A split lane's children take its place side by side.
  for (const x of input.split) {
    assert.ok(!lanes.has(x) || !s.lanes.find((l) => l.id === x)!.splits, `${what}: ${x} split`);
    const under = s.lanes.map((l, k) => ({ l, k })).filter(({ l }) => l.from.includes(x)).map(({ k }) => k);
    for (let k = 1; k < under.length; k++) assert.equal(under[k], under[k - 1]! + 1, `${what}: ${x}'s children side by side`);
  }
  // A row's lanes are its step's ends at this zoom; a loop's are one lane.
  for (const r of s.rows) {
    if (r.kind !== "step" && r.kind !== "inner") continue;
    const st = input.steps[r.steps[0]!]!;
    assert.equal(r.from, laneOf(input, st.from), `${what}: ${r.key} from its step's end`);
    assert.equal(r.to, laneOf(input, st.to), `${what}: ${r.key} to its step's end`);
    assert.equal(r.kind === "inner", r.from === r.to, `${what}: ${r.key} is a loop when its ends share a lane`);
  }
  // A pill is a run of two or more steps in a row, inside one lane, in one chapter.
  const cs = chaptersOf(n, input.chapters);
  for (const r of s.rows) {
    if (r.kind !== "pill") continue;
    assert.ok(r.steps.length >= 2, `${what}: ${r.key} holds two or more`);
    r.steps.forEach((i, k) => {
      assert.equal(i, r.steps[0]! + k, `${what}: ${r.key}'s steps in a row`);
      const st = input.steps[i]!;
      assert.ok(laneOf(input, st.from) === r.from && laneOf(input, st.to) === r.from && r.to === r.from, `${what}: ${r.key}'s step ${i + 1} inside its lane`);
      assert.ok(cs[r.chapter]!.steps.includes(i), `${what}: ${r.key}'s step ${i + 1} in its chapter`);
    });
  }
  // Shown rows run in order and never overlap; each label lies in its row and the drawing.
  const shown = s.rows.filter((r) => r.shown);
  for (let k = 1; k < shown.length; k++) assert.ok(shown[k]!.pos >= shown[k - 1]!.pos + shown[k - 1]!.size - EPS, `${what}: ${shown[k]!.key} after ${shown[k - 1]!.key}`);
  for (const r of shown) {
    assert.ok(r.label.lines.length > 0, `${what}: ${r.key} has words`);
    const ok = s.dir === "down" ? inside(r.label, 0, r.pos, s.breadth, r.pos + r.size) : inside(r.label, r.pos, 0, r.pos + r.size, s.breadth);
    assert.ok(ok, `${what}: ${r.key}'s label in its row (${JSON.stringify(r.label)}, row ${r.pos}+${r.size}, breadth ${s.breadth})`);
  }
  for (const sp of s.spans) assert.ok(inside(sp.label, sp.pos, 0, sp.pos + sp.size, s.breadth), `${what}: ${sp.key}'s title over its columns`);
  assert.ok(shown.every((r) => r.pos + r.size <= s.length + EPS), `${what}: rows inside the drawing`);
  // Hidden rows wait where they grow out of: the chapter's band, or their pill.
  const band = (r: Row) => s.rows.find((x) => x.kind === "chapter" && x.chapter === r.chapter);
  for (const r of s.rows) {
    if (r.shown) continue;
    const chapterOpen = !s.chaptered || input.open.has(r.chapter);
    if (r.kind === "chapter") {
      assert.ok(s.dir === "across" && r.open, `${what}: only an open chapter's column hides`);
      continue;
    }
    if (!chapterOpen) assert.equal(r.pos, band(r)?.pos ?? 0, `${what}: ${r.key} waits at its chapter`);
    else {
      const pill = s.rows.find((x) => x.kind === "pill" && x.steps.includes(r.steps[0]!) && x.chapter === r.chapter);
      assert.ok(pill && !pill.open, `${what}: ${r.key} hides only in a closed pill`);
      assert.equal(r.pos, pill.pos, `${what}: ${r.key} waits at its pill`);
    }
  }
  // Each folded step sits where placeOf says.
  for (const r of s.rows) {
    if (r.kind !== "inner") continue;
    const p = placeOf(input, r.steps[0]!);
    assert.equal(p?.chapter, r.chapter, `${what}: ${r.key}'s chapter`);
    const pill = s.rows.find((x) => x.kind === "pill" && x.steps.includes(r.steps[0]!));
    assert.equal(p?.pill, pill?.key, `${what}: ${r.key}'s pill`);
  }
}

/** Every zoom level, both directions, folded, each chapter open, opened, and fully opened. */
function zoomsAndOpens(file: string, a: Json, sc: Json): void {
  for (const dir of DIRS) {
    for (const level of LEVELS) {
      const what = (state: string) => `${file} ${sc.id} ${dir} level ${level} ${state}`;
      const folded = inputOf(a, sc, { level });
      const f = sequence(folded, dir);
      check(what("folded"), folded, f);
      assert.deepEqual(sequence(folded, dir), f, `${what("folded")}: the same every time`);
      const opened = inputOf(a, sc, { level, open: allChapters(sc) });
      const o = sequence(opened, dir);
      check(what("opened"), opened, o);
      const full = { ...opened, pills: allPills(o) };
      const all = sequence(full, dir);
      check(what("fully opened"), full, all);
      // Every row stays in the list, in a fixed order, whatever is open.
      assert.deepEqual(o.rows.map((r) => r.key), f.rows.map((r) => r.key), `${what("opened")}: same rows, same order`);
      assert.deepEqual(all.rows.map((r) => r.key), f.rows.map((r) => r.key), `${what("fully opened")}: same rows, same order`);
      // Fully opened, every row is drawn (bar an open chapter's own column across).
      assert.ok(all.rows.every((r) => r.shown || (dir === "across" && r.kind === "chapter")), `${what("fully opened")}: all drawn`);
      // Folded, a chaptered flow draws only its chapters.
      if (f.chaptered) assert.ok(f.rows.every((r) => r.shown === (r.kind === "chapter")), `${what("folded")}: only chapters`);
      // A step's number is the scenario's own: opening one chapter keeps the next's numbers.
      for (const k of allChapters(sc)) {
        const one = inputOf(a, sc, { level, open: new Set([k]) });
        check(what(`chapter ${k + 1} open`), one, sequence(one, dir));
      }
    }
  }
}

/** Every lane that splits split, one after another, down to as written. */
function splits(file: string, a: Json, sc: Json): void {
  for (const dir of DIRS) {
    for (const level of [1, 2]) {
      let split = new Set<string>();
      // Split every lane that splits, again and again, down to as written.
      for (let round = 0; round < 6; round++) {
        const input = inputOf(a, sc, { level, split, open: allChapters(sc) });
        const s = sequence(input, dir);
        check(`${file} ${sc.id} ${dir} level ${level} split ${[...split].join(",")}`, input, s);
        const more = s.lanes.filter((l) => l.splits).map((l) => l.id);
        if (!more.length) {
          // Split all the way, the lanes are as written.
          const written = sequence(inputOf(a, sc, { level: 0, open: allChapters(sc) }), dir);
          assert.deepEqual(new Set(s.lanes.map((l) => l.id)), new Set(written.lanes.map((l) => l.id)), `${file} ${sc.id}: split all the way is as written`);
          break;
        }
        // Splitting one leaves the other lanes in their order.
        const x = more[0]!;
        const next = sequence(inputOf(a, sc, { level, split: new Set([...split, x]), open: allChapters(sc) }), dir);
        const rest = (q: Sequence) => q.lanes.filter((l) => l.id !== x && !l.from.includes(x)).map((l) => l.id);
        assert.deepEqual(rest(next), rest(s), `${file} ${sc.id} ${dir} level ${level}: splitting ${x} keeps the others' order`);
        split = new Set([...split, x]);
      }
    }
  }
}

/** A seeded random number generator (mulberry32), as layout.test.ts's. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["the", "server", "checks", "an", "upload", "and", "stores", "its", "analysis", "of", "a", "PR", "agent", "sends", "run", "token", "back", "with", "every", "file", "supercalifragilisticexpialidocious-identifier"];

/** A random analysis: a tree of parts up to four deep under a system, and scenarios of steps between them, in chapters. */
function randomAnalysis(seed: number): Json {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const words = (lo: number, hi: number) => Array.from({ length: lo + Math.floor(r() * (hi - lo + 1)) }, () => pick(WORDS)).join(" ");
  const nodes: Json[] = [{ id: "sys", name: "System", kind: "system", parent: null }];
  const grow = (parent: string, depth: number) => {
    const n = depth === 1 ? 2 + Math.floor(r() * 4) : Math.floor(r() * (depth > 3 ? 1 : 4));
    for (let k = 0; k < n; k++) {
      const id = `${parent}.${k}`;
      nodes.push({ id, name: words(1, 4), kind: "module", parent });
      if (depth < 4) grow(id, depth + 1);
    }
  };
  grow("sys", 1);
  const parts = nodes.filter((x) => x.kind !== "system").map((x) => x.id as string);
  const near = (id: string) => {
    // Somewhere in the same top-level part, to make runs inside one lane.
    const top = id.split(".").slice(0, 2).join(".");
    return pick(parts.filter((x) => x === top || x.startsWith(`${top}.`)));
  };
  const scenarios: Json[] = [];
  for (let k = 0; k < 4; k++) {
    const n = 1 + Math.floor(r() * 18);
    const steps: SeqStep[] = [];
    let at = pick(parts);
    for (let i = 0; i < n; i++) {
      const to = r() < 0.15 ? at : r() < 0.5 ? near(at) : pick(parts);
      steps.push({ from: at, to, action: words(1, 16), change: pick(["added", "modified", "removed", "unchanged"] as const) });
      at = r() < 0.7 ? to : pick(parts);
    }
    const cuts = [...new Set(Array.from({ length: Math.floor(r() * 4) }, () => Math.floor(r() * n)))].sort((x, y) => x - y);
    const chapters = cuts.length && cuts[0] !== 0 ? [0, ...cuts] : cuts;
    scenarios.push({ id: `scenario:r${seed}-${k}`, steps, chapters: chapters.map((from) => ({ title: words(2, 20), from })) });
  }
  return { nodes, scenarios };
}

describe("the order of actions lens's drawing", () => {
  for (const [file, a] of analyses) {
    for (const sc of a.scenarios as Json[]) {
      it(`${file} ${sc.id}: every zoom level, both directions, folded and opened`, () => zoomsAndOpens(file, a, sc));
      it(`${file} ${sc.id}: lanes split into their children`, () => splits(file, a, sc));
    }
  }
  it("finds scenarios to check", () => assert.ok(analyses.reduce((n, [, a]) => n + a.scenarios.length, 0) >= 6));
});

describe("the order of actions lens's drawing on random scenarios", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const a = randomAnalysis(seed);
    it(`seed ${seed}: every zoom level, both directions, folded and opened, and split`, () => {
      for (const sc of a.scenarios as Json[]) {
        zoomsAndOpens(`seed ${seed}`, a, sc);
        splits(`seed ${seed}`, a, sc);
      }
    });
  }
});

describe("wrapping a label", () => {
  it("keeps every line to its width and line count, and every word in order", () => {
    const r = rng(7);
    for (let t = 0; t < 2000; t++) {
      const text = Array.from({ length: Math.floor(r() * 30) }, () => WORDS[Math.floor(r() * WORDS.length)]!).join(" ");
      const n = 1 + Math.floor(r() * 40), max = 1 + Math.floor(r() * 5);
      const lines = wrap(text, n, max);
      const width = Math.max(4, n);
      assert.ok(lines.length <= max, `${JSON.stringify(text)} in ${max} lines`);
      for (const l of lines) assert.ok(l.length <= width, `${JSON.stringify(l)} within ${width}`);
      const joined = lines.join(" ").replace(/…$/, "");
      const flat = (x: string) => x.replace(/\s+/g, "");
      if (!lines.at(-1)?.endsWith("…")) assert.equal(flat(lines.join("")), flat(text), `${JSON.stringify(text)}: every word kept`);
      else assert.ok(flat(text).startsWith(flat(joined)), `${JSON.stringify(text)}: clipped, in order`);
    }
  });
});
