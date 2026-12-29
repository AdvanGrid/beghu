// PROTOTYPE (README.md). What the variants show: real commits and diffs (make-data.py), made-up
// checks, reviews and rules per `?pr=` state, and the merge, which only changes this module.
import { createMemo, createRoot, createSignal } from "solid-js";

export type Status = "added" | "removed" | "modified" | "renamed";
export interface PFile {
  path: string;
  old?: string;
  status: Status;
  add: number;
  rem: number;
  rows: string[];
  /** Rows left out of the prototype's data. */
  more?: number;
  generated?: boolean;
}
export interface Commit {
  sha: string;
  title: string;
  author: string;
  at: number;
  add: number;
  rem: number;
}
export interface PrData {
  body: string;
  files: PFile[];
  commits: Commit[];
}

export type CheckState = "failure" | "running" | "queued" | "waiting" | "success" | "skipped";
export interface Check {
  name: string;
  state: CheckState;
  required: boolean;
  /** "2m 14s", or what it's waiting for, or where it failed. */
  note: string;
}

export const SCENARIOS = {
  ready: "Ready to merge",
  running: "Checks running",
  failing: "Failing, can bypass",
  locked: "Failing, can't bypass",
  conflict: "Conflict",
  merged: "Merged",
} as const;
export type Scenario = keyof typeof SCENARIOS;

export const VARIANTS = { on: "Prototype", off: "Today's app" } as const;
export type Variant = keyof typeof VARIANTS;

/** Where the view stands: the files' diffs, or today's explorers. */
export type Where = "files" | "graph";

const read = <K extends string>(key: string, all: readonly K[], def: K): K => {
  const v = new URLSearchParams(location.search).get(key) ?? sessionStorage.getItem(`proto.${key}`);
  return all.includes(v as K) ? (v as K) : def;
};
/** Kept in the URL (in place of its entry) and for the tab, so the panel and the view agree. */
const write = (key: string, v: string) => {
  sessionStorage.setItem(`proto.${key}`, v);
  const u = new URL(location.href);
  u.searchParams.set(key, v);
  history.replaceState(history.state, "", u);
};

const [variant, setVariantS] = createSignal<Variant>(read("variant", Object.keys(VARIANTS) as Variant[], "on"));
const [scenario, setScenarioS] = createSignal<Scenario>(read("pr", Object.keys(SCENARIOS) as Scenario[], "failing"));
const [where, setWhereS] = createSignal<Where>(read("place", ["files", "graph"], "files"));
export { variant, scenario, where };
export const setVariant = (v: Variant) => (reset(), setVariantS(v), write("variant", v));
export const setScenario = (v: Scenario) => (reset(), setScenarioS(v), write("pr", v));
export const setWhere = (v: Where) => (setWhereS(v), write("place", v));

/** `url` with the prototype's parameters kept: the view writes its own query string whole. */
export function keepParams(url: string): string {
  const u = new URL(url, location.origin);
  u.searchParams.set("variant", variant());
  u.searchParams.set("pr", scenario());
  u.searchParams.set("place", where());
  for (const k of ["files", "arrive", "cut", "hlcap", "dv"]) {
    const v = new URLSearchParams(location.search).get(k);
    if (v) u.searchParams.set(k, v);
  }
  return (u.pathname + u.search).replace(/%3A/g, ":").replace(/%2C/g, ",").replace(/%2F/g, "/");
}

// ---- The PR's state ----------------------------------------------------------------------------

const CI: [name: string, required: boolean, took: string][] = [
  ["CI / rust", true, "6m 41s"],
  ["CI / web", true, "1m 52s"],
  ["perf / perf", true, "8m 03s"],
  ["CI / pr-view-fixtures", true, "2m 14s"],
  ["CI / image", false, "4m 30s"],
  ["CI / cli-macos", false, "1m 08s"],
  ["CI / cargo-deny", true, "22s"],
  ["CI / cargo-vet", true, "31s"],
  ["CI / zizmor", false, "12s"],
  ["CI / secrets", true, "9s"],
  ["CI / dev-ctl", false, "18s"],
  ["CI / perf-harness", false, "40s"],
];

const OVER: Partial<Record<Scenario, Record<string, [CheckState, string]>>> = {
  running: {
    "CI / rust": ["running", "3m 10s so far, usually 6m 40s"],
    "perf / perf": ["queued", "waiting for a runner"],
    "CI / image": ["waiting", "waits for CI / rust"],
    "CI / cli-macos": ["waiting", "waits for CI / image"],
  },
  failing: {
    "CI / web": ["failure", "Lint: 2 errors in web/src/pr-view/Crumb.tsx"],
    "perf / perf": ["running", "5m 20s so far, usually 8m"],
    "CI / cli-macos": ["skipped", "nothing it covers changed"],
  },
  conflict: { "CI / cli-macos": ["skipped", "nothing it covers changed"] },
};
OVER.locked = OVER.failing;

