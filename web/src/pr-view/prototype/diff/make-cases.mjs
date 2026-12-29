#!/usr/bin/env node
// PROTOTYPE (#253). Writes web/public/proto-files/cases/: a made-up PR whose files are real changes
// from this clone's history (blob SHAs), one or two for each question, each side whole, with the
// hunk list #248's candidate D gives and each line's colours.
//   node web/src/pr-view/prototype/diff/make-cases.mjs <diff-algorithms binary>
// The binary is `cargo build --release` in prototype/diff-algorithms on t3/pr-diff-algorithms-prototype.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pieces, splitLines } from "../../../md/hljs.ts";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "../../../..");
const bin = process.argv[2];
const hljs = createRequire(join(web, "package.json"))("highlight.js");
const git = (sha) => execFileSync("git", ["cat-file", "blob", sha], { maxBuffer: 1e9 });
const out = join(web, "public/proto-files/cases");
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "cases-"));

const fn = (name, body) => `function ${name}(rows, by) {\n${body.map((l) => (l ? "  " + l : "")).join("\n")}\n}\n`;
const F = {
  total: fn("total", ["let sum = 0;", "for (const row of rows) {", "  if (row.closed) continue;", "  sum += row.hours;", "}", "return sum;"]),
  group: fn("groupRows", ["const groups = new Map();", "for (const row of rows) {", "  const key = by(row);", "  if (!groups.has(key)) groups.set(key, []);", "  groups.get(key).push(row);", "}", "return [...groups];"]),
  sort: fn("sortRows", ["const copy = rows.slice();", "copy.sort((a, b) => {", "  if (by(a) < by(b)) return -1;", "  if (by(a) > by(b)) return 1;", "  return 0;", "});", "return copy;"]),
  page: fn("pageRows", ["const pages = [];", "for (let i = 0; i < rows.length; i += by) {", "  pages.push(rows.slice(i, i + by));", "}", "return pages;"]),
};
const wrapOld = `export function checkLine(run: CheckRun, now: number) {
  const took = formatDuration(run.startedAt, run.completedAt ?? now, { short: true });
  const label = run.required ? \`\${run.name} (required)\` : run.name;
  if (run.state === "queued") return { label, note: waitingFor(run), tone: "quiet" };
  return { label, note: took, tone: toneOf(run.state) };
}

export function summary(runs: CheckRun[]) {
  const failed = runs.filter((run) => run.state === "failure").length;
  const total = runs.length;
  return failed ? \`\${failed} of \${total} failed\` : \`\${total} passed\`;
}
`;
const wrapNew = `export function checkLine(check: Check, now: number) {
  const took = formatDuration(
    check.startedAt,
    check.completedAt ?? now,
    { short: true, locale },
  );
  const label = check.required ? \`\${check.name} (required)\` : check.name;
  if (check.state === "queued") return { label, note: waitingFor(check), tone: "quiet" };
  return { label, note: took, tone: toneOf(check.state, check.required) };
}

export function summary(checks: Check[]) {
  const failed = checks.filter((check) => check.state === "failure" && check.required).length;
  const total = checks.length;
  return failed ? \`\${failed} of \${total} failed\` : \`\${total} passed\`;
}
`;
const logo = git("HEAD:web/logo.svg").toString();
const shots = join(here, "../shots");

/** q: the question a file is for. */
const CASES = [
  { q: "expand", path: "web/src/IssuePanel.tsx", a: "c9fc2d19b6", b: "5be9570033", what: "#191. 78 changed lines in a file of 2,168: ten changes, far apart." },
  { q: "expand", path: "crates/server/src/detail.rs", a: "5e3639776c", b: "8ed69570c4", what: "#191. Three changes, each inside a long function." },
  { q: "words", path: "web/src/checks.ts", old: wrapOld, new: wrapNew, what: "Made up. A name changed throughout, and one call now breaks over several lines." },
  { q: "words", path: "web/src/pr-view/canvas/Canvas.tsx", a: "b208fad4df", b: "eb0033a3e0", what: "#220. Small edits, rewrites and re-indented lines, mixed." },
  { q: "words", path: "perf-budgets.toml", a: "231a6bdc40dcdff749cacf0a56191da69d530020", b: "65868cb9a758e8d48f8b5abd99f0199447e030e0", what: "#200. Four limits got new numbers and reasons." },
  { q: "words", path: "crates/server/src/analyses/run_api.rs", a: "55313f668cd0b5a10564566ce69a45a11417b791", b: "f9152cc8261c56a880360dff201f972c8af9dad9", what: "#195. Long text inside a string, written again with more in it." },
  { q: "space", path: "web/src/Pickers.tsx", a: "59dbc1fe32", b: "3c807a8b09", what: "#212. 152 changed lines, most of them only re-indented inside a new wrapper." },
  { q: "space", path: ".github/workflows/publish.yml", a: "28d5a27f53", b: "5934840515", what: "#136. YAML, where indentation has a meaning." },
  { q: "image", path: "docs/img/files.png", imgOld: "../diff/img/before.png", imgNew: "../diff/img/after.png", what: "Two real screenshots of this page. Three small things differ." },
  { q: "image", path: "docs/img/panel.png", imgOld: "panel-files.png", imgNew: "panel-brief.png", what: "Two real screenshots, much of it different, and the new one is taller." },
  { q: "image", path: "docs/img/bypass.png", imgNew: "view-bypass.png", what: "An added image." },
  { q: "image", path: "docs/img/conflict.png", imgOld: "view-conflict.png", what: "A removed image." },
  { q: "image", path: "web/logo.svg", old: logo, new: logo.replace("#fb923c", "#60a5fa").replace("#dc2626", "#2563eb").replace('r="12"', 'r="14"').replace('r="4.5"', 'r="6"'), svg: true, what: "Made up. An SVG is a picture and code: new colours and a bigger eye." },
  { q: "move", path: "crates/fake-github/src/writes.rs", a: "41c339d73d", b: "6bea3e3db0", what: "#191. Half a function became a function of its own further down, with small edits on the way." },
  { q: "move", path: "web/src/rows.ts", old: [F.total, F.group, F.sort, F.page].join("\n"), new: [F.group, F.sort, F.page, F.total].join("\n"), what: "Made up. total moved from the top to the bottom, unchanged." },
  { q: "move", path: "web/src/list/IssueList.tsx", from: "web/src/IssueList.tsx", a: "192f30b1e4", b: "3e0ffb5175", what: "#128's change, the new folder made up. A file of 1,454 lines moved with 18 changed." },
  { q: "move", path: "web/e2e/kitchen-sink.md", from: "bench/candidates/list-prototype/md-corpus/kitchen-sink.md", a: "6c41860951", b: "6c41860951", what: "#138. A file moved, nothing in it changed." },
];

