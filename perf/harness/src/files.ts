// Files, the PR view's first tab (#263), in the browser suite: a PR's diffs one file at a time.
// `P` in the panel after a rest on the PR to its first file's rows, and `J` on to the next, both
// loaded ahead; a click on a file far down PR 191's list, and on its largest, each read from
// beghu; a link to a file in an empty browser; and the long tasks while the largest is scrolled and while
// `J` is held over 40 files.
import type { CDPSession } from "playwright-core";
import { act, canvasOnly, depth, network, outcome, quiet, VIEWPORT, watchApi, type BrowserCtx } from "./browser.ts";
import { probe, type Check } from "./probe.ts";
import { colouredAtTop, largestOf, linesOf, pullFiles, type PullFile, type PullFiles } from "./pullFiles.ts";
import { STATE_PRS } from "./stack.ts";
import type { Probe, Sample } from "./suite.ts";
import { sleep } from "./stats.ts";

/** A rest on a file, after which the ones next to it load (web/src/pr-view/files/Files.tsx, `REST_MS`), and their answers. */
const RESTED_MS = 500;
const HELD_FILES = 40;
/** A held key's repeats. */
const REPEAT_MS = 33;

export function filesProbes(c: BrowserCtx): Probe[] {
  const { repo, large, typical } = STATE_PRS;
  const read = new Map<number, Promise<PullFiles | undefined>>();
  /** A PR's files, read once; undefined on a build from before Files, whose gates go unmeasured. */
  const filesOf = (number: number) => {
    if (!read.has(number)) read.set(number, pullFiles(c.session, repo, number));
    return read.get(number)!;
  };
  const url = (number: number, file?: string) => `/${repo}/pull/${number}/view?tab=files${file === undefined ? "" : `&file=${encodeURIComponent(file)}`}`;
  /** The file's rows are in the page, in their colours: a frame with plain text isn't finished (#264). */
  const shown = async (p: PullFiles, file: PullFile): Promise<Check> => {
    const diff = (await c.session.get(p.diff(file)!)).body.toString();
    return { kind: "file", path: file.path, coloured: colouredAtTop(diff) };
  };

  /** A tab in the warm app on `file`, at rest. */
  const at = async (number: number, p: PullFiles, file: PullFile) => {
    const check = await shown(p, file);
    const page = await c.warm.newPage();
    const api = watchApi(page);
    await page.goto(url(number, file.path));
    await page.evaluate((k) => window.__perf.arm(k), check);
    await outcome(page, 120_000);
    await quiet(api, RESTED_MS);
    return { page, api };
  };

  /** A click on `to` in PR 191's list from a file near it but not next to it, its diff read from beghu: ms to its rows. */
  const click = async (p: PullFiles, to: PullFile): Promise<number> => {
    const i = p.files.indexOf(to);
    const from = p.files.slice(Math.max(0, i - 12), i - 4).findLast((f) => p.diff(f) !== undefined) ?? p.files.slice(i + 5).find((f) => p.diff(f) !== undefined)!;
    const check = await shown(p, to);
    const { page } = await at(large, p, from);
    try {
      // Neither the browser's cache nor the tab has it.
      const cdp: CDPSession = await c.warm.newCDPSession(page);
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      const row = page.locator(`[data-perf="files-file"][data-path="${to.path}"]`);
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      const r = await act(page, check, async () => {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 1 });
        await page.mouse.down();
        await page.mouse.up();
      });
      return r.ms;
    } finally {
      await page.close();
    }
  };

  let coldCounted = false;
  let far = 0;
  return [
    {
      name: "browser.files-open",
      gates: ["browser.files-open.ms", "browser.files-next.ms"],
      async sample(): Promise<Sample> {
        const p = await filesOf(typical);
        if (!p) return { values: {} };
        const [first, second] = [await shown(p, p.files[0]!), await shown(p, p.files[1]!)];
        const page = await c.warm.newPage();
        try {
          const api = watchApi(page);
          await page.goto(`/${repo}/pull/${typical}`);
          await page.locator('[data-perf="open-pr-view"]').waitFor({ timeout: 60_000 });
          await quiet(api, RESTED_MS);
          const before = api.length;
          const opened = await act(page, first, () => page.keyboard.press("p"));
          const asked = api.slice(before).map((r) => r.url);
          await quiet(api, RESTED_MS);
          const next = await act(page, second, () => page.keyboard.press("j"));
          return {
            values: { "browser.files-open.ms": opened.ms, "browser.files-next.ms": next.ms },
            // All it needs is here by then. A slow one that asked for something says for what.
            evidence: { "browser.files-open.ms": [`${opened.ms.toFixed(1)} ms, having asked for ${asked.join(", ") || "nothing"}`] },
          };
        } finally {
          await page.close();
        }
      },
    },
    {
      name: "browser.files-far",
      gates: ["browser.files-far.ms"],
      async sample(): Promise<Sample> {
        const p = await filesOf(large);
        if (!p) return { values: {} };
        // Another each time, of an ordinary size.
        const some = p.files.slice(150).filter((f) => p.diff(f) !== undefined && linesOf(f) >= 50 && linesOf(f) <= 500);
        const to = some[(far++ * 7) % some.length]!;
        return { values: { "browser.files-far.ms": await click(p, to) }, evidence: { "browser.files-far.ms": [`${to.path}, ${linesOf(to)} changed lines`] } };
      },
    },
    {
      name: "browser.files-largest",
      gates: ["browser.files-largest.ms", "browser.files-scroll.long-tasks"],
      async sample(): Promise<Sample> {
        const p = await filesOf(large);
        if (!p) return { values: {} };
        const to = largestOf(p);
        const ms = await click(p, to);
        const { page } = await at(large, p, to);
        try {
          const pane = (await page.locator('[data-perf="file-pane"]').boundingBox())!;
          await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
          await page.evaluate(() => window.__perf.startFrames());
          for (let i = 0; i < 60; i++) {
            await page.mouse.wheel(0, 900);
            await sleep(16);
          }
          await sleep(300);
          const f = await page.evaluate(() => window.__perf.stopFrames());
          return {
            values: { "browser.files-largest.ms": ms, "browser.files-scroll.long-tasks": f.longTasks.length },
            evidence: {
              "browser.files-largest.ms": [`${to.path}, ${linesOf(to)} changed lines`],
              "browser.files-scroll.long-tasks": f.longTasks.map((d) => `${Math.round(d)} ms`),
            },
          };
        } finally {
          await page.close();
        }
      },
    },
    {
      name: "browser.files-held",
      gates: ["browser.files-held.long-tasks"],
      async sample(): Promise<Sample> {
        const p = await filesOf(large);
        if (!p) return { values: {} };
        const { page } = await at(large, p, p.files[0]!);
        try {
          await page.evaluate(() => window.__perf.startFrames());
          for (let i = 0; i < HELD_FILES; i++) {
            await page.keyboard.down("j");
            await sleep(REPEAT_MS);
          }
          await page.keyboard.up("j");
          const last = p.files[HELD_FILES]!;
          await page.locator(`[data-perf="file-page"][data-path="${last.path}"]:not([data-state="loading"])`).waitFor();
          await sleep(200);
          const f = await page.evaluate(() => window.__perf.stopFrames());
          return { values: { "browser.files-held.long-tasks": f.longTasks.length }, evidence: { "browser.files-held.long-tasks": f.longTasks.map((d) => `${Math.round(d)} ms`) } };
        } finally {
          await page.close();
        }
      },
    },
    {
      name: "browser.files-cold",
      gates: ["browser.files-cold.ms", "browser.files-cold.depth", "browser.files-cold.canvas-chunks"],
      async sample(): Promise<Sample> {
        const p = await filesOf(typical);
        if (!p) return { values: {} };
        const to = p.files[2]!;
        const check = await shown(p, to);
        const ctx = await c.browser.newContext({ viewport: VIEWPORT, baseURL: c.stack.url, storageState: c.state });
        try {
          await ctx.addInitScript(probe, check);
          const page = await ctx.newPage();
          const reqs = await network(await ctx.newCDPSession(page));
          const api = watchApi(page);
          await page.goto(url(typical, to.path));
          const done = await outcome(page);
          const values: Record<string, number> = { "browser.files-cold.ms": done.t };
          const evidence: Record<string, string[]> = {};
          if (!coldCounted) {
            // Nothing drawn waits on the word to beghu that the PR is open, nor on the stream's
            // reset, which reads the PR's detail again: by its id, which only the first read
            // (`/api/at/…`) could tell.
            const d = depth(reqs, done.date, (u) => !u.endsWith("/select") && !/\/api\/issues\/\d+$/.test(u));
            values["browser.files-cold.depth"] = d.depth;
            evidence["browser.files-cold.depth"] = [d.chain.join(" → ")];
            await quiet(api, RESTED_MS);
            const canvas = canvasOnly(c.stack.build.web);
            if (canvas.length === 0) throw new Error("the build's manifest has no chunk of the canvas's own");
            const came = [...new Set([...reqs.values()].map((r) => new URL(r.url).pathname))].filter((u) => canvas.includes(u));
            values["browser.files-cold.canvas-chunks"] = came.length;
            evidence["browser.files-cold.canvas-chunks"] = came;
            coldCounted = true;
          }
          return { values, evidence };
        } finally {
          await ctx.close();
        }
      },
    },
  ];
}
