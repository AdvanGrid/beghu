// PROTOTYPE (#248): draws the four candidates' diffs of the same changes side by side, as the
// Files tab draws rows. `node page/make-page.mjs <large cases dir>` writes page/index.html.
// Real changes come from this clone's history (blob SHAs), the made-up ones from below.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pieces, splitLines } from "../../../web/src/md/hljs.ts";

const here = dirname(fileURLToPath(import.meta.url));
const hljs = createRequire(join(here, "../../../web/package.json"))("highlight.js");
const large = process.argv[2];
const tmp = mkdtempSync(join(tmpdir(), "diff-page-"));
const ALGS = ["gix-myers", "gix-histogram", "joined", "blocks"];
const blob = (sha) => execFileSync("git", ["cat-file", "blob", sha], { maxBuffer: 1e9 });

const fn = (name, body) => `function ${name}(rows, by) {\n${body.map((l) => (l ? "  " + l : "")).join("\n")}\n}\n`;
const F = {
  total: fn("total", ["let sum = 0;", "for (const row of rows) {", "  if (row.closed) continue;", "  sum += row.hours;", "}", "return sum;"]),
  group: fn("groupRows", ["const groups = new Map();", "for (const row of rows) {", "  const key = by(row);", "  if (!groups.has(key)) groups.set(key, []);", "  groups.get(key).push(row);", "}", "return [...groups];"]),
  sort: fn("sortRows", ["const copy = rows.slice();", "copy.sort((a, b) => {", "  if (by(a) < by(b)) return -1;", "  if (by(a) > by(b)) return 1;", "  return 0;", "});", "return copy;"]),
  page: fn("pageRows", ["const pages = [];", "for (let i = 0; i < rows.length; i += by) {", "  pages.push(rows.slice(i, i + by));", "}", "return pages;"]),
};
const list = ["accounts", "analyses", "avatars", "billing", "canvas", "checks", "comments", "commits", "detail", "facets", "files", "filters", "issues", "keys", "labels", "merge", "mirrors", "people", "purposes", "views"];
const order = [...list.slice(5, 9), ...list.slice(0, 5), ...list.slice(12, 16), ...list.slice(9, 12), ...list.slice(16)];
const areas = (l) => `export const AREAS = [\n${l.map((x) => `  "${x}",`).join("\n")}\n];\n`;
const before = `export async function load(id) {
  const res = await fetch("/api/issues/" + id);
  if (!res.ok) {
    throw new Error("failed");
  }

  const issue = await res.json();
  if (issue.closed) {
    issue.badge = "Closed";
  }

  return issue;
}
`;
const after = `export async function load(id, signal) {
  let last;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const answer = await get(\`/api/issues/\${id}\`, { signal });
      if (answer.status === 404) {
        return undefined;
      }

      return withBadge(answer.body);
    } catch (e) {
      last = e;
      await wait(250 * 2 ** attempt);
    }
  }

  throw new IssueUnreachable(id, last);
}
`;

