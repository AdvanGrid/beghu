// One file's diff, the whole of the pane beside the list: its bar, its rows (window.ts draws the
// few in sight), and the way on to the next file at its end. A page is of the two blobs it was
// opened with: a push that changes the file leaves it, and its bar says so.
//
// What a file's code says is anyone's, so it goes in as text and nothing else.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, flush, For, Match, onSettled, Show, Switch, untrack, type Element } from "solid-js";
import { SessionEnded, signIn } from "../../api";
import type { At } from "../../at";
import { Cap } from "../../Cap";
import type { PullFile } from "../../bindings/PullFile";
import type { PullFileDiff } from "../../bindings/PullFileDiff";
import type { PullFileLines } from "../../bindings/PullFileLines";
import type { PullFilePlain } from "../../bindings/PullFilePlain";
import type { PullFileSizes } from "../../bindings/PullFileSizes";
import { cx, cxTable } from "../../cx";
import { touch } from "../../keys";
import { filesView } from "../../layout.stylex";
import { colouredOf, diffOf, diffUrl, plainOf, sidesOf } from "../../pull/diffs";
import { createWaiting } from "../../pull/Facts";
import { diffAt, FileMark } from "../../pull/file";
import { Lines, many, whyFailed } from "../../pull/parts";
import { fetchOf, forgetFileFetch } from "../../selecting";
import { colors, fonts } from "../../tokens.stylex";
import { createBlob, type Blob, type Rest } from "./blob";
import { codeOf } from "./code";
import { heldOf, selected, type Copies } from "./copying";
import { isLine, Sheet, type Change, type LineRow, type Row } from "./sheet";
import { createWindow, ROW } from "./window";

/** A file opened: another opening of the same file is another page. */
export interface Opened {
  file: PullFile;
  /** Its diff's version, unless beghu can't read the PR's code, or hasn't yet. */
  version: string | undefined;
  /** Where it opens: at its first change or its last, for `N`, or at a line. Else at its top. */
  land?: "first" | "last";
  line?: string;
}

export interface PageProps {
  at: At;
  opened: Opened;
  /** Its place among the PR's files, from 1 (0 once a push took it out), and how many there are. */
  i: number;
  of: number;
  previous?: string;
  next?: string;
  /** What the PR has the file as now isn't what's open. */
  changed: "changed" | "gone" | undefined;
  /** beghu can't read this repo's code, so there's no diff. */
  missing: boolean;
  shown: boolean;
  step: (by: 1 | -1, land?: "first" | "last") => void;
  reload: () => void;
  /** The line the address has. */
  setLine: (line: string | undefined) => void;
  /** Says `text` to a screen reader. */
  say: (text: string) => void;
  /** Files' copies, this page's among them. */
  copies: Copies;
}

/** The gaps opened in each file, by its diff's address: open until the page is loaded again. */
const openGaps = new Map<string, ReadonlySet<number>>();
/** How long a file may take before the pane says what it waits for. */
const SLOW_MS = 500;
/** Rows over a change `N` goes to. */
const ABOVE = 3;