const ORDER: CheckState[] = ["failure", "running", "queued", "waiting", "success", "skipped"];

/** Checks re-run in this page: they go back to running. */
const [rerun, setRerun] = createSignal<ReadonlySet<string>>(new Set<string>());
export const rerunFailed = () => setRerun(new Set(checks().filter((c) => c.state === "failure").map((c) => c.name)));

export type Method = "squash" | "merge" | "rebase";
export const METHODS: { id: Method; name: string; key: string; says: string }[] = [
  { id: "squash", name: "Squash", key: "s", says: "one commit on main" },
  { id: "merge", name: "Merge commit", key: "c", says: "every commit, and a merge commit" },
  { id: "rebase", name: "Rebase", key: "r", says: "every commit, replayed on main" },
];

const [method, setMethod] = createSignal<Method>("squash");
const [bypass, setBypass] = createSignal(false);
const [auto, setAuto] = createSignal(false);
const [phase, setPhase] = createSignal<"idle" | "merging" | "merged">("idle");
/** The rules the merge done in this page skipped. */
const [skipped, setSkipped] = createSignal<string[]>([]);
export { method, setMethod, bypass, setBypass, auto, setAuto, phase, skipped };

function reset() {
  setBypass(false);
  setAuto(false);
  setPhase("idle");
  setSkipped([]);
  setRerun(new Set<string>());
}

export interface Rule {
  text: string;
  /** met, broken, or still waiting on a check. */
  is: "met" | "broken" | "waiting";
  why: string;
}

export interface Verdict {
  tone: "good" | "wait" | "bad" | "done";
  title: string;
  sub: string;
}

export const CONFLICTS = ["web/src/pr-view/View.tsx", "web/src/pr-view/state.ts"];

export const { checks, counts, rules, broken, verdict, conflicted, merged, canBypass, behind } = createRoot(() => {
  const checks = createMemo<Check[]>(() => {
    const over = OVER[scenario()] ?? {};
    return CI.map(([name, required, took]): Check => {
      if (rerun().has(name)) return { name, required, state: "running", note: "re-run just now" };
      const o = over[name];
      return { name, required, state: o?.[0] ?? "success", note: o?.[1] ?? took };
    }).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  });
  const counts = createMemo(() => {
    const n = (...s: CheckState[]) => checks().filter((c) => s.includes(c.state)).length;
    return { failure: n("failure"), running: n("running"), waiting: n("queued", "waiting"), success: n("success"), skipped: n("skipped"), all: checks().length };
  });
  const merged = createMemo(() => scenario() === "merged" || phase() === "merged");
  const conflicted = createMemo(() => scenario() === "conflict" && !merged());
  const canBypass = createMemo(() => scenario() !== "locked");
  const behind = createMemo(() => (scenario() === "ready" || scenario() === "merged" ? 0 : 3));
  const rules = createMemo<Rule[]>(() => {
    const req = checks().filter((c) => c.required);
    const failed = req.filter((c) => c.state === "failure");
    const going = req.filter((c) => c.state === "running" || c.state === "queued" || c.state === "waiting");
    const short = (cs: Check[]) => cs.map((c) => c.name.split(" / ")[1]).join(", ");
    const needsReview = scenario() === "failing" || scenario() === "locked";
    return [
      {
        text: `${req.length} required checks`,
        is: failed.length ? "broken" : going.length ? "waiting" : "met",
        why: [failed.length ? `${short(failed)} failed` : "", going.length ? `${short(going)} still going` : ""].filter(Boolean).join(", ") || "all passed",
      },
      { text: "Approving review", is: needsReview ? "broken" : "met", why: needsReview ? "0 of 1" : "approved by mara-k" },
      { text: "Conversations resolved", is: "met", why: "4 of 4" },
    ];
  });
  const broken = createMemo(() => rules().filter((r) => r.is !== "met"));
  const verdict = createMemo<Verdict>(() => {
    if (merged()) return { tone: "done", title: "Merged into main", sub: skipped().length ? `by you, just now, bypassing ${skipped().length} ${skipped().length === 1 ? "rule" : "rules"}` : "by you, just now" };
    if (conflicted()) return { tone: "bad", title: `Conflicts with main in ${CONFLICTS.length} files`, sub: "Has to be resolved before anyone can merge" };
    const bad = broken().filter((r) => r.is === "broken");
    if (bad.length) return { tone: "bad", title: "Blocked by branch rules", sub: bad.map((r) => `${r.text}: ${r.why}`).join(" · ") };
    if (broken().length) return { tone: "wait", title: auto() ? "Will merge when the checks pass" : "Waiting for checks", sub: broken().map((r) => r.why).join(", ") };
    return { tone: "good", title: "Ready to merge", sub: "Checks passed, approved, no conflicts" };
  });
  return { checks, counts, rules, broken, verdict, conflicted, merged, canBypass, behind };
});

