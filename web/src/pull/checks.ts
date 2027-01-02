// A PR's checks: every one of its head's, and how each commit's went (crates/server/src/repo_store/
// checks/serve.rs). They change while they run, so nothing of them is cached: one request as a tab
// that shows them opens, and one as a `pull` push says they changed (at most one a second a PR), or
// the stream starts over. What the tab had of the last few PRs shows until the new answer is here.
import { createSignal, onCleanup, untrack } from "solid-js";
import { Gone, request, SessionEnded, signIn } from "../api";
import { atString, type At } from "../at";
import type { CheckCounts } from "../bindings/CheckCounts";
import type { CheckState } from "../bindings/CheckState";
import type { PullChecks } from "../bindings/PullChecks";
import { onPull, onPush } from "../live";
import { api } from "./diffs";

const KEPT = 12;
const kept = new Map<string, PullChecks>();

const keyOf = (a: At) => atString(a).toLowerCase();

function keep(key: string, value: PullChecks): void {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
}

/** The checks of the PR at `a`, for as long as what shows them is there. */
export function createChecks(a: At) {
  const key = keyOf(a);
  const [value, setValue] = createSignal<PullChecks | undefined>(kept.get(key));
  const [failed, setFailed] = createSignal<unknown>();
  let over = false;
  let asked = 0;
  const read = async () => {
    const mine = ++asked;
    try {
      const now = await request<PullChecks>(api(a, "checks"));
      keep(key, now);
      if (over || mine !== asked) return;
      // The same again draws nothing again: each commit's row reads it.
      if (JSON.stringify(now) !== JSON.stringify(untrack(value))) setValue(now);
      setFailed(undefined);
    } catch (e) {
      if (over || mine !== asked) return;
      if (e instanceof SessionEnded) return signIn();
      // beghu has nothing of the PR yet: a push says when it does.
      if (e instanceof Gone) return;
      setFailed(() => e);
    }
  };
  onCleanup(() => (over = true));
  onCleanup(
    onPull((p) => {
      // A new head has other checks, and its commits others.
      if (`${p.repo}/${p.number}`.toLowerCase() === key) void read();
    }),
  );
  onCleanup(onPush((p) => p.kind === "reset" && void read()));
  void read();
  return {
    /** `undefined` until the first answer. */
    value,
    /** Why the last read failed. */
    failed,
    retry: () => void read(),
  };
}

/** The states, in the order a list and a bar have them. */
export const STATES: readonly CheckState[] = ["failed", "running", "queued", "waiting", "passed", "skipped"];

export const totalOf = (n: CheckCounts): number => STATES.reduce((sum, s) => sum + n[s], 0);

export function countsOf(all: PullChecks["checks"]): CheckCounts {
  const n: CheckCounts = { failed: 0, running: 0, queued: 0, waiting: 0, passed: 0, skipped: 0 };
  for (const c of all) n[c.state]++;
  return n;
}

/** "48s", "5m 2s", "1h 12m": how long a check took, or has run. */
export function spell(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h`;
}