export function Page(props: PageProps) {
  const { at, opened } = untrack(() => ({ at: props.at, opened: props.opened }));
  const { file, version } = opened;
  const plain = plainOf(file);
  const url = version === undefined ? "" : diffUrl(at, file, version);

  // ---- The diff ---------------------------------------------------------------------------------

  // Here already, if it was preloaded: the page's first frame has its rows.
  const first = version === undefined || plain ? undefined : diffOf(at, file, version);
  const [diff, setDiff] = createSignal(first instanceof Promise ? undefined : first);
  const [failed, setFailed] = createSignal<unknown>();
  const [slow, setSlow] = createSignal(false);
  let waits: ReturnType<typeof setTimeout> | undefined;
  /** A moved file whose lines are all as they were shows them once asked to. */
  const [asked, setAsked] = createSignal(!plain);
  const wait = (got: Promise<PullFileDiff>) => {
    waits = setTimeout(() => setSlow(true), SLOW_MS);
    const done = () => {
      clearTimeout(waits);
      setSlow(false);
      forgetFileFetch(at, file.path);
    };
    got.then(
      (d) => (done(), setDiff(() => d), colour()),
      (e: unknown) => (done(), e instanceof SessionEnded ? signIn() : setFailed(() => e)),
    );
  };
  // One that came without its colours takes them where it is, when they come.
  const colour = () => void colouredOf(at, file, version!)?.then((d) => (setDiff(() => d), flush(), untrack(blobs).now?.recolour())).catch(() => undefined);
  if (first instanceof Promise) wait(first);
  else if (first) onSettled(colour);
  const read = () => {
    setFailed(undefined);
    const got = diffOf(at, file, version!);
    if (got instanceof Promise) wait(got);
    else (setDiff(() => got), colour());
  };
  onSettled(() => () => clearTimeout(waits));

  // ---- Its rows ---------------------------------------------------------------------------------

  const lines = () => {
    const d = diff();
    return d?.kind === "lines" ? d : undefined;
  };
  const [open, setOpen] = createSignal<ReadonlySet<number>>(openGaps.get(url) ?? new Set());
  const openNow = (parts: ReadonlySet<number>) => {
    openGaps.set(url, parts);
    setOpen(parts);
  };
  const sheet = createMemo(() => {
    const d = lines();
    return d && new Sheet(d, open());
  });
  const sides = sidesOf(file);
  /** What its lines are asked for as: nothing while its colours aren't here, or if it has none. */
  const as = () => {
    const d = lines();
    return d && !d.pending && !d.plain && file.lang ? { lang: file.lang, version: version! } : undefined;
  };
  const blobs = createMemo((was?: { old?: Blob; now?: Blob }) => {
    const d = lines();
    // Its colours came: the same lines.
    if (!d || was?.old || was?.now) return was ?? {};
    const side = (sha: string | undefined, long: number, old: boolean) => (sha ? createBlob(at, sha, long, d.cut?.filter((c) => (c.old ?? false) === old), as) : undefined);
    return { old: side(sides.old, d.old_lines, true), now: side(sides.new, d.new_lines, false) };
  });

  let pane!: HTMLDivElement;
  let box: HTMLDivElement | undefined;
  const [pins, setPins] = createSignal<readonly number[]>([]);
  const win = createWindow({
    count: () => sheet()?.count ?? 0,
    scroller: () => pane,
    pinned: () => {
      const now = sheet();
      return now ? pins().map((k) => now.indexOf(k)) : [];
    },
  });
  /** A row where it is: the same object for as long as it's there, so a scroll draws only new ones. */
  type Drawn = { key: number; i: number; row: Row };
  let was = new Map<number, Drawn>();
  const drawn = createMemo((): Drawn[] => {
    const now = sheet();
    const next = new Map<number, Drawn>();
    if (now) {
      for (const i of win.rows()) {
        if (i >= now.count) continue;
        const key = now.key(i);
        const before = was.get(key);
        next.set(key, before?.i === i ? before : { key, i, row: now.row(i) });
      }
    }
    was = next;
    return [...next.values()];
  });

  // The lines of an opened gap, as the window reaches them: at once, and in a scroll a few times a second.
  let nextWant = 0;
  let wanting: ReturnType<typeof setTimeout> | undefined;
  const want = () => {
    nextWant = performance.now() + 80;
    const now = untrack(blobs).now;
    const lack = untrack(drawn).flatMap(({ row }) => (isLine(row) && row.text === undefined && untrack(() => now?.line(row.new!)) === undefined ? [row.new!] : []));
    if (lack.length > 0) void now?.want(Math.min(...lack), Math.min(Math.max(...lack) + 200, untrack(lines)!.new_lines)).catch(() => undefined);
  };
  createEffect(drawn, (rows) => {
    if (!rows.some(({ row }) => isLine(row) && row.text === undefined)) return;
    clearTimeout(wanting);
    wanting = setTimeout(want, Math.max(0, nextWant - performance.now()));
  });
  onSettled(() => () => clearTimeout(wanting));

  // ---- Moving around ----------------------------------------------------------------------------

  /** The change `N` went to last, by its first row's key; and the line the address has. */
  const [here, setHere] = createSignal<number>();
  const [line, setLine] = createSignal(opened.line);
  const land = (c: Change) => {
    const now = untrack(sheet)!;
    setHere(now.key(c.row));
    win.to(c.row, ABOVE * ROW);
    const r = now.row(c.row) as LineRow;
    untrack(() => props.say)(`Change ${now.changes.indexOf(c) + 1} of ${now.changes.length}, ${sayOf(r)}`);
  };
  const change = (by: 1 | -1) => {
    // Until its rows are here there's no telling what's next.
    if (untrack(() => version !== undefined && asked() && !diff() && failed() === undefined)) return;
    const now = untrack(sheet);
    const all = now?.changes ?? [];
    const key = untrack(here);
    const under = key === undefined ? -1 : win.under(now!.indexOf(key));
    let to: number;
    if (key !== undefined && under >= 0 && under < pane.clientHeight) to = all.findIndex((c) => now!.key(c.row) === key) + by;
    else if (by > 0) to = all.findIndex((c) => c.row >= win.first());
    else to = all.findLastIndex((c) => c.row < win.first());
    const c = all[to];
    if (c) land(c);
    else untrack(() => props.step)(by, by > 0 ? "first" : "last");
  };
  /** Gives the focus to `to` if what had it went, as a button that was pressed does with what it did. */
  const refocus = (to: HTMLElement = pane) => {
    if (document.activeElement === null || document.activeElement === document.body) to.focus({ preventScroll: true });
  };
  const toPane = () => {
    flush();
    refocus();
  };
  /** Changes what's open, the row at the pane's top kept where it is. */
  const steady = (parts: ReadonlySet<number>) => {
    const now = untrack(sheet);
    const first = now && now.count > 0 ? Math.min(win.first(), now.count - 1) : undefined;
    const key = first === undefined ? undefined : now!.key(first);
    const under = first === undefined ? 0 : win.under(first);
    openNow(parts);
    flush();
    if (key !== undefined && pane.scrollTop > 0) win.to(untrack(sheet)!.indexOf(key), under);
  };
  const wholeFile = () => {
    const now = untrack(sheet);
    if (now && now.gaps.length > 0) steady(now.closed > 0 ? new Set(now.gaps) : new Set());
  };
  /** Opens a gap or closes it. Its row is another then, and has the focus if `button`, the one clicked, had it. */
  const toggleGap = (part: number, button: HTMLElement) => {
    const focused = document.activeElement === button;
    const parts = new Set(untrack(open));
    if (!parts.delete(part)) parts.add(part);
    openNow(parts);
    if (!focused) return;
    flush();
    box?.querySelector<HTMLElement>(`[data-part="${part}"]`)?.focus({ preventScroll: true });
  };
  /** Shows the line `to` names (`R120`, `L120`), its gap opened if it's in one. */
  const showLine = (to: string) => {
    const m = /^([LR])(\d+)$/.exec(to);
    const find = () => (m ? untrack(sheet)!.find(m[1] === "L", Number(m[2])) : undefined);
    let found = find();
    if (found && "gap" in found) {
      openNow(new Set([...untrack(open), found.gap]));
      flush();
      found = find();
    }
    if (found && "row" in found) win.to(found.row, pane.clientHeight / 3);
  };
  let landed = false;
  createEffect(sheet, (now) => {
    if (!now || landed) return;
    landed = true;
    const c = opened.land && (opened.land === "first" ? now.changes[0] : now.changes.at(-1));
    // Out of the effect, where `flush` does nothing, and before the frame.
    queueMicrotask(() => {
      if (opened.line !== undefined) showLine(opened.line);
      else if (c) land(c);
    });
  });
  const pick = (to: string) => {
    const next = untrack(line) === to ? undefined : to;
    setLine(next);
    untrack(() => props.setLine)(next);
  };
  // ---- Selecting and copying ----------------------------------------------------------------------

  onSettled(() => {
    const pin = () => {
      const s = box && selected(box);
      const keys = s ? [s.from, s.to].flatMap((e) => (typeof e === "string" ? [] : [e.key])) : [];
      setPins((now) => (now.join() === keys.join() ? now : keys));
    };
    const onCopy = (e: ClipboardEvent) => {
      const now = untrack(sheet);
      if (!now || !box || !untrack(() => props.shown) || e.defaultPrevented) return;
      const { old, now: is } = untrack(blobs);
      props.copies.take(e, { box, sheet: now, old, now: is });
    };
    document.addEventListener("selectionchange", pin);
    document.addEventListener("copy", onCopy);
    // The last page took the focus with it as it went; the keys that scroll need it here.
    if (untrack(() => props.shown)) refocus();
    return () => {
      document.removeEventListener("selectionchange", pin);
      document.removeEventListener("copy", onCopy);
    };
  });

  const github = diffAt(
    () => at,
    () => file.path,
  );
  const placeholder = () => asked() && (version === undefined || (!diff() && failed() === undefined)) && !props.missing;
  const width = createMemo(() => sheet()?.width() ?? 0);

  return (
    <div {...stylex.attrs(s.page)} data-perf="file-page" data-path={file.path} data-state={sheet() ? "rows" : placeholder() ? "loading" : failed() !== undefined ? "failed" : "said"}>
      <Show when={props.shown}>
        <Keys change={change} wholeFile={wholeFile} github={() => window.open(untrack(github), "_blank", "noopener")} gaps={(sheet()?.gaps.length ?? 0) > 0} />
      </Show>
      <div {...stylex.attrs(s.bar)} data-perf="file-bar">
        <FileMark status={file.status} />
        <Path file={file} />
        <Lines of={file} />
        <Show when={file.modes && !plain}>
          <span {...stylex.attrs(s.quiet)}>{modeOf(file)}</span>
        </Show>
        <Show when={props.changed}>
          {(how) => (
            <span role="status" {...stylex.attrs(s.changed)} data-perf="file-changed">
              {how() === "gone" ? "The PR doesn't change this file any more" : "This file changed"} ·{" "}
              <button type="button" {...stylex.attrs(s.link)} onClick={() => props.reload()}>
                {how() === "gone" ? "Go on" : "Reload it"}
              </button>
            </span>
          )}
        </Show>
        <Show when={lines()?.plain}>
          {(why) => (
            <span {...stylex.attrs(s.quiet)} data-perf="file-plain">
              No colours: {NO_COLOURS[why()]}
            </span>
          )}
        </Show>
        <span {...stylex.attrs(s.grow)} />
        <Show when={(sheet()?.gaps.length ?? 0) > 0}>
          <button type="button" {...stylex.attrs(s.button, sheet()?.closed === 0 && s.on)} aria-pressed={sheet()?.closed === 0 ? "true" : "false"} data-perf="whole-file" onClick={wholeFile}>
            Whole file <Cap action="wholeFile" />
          </button>
        </Show>
        <a href={github()} target="_blank" rel="noreferrer external" {...stylex.attrs(s.link)} data-perf="file-on-github">
          GitHub ↗
        </a>
        <span {...stylex.attrs(s.pager)}>
          <button type="button" {...stylex.attrs(s.turn)} disabled={props.previous === undefined} aria-label="Previous file" title={props.previous} data-perf="file-previous" onClick={() => props.step(-1)}>
            ‹
          </button>
          <span {...stylex.attrs(s.quiet)} data-perf="file-place">
            {props.i || "–"} of {props.of.toLocaleString("en")}
          </span>
          <button type="button" {...stylex.attrs(s.turn)} disabled={props.next === undefined} aria-label="Next file" title={props.next} data-perf="file-next" onClick={() => props.step(1)}>
            ›
          </button>
        </span>
      </div>
      <div ref={pane} tabindex={0} role="region" aria-label={`Diff of ${file.path}`} {...stylex.attrs(s.pane)} data-perf="file-pane">
        <Show when={props.missing}>
          <Said>
            <a href={github()} target="_blank" rel="noreferrer external" {...stylex.attrs(s.link)} data-perf="diff-on-github">
              See this file's diff on GitHub ↗
            </a>
          </Said>
        </Show>
        <Show when={plain && !asked() && !props.missing}>
          <Said>
            <Switch fallback={plain?.is === "too_many" ? `${plain.lines.toLocaleString("en")} changed lines, too many to show` : modeOf(file)}>
              <Match when={plain?.is === "submodule"}>
                <Submodule file={file} />
              </Match>
              <Match when={plain?.is === "same" && plain.moved}>
                This file {file.status === "copied" ? "is a copy" : "moved"}. Nothing in it changed.{file.modes ? ` ${modeOf(file)}.` : ""}{" "}
                <Show when={version !== undefined}>
                  <button
                    type="button"
                    {...stylex.attrs(s.link)}
                    data-perf="show-moved"
                    onClick={() => {
                      setAsked(true);
                      openNow(new Set([0]));
                      read();
                      toPane();
                    }}
                  >
                    Show it
                  </button>
                </Show>
              </Match>
            </Switch>
          </Said>
        </Show>
        <Show when={placeholder()}>
          <div {...stylex.attrs(s.blank)} aria-busy="true" data-perf="file-blank" style={{ "--h": `${Math.min(file.additions + file.deletions + 2 * ABOVE, 100_000) * ROW}px` }}>
            <Show when={slow() || version === undefined}>
              <Waits at={at} path={file.path} />
            </Show>
          </div>
        </Show>
        <Show when={failed() !== undefined}>
          <Said alert>
            Couldn't load this file's diff: {whyFailed(failed())} ·{" "}
            <button type="button" {...stylex.attrs(s.link)} data-perf="file-retry" onClick={() => (read(), toPane())}>
              Retry
            </button>
          </Said>
        </Show>
        <Show when={diff()}>
          {(d) => (
            <Show when={d().kind !== "lines"}>
              <Said>{saidOf(d() as Extract<PullFileDiff, PullFileSizes>)}</Said>
            </Show>
          )}
        </Show>
        <Show when={sheet()}>
          {(now) => (
            <div
              ref={box}
              role="table"
              aria-label={`Diff of ${file.path}`}
              aria-rowcount={now().count}
              {...stylex.attrs(s.rows)}
              data-perf="file-rows"
              data-rows={String(now().count)}
              style={{ "--h": `${win.height()}px`, "--cols": String(width()), "--number": `${numberWidth(lines())}px`, "--shift": `${win.shift()}px` }}
              onClick={(e) => {
                const n = (e.target as HTMLElement).closest<HTMLElement>("[data-line]")?.dataset.line;
                if (n) pick(n);
              }}
            >
              <For each={drawn()} keyed={(d) => d.key}>
                {(d) => <RowOf d={d()} />}
              </For>
            </div>
          )}
        </Show>
        <Show when={!placeholder()}>
          <div {...stylex.attrs(s.end)} data-perf="file-end">
            <Turn to={props.previous} by={-1} />
            <span {...stylex.attrs(s.quiet)}>
              End of file {props.i || "–"} of {props.of.toLocaleString("en")}
            </span>
            <Turn to={props.next} by={1} />
          </div>
        </Show>
      </div>
      <Show when={props.copies.note()}>
        {(text) => (
          <p role="status" {...stylex.attrs(s.note)} data-perf="copy-note">
            {text()}
          </p>
        )}
      </Show>
      <Show when={blobs().now?.failed() !== undefined}>
        <p role="alert" {...stylex.attrs(s.note)} data-perf="lines-failed">
          Couldn't load some of these lines ·{" "}
          <button type="button" {...stylex.attrs(s.link)} onClick={want}>
            Retry
          </button>
        </p>
      </Show>
    </div>
  );

  function Turn(own: { to: string | undefined; by: 1 | -1 }) {
    return (
      <Show when={own.to} fallback={<span />}>
        {(to) => (
          <button type="button" {...stylex.attrs(s.button)} title={to()} data-perf={own.by < 0 ? "end-previous" : "end-next"} onClick={() => props.step(own.by)}>
            {own.by < 0 ? "‹ " : ""}
            <span {...stylex.attrs(s.to)}>{to().slice(to().lastIndexOf("/") + 1)}</span>
            {own.by < 0 ? "" : " ›"} <Cap action={own.by < 0 ? "previousFile" : "nextFile"} />
          </button>
        )}
      </Show>
    );
  }

  /** What a row reads of the diff's colours: once, unless they're still to come. */
  function late<T>(read: () => T): () => T {
    if (untrack(lines)?.pending) return read;
    const now = untrack(read);
    return () => now;
  }

  // A row's effects are its own: what a key names never changes, only its place, its marks and,
  // in an opened gap, its text.
  function RowOf(own: { d: Drawn }) {
    const { row, key } = untrack(() => own.d);
    const y = () => `${own.d.i * ROW}px`;
    if (!isLine(row)) {
      const text = many(row.n, "unchanged line");
      const name = late(() => (row.kind === "gap" ? sheet()?.name(row.part) : undefined));
      return (
        <div role="row" aria-rowindex={own.d.i + 1} data-key={key} data-perf={row.kind} class={GAP} style={{ "--y": y() }}>
          <span role="cell" class={GAP_CELL}>
            <button type="button" class={GAP_BUTTON} data-part={row.part} aria-expanded={row.kind === "hide" ? "true" : "false"} onClick={(e) => toggleGap(row.part, e.currentTarget)}>
              {row.kind === "gap" ? `▾ ${text}` : `▴ Hide ${row.n === 1 ? "this" : "these"} ${text}`}
              <Show when={name()}>
                {(name) => (
                  <>
                    {" "}
                    · <span class={NAME}>{name()}</span>
                  </>
                )}
              </Show>
            </button>
          </span>
        </div>
      );
    }
    const removed = row.kind === "removed";
    const tinted = row.kind === "same" ? 0 : 1;
    const blob = () => (removed ? blobs().old : blobs().now);
    const n = removed ? row.old! : row.new!;
    const [l, r] = [row.old === undefined ? undefined : `L${row.old}`, row.new === undefined ? undefined : `R${row.new}`];
    const marked = () => line() !== undefined && (line() === l || line() === r);
    const look = () => KIND[row.kind] + (marked() ? 3 : 0) + (here() === key ? 6 : 0);
    const text = () => row.text ?? blob()?.line(n);
    const word = row.text === undefined ? () => blob()?.word(n) : late(() => sheet()?.word(key));
    const rest = (): Rest | undefined => blob()?.rest(n);
    const of = untrack(lines);
    const bare = (removed ? n === of?.old_lines && of.old_bare : n === of?.new_lines && of.new_bare) ?? false;
    return (
      <div role="row" aria-rowindex={own.d.i + 1} data-key={key} data-perf="line" data-kind={row.kind} data-here={here() === key ? "" : undefined} data-marked={marked() ? "" : undefined} class={LINE[look()]} style={{ "--y": y() }}>
        <span role="rowheader" aria-label={sayOf(row)} class={HEAD[look()]}>
          <span class={NUMBER[tinted]} data-line={l}>
            {row.old}
          </span>
          <span class={NUMBER[tinted]} data-line={r}>
            {row.new}
          </span>
          <span class={SIGN[tinted]}>{row.kind === "added" ? "+" : removed ? "−" : " "}</span>
        </span>
        <span role="cell" class={TEXT}>
          <span data-text="">
            {codeOf(text(), word())}
            {rest()?.text}
          </span>
          <Show when={rest()?.more}>
            {(more) => (
              <button
                type="button"
                class={MORE}
                data-perf="line-more"
                onClick={(e) => {
                  const b = e.currentTarget;
                  b.disabled = true;
                  const { old, now } = untrack(blobs);
                  blob()!
                    .more(n, heldOf(row, old, now))
                    .catch(() => undefined)
                    .finally(() => {
                      flush();
                      // Still there for the next piece of a very long line, or to try again.
                      b.disabled = false;
                      refocus(b.isConnected ? b : pane);
                    });
                }}
              >
                ⋯ {many(more(), "more character")}
              </button>
            )}
          </Show>
          <Show when={bare}>
            <span class={BARE} data-perf="bare">
              {" "}
              No newline at end of file
            </span>
          </Show>
        </span>
      </div>
    );
  }
}

