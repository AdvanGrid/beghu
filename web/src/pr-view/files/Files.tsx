// The PR view's Files tab (#263): the PR's changed files at the left (List.tsx) and one file's diff
// beside it (Page.tsx), with or without an analysis. Its own chunk, loaded with the view's shell
// when a PR is selected, so `P` finds it here.
//
// - The file open is the address's (`file=`), else the one last read here, else the list's first.
//   Going through files replaces the entry in the browser's history, and does it once the keys
//   rest, so a held `J` writes it once; the router needn't hear of it, as nothing else reads it.
// - `J` marks each file it passes in the list at once. A held one draws only the file it stops on.
// - The next three files' diffs and the previous one's load while a file is read.
// - A push names a new list (followed as the panel's Files follows it, ../../pull/lists.ts). The open
//   page stays on the two blobs it was opened with; every other file opens as the list has it.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Errored, Loading, onSettled, Show, untrack, type Accessor } from "solid-js";
import { useLocation } from "@solidjs/router";
import { getOpening, takePreloaded } from "../../analysis";
import type { IssueDetail } from "../../api";
import { parseAt } from "../../at";
import type { PullFile } from "../../bindings/PullFile";
import type { PullFiles } from "../../bindings/PullFiles";
import type { PullOpening } from "../../bindings/PullOpening";
import { setFilesOn, touch } from "../../keys";
import { filesView } from "../../layout.stylex";
import { keepDiff, preloadDiffs, sidesOf } from "../../pull/diffs";
import { PullWaiting } from "../../pull/Facts";
import { filesOf, followed, hasFiles, keepFiles } from "../../pull/lists";
import { CodeState } from "../../pull/Missing";
import { Behind, many, TabFailure } from "../../pull/parts";
import { lastRead } from "../../pull/read";
import { noteRead } from "../../pull/state";
import { fetchOf, selectPull } from "../../selecting";
import { colors } from "../../tokens.stylex";
import { onTab } from "../../viewUrl";
import { createCopies } from "./copying";
import { List } from "./List";
import { Page, type Opened } from "./Page";

/** Steps closer together than this are a held key's: the page waits for the one it stops on. */
const HELD_MS = 120;
/** A rest on a file, after which the ones next to it load and the address names it. */
const REST_MS = 150;

export interface FilesProps {
  where: string;
  detail: Accessor<IssueDetail>;
  reloadDetail: () => void;
  shown: Accessor<boolean>;
  /** Takes what writes the address now, for whatever leaves the page. */
  settle: (write: () => void) => void;
}

