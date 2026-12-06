// The order of actions' working state (#185), kept in the canvas's store (canvas/store.ts) so it
// outlives Order's own chunk (Order.tsx), which is mounted only while its tab (#219, `tab=order`)
// is shown: the lifelines' zoom level, the lanes split into their children, the pills opened, and
// which way time runs. None of it is in the URL (the scenario and its open chapters are:
// `scenario`, `chapter`). The pills are depth (#219): each history entry keeps them (`snapshot`,
// View.tsx), and Back or Forward puts them back (`restore`); the zoom level, the split lanes and
// the direction are projection, in no entry. Pills are kept by
// scenario (`<scenario> <pill>`); leaving a scenario joins its lanes back and folds its pills, so
// another starts with no lane split and none of its pills open bar the one a step it was reached
// by is in, at the same zoom level and direction. Which way time runs
// is this browser's: remembered, as the legend's folding is; on a phone (#186) time always runs
// across, and the switch isn't offered. With it, what the Order tab's bar and its chunk both
// read: which scenario `scenario` names, and when a step happens. The URL's own values are
// params.ts's.
import { createSignal, untrack, type Accessor } from "solid-js";
import type { Model } from "../model";
import type { Dir } from "./sequence";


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
  /** Whether the direction is fixed (a phone's: across), the switch not offered. */
  fixed: Accessor<boolean>;
  /** Leaving `scenario` for another: no lane split, none of its pills open. */
  reset: (scenario: string) => void;
  /** The pills open, for the history entry being left. */
  snapshot: () => ReadonlySet<string>;
  /** Back (or Forward) to an entry: its pills open again. */
  restore: (pills: ReadonlySet<string>) => void;
}

const DIR_KEY = "beghu.pr-view-order-dir";

function readDir(): Dir {
  try {
    return localStorage.getItem(DIR_KEY) === "across" ? "across" : "down";
  } catch {
    return "down";
  }
}

export function createOrderState(across: Accessor<boolean> = () => false): OrderState {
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
    dir: () => (across() ? "across" : dir()),
    fixed: across,
    setDir(d) {
      setDirRaw(d);
      try {
        if (d === "down") localStorage.removeItem(DIR_KEY);
        else localStorage.setItem(DIR_KEY, d);
      } catch {
        // Kept for this page only.
      }
    },
    reset(scenario) {
      setSplit(new Set<string>());
      setPills((s) => new Set([...s].filter((k) => !k.startsWith(`${scenario} `))));
    },
    snapshot: () => untrack(pills),
    restore: (p) => setPills(p),
  };
}

const PREFIX = "scenario:";

/** The scenario `scenario` names (with its prefix back on, or as written), else the first. */
export function scenarioOf(m: Model, v: string | undefined): string | undefined {
  if (v !== undefined) for (const id of [PREFIX + v, v]) if (m.scenarios.has(id)) return id;
  return m.a.scenarios[0]?.id;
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
