// Records the changes GitHub shows for some of beghu's own PRs, for `src/tests.rs`: the lines of each
// file's patch, by the blobs it's between. `node crates/diff/tests/record-github.mjs 191 209 …` in a
// clone with those PRs merged, with `gh` signed in; it writes `github.json`.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const run = (...a) => execFileSync(a[0], a.slice(1), { maxBuffer: 1 << 30 }).toString();
const json = (path) => JSON.parse(run("gh", "api", path));
const repo = "repos/AdvanGrid/beghu";

/** The runs of changed lines, counted from 0: from and to in the old file, then in the new. */
function changes(patch) {
  const out = [];
  let [o, n] = [0, 0];
  for (const line of patch.split("\n")) {
    const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (at) {
      o = at[2] === "0" ? +at[1] : at[1] - 1;
      n = at[4] === "0" ? +at[3] : at[3] - 1;
      continue;
    }
    if (line.startsWith("\\")) continue;
    const [gone, came] = [line[0] === "-", line[0] === "+"];
    if (gone || came) {
      const last = out.at(-1);
      if (last && last[1] === o && last[3] === n) {
        last[1] += gone;
        last[3] += came;
      } else out.push([o, o + gone, n, n + came]);
    }
    o += !came;
    n += !gone;
  }
  return out;
}

const all = [];
for (const number of process.argv.slice(2)) {
  const pull = json(`${repo}/pulls/${number}`);
  const base = run("git", "merge-base", pull.base.sha, pull.head.sha).trim();
  for (let page = 1, files; page === 1 || files.length === 100; page++) {
    files = json(`${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    for (const f of files) {
      if (f.status !== "modified" || !f.patch) continue;
      const old = run("git", "rev-parse", `${base}:${f.filename}`).trim();
      all.push([old, f.sha, changes(f.patch).flat()]);
    }
  }
}
all.sort((a, b) => (a[0] < b[0] ? -1 : 1));
const lines = all.map((f) => JSON.stringify(f));
writeFileSync(new URL("github.json", import.meta.url), `[\n${lines.join(",\n")}\n]\n`);
