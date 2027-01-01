// What keeping PRs' code ready costs (#245, "What background work may cost"): one signed-in user,
// and pushes made on Fake GitHub to two of its state PRs, a typical one (7 files) and beghu's PR
// 191 at its real commits (332 files). Counted at Fake GitHub: the requests a push or a selection
// makes, git's apart, which cost no quota. Measured at beghu: how long after a push's webhook the
// PR's new facts are ready, and its new first screen, the memory it takes above idle, the disk each
// PR takes, and what 20 other users wait meanwhile. And what a reader waits for a file's diff that
// beghu hasn't read (#263): an ordinary file's, and one of 17.6 MB, with the memory that takes.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Session, settle } from "./http.ts";
import { loadProbe } from "./load.ts";
import { firstScreen, linesOf, pullFiles, type PullFile } from "./pullFiles.ts";
import { control, STATE_PRS, type Stack } from "./stack.ts";
import { median, sleep } from "./stats.ts";
import type { Probe, Sample } from "./suite.ts";

const { repo: REPO, large: LARGE, typical: TYPICAL, huge: HUGE } = STATE_PRS;

/** What each of Fake GitHub's git requests takes while a push's first screen, or a file, is timed: GitHub's time (#245). */
const GIT_MS = 200;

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
  // The App's own reads of what it's granted.
  /^GET \/app(\/|$)/,
];

/** Git's own: they cost no quota, so they aren't among GitHub's requests. */
const GIT = /^GIT /;

type Calls = Record<string, Record<string, number>>;

/** The requests to GitHub's API Fake GitHub got so far, by token kind and endpoint, GraphQL's by operation. */
async function calls(stack: Stack): Promise<Map<string, number>> {
  const { calls, graphql } = (await control(stack, "GET", "/state")) as { calls: Calls; graphql: { operations: Record<string, number> } };
  const out = new Map<string, number>();
  const count = (kind: string, end: string, n: number) => {
    if (!GIT.test(end) && !NOT_FOR_A_PR.some((r) => r.test(end))) out.set(`${kind} ${end}`, n);
  };
  for (const [kind, ends] of Object.entries(calls)) for (const [end, n] of Object.entries(ends)) if (end !== "POST /graphql") count(kind, end, n);
  for (const [op, n] of Object.entries(graphql.operations)) count("POST", `graphql ${op}`, n);
  return out;
}

/** The git requests Fake GitHub got so far, without the ones that keep the connection warm, and how long it took to make their answers. */
async function git(stack: Stack): Promise<{ n: number; ms: number }> {
  const { calls, git } = (await control(stack, "GET", "/state")) as { calls: Calls; git: { making_ms: number } };
  const ends = Object.values(calls).flatMap((ends) => Object.entries(ends));
  return { n: ends.reduce((n, [end, k]) => (GIT.test(end) && end !== "GIT info/refs" ? n + k : n), 0), ms: git.making_ms };
}
const gitCalls = async (stack: Stack) => (await git(stack)).n;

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

/**
 * Waits until a second goes by with no request to the API or git, 30 s at most: a push's sample ends
 * at the part it waited for, and what's still read after that isn't the next sample's.
 */
async function quiet(stack: Stack): Promise<void> {
  const now = async () => [...(await calls(stack)).values()].reduce((a, n) => a + n, 0) + (await gitCalls(stack));
  let asked = await now();
  for (const until = Date.now() + 30_000; Date.now() < until; ) {
    await sleep(1000);
    const then = asked;
    asked = await now();
    if (asked === then) return;
  }
}

/** beghu's memory in MB: now, or the most it was since `forgetPeak`. */
function resident(stack: Stack, field: "VmRSS" | "VmHWM"): number {
  const kb = new RegExp(`^${field}:\\s+(\\d+) kB`, "m").exec(readFileSync(`/proc/${stack.serverPid}/status`, "utf8"))?.[1];
  if (!kb) throw new Error(`no ${field} for beghu: this gate reads Linux's /proc`);
  return Number(kb) / 1024;
}