export interface CommitChecks {
  all: number;
  /** Finished, passed or not. */
  run: number;
  failed: number;
}
/**
 * A commit's checks, skipped ones left out: the newest has the PR's own, older ones made-up ends.
 * `undefined` where none ran, as for a commit pushed along with newer ones.
 */
export function commitChecks(i: number, sha: string): CommitChecks | undefined {
  if (i === 0) {
    const c = counts();
    return { all: c.all - c.skipped, run: c.failure + c.success, failed: c.failure };
  }
  const n = parseInt(sha.slice(0, 4), 16);
  if (i > 2 && n % 4 === 0) return undefined;
  return { all: 12, run: 12, failed: i === 1 || n % 5 === 0 ? 1 + (n % 2) : 0 };
}

/** Why Merge can't go without a bypass, if it can't. */
export const blocked = () => conflicted() || broken().length > 0;

/** Merges, in this page only. With rules broken it needs `bypass` on. */
export function doMerge() {
  if (merged() || conflicted() || phase() !== "idle") return;
  if (broken().length && !bypass()) return;
  const skip = broken().map((r) => r.text);
  setPhase("merging");
  setTimeout(() => {
    setSkipped(skip);
    setBypass(false);
    setPhase("merged");
    toast(skip.length ? `Merged, bypassing ${skip.length} ${skip.length === 1 ? "rule" : "rules"}` : "Merged into main");
  }, 900);
}

// ---- Files -------------------------------------------------------------------------------------

export interface Totals {
  files: number;
  add: number;
  rem: number;
}
export const totals = (fs: readonly PFile[]): Totals => ({ files: fs.length, add: fs.reduce((n, f) => n + f.add, 0), rem: fs.reduce((n, f) => n + f.rem, 0) });

export interface Area extends Totals {
  path: string;
  /** Its lines that aren't generated: what it sorts by. */
  hand: number;
  list: PFile[];
}
const hand = (fs: readonly PFile[]) => fs.reduce((n, f) => n + (f.generated ? 0 : f.add + f.rem), 0);
/** Files by folder, split until a folder holds no more than a third of them, biggest first. */
export function areas(fs: readonly PFile[], depth = 2): Area[] {
  const by = new Map<string, PFile[]>();
  for (const f of fs) {
    const parts = f.path.split("/");
    const key = parts.length === 1 ? "top level" : parts.slice(0, Math.min(depth + (parts[0] === "web" || parts[0] === "crates" ? 1 : 0), parts.length - 1)).join("/");
    const list = by.get(key);
    if (list) list.push(f);
    else by.set(key, [f]);
  }
  return [...by].map(([path, list]) => ({ path, list, hand: hand(list), ...totals(list) })).sort((a, b) => b.hand - a.hand || b.add + b.rem - (a.add + a.rem));
}

/** Files marked as viewed, the file the code stands at, and whether diffs are side by side. */
const [viewed, setViewed] = createSignal<ReadonlySet<string>>(new Set<string>());
const [file, setFile] = createSignal<string>();
const [split, setSplit] = createSignal(false);
export { viewed, file, setFile, split, setSplit };
export const toggleViewed = (p: string) =>
  setViewed((v) => {
    const n = new Set(v);
    if (!n.delete(p)) n.add(p);
    return n;
  });

/** Opens the code at `path` (the first file without one). */
export const openCode = (path?: string) => {
  if (path) setFile(path);
  setWhere("files");
};

const cache = new Map<number, Promise<PrData>>();
/** A PR's data, an object of its own per PR so the panel starts afresh on each. */
export function load(number: number): Promise<PrData> {
  let p = cache.get(number);
  if (!p) cache.set(number, (p = (number === 191 ? import("./big.json") : import("./mid.json")).then((m) => ({ ...(m.default as unknown as PrData) }))));
  return p;
}

// ---- Toast -------------------------------------------------------------------------------------

const [toastText, setToast] = createSignal<string>();
export { toastText };
let timer: ReturnType<typeof setTimeout> | undefined;
export function toast(t: string) {
  setToast(t);
  clearTimeout(timer);
  timer = setTimeout(() => setToast(undefined), 3500);
}

/** The files as the panel lists them: by folder, the most hand-written lines first. */
export const byFolder = (fs: readonly PFile[]) => areas(fs).map((a) => ({ ...a, list: [...a.list].sort((x, y) => (x.path < y.path ? -1 : 1)) }));