/** The page's keys, on offer while Files is on. */
function Keys(props: { change: (by: 1 | -1) => void; wholeFile: () => void; github: () => void; gaps: boolean }) {
  touch("nextChange", () => props.change(1));
  touch("previousChange", () => props.change(-1));
  touch("openOnGitHub", () => props.github(), undefined, "This file on GitHub");
  return (
    <Show when={props.gaps}>
      <Whole run={() => props.wholeFile()} />
    </Show>
  );
}
function Whole(props: { run: () => void }) {
  touch("wholeFile", () => props.run());
  return null;
}

/** What the pane waits for, once it has waited a while. */
function Waits(props: { at: At; path: string }) {
  const waiting = createWaiting(
    () => fetchOf(props.at, props.path) ?? fetchOf(props.at),
    () => "Loading from GitHub…",
    "send this file",
  );
  return (
    <span role="status" {...stylex.attrs(s.waits)} data-perf="file-waits">
      {waiting()}
    </span>
  );
}

function Said(props: { children: Element; alert?: boolean }) {
  return (
    <p role={props.alert ? "alert" : undefined} {...stylex.attrs(s.said)} data-perf="file-said">
      {props.children}
    </p>
  );
}

/** A file's path, its folders quieter; a moved one's both, with what differs in bold. */
function Path(props: { file: PullFile }) {
  const [was, is] = untrack(() => partsOf(props.file));
  return (
    <span {...stylex.attrs(s.path)} title={untrack(() => (props.file.previous === undefined ? props.file.path : `${props.file.previous} → ${props.file.path}`))} data-perf="file-path">
      <Show when={was}>
        {(w) => (
          <>
            {w()[0]}
            <b>{w()[1]}</b>
            {w()[2]} →{" "}
          </>
        )}
      </Show>
      {is[0]}
      <b>{is[1]}</b>
      {is[2]}
    </span>
  );
}