export function Files(props: FilesProps) {
  const where = untrack(() => props.where);
  const at = parseAt(where)!;
  const location = useLocation();
  // A cold load asked for the list and the file it opens in one request (../../analysis.ts); so
  // does a visit to a PR the tab knows nothing of. What it says is kept as if asked for by name.
  const opening = untrack(() => takePreloaded(where, "opening") ?? (hasFiles(at) ? undefined : getOpening(where, location.search)));
  const opened = opening?.then(
    (o: PullOpening) => {
      if (o.digest === undefined || !o.files) return;
      keepFiles(at, o.digest, o.files);
      const file = o.open && o.files.folders.flatMap((f) => f.files).find((f) => f.path === o.open!.path);
      if (file && o.files.diffs !== undefined) keepDiff(at, file, o.files.diffs, o.open!.diff);
    },
    // The list's own request says what's wrong.
    () => undefined,
  );
  const again = async () => {
    untrack(() => props.reloadDetail)();
  };
  createEffect(
    () => props.shown(),
    (on) => {
      setFilesOn(on);
      return () => setFilesOn(false);
    },
  );
  const pull = () => props.detail().pull;
  return (
    <div data-keys="files" {...stylex.attrs(s.files)} data-perf="files">
      <Errored fallback={(err, reset) => <div {...stylex.attrs(s.alone)}><TabFailure what="files" error={err()} reset={() => { props.reloadDetail(); reset(); }} on={() => props.shown()} /></div>}>
        <Loading fallback={<div {...stylex.attrs(s.side)} aria-busy="true" data-perf="files-list-loading" />}>
          <Show
            when={pull()?.digest}
            fallback={
              <div {...stylex.attrs(s.alone)} data-perf="files-reading">
                <CodeState pull={pull()} />
                <PullWaiting pull={pull()} at={at} />
              </div>
            }
          >
            {(digest) => <Followed digest={digest()} />}
          </Show>
        </Loading>
      </Errored>
    </div>
  );

  function Followed(own: { digest: string }) {
    let first = opened;
    const list = followed<PullFiles>(
      () => own.digest,
      (digest) => {
        const wait = first;
        first = undefined;
        return wait ? wait.then(() => filesOf(at, digest)) : filesOf(at, digest);
      },
      again,
    );
    return (
      <Show when={list.value()}>
        {(files) => (
          <Reader
            files={files()}
            behind={list.behind()}
            retry={list.retry}
          />
        )}
      </Show>
    );
  }

  function Reader(own: { files: PullFiles; behind: boolean; retry: () => void }) {
    const missing = () => pull()?.missing !== undefined;
    /** Every file in the list's order, and the folder of each. */
    const all = createMemo(() => own.files.folders.flatMap((f) => f.files));
    const byPath = createMemo(() => new Map(own.files.folders.flatMap((f) => f.files.map((file) => [file.path, { file, folder: f.path }] as const))));
    const [q, setQ] = createSignal("");
    const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set<string>());
    /** The folders with what the filter leaves: files whose path has every word of it. */
    const found = createMemo(() => {
      const words = q().toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length === 0) return own.files.folders;
      const has = (f: PullFile) => words.every((w) => f.path.toLowerCase().includes(w) || (f.previous?.toLowerCase().includes(w) ?? false));
      return own.files.folders.map((f) => ({ path: f.path, files: f.files.filter(has) })).filter((f) => f.files.length > 0);
    });
    /** What `J` goes through: the files the list has, in folded folders too. */
    const order = createMemo(() => found().flatMap((f) => f.files.map((x) => x.path)));

    // ---- The open file ------------------------------------------------------------------------------

    const asked = (search: string) => {
      const p = new URLSearchParams(search);
      return { file: p.get("file") ?? undefined, line: p.get("line") ?? undefined };
    };
    const start = untrack(() => {
      const to = asked(location.search);
      const has = (p: string | undefined) => (p !== undefined && byPath().has(p) ? p : undefined);
      return { path: has(to.file) ?? has(lastRead(where)) ?? all()[0]?.path, line: has(to.file) ? to.line : undefined, lost: to.file !== undefined && !has(to.file) ? to.file : undefined };
    });
    const [lost, setLost] = createSignal(start.lost);
    const pageOf = (path: string, more: Pick<Opened, "land" | "line"> = {}): Opened | undefined =>
      untrack(() => {
        const f = byPath().get(path)?.file;
        return f && { file: f, version: missing() ? undefined : own.files.diffs, ...more };
      });
    /** The file marked in the list, and the page: the same but while a key is held. */
    const [cur, setCur] = createSignal(start.path ?? "");
    const [page, setPage] = createSignal(start.path === undefined ? undefined : pageOf(start.path, { line: start.line }));
    // Read and written within a tick, before a signal's own readers see it.
    let now = start.path ?? "";
    let line = start.line;
    let stepped = -Infinity;
    let drawing: ReturnType<typeof setTimeout> | undefined;
    let resting: ReturnType<typeof setTimeout> | undefined;

    /** Writes the address, in place of its entry and the router's back: nothing it draws reads it. */
    const write = () => {
      clearTimeout(writing);
      writing = undefined;
      if (now === "" || !untrack(() => props.shown())) return;
      const url = window.location.pathname + onTab(window.location.search, "files", { file: now, line });
      if (url !== window.location.pathname + window.location.search) history.replaceState(history.state, "", url);
    };
    let writing: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(writing);
      writing = setTimeout(write, REST_MS);
    };
    props.settle(() => writing !== undefined && write());

    /** Loads what's likely next: the files after this one, and the one before. */
    const ahead = () =>
      untrack(() => {
        const o = order();
        const i = o.indexOf(now);
        const near = [i + 1, i + 2, i + 3, i - 1].flatMap((k) => byPath().get(o[k] ?? "")?.file ?? []);
        if (!missing()) preloadDiffs(at, near, own.files.diffs);
      });
    const settled = () => {
      const has = untrack(byPath).get(now);
      if (has) noteRead(where, untrack(() => props.detail().id), now, has.folder);
      clearTimeout(resting);
      resting = setTimeout(ahead, REST_MS);
      later();
    };
    const open = (path: string, more?: Pick<Opened, "land" | "line">) => {
      const t = performance.now();
      const held = t - stepped < HELD_MS;
      stepped = t;
      now = path;
      line = more?.line;
      setCur(path);
      setLost(undefined);
      clearTimeout(drawing);
      const draw = () => {
        setPage(pageOf(path, more));
        settled();
      };
      if (held) drawing = setTimeout(draw, HELD_MS);
      else draw();
    };
    const near = (by: 1 | -1): string | undefined => {
      const o = order();
      const i = o.indexOf(cur());
      if (i >= 0) return o[i + by];
      // The filter, or a push, left the open file out: from its place on.
      const every = all().map((f) => f.path);
      const from = every.indexOf(cur());
      const left = new Set(o);
      return (by > 0 ? every.slice(from + 1).find((p) => left.has(p)) : every.slice(0, Math.max(0, from)).findLast((p) => left.has(p))) ?? (by > 0 ? o[0] : undefined);
    };
    const step = (by: 1 | -1, land?: "first" | "last") => {
      // `cur` as of this tick: two steps in one go on from each other.
      const o = untrack(order);
      const i = o.indexOf(now);
      const to = i >= 0 ? o[i + by] : untrack(() => near(by));
      if (to !== undefined) open(to, { land });
      else setSaid(by > 0 ? "The last file" : "The first file");
    };
    onSettled(() => {
      // Out of this scope, which may not write.
      if (start.path !== undefined) queueMicrotask(settled);
      return () => {
        clearTimeout(drawing);
        clearTimeout(resting);
        clearTimeout(writing);
      };
    });
    // Back or Forward, or a link, to another file or line.
    createEffect(
      () => (props.shown() ? location.search : undefined),
      (search, was) => {
        if (search === undefined || was === undefined) return;
        const to = asked(window.location.search);
        if (to.file !== undefined && untrack(byPath).has(to.file) && (to.file !== now || to.line !== line)) open(to.file, { line: to.line });
      },
    );

    // A push: the page keeps its blobs while there's something on it to read.
    const same = (a: PullFile, b: PullFile) => JSON.stringify([sidesOf(a), a.path, a.modes]) === JSON.stringify([sidesOf(b), b.path, b.modes]);
    const changed = createMemo(() => {
      const p = page();
      if (!p) return undefined;
      const is = byPath().get(p.file.path)?.file;
      // Without the PR's code the list doesn't name the old files: nothing to compare, or to reload.
      return !is ? ("gone" as const) : own.files.diffs === undefined || same(is, p.file) ? undefined : ("changed" as const);
    });
    createEffect(
      () => own.files,
      () => {
        const p = untrack(page);
        if (!p || (p.version === undefined && untrack(changed) !== "gone")) {
          // Nothing to read was open: beghu hadn't read the PR's code, or the PR had no files.
          const path = p?.file.path ?? untrack(all)[0]?.path;
          if (path !== undefined && (!p || untrack(() => own.files.diffs) !== undefined)) open(path, { line });
        }
      },
    );
    const reload = () => {
      const path = untrack(byPath).has(now) ? now : untrack(() => near(1) ?? near(-1));
      if (path !== undefined) open(path);
      else setPage(undefined);
    };

    const copies = createCopies();
    const [said, setSaid] = createSignal("");
    createEffect(page, (p, was) => {
      if (!p || !was) return;
      const i = untrack(all).findIndex((f) => f.path === p.file.path) + 1;
      setSaid(`${p.file.path}, ${i} of ${untrack(all).length}`);
    });
    const failed = () => {
      const f = fetchOf(at);
      return own.files.diffs === undefined && !missing() && f !== undefined && f.at === undefined;
    };
    const total = () => pull()?.files ?? 0;

    return (
      <>
        <Show when={props.shown()}>
          <Steps step={step} />
        </Show>
        <List
          d={at}
          folders={found()}
          found={order().length}
          of={all().length}
          q={q()}
          setQ={setQ}
          folded={folded()}
          setFolded={setFolded}
          cur={cur()}
          open={(path) => path !== now && open(path)}
          rest={(path) => {
            const f = untrack(byPath).get(path)?.file;
            if (f && !untrack(missing)) preloadDiffs(at, [f], untrack(() => own.files.diffs));
          }}
          step={step}
          shown={props.shown()}
          elsewhere={missing()}
        >
          <Show when={missing() || pull()?.reading === "repo" || failed() || own.behind || lost() !== undefined || total() > all().length}>
            <div {...stylex.attrs(s.notes)}>
              <CodeState pull={pull()} />
              <Show when={failed()}>
                <p role="alert" {...stylex.attrs(s.note)} data-perf="trees-failed">
                  Couldn't read these files from GitHub ·{" "}
                  <button type="button" {...stylex.attrs(s.link)} onClick={() => selectPull(at, true)}>
                    Retry
                  </button>
                </p>
              </Show>
              <Show when={own.behind}>
                <Behind what="files" retry={own.retry} />
              </Show>
              <Show when={lost()}>
                {(path) => (
                  <p role="status" {...stylex.attrs(s.note)} data-perf="file-lost">
                    The PR doesn't change {path()}
                  </p>
                )}
              </Show>
              <Show when={total() > all().length}>
                <p {...stylex.attrs(s.note)}>
                  GitHub lists only {all().length.toLocaleString("en")} of the {many(total(), "file")}
                </p>
              </Show>
            </div>
          </Show>
        </List>
        <Show when={page()} keyed fallback={<p {...stylex.attrs(s.alone, s.note)}>No files changed</p>}>
          {(p) => (
            <Page
              at={at}
              opened={p}
              i={all().findIndex((f) => f.path === p.file.path) + 1}
              of={all().length}
              previous={near(-1)}
              next={near(1)}
              changed={changed()}
              missing={missing()}
              shown={props.shown()}
              step={step}
              reload={reload}
              setLine={(to) => {
                line = to;
                write();
              }}
              say={setSaid}
              copies={copies}
            />
          )}
        </Show>
        <span role="status" {...stylex.attrs(s.said)} data-perf="files-said">
          {said()}
        </span>
      </>
    );
  }
}

/** The list's keys, on offer while Files is on. */
function Steps(props: { step: (by: 1 | -1) => void }) {
  touch("nextFile", () => props.step(1));
  touch("previousFile", () => props.step(-1));
  return null;
}

const s = stylex.create({
  files: { display: "flex", flexBasis: 0, flexGrow: 1, position: "relative", minHeight: 0, minWidth: 0 },
  // As wide as the list, so nothing moves as it comes.
  side: {
    borderInlineEndColor: colors.line,
    borderInlineEndStyle: "solid",
    borderInlineEndWidth: 1,
    boxSizing: "border-box",
    flexShrink: 0,
    width: filesView.list,
  },
  alone: { padding: 24, color: colors.muted, flexGrow: 1, fontSize: 13 },
  notes: { gap: 4, paddingInline: 8, display: "flex", flexDirection: "column", flexShrink: 0, paddingBottom: 8 },
  note: { margin: 0, color: colors.muted, fontSize: 12, lineHeight: "20px", overflowWrap: "anywhere" },
  link: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: { default: "none", ":hover": "underline" },
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
  },
  said: { overflow: "hidden", clipPath: "inset(50%)", position: "absolute", whiteSpace: "nowrap", height: 1, width: 1 },
});
