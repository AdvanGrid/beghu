// The order of actions lens's drawing rules (#185), checked through its pure module's seam
// (scenario in, lanes and rows out) on every scenario the committed analyses hold (the recorded
// v1 and v2 of AdvanGrid/beghu#191, and the hand-written cases), at every zoom level, in both
// directions, folded, opened and fully opened, and with lanes split: every step is drawn exactly
// once, step numbers are the scenario's own, shown rows never overlap and run in order, hidden
// rows wait where they grow out of, every row keeps its key and place in the list whatever is
// open (so the view's elements only move), lanes roll up to the level and a split lane's children
// take its place side by side, and every label lies in its row and in the drawing. An exception
// to "tests go through public seams" (AGENTS.md): the rules are geometry no HTTP answer or page
// shows. Whether it reads well is the browser suite's and the owner's. `npm run test:lint`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { chaptersOf, laneOf, placeOf, sequence, type Dir, type Label, type Row, type SeqInput, type Sequence } from "./sequence.ts";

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
  // A split lane's children take its place side by side.
  for (const x of input.split) {
    assert.ok(!lanes.has(x) || !s.lanes.find((l) => l.id === x)!.splits, `${what}: ${x} split`);
    const under = s.lanes.map((l, k) => ({ l, k })).filter(({ l }) => l.from.includes(x)).map(({ k }) => k);
    for (let k = 1; k < under.length; k++) assert.equal(under[k], under[k - 1]! + 1, `${what}: ${x}'s children side by side`);
  }
  // Shown rows run in order and never overlap; each label lies in its row and the drawing.
  const shown = s.rows.filter((r) => r.shown);
  for (let k = 1; k < shown.length; k++) assert.ok(shown[k]!.pos >= shown[k - 1]!.pos + shown[k - 1]!.size - EPS, `${what}: ${shown[k]!.key} after ${shown[k - 1]!.key}`);
  for (const r of shown) {
    assert.ok(r.label.lines.length > 0, `${what}: ${r.key} has words`);
    const ok = s.dir === "down" ? inside(r.label, 0, r.pos, s.breadth, r.pos + r.size) : inside(r.label, r.pos, 0, r.pos + r.size, s.breadth);
    assert.ok(ok, `${what}: ${r.key}'s label in its row (${JSON.stringify(r.label)}, row ${r.pos}+${r.size}, breadth ${s.breadth})`);
    for (const line of r.label.lines) assert.ok(line.length * 6.9 <= r.label.w + 8, `${what}: ${r.key}'s line fits: ${line}`);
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

describe("the order of actions lens's drawing", () => {
  for (const [file, a] of analyses) {
    for (const sc of a.scenarios as Json[]) {
      it(`${file} ${sc.id}: every zoom level, both directions, folded and opened`, () => {
        for (const dir of DIRS) {
          for (const level of LEVELS) {
            const what = (state: string) => `${file} ${sc.id} ${dir} level ${level} ${state}`;
            const folded = inputOf(a, sc, { level });
            const f = sequence(folded, dir);
            check(what("folded"), folded, f);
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
      });
      it(`${file} ${sc.id}: lanes split into their children`, () => {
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
              split = new Set([...split, more[0]!]);
            }
          }
        }
      });
    }
  }
  it("finds scenarios to check", () => assert.ok(analyses.reduce((n, [, a]) => n + a.scenarios.length, 0) >= 6));
});