const LANG = { ts: "typescript", tsx: "typescript", js: "javascript", rs: "rust", toml: "ini", yml: "yaml", svg: "xml", md: "markdown" };
const KIND = { attr: 0, comment: 1, keyword: 2, number: 3, string: 4, title: 5, type: 6 };
/** Each line's runs: [kind, length, …], kind -1 for plain. */
function runs(text, path) {
  const read = pieces(hljs.highlight(text, { language: LANG[path.split(".").pop()], ignoreIllegals: true }).value);
  return splitLines(read).map((l) => {
    const o = [];
    const walk = (ps, k) => { for (const p of ps) typeof p === "string" ? (o.length && o[o.length - 2] === k ? (o[o.length - 1] += p.length) : o.push(k, p.length)) : walk(p.children, p.kind ? KIND[p.kind] : k); };
    walk(l, -1);
    return o;
  });
}
const png = (f) => { const b = execFileSync("file", ["-b", f], { encoding: "utf8" }); const m = /(\d+) x (\d+)/.exec(b); return { w: Number(m[1]), h: Number(m[2]), bytes: statSync(f).size }; };

const list = CASES.map((c, i) => {
  const base = { q: c.q, path: c.path, from: c.from, what: c.what };
  if (c.imgOld || c.imgNew) {
    const side = (n, s) => n && (copyFileSync(join(shots, n), join(out, `${i}.${s}.png`)), { url: `/proto-files/cases/${i}.${s}.png`, ...png(join(shots, n)) });
    return { ...base, status: !c.imgOld ? "added" : !c.imgNew ? "removed" : "modified", add: 0, rem: 0, img: { old: side(c.imgOld, "old"), new: side(c.imgNew, "new") } };
  }
  const o = c.a ? git(c.a) : Buffer.from(c.old), n = c.b ? git(c.b) : Buffer.from(c.new);
  writeFileSync(join(tmp, "o"), o), writeFileSync(join(tmp, "n"), n);
  const { hunks } = JSON.parse(execFileSync(bin, ["one", "blocks", join(tmp, "o"), join(tmp, "n")], { maxBuffer: 1e9 }));
  const lines = (b) => { const l = b.toString().split("\n"); if (l.at(-1) === "") l.pop(); return l; };
  let img;
  if (c.svg) {
    writeFileSync(join(out, `${i}.old.svg`), o), writeFileSync(join(out, `${i}.new.svg`), n);
    const s = (x, b) => ({ url: `/proto-files/cases/${i}.${x}.svg`, w: 204, h: 72, bytes: b.length });
    img = { old: s("old", o), new: s("new", n) };
  }
  return {
    ...base, status: c.from ? "renamed" : "modified", img,
    add: hunks.reduce((s, h) => s + h[3] - h[2], 0), rem: hunks.reduce((s, h) => s + h[1] - h[0], 0),
    old: lines(o), new: lines(n), hunks, co: runs(o.toString(), c.path), cn: runs(n.toString(), c.path),
  };
});
rmSync(tmp, { recursive: true });
writeFileSync(join(out, "cases.json"), JSON.stringify(list));
for (const c of list) console.log(c.q.padEnd(7), c.path.padEnd(40), c.status, c.hunks ? `${c.hunks.length} hunks +${c.add} -${c.rem} of ${c.new.length}` : JSON.stringify(c.img));
