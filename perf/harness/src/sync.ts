// What keeping PRs' code ready costs (#245, "What background work may cost"): one signed-in user,
// and pushes made on Fake GitHub to two of its state PRs, a typical one (7 files) and beghu's PR
// 191 at its real commits (332 files). Counted at Fake GitHub: the requests a push or a selection
// makes. Measured at beghu: how long after a push's webhook the PR's new facts are ready, the
// memory it takes above idle, the disk each PR takes, and what 20 other users wait meanwhile.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Session, settle } from "./http.ts";
import { loadProbe } from "./load.ts";
import { control, STATE_PRS, type Stack } from "./stack.ts";
import { sleep } from "./stats.ts";
import type { Probe, Sample } from "./suite.ts";

const { repo: REPO, large: LARGE, typical: TYPICAL } = STATE_PRS;

/**
 * What isn't made for a PR: polls, the free quota question, new tokens, and the sweeps' own reads
 * of what changed in a repo (their GraphQL queries too, `ImportPullDetails` among them), which some
 * repo is due for every few seconds.
 */
const NOT_FOR_A_PR = [
  /\/events/,
  /\/rate_limit$/,
  /\/access_tokens$/,
  /\{repo\}\/issues$/,
  /\{repo\}\/issues\/comments$/,
  /^graphql (Sweep|ImportPullDetails$)/,
];

type Calls = Record<string, Record<string, number>>;

/** The requests Fake GitHub got so far, by token kind and endpoint, GraphQL's by operation. */
async function calls(stack: Stack): Promise<Map<string, number>> {
  const { calls, graphql } = (await control(stack, "GET", "/state")) as { calls: Calls; graphql: { operations: Record<string, number> } };
  const out = new Map<string, number>();
  const count = (kind: string, end: string, n: number) => {
    if (!NOT_FOR_A_PR.some((r) => r.test(end))) out.set(`${kind} ${end}`, n);
  };
  for (const [kind, ends] of Object.entries(calls)) for (const [end, n] of Object.entries(ends)) if (end !== "POST /graphql") count(kind, end, n);
  for (const [op, n] of Object.entries(graphql.operations)) count("POST", `graphql ${op}`, n);
  return out;
}

/** What was asked since `before`, once a second goes by with nothing more. */
async function askedSince(stack: Stack, before: Map<string, number>): Promise<{ n: number; each: string[] }> {
  const count = (now: Map<string, number>) => [...now].map(([k, n]) => [k, n - (before.get(k) ?? 0)] as const).filter(([, n]) => n > 0);
  const total = (each: readonly (readonly [string, number])[]) => each.reduce((a, [, n]) => a + n, 0);
  let each = count(await calls(stack));
  for (const until = Date.now() + 30_000; Date.now() < until; ) {
    await sleep(1000);
    const now = count(await calls(stack));
    if (total(now) === total(each) && total(now) > 0) break;
    each = now;
  }
  return { n: total(each), each: each.map(([k, n]) => `${n} × ${k}`) };
}

/** beghu's memory in MB: now, or the most it was since `forgetPeak`. */
function resident(stack: Stack, field: "VmRSS" | "VmHWM"): number {
  const kb = new RegExp(`^${field}:\\s+(\\d+) kB`, "m").exec(readFileSync(`/proc/${stack.serverPid}/status`, "utf8"))?.[1];
  if (!kb) throw new Error(`no ${field} for beghu: this gate reads Linux's /proc`);
  return Number(kb) / 1024;
}

/** The most memory beghu has had is counted from now (proc_pid_clear_refs(5)). */
const forgetPeak = (stack: Stack) => writeFileSync(`/proc/${stack.serverPid}/clear_refs`, "5");