type Parts = readonly [before: string, differs: string, after: string];
function partsOf(f: PullFile): [was: Parts | undefined, is: Parts] {
  const cut = f.path.lastIndexOf("/") + 1;
  if (f.previous === undefined) return [undefined, [f.path.slice(0, cut), f.path.slice(cut), ""]];
  const [a, b] = [f.previous.split("/"), f.path.split("/")];
  let before = 0;
  while (before < Math.min(a.length, b.length) - 1 && a[before] === b[before]) before++;
  let after = 0;
  while (after < Math.min(a.length, b.length) - before && a.at(-1 - after) === b.at(-1 - after)) after++;
  const part = (p: string[]): Parts => {
    const join = (x: string[], end: string) => (x.length > 0 ? x.join("/") + end : "");
    const mid = p.slice(before, p.length - after);
    return [join(p.slice(0, before), "/"), join(mid, after > 0 && mid.length > 0 ? "/" : ""), p.slice(p.length - after).join("/")];
  };
  return [part(a), part(b)];
}

const short = (sha: string | undefined) => <code {...stylex.attrs(s.sha)}>{sha?.slice(0, 7)}</code>;
function Submodule(props: { file: PullFile }) {
  const { old, new: now } = untrack(() => sidesOf(props.file));
  return (
    <>
      Submodule {old ? short(old) : "added at "}
      {old && now ? " → " : ""}
      {now ? short(now) : ", removed"}
    </>
  );
}