const CASES = [
  { title: "Function split in two", file: "web/src/diff/blocks.ts", pr: 209, a: "75e230f0c513bb4ca85d88b354ab1f05351025d5", b: "94fd834d1ae2f59813ad0560e9e0ea7aec3d917c", what: "One function became two, and the loop inside another was rewritten." },
  { title: "Setup script", file: "deploy/smoke.sh", pr: 195, a: "91eb86d491455ef1eaec0f1b71a2ce5edb513d5c", b: "bb0392f0853c8e395a9c62f571304f7e4fdd8726", what: "One long docker command moved into a loop, with an address picked before it." },
  { title: "Browser tests", file: "web/e2e/pr-view.spec.ts", pr: 214, a: "2201277908a86a6c98fb638456ca8c3884b18f99", b: "3a59241ea9e3e87a687f44244f58967bff44fa04", what: "Checks rewritten throughout one test file, each under its comment." },
  { title: "Rewritten markup", file: "web/src/FilterBar.tsx", pr: 130, a: "3dbf297f1f509e0a6248298ec13ec1400647e206", b: "dd812ff321bcfdaa8a4546cad44b0d17702adea4", what: "Two groups of buttons swapped places inside a new wrapper. D is weakest here: cutting at brackets splits markup in odd places." },
  { title: "Settings with new values", file: "perf-budgets.toml", pr: 200, a: "231a6bdc40dcdff749cacf0a56191da69d530020", b: "65868cb9a758e8d48f8b5abd99f0199447e030e0", what: "Four limits got new numbers and reasons. No entry was added or removed." },
  { title: "Function replaced", file: "web/src/api.ts", pr: 165, a: "4b5ff586cb05cc0221f5156b991bf4e87e2f2d83", b: "77424e597125b2887df11cef7ebae82a9c05ec84", what: "issueId went away. pathFor and getIssueAt are new, and getIssue changed." },
  { title: "Code added above", file: "crates/analysis/src/words.rs", pr: 192, a: "7801ce825e110a07dd7ea0ebb5d5c332ddbed4f5", b: "ea6d92fb430a1b73f269aa984e58ef91ad5b3f88", what: "A new type of 80 lines went in above judging, whose first half was rewritten." },
  { title: "Long text rewritten", file: "crates/server/src/analyses/run_api.rs", pr: 195, a: "55313f668cd0b5a10564566ce69a45a11417b791", b: "f9152cc8261c56a880360dff201f972c8af9dad9", what: "Instructions inside a string, written again with more in them." },
  { title: "File simplified", file: "web/src/expand.ts", pr: 119, a: "f683773707b3a05080e1b78f67e55075d3ba9a0b", b: "95d332f181dac41fbeef7a52a289f26d1325c25a", what: "State kept per query became one state for all, through the whole file." },
  { title: "Large component change", file: "web/src/pr-view/Panel.tsx", pr: 214, a: "ff0a49aa63807b7688bccae6e60a363a7bd96142", b: "40582991a86865be9dd1fc6ad307d134932e9fca", what: "The PR panel got its tabs: about 500 changed lines." },
  { title: "Moved function", file: "rows.js", old: [F.total, F.group, F.sort, F.page].join("\n"), new: [F.group, F.sort, F.page, F.total].join("\n"), what: "total moved from the top of the file to the bottom. Nothing else changed." },
  { title: "Reordered list", file: "areas.js", old: areas(list), new: areas(order), what: "The same 20 names in another order." },
  { title: "Rewritten function", file: "load.js", old: before, new: after, what: "The function does the same job, written again from scratch." },
  { title: "17.6 MB fixture", file: "fixture.json", path: "fixture-100-spread", what: "100 values changed in 1,012,002 lines. The first 12 are drawn here.", only: 12 },
];

const LANG = { sh: "bash", ts: "typescript", tsx: "typescript", js: "javascript", rs: "rust", toml: "ini", json: "json" };
const KIND = { attr: 0, comment: 1, keyword: 2, number: 3, string: 4, title: 5, type: 6 };
/** Each line as runs: [kind, text, kind, text…], kind -1 for plain. */
function runs(text, lang) {
  const read = pieces(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value);
  return splitLines(read).map((l) => {
    const out = [];
    const walk = (ps, k) => { for (const p of ps) typeof p === "string" ? (out.length && out[out.length - 2] === k ? (out[out.length - 1] += p) : out.push(k, p)) : walk(p.children, p.kind ? KIND[p.kind] : k); };
    walk(l, -1);
    return out;
  });
}