/** What PR `number` takes in its repo's store, in KB. */
function disk(stack: Stack, number: number): number {
  // The store of the one repo that has the PR: the others hold none by that number.
  const dir = join(stack.data, "repos");
  const scratch = join(stack.data, "pull-disk.db");
  let bytes = 0;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".db"))) {
    const r = spawnSync(join(stack.build.bin, "fake-github"), ["pull-disk", "--db", join(dir, f), "--dir", scratch, "--number", String(number)], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`measuring PR ${number} in ${f}: ${r.stderr}`);
    bytes = Math.max(bytes, Number(r.stdout));
  }
  rmSync(scratch, { force: true });
  if (bytes === 0) throw new Error(`no repo store holds PR ${number}`);
  return bytes / 1024;
}

/**
 * A probe measured once, in the first round. The later rounds come after the 20 users': by then
 * beghu has grown to serve them, and each push made meanwhile has put a short commit in the place
 * of one of PR 191's 250.
 */
function inFirstRound(name: string, gates: string[], measure: () => Promise<Sample["values"]>): Probe {
  let values: Sample["values"] | null = null;
  return { name, gates, sample: async () => ({ values: (values ??= await measure()) }) };
}

export async function syncProbes(stack: Stack): Promise<Probe[]> {
  const s = new Session(stack.url);
  await s.signIn("tomsj");
  await settle(s);
  // Memory counts from here, before anything is read: what a read takes, the server mostly keeps
  // for the next one, so compared with just before a read there'd be nothing to see.
  const idle = resident(stack, "VmRSS");
  forgetPeak(stack);
  const abort = new AbortController();
  const ready: { number: number; at: number }[] = [];
  await s.stream(abort.signal, (event, data, at) => {
    if (event === "pull") ready.push({ number: (JSON.parse(data) as { number: number }).number, at });
  });

  /** A push to PR `number`, until its new facts are ready: ms from its webhook's arrival. */
  const push = async (number: number): Promise<number> => {
    const [heard, told] = [stack.deliveries.length, ready.length];
    await control(stack, "POST", "/push", { repo: REPO, number });
    for (const until = Date.now() + 60_000; Date.now() < until; await sleep(5)) {
      const done = ready.slice(told).find((r) => r.number === number);
      if (!done) continue;
      const came = stack.deliveries.slice(heard).find((d) => d.event === "pull_request" && (JSON.parse(d.body) as { number?: number }).number === number);
      if (!came) throw new Error(`PR ${number} was read with no webhook of its push`);
      return done.at - came.at;
    }
    throw new Error(`PR ${number} wasn't read within 60 s of its push`);
  };

  const pushed = (name: string, number: number, timed: boolean): Probe => ({
    name,
    gates: [`${name}.requests`, ...(timed ? [`${name}.ready.ms`] : [])],
    async sample(): Promise<Sample> {
      const before = await calls(stack);
      const ms = await push(number);
      const { n, each } = await askedSince(stack, before);
      return { values: { [`${name}.requests`]: n, ...(timed ? { [`${name}.ready.ms`]: ms } : {}) }, evidence: { [`${name}.requests`]: each } };
    },
  });

  return [
    pushed("sync.push", TYPICAL, true),
    pushed("sync.push-large", LARGE, false),
    {
      name: "sync.select",
      gates: ["sync.select.requests"],
      async sample(): Promise<Sample> {
        const before = await calls(stack);
        const a = await s.post(`/api/${REPO}/pulls/${TYPICAL}/select`, {});
        if (a.status !== 204) throw new Error(`selecting: ${a.status} ${a.body.toString().slice(0, 200)}`);
        const { n, each } = await askedSince(stack, before);
        return { values: { "sync.select.requests": n }, evidence: { "sync.select.requests": each } };
      },
    },
    inFirstRound("sync.disk", ["sync.disk.kb", "sync.disk-large.kb"], async () => ({
      "sync.disk.kb": disk(stack, TYPICAL),
      "sync.disk-large.kb": disk(stack, LARGE),
    })),
    inFirstRound("sync.memory", ["sync.memory.mb"], async () => {
      await push(LARGE);
      return { "sync.memory.mb": resident(stack, "VmHWM") - idle };
    }),
    await loadProbe(stack, {
      name: "sync.others",
      async meanwhile(over) {
        while (!over()) await push(LARGE);
      },
      done: async () => abort.abort(),
    }),
  ];
}