/** "Mode 100644 → 100755". */
const modeOf = (f: PullFile) => (f.modes ? `Mode ${f.modes[0]} → ${f.modes[1]}` : "Nothing in this file changed");

/** A size as people read it: "312 bytes", "17.6 MB". */
function sizeOf(bytes: number): string {
  if (bytes < 1000) return many(bytes, "byte");
  const [n, unit] = bytes < 999_500 ? [bytes / 1000, "KB"] : bytes < 999_500_000 ? [bytes / 1e6, "MB"] : [bytes / 1e9, "GB"];
  return `${n < 100 ? Number(n.toPrecision(3)) : Math.round(n)} ${unit}`;
}

/** What a file with no rows says. */
function saidOf(d: Extract<PullFileDiff, PullFileSizes>): string {
  const sizes = [d.old_size, d.new_size].filter((x) => x !== undefined).map(sizeOf).join(" → ");
  if (d.kind === "binary" && !d.old_size && d.new_size === 0) return "An empty file";
  const what = d.kind === "lfs" ? "Stored in Git LFS" : d.kind === "binary" ? "Binary file" : "Too large to show";
  return sizes ? `${what}, ${sizes}` : what;
}

/** A row, as a screen reader hears it before its text. */
function sayOf(r: LineRow): string {
  return r.kind === "removed" ? `removed, line ${r.old}` : r.kind === "added" ? `added, line ${r.new}` : `line ${r.new}`;
}

