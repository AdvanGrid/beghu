// The order of actions lens's working state (#185), kept in the canvas's store (canvas/store.ts)
// so it outlives the lens's own chunk (Order.tsx) across lens switches: the lifelines' zoom level,
// the lanes split into their children, the pills opened, and which way time runs. None of it is in
// the URL (the scenario and its open chapters are: `scenario`, `chapter`); another scenario starts
// with no lane split and no pill open, at the same zoom level and direction. Which way time runs
// is this browser's: remembered, as the legend's folding is.
//
// `scenario` names a scenario without its `scenario:` prefix, as `sel=step:` does; `chapter` lists
// the open chapters, 1-based (`chapter=1,3`).
import { createSignal, type Accessor } from "solid-js";
import type { Model } from "../model";
import type { Dir } from "./sequence";

/** The lifelines' zoom levels, as the picker offers them. */
export const LEVELS: readonly { level: number; name: string }[] = [
  { level: 1, name: "Top-level parts" },
  { level: 2, name: "One level in" },
  { level: 3, name: "Two levels in" },
  { level: 0, name: "As written" },
];

export interface OrderState {
  level: Accessor<number>;
  /** Another zoom level: no lane split. */
  setLevel: (level: number) => void;
  split: Accessor<ReadonlySet<string>>;
  /** Splits a lane into its children, or joins it back (and the lanes split inside it). */
  toggleSplit: (id: string, inside?: (x: string) => boolean) => void;
  pills: Accessor<ReadonlySet<string>>;
  togglePill: (key: string) => void;
  openPill: (key: string) => void;
  dir: Accessor<Dir>;
  setDir: (dir: Dir) => void;
  /** Another scenario: no lane split, no pill open. */
  reset: () => void;
}

const DIR_KEY = "beghu.pr-view-order-dir";

function readDir(): Dir {
  try {
    return localStorage.getItem(DIR_KEY) === "across" ? "across" : "down";
  } catch {
    return "down";
  }
}

export function createOrderState(): OrderState {
  const [level, setLevelRaw] = createSignal(1);
  const [split, setSplit] = createSignal<ReadonlySet<string>>(new Set());
  const [pills, setPills] = createSignal<ReadonlySet<string>>(new Set());
  const [dir, setDirRaw] = createSignal<Dir>(readDir());
  return {
    level,
    setLevel(l) {
      setLevelRaw(l);
      setSplit(new Set<string>());
      setPills(new Set<string>());
    },
    split,
    toggleSplit(id, inside) {
      setSplit((s) => {
        if (!s.has(id)) return new Set([...s, id]);
        return new Set([...s].filter((x) => x !== id && !(inside?.(x) ?? false)));
      });
    },
    pills,
    togglePill: (key) => setPills((s) => (s.has(key) ? new Set([...s].filter((x) => x !== key)) : new Set([...s, key]))),
    openPill: (key) => setPills((s) => (s.has(key) ? s : new Set([...s, key]))),
    dir,
    setDir(d) {
      setDirRaw(d);
      try {
        if (d === "down") localStorage.removeItem(DIR_KEY);
        else localStorage.setItem(DIR_KEY, d);
      } catch {
        // Kept for this page only.
      }
    },
    reset() {
      setSplit(new Set<string>());
      setPills(new Set<string>());
    },
  };
}

const PREFIX = "scenario:";

/** The scenario `scenario` names (with its prefix back on, or as written), else the first. */
export function scenarioOf(m: Model, v: string | undefined): string | undefined {
  if (v !== undefined) for (const id of [PREFIX + v, v]) if (m.scenarios.has(id)) return id;
  return m.a.scenarios[0]?.id;
}

/** A scenario's ID as `scenario` writes it. */
export const scenarioParam = (id: string) => (id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id);

/** The open chapters `chapter` lists (0-based), of `count`. */
export function parseChapters(v: string | undefined, count: number): Set<number> {
  const out = new Set<number>();
  for (const x of (v ?? "").split(",")) {
    const n = Number(x);
    if (Number.isInteger(n) && n >= 1 && n <= count) out.add(n - 1);
  }
  return out;
}

/** The open chapters as `chapter` writes them (undefined: all folded). */
export function chaptersParam(open: ReadonlySet<number>): string | undefined {
  return open.size ? [...open].sort((a, b) => a - b).map((k) => k + 1).join(",") : undefined;
}

type When = "runtime" | "build" | "test";

/** When a step happens: its line's `when`, or for a step with no line, its scenario's. */
export function stepWhen(m: Model, scenario: string, i: number): When {
  const sc = m.scenarios.get(scenario);
  const e = sc?.steps[i]?.edge;
  const line = e === undefined || e === null ? undefined : m.edges.get(e);
  return line?.when ?? scenarioWhen(m, scenario);
}

/** When a scenario happens: `build` for a flow a deploy starts (its first step's line is a build one), else `runtime`. */
export function scenarioWhen(m: Model, scenario: string): "runtime" | "build" {
  const first = m.scenarios.get(scenario)?.steps[0]?.edge;
  const line = first === undefined || first === null ? undefined : m.edges.get(first);
  return line?.when === "build" ? "build" : "runtime";
}
