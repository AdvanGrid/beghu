#!/usr/bin/env python3
"""PROTOTYPE. Writes big.json (beghu#191) and mid.json (beghu#220) from this clone's git history."""
import json, subprocess, os
HERE = os.path.dirname(os.path.abspath(__file__))
CAP = 700
def git(*a): return subprocess.run(["git", *a], capture_output=True, text=True, check=True, cwd=HERE, errors="replace").stdout
def build(name, base, head, body):
    root = git("rev-parse", "--show-toplevel").strip()
    mb = git("merge-base", base, head).strip()
    files = []
    raw = git("-C", root, "diff", "-M", "--no-color", mb, head)
    for part in ("\n" + raw).split("\ndiff --git ")[1:]:
        lines = part.split("\n")
        path = lines[0].rsplit(" b/", 1)[1]
        status = "modified"; old = None; hunks = []
        i = 1
        while i < len(lines) and not lines[i].startswith("@@"):
            l = lines[i]
            if l.startswith("new file"): status = "added"
            if l.startswith("deleted file"): status = "removed"
            if l.startswith("rename from "): status = "renamed"; old = l[12:]
            i += 1
        rows = [l for l in lines[i:] if not l.startswith("\\")]
        if rows and rows[-1] == "": rows.pop()
        add = sum(1 for l in rows if l.startswith("+")); rem = sum(1 for l in rows if l.startswith("-"))
        f = dict(path=path, status=status, add=add, rem=rem, rows=rows[:CAP])
        if old: f["old"] = old
        if len(rows) > CAP: f["more"] = len(rows) - CAP
        if "/bindings/" in path or path.endswith(".lock") or (path.startswith("fixtures/") and path.endswith(".json")):
            f["generated"] = True; f["rows"] = rows[:60]; f["more"] = max(0, len(rows) - 60)
        files.append(f)
    commits = []
    for rec in git("log", "--no-merges", "--format=%x1e%h%x1f%s%x1f%an%x1f%ct", "--shortstat", f"{mb}..{head}").split("\x1e")[1:]:
        h, s, a, rest = rec.split("\x1f"); t, *stat = rest.strip().split("\n")
        n = lambda w: next((int(p.split()[0]) for p in (stat[-1] if stat else "").split(",") if w in p), 0)
        commits.append(dict(sha=h, title=s, author=a, at=int(t), add=n("insertion"), rem=n("deletion")))
    json.dump(dict(body=body, files=files, commits=commits), open(os.path.join(HERE, name), "w"), separators=(",", ":"))
    print(name, len(files), sum(f["add"] for f in files), sum(f["rem"] for f in files), len(commits), os.path.getsize(os.path.join(HERE, name)))
root = git("rev-parse", "--show-toplevel").strip()
build("big.json", "39e94cf2", "67b0b8be", json.load(open(f"{root}/fixtures/pr-view/beghu-191/pr-v2.json"))["body"])
build("mid.json", "c160ac78^1", "c160ac78^2", open(os.path.join(HERE, "mid-body.md")).read())