/** How wide a line's number is drawn: the longest there is, and never narrower than most files'. */
function numberWidth(d: PullFileLines | undefined): number {
  const digits = String(Math.max(d?.old_lines ?? 0, d?.new_lines ?? 0)).length;
  return Math.max(filesView.number, 12 + 7 * digits);
}

const s = stylex.create({
  page: {
    display: "flex",
    flexBasis: 0,
    flexDirection: "column",
    flexGrow: 1,
    position: "relative",
    minHeight: 0,
    minWidth: 0,
  },
  bar: {
    gap: 8,
    paddingInline: 12,
    alignItems: "center",
    backgroundColor: colors.bgRaised,
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    fontSize: 12,
    whiteSpace: "nowrap",
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: 38,
  },
  path: {
    overflow: "hidden",
    flexShrink: 1,
    fontFamily: fonts.mono,
    fontSize: 12.5,
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  quiet: { color: colors.muted, flexShrink: 0, fontVariantNumeric: "tabular-nums" },
  changed: { color: colors.warn, flexShrink: 0 },
  grow: { flexGrow: 1 },
  link: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: { default: "none", ":hover": "underline" },
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
    flexShrink: 0,
  },
  button: {
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 5,
    paddingInline: 8,
    alignItems: "center",
    backgroundColor: { default: colors.bg, ":hover": colors.hover },
    color: colors.fg,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: fonts.ui,
    fontSize: 12,
    fontWeight: 600,
    height: 24,
  },
  on: { backgroundColor: { default: colors.selected, ":hover": colors.selected } },
  pager: { gap: 4, alignItems: "center", display: "inline-flex", flexShrink: 0 },
  turn: {
    borderRadius: 6,
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.fg, ":disabled": colors.muted },
    cursor: { default: "pointer", ":disabled": "default" },
    fontSize: 16,
    lineHeight: "20px",
    opacity: { default: 1, ":disabled": 0.5 },
    height: 24,
    width: 24,
  },
  pane: {
    // The focus is here unless it's on something in it: a ring round it all says nothing.
    outline: "none",
    containerType: "inline-size",
    flexBasis: 0,
    flexGrow: 1,
    overflowAnchor: "none",
    minHeight: 0,
    minWidth: 0,
    overflowX: "auto",
    overflowY: "auto",
  },
  // As wide as its widest line, so a row's colour reaches as far as any scrolls.
  rows: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: `${filesView.row}px`,
    position: "relative",
    height: "var(--h)",
    minWidth: `max(100%, calc(var(--cols) * 1ch + var(--number) * 2 + ${filesView.sign}px + 24px))`,
    width: "max-content",
  },
  blank: { backgroundColor: colors.bgRaised, height: "var(--h)" },
  waits: { padding: 12, color: colors.muted, display: "inline-block", fontSize: 13, position: "sticky", top: 0 },
  said: { margin: 0, padding: 24, color: colors.muted, fontSize: 13, lineHeight: 1.5 },
  sha: { fontFamily: fonts.mono, fontSize: 12 },
  end: {
    gap: 12,
    paddingInline: 12,
    alignItems: "center",
    boxSizing: "border-box",
    display: "flex",
    fontSize: 12,
    justifyContent: "space-between",
    position: "sticky",
    height: 64,
    left: 0,
    width: "100cqw",
  },
  to: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 260 },
  note: {
    margin: 0,
    borderRadius: 8,
    paddingBlock: 8,
    paddingInline: 14,
    backgroundColor: colors.pop,
    boxShadow: `0 4px 14px ${colors.popShadow}`,
    color: colors.fg,
    fontSize: 13,
    position: "absolute",
    transform: "translateX(-50%)",
    bottom: 16,
    left: "50%",
  },
});