/** The most memory beghu has had is counted from now (proc_pid_clear_refs(5)). */
const forgetPeak = (stack: Stack) => writeFileSync(`/proc/${stack.serverPid}/clear_refs`, "5");

/** What PR `number` takes in its repo's store, in KB. It has to be kept whole. */
function disk(stack: Stack, number: number): number {
  // The store of the one repo that has the PR: the others hold none by that number.
  const dir = join(stack.data, "repos");
  const scratch = join(stack.data, "pull-disk.db");
  let [bytes, whole] = [0, false];
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".db"))) {
    const r = spawnSync(join(stack.build.bin, "fake-github"), ["pull-disk", "--db", join(dir, f), "--dir", scratch, "--number", String(number)], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`measuring PR ${number} in ${f}: ${r.stderr}`);
    const [n, kept] = r.stdout.trim().split(" ");
    if (Number(n) > bytes) [bytes, whole] = [Number(n), kept === "whole"];
  }
  rmSync(scratch, { force: true });
  if (bytes === 0) throw new Error(`no repo store holds PR ${number}`);
  if (!whole) throw new Error(`PR ${number} isn't kept whole yet`);
  return bytes / 1024;
}

/**
 * A probe measured once, in the first round. The later rounds come after the 20 users': by then
 * beghu has grown to serve them, and each push made meanwhile has put a short commit in the place
 * of one of PR 191's 250.
 */