const out = CASES.map((c, i) => {
  let o = join(tmp, `${i}.old`), n = join(tmp, `${i}.new`);
  if (c.path) { o = join(large, `${c.path}.old`); n = join(large, `${c.path}.new`); }
  else { writeFileSync(o, c.a ? blob(c.a) : c.old); writeFileSync(n, c.b ? blob(c.b) : c.new); }
  const lang = LANG[c.file.split(".").pop()];
  const O = readFileSync(o, "utf8").split("\n"), N = readFileSync(n, "utf8").split("\n");
  const res = ALGS.map((a) => JSON.parse(execFileSync(join(here, "../target/release/diff-algorithms"), ["one", a, o, n], { maxBuffer: 1e9 })));
  const sums = res.map((r) => [r.hunks.length, r.hunks.reduce((s, h) => s + h[1] - h[0], 0), r.hunks.reduce((s, h) => s + h[3] - h[2], 0)]);
  // Regions: every candidate's changes, joined while fewer than 8 unchanged lines part them and
  // until all the candidates agree on where the region sits in the new file.
  const all = res.flatMap((r) => r.hunks).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let regions = [];
  for (const h of all) { const l = regions.at(-1); if (l && h[0] - l[1] <= 7) l[1] = Math.max(l[1], h[1]); else regions.push([h[0], h[1]]); }
  const shift = (r, at) => r.hunks.filter((h) => h[1] <= at && h[0] < at || (h[0] === h[1] && h[0] < at)).reduce((s, h) => s + (h[3] - h[2]) - (h[1] - h[0]), 0);
  for (let k = 1; k < regions.length; ) {
    if (new Set(res.map((r) => shift(r, regions[k][0]))).size > 1) { regions[k - 1][1] = regions[k][1]; regions.splice(k, 1); k = 1; } else k++;
  }
  if (c.only) regions = regions.slice(0, c.only);
  const useO = new Set(), useN = new Set();
  const drawn = regions.map(([s, e]) => {
    const from = Math.max(0, s - 3), to = Math.min(O.length - (O.at(-1) === "" ? 1 : 0), e + 3);
    const cols = res.map((r) => {
      const rows = [];
      let a = from, b = from + shift(r, s);
      const same = (upto) => { for (; a < upto; a++, b++) { rows.push([0, a, b]); useN.add(b); } };
      for (const h of r.hunks) {
        if (h[1] < s || h[0] > e || (h[0] === h[1] && (h[0] < s || h[0] > e))) continue;
        same(h[0]);
        for (; a < h[1]; a++) { rows.push([2, a, -1]); useO.add(a); }
        for (; b < h[3]; b++) { rows.push([1, -1, b]); useN.add(b); }
      }
      same(to);
      return rows;
    });
    // `as`: which candidate each one draws like, so a pair can fold what only the others differ on.
    const text = cols.map((x) => JSON.stringify(x));
    const as = text.map((t) => text.indexOf(t));
    return { as, cols: cols.map((x, i) => (as[i] === i ? x : 0)) };
  });
  // A large file is coloured line by line here: only its drawn lines matter.
  const colour = (L, use) => { const big = L.length > 1e5; const r = big ? null : runs(L.join("\n"), lang); return Object.fromEntries([...use].map((k) => [k, big ? runs(L[k], lang)[0] ?? [] : r[k] ?? []])); };
  return { title: c.title, file: c.file, pr: c.pr, what: c.what, bytes: statSync(n).size, lines: N.length - 1, sums, regions: drawn, o: colour(O, useO), n: colour(N, useN), made: !c.pr };
});
const page = readFileSync(join(here, "template.html"), "utf8").replace("/*DATA*/", () => JSON.stringify(out).replaceAll("<", "\\u003c"));
writeFileSync(join(here, "index.html"), page);
console.log((page.length / 1e3).toFixed(0), "KB");
for (const c of out) console.log(c.title.padEnd(26), c.sums.map((s) => s.join("/")).join("  "), "| regions", c.regions.length, "all agree", c.regions.filter((r) => r.as.every((x) => x === 0)).length, "C = D", c.regions.filter((r) => r.as[2] === r.as[3]).length);