const r = stylex.create({
  row: {
    display: "flex",
    position: "absolute",
    tabSize: 4,
    transform: "translateY(calc(var(--y) + var(--shift)))",
    whiteSpace: "pre",
    height: filesView.row,
    left: 0,
    minWidth: "100%",
    top: 0,
  },
  same: { backgroundColor: colors.bg },
  added: { backgroundColor: colors.diffAddCode },
  removed: { backgroundColor: colors.diffDelCode },
  // The numbers and the sign stay as a long line scrolls under them, so they hide it.
  head: {
    backgroundColor: colors.bg,
    display: "flex",
    flexShrink: 0,
    position: "sticky",
    userSelect: "none",
    left: 0,
  },
  headAdded: { backgroundColor: colors.diffAddHead },
  headRemoved: { backgroundColor: colors.diffDelHead },
  marked: { backgroundImage: `linear-gradient(${colors.mark}, ${colors.mark})` },
  here: { boxShadow: `inset 3px 0 0 ${colors.accent}` },
  number: {
    paddingInline: 6,
    boxSizing: "border-box",
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
    fontSize: 11,
    textAlign: "end",
    width: "var(--number)",
  },
  sign: { color: colors.muted, textAlign: "center", width: filesView.sign },
  onTint: { color: colors.fg },
  signOnTint: { fontWeight: 600 },
  text: { flexGrow: 1, paddingInlineEnd: 24 },
  // In sight wherever the line is scrolled to, over its end.
  more: {
    borderRadius: 4,
    borderWidth: 0,
    paddingBlock: 0,
    paddingInline: 6,
    backgroundColor: colors.selected,
    color: colors.accent,
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontSize: 11,
    lineHeight: "16px",
    marginInlineStart: 6,
    position: "sticky",
    right: 0,
  },
  bare: { color: colors.muted, fontFamily: fonts.ui, fontSize: 11, fontStyle: "italic", userSelect: "none" },
  gap: { backgroundColor: colors.bgRaised },
  gapCell: { position: "sticky", left: 0 },
  gapButton: {
    borderWidth: 0,
    overflow: "hidden",
    paddingBlock: 0,
    backgroundColor: "transparent",
    boxSizing: "border-box",
    color: { default: colors.muted, ":hover": colors.accent },
    cursor: "pointer",
    fontFamily: fonts.ui,
    fontSize: 12,
    lineHeight: `${filesView.row}px`,
    paddingInlineStart: `calc(var(--number) * 2 + ${filesView.sign}px)`,
    textAlign: "start",
    textOverflow: "ellipsis",
    userSelect: "none",
    width: "100cqw",
  },
  name: { fontFamily: fonts.mono },
});

/** Why a file has none. */
const NO_COLOURS: Record<PullFilePlain, string> = { size: "over 4 MB", time: "they took too long", memory: "they took too much memory" };

/** A line's look by its kind, whether the address names it (+3), and whether `N` went there (+6). */
const KIND = { same: 0, added: 1, removed: 2 } as const;
const LINE = cxTable(12, (i) => [r.row, [r.same, r.added, r.removed][i % 3]!]);
const HEAD = cxTable(12, (i) => [r.head, [null, r.headAdded, r.headRemoved][i % 3]!, i % 6 >= 3 && r.marked, i >= 6 && r.here]);
const NUMBER = cxTable(2, (tinted) => [r.number, tinted === 1 && r.onTint]);
const SIGN = cxTable(2, (tinted) => [r.sign, tinted === 1 && r.onTint, tinted === 1 && r.signOnTint]);
const TEXT = cx(r.text);
const MORE = cx(r.more);
const BARE = cx(r.bare);
const GAP = cx(r.row, r.gap);
const GAP_CELL = cx(r.gapCell);
const GAP_BUTTON = cx(r.gapButton);
const NAME = cx(r.name);