function inFirstRound(name: string, gates: string[], measure: () => Promise<Sample>): Probe {
  let sample: Sample | null = null;
  return { name, gates, sample: async () => (sample ??= await measure()) };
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
  type Part = "head" | "code";
  const ready: { number: number; parts: string[]; at: number }[] = [];
  await s.stream(abort.signal, (event, data, at) => {
    if (event === "pull") ready.push({ ...(JSON.parse(data) as { number: number; parts: string[] }), at });
  });

  /**
   * A push to PR `number`, until its new facts are ready (`head`: its totals and files), or its new
   * first screen's code: ms from its webhook's arrival.
   */
  const push = async (number: number, part: Part = "head"): Promise<number> => {
    const [heard, told] = [stack.deliveries.length, ready.length];
    await control(stack, "POST", "/push", { repo: REPO, number });
    for (const until = Date.now() + 60_000; Date.now() < until; await sleep(5)) {
      const done = ready.slice(told).find((r) => r.number === number && r.parts.includes(part));
      if (!done) continue;
      const came = stack.deliveries.slice(heard).find((d) => d.event === "pull_request" && (JSON.parse(d.body) as { number?: number }).number === number);
      if (!came) throw new Error(`PR ${number} was read with no webhook of its push`);
      return done.at - came.at;
    }
    throw new Error(`PR ${number}'s ${part} wasn't read within 60 s of its push`);
  };

  const select = async (number: number): Promise<void> => {
    const a = await s.post(`/api/${REPO}/pulls/${number}/select`, {});
    if (a.status !== 204) throw new Error(`selecting: ${a.status} ${a.body.toString().slice(0, 200)}`);
  };

  /** Fake GitHub's git as slow as GitHub's while `measure` runs. */
  const atGitHubsPace = async <T>(measure: () => Promise<T>): Promise<T> => {
    await quiet(stack);
    await control(stack, "POST", "/faults/latency", { endpoint: "/*/*/git-upload-pack", ms: GIT_MS });
    try {
      return await measure();
    } finally {
      await control(stack, "DELETE", "/faults");
    }
  };

  /**
   * The diff of a file beghu hasn't read, asked for: its wait less GitHub's time, and the git requests
   * chained in it. What Fake GitHub takes to make an answer is GitHub's too: half a second for 17.6 MB,
   * and as much again for a small one while it answers a sweep's GraphQL.
   */
  const fetched = (path: string) =>
    atGitHubsPace(async () => {
      const before = await git(stack);
      const a = await s.get(path);
      if (a.status !== 200) throw new Error(`${path}: ${a.status} ${a.body.toString().slice(0, 200)}`);
      const now = await git(stack);
      const n = now.n - before.n;
      if (n === 0) throw new Error(`${path}: beghu had it already`);
      const made = now.ms - before.ms;
      const ms = a.ms - n * GIT_MS - made;
      return { ms, git: n, evidence: `${ms.toFixed(1)} ms of ${a.ms.toFixed(1)}: ${n} × ${GIT_MS} ms of latency, and ${made.toFixed(1)} ms at Fake GitHub, for ${path}` };
    });

  const pushed = (name: string, number: number, timed: boolean): Probe => ({
    name,
    gates: [`${name}.requests`, ...(timed ? [`${name}.ready.ms`] : [])],
    async sample(): Promise<Sample> {
      await quiet(stack);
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
      name: "sync.push-code",
      gates: ["sync.push-code.ms", "sync.push-code.git"],
      async sample(): Promise<Sample> {
        return atGitHubsPace(async () => {
          const before = await gitCalls(stack);
          const ms = await push(TYPICAL, "code");
          const git = (await gitCalls(stack)) - before;
          return { values: { "sync.push-code.ms": ms - git * GIT_MS, "sync.push-code.git": git } };
        });
      },
    },
    // Before anyone selects PR 191, which has beghu read all of it: its last files, one after another.
    inFirstRound("sync.file", ["sync.file.ms", "sync.file.git"], async () => {
      const p = await pullFiles(s, REPO, LARGE);
      if (!p) throw new Error(`beghu serves no diffs of PR ${LARGE}`);
      const first = new Set<PullFile>(firstScreen(p));
      const some = p.files.filter((f) => !first.has(f) && p.diff(f) !== undefined && linesOf(f) >= 50 && linesOf(f) <= 500).slice(-5);
      const all = [];
      for (const f of some) all.push(await fetched(p.diff(f)!));
      return {
        values: { "sync.file.ms": median(all.map((x) => x.ms)), "sync.file.git": Math.max(...all.map((x) => x.git)) },
        evidence: { "sync.file.ms": all.map((x) => x.evidence) },
      };
    }),
    {
      name: "sync.select",
      gates: ["sync.select.requests"],
      async sample(): Promise<Sample> {
        await quiet(stack);
        const before = await calls(stack);
        await select(TYPICAL);
        const { n, each } = await askedSince(stack, before);
        return { values: { "sync.select.requests": n }, evidence: { "sync.select.requests": each } };
      },
    },
    inFirstRound("sync.disk", ["sync.disk.kb", "sync.disk-large.kb"], async () => {
      // Selecting a PR has all of its files kept, not its first screen's alone.
      for (const number of [TYPICAL, LARGE]) {
        await select(number);
        await quiet(stack);
      }
      return { values: { "sync.disk.kb": disk(stack, TYPICAL), "sync.disk-large.kb": disk(stack, LARGE) } };
    }),
    inFirstRound("sync.memory", ["sync.memory.mb"], async () => {
      await push(LARGE);
      return { values: { "sync.memory.mb": resident(stack, "VmHWM") - idle } };
    }),
    // Last: its peak would be the other's.
    inFirstRound("sync.file-huge", ["sync.file-huge.ms", "sync.file-huge.git", "sync.file-huge.mb"], async () => {
      const p = await pullFiles(s, REPO, HUGE);
      const file = p?.files.find((f) => f.path.endsWith("readings.json"));
      if (!p || !file) throw new Error(`PR ${HUGE} has no readings.json`);
      const before = resident(stack, "VmRSS");
      forgetPeak(stack);
      const { ms, git, evidence } = await fetched(p.diff(file)!);
      return {
        values: { "sync.file-huge.ms": ms, "sync.file-huge.git": git, "sync.file-huge.mb": resident(stack, "VmHWM") - before },
        evidence: { "sync.file-huge.ms": [evidence] },
      };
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
