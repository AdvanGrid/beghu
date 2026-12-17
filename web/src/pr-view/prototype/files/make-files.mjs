#!/usr/bin/env node
// PROTOTYPE (#241). Writes the complete diffs of beghu#191 and #220, and both sides of every
// changed file, into web/public/proto-files/ (gitignored, about 40 MB) from this clone's history:
// what the server would build from whole files and their hunk lists (#237, #240).
//   node web/src/pr-view/prototype/files/make-files.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const git = (...a) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8", maxBuffer: 1 << 30 });
const blob = (rev, path) => { try { return execFileSync("git", ["-C", root, "show", `${rev}:${path}`], { maxBuffer: 1 << 30 }); } catch { return undefined; } };
function build(name, base, head) {
  const out = join(root, "web/public/proto-files", name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "t"), { recursive: true });
  const mb = git("merge-base", base, head).trim();
  const bin = new Set(git("diff", "--numstat", mb, head).split("\n").filter((l) => l.startsWith("-\t-\t")).map((l) => l.split("\t")[2]));
  const raw = git("diff", "--no-color", "--inter-hunk-context=1", mb, head);
  const list = [], rows = [];
  for (const part of ("\n" + raw).split("\ndiff --git ").slice(1)) {
    const lines = part.split("\n");
    const path = lines[0].slice(lines[0].lastIndexOf(" b/") + 3);
    let status = "modified", i = 1;
    while (i < lines.length && !lines[i].startsWith("@@")) {
      if (lines[i].startsWith("new file")) status = "added";
      if (lines[i].startsWith("deleted file")) status = "removed";
      i++;
    }
    const r = lines.slice(i).filter((l) => !l.startsWith("\\"));
    if (r.length && r[r.length - 1] === "") r.pop();
    const idx = list.length;
    const f = { path, status, add: r.filter((l) => l[0] === "+").length, rem: r.filter((l) => l[0] === "-").length, rows: r.length, hunks: r.filter((l) => l.startsWith("@@")).length };
    if (bin.has(path)) f.binary = true;
    const neu = status === "removed" ? undefined : blob(head, path);
    const old = status === "added" ? undefined : blob(mb, path);
    if (neu && !f.binary) writeFileSync(join(out, "t", `${idx}.new`), neu);
    if (old && !f.binary) writeFileSync(join(out, "t", `${idx}.old`), old);
    f.bytes = (neu ?? old)?.length ?? 0;
    list.push(f);
    rows.push(r);
  }
  writeFileSync(join(out, "list.json"), JSON.stringify(list));
  writeFileSync(join(out, "rows.json"), JSON.stringify(rows));
  console.log(name, list.length, "files", rows.reduce((n, r) => n + r.length, 0), "rows");
}
build("191", "82790b6e", "41a21f65");
build("220", "c160ac78^1", "c160ac78^2");
