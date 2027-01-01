// The Files tab: the folders a PR changes, as the server grouped them (repo_store/folders.rs),
// closed at first, each with its files under it: a tree with one tab stop, its selected row. The
// keys move the selection from the list too (Shift+J, Shift+K); in the panel `o`, and Enter on
// the row, open a folder in place, and a file's diff in the PR view (pr-view/files/): on GitHub on
// a page, which doesn't have it yet, and while beghu may not read the PR's code.
//
// A file's diff loads as the pointer or the selection rests on its row, and a folder's first files'
// on its own, so opening either finds them here.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, onCleanup, onSettled, Show, untrack, type Accessor } from "solid-js";
import { useLocation } from "@solidjs/router";
import type { PullBusyFolder } from "../bindings/PullBusyFolder";
import type { PullFile } from "../bindings/PullFile";
import type { PullFiles } from "../bindings/PullFiles";
import type { PullFolder } from "../bindings/PullFolder";
import { Cap } from "../Cap";
import { CueLine, cueStyles } from "../cue";
import type { DetailIntent } from "../HeldDetail";
import { area, touch } from "../keys";
import { pages } from "../pages";
import { colors, fonts, media } from "../tokens.stylex";
import { onTab, viewPath } from "../viewUrl";
import { firstOf, preloadDiffs } from "./diffs";
import { diffAt, FileMark } from "./file";
import { createHeldList, END } from "./held";
import { filesOf, followed } from "./lists";
import { Behind, FolderParts, Lines, ListedOnly, many, Nothing, onGitHub, row as rowLook, type Pull } from "./parts";
import { placeOf, Rows, type Placed, type RowsApi } from "./Rows";
import { change, rowKey, stateOf } from "./state";

/** The rows' heights, in px. */
const FOLDER_H = 28;
const FILE_H = 24;
/** How long the pointer, or the selection, rests on a row before its diffs load: as the list's do. */
const HOVER_MS = 65;
const REST_MS = 150;

/** `pos` of `of`: its place among the folders, or among its folder's files. */
type Place = { key: string; h: number; pos: number; of: number };
type FolderRow = Place & { folder: PullBusyFolder; open: boolean };
type FileRow = Place & { file: PullFile; folder: string };
type TreeRow = FolderRow | FileRow;

export function Files(props: { d: Pull; digest: string; scroller: HTMLElement; intent: DetailIntent; again: () => Promise<void> }) {
  const pr = untrack(() => props.d.id);
  const list = followed<PullFiles>(
    () => props.digest,
    (digest) => filesOf(untrack(() => props.d), digest),
    () => props.again(),
  );
  // The tree reads the list once it's here: the boundary over the tab shows its loading and its
  // failure (Tabs.tsx).
  return (
    <Show when={list.value()}>
      {(files) => (
        <>
          <Show when={list.behind()}>
            <Behind what="files" retry={list.retry} />
          </Show>
          <Tree pr={pr} d={props.d} files={files()} scroller={props.scroller} intent={props.intent} />
        </>
      )}
    </Show>
  );
}

/** A folder's files and lines, as the Brief's row has them. */
function sumOf(f: PullFolder): PullBusyFolder {
  const sum = { path: f.path, files: f.files.length, additions: 0, deletions: 0, written: 0 };
  for (const x of f.files) {
    sum.additions += x.additions;
    sum.deletions += x.deletions;
    if (!x.generated) sum.written += x.additions + x.deletions;
  }
  return sum;
}

/** The folders on screen, their rows as `next` has them: held while a push's own wait. */
function mix(shown: readonly PullFolder[], next: readonly PullFolder[]): readonly PullFolder[] {
  const byPath = new Map(next.map((f) => [f.path, f]));
  return shown.map((f) => {
    const now = byPath.get(f.path);
    if (!now) return f;
    const files = new Map(now.files.map((x) => [x.path, x]));
    return { path: f.path, files: f.files.map((x) => files.get(x.path) ?? x) };
  });
}

function Tree(props: { pr: number; d: Pull; files: PullFiles; scroller: HTMLElement; intent: DetailIntent }) {
  let api: RowsApi | undefined;
  const pr = untrack(() => props.pr);
  const state = () => stateOf(pr);
  /** The open folders: on their own, so a step of the selection doesn't build the rows again. */
  const opened = createMemo(() => state().open);
  const keysOf = (folders: readonly PullFolder[]) => folders.flatMap((f) => [rowKey.folder(f.path), ...(opened().has(f.path) ? f.files.map((x) => rowKey.file(x.path)) : [])]);
  const held = createHeldList<readonly PullFolder[]>({
    target: () => props.files.folders,
    keys: keysOf,
    mix,
    reading: props.intent.reading,
    view: () => api,
  });
  const sums = createMemo(() => new Map(held.shown().map((f) => [f.path, sumOf(f)])));
  const top = createMemo(() => Math.max(0, ...[...sums().values()].map((f) => f.written)));
  const rows = createMemo(() =>
    held.shown().flatMap((f, i, folders): TreeRow[] => {
      const open = opened().has(f.path);
      const folder: FolderRow = { key: rowKey.folder(f.path), h: FOLDER_H, pos: i + 1, of: folders.length, folder: sums().get(f.path)!, open };
      return open ? [folder, ...f.files.map((file, j) => ({ key: rowKey.file(file.path), h: FILE_H, pos: j + 1, of: f.files.length, file, folder: f.path }))] : [folder];
    }),
  );
  const index = createMemo(() => new Map(rows().map((r, i) => [r.key, i])));
  /** The selected row: the first until another is. One that's gone leaves it on what took its place. */
  const place = createMemo<{ rows: readonly TreeRow[]; i: number }>((was) => {
    const i = index().get(state().row ?? "") ?? (was && state().row !== undefined ? placeOf(was.rows, was.i, index()) : 0);
    return { rows: rows(), i };
  });
  /** Its index: on its own, so rows that change around it don't draw every row again. */
  const at = createMemo(() => place().i);
  const selected = () => rows()[at()];

  /** Selects `row`, in view; the focus goes along if it's in the panel. */
  const select = (key: string, focus = untrack(area) === "panel", to?: "start") => {
    change(pr, { row: key });
    api?.reveal(key, to);
    if (focus) api?.element(key)?.focus({ preventScroll: true });
  };
  const step = (by: 1 | -1) => {
    const next = untrack(() => rows()[at() + by]);
    if (next) select(next.key);
    // Past the first row or the last: what's over the list, or the line under it.
    else props.intent.scrollTo(by < 0 ? 0 : props.scroller.scrollHeight);
  };
  const setFolder = (path: string, open: boolean) => {
    const now = new Set(untrack(state).open);
    if (open) now.add(path);
    else now.delete(path);
    change(pr, { open: now, row: rowKey.folder(path) });
  };
  const act = (r: TreeRow | undefined) => {
    if (!r) return;
    if ("file" in r) return api?.element(r.key)?.click();
    setFolder(r.folder.path, !r.open);
    select(r.key);
  };
  let resting: ReturnType<typeof setTimeout> | undefined;
  /** Loads what `r` opens once it has been rested on for `ms`; undefined: it was left. */
  const rest = (r: TreeRow | undefined, ms: number) => {
    clearTimeout(resting);
    if (!r || untrack(pages)) return;
    resting = setTimeout(() => {
      const { files } = untrack(() => props);
      const of = "file" in r ? [r.file] : firstOf(files.folders.find((f) => f.path === r.folder.path)?.files ?? []);
      preloadDiffs(untrack(() => props.d), of, files.diffs);
    }, ms);
  };
  onCleanup(() => clearTimeout(resting));
  // Once the reader has picked a row: the first is only where the tree starts.
  createEffect(
    () => (state().row === undefined ? undefined : selected()?.key),
    (key) => {
      if (key !== undefined) rest(untrack(selected), REST_MS);
    },
  );
  const all = () => {
    const open = untrack(state).open.size === 0 ? new Set(untrack(held.shown).map((f) => f.path)) : new Set<string>();
    const r = untrack(selected);
    change(pr, { open });
    if (r) select(open.size === 0 && "file" in r ? rowKey.folder(r.folder) : r.key);
  };
  touch("scrollDown", () => step(1), undefined, "Next folder or file");
  touch("scrollUp", () => step(-1), undefined, "Previous folder or file");
  touch("openFolder", () => act(untrack(selected)), undefined, "Open");
  touch("allFolders", all);
  touch("openIssue", () => {
    const r = untrack(selected);
    if (r) select(r.key, true);
    else props.scroller.focus();
  });
  // A push took the selected row: the one in its place is selected from now on, wherever it goes.
  createEffect(
    () => ({ key: selected()?.key, row: state().row }),
    ({ key, row }) => {
      if (key !== undefined && row !== undefined && key !== row) change(pr, { row: key });
    },
  );
  // The tree's own keys, on a row that has the focus.
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const r = selected();
    if (!r) return;
    const all = rows();
    const go = (i: number) => all[i] && select(all[i].key, true);
    if (e.key === "ArrowDown") go(at() + 1);
    else if (e.key === "ArrowUp") go(at() - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Enter") act(r);
    else if (e.key === "ArrowRight") {
      if ("file" in r) return;
      if (r.open) go(at() + 1);
      else act(r);
    } else if (e.key === "ArrowLeft") {
      if ("file" in r) select(rowKey.folder(r.folder), true);
      else if (r.open) act(r);
    } else return;
    e.preventDefault();
  };
  // Opened at a folder the Brief shows, the tree starts there. Come back to, it's where it was left
  // (IssuePanel.tsx). The selected row takes the focus from the panel, never from a tab or the list.
  onSettled(() => {
    if (untrack(state).row === undefined) return;
    const frame = requestAnimationFrame(() => {
      const key = untrack(selected)?.key;
      if (key === undefined) return;
      // A click on the Brief's folder: Safari gives a clicked button no focus, so there's none to go.
      const focus = document.activeElement === props.scroller || (untrack(state).show === true && document.activeElement === document.body);
      if (untrack(state).show) {
        change(pr, { show: false });
        select(key, focus, "start");
      } else if (focus) api?.element(key)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  });
  const listed = () => props.files.folders.reduce((n, f) => n + f.files.length, 0);
  const total = () => props.d.pull?.files ?? 0;
  return (
    <>
      <Show when={rows().length > 0} fallback={<Show when={total() === 0}><Nothing>No files changed</Nothing></Show>}>
        <div {...stylex.attrs(s.bar)}>
          <span {...stylex.attrs(s.keys)}>
            <Cap action="scrollDown" /> <Cap action="scrollUp" /> move · <Cap action="openFolder" /> or <kbd {...stylex.attrs(s.enter)}>↵</kbd> open
          </span>
          <button type="button" {...stylex.attrs(s.all)} data-perf="all-folders" onClick={all}>
            {state().open.size === 0 ? "Open all" : "Close all"} <Cap action="allFolders" />
          </button>
        </div>
      </Show>
      <Rows
        rows={rows()}
        scroller={props.scroller}
        keep={selected()?.key}
        scrollTo={props.intent.scrollTo}
        api={(a) => (api = a)}
        attrs={{ role: rows().length > 0 ? "tree" : undefined, "aria-label": rows().length > 0 ? "Files by folder" : undefined, "data-perf": "file-tree", "data-rows": String(rows().length) }}
        onKeyDown={onKey}
        after={<Show when={held.opening(END)}>{(n) => <CueLine label={many(n(), "new row")} />}</Show>}
      >
        {(p) => <TreeItem p={p} d={props.d} top={top()} selected={p().i === at()} held={held} act={act} rest={(r) => rest(r, HOVER_MS)} focused={(key) => change(pr, { row: key })} />}
      </Rows>
      <Show when={total() > listed()}>
        <ListedOnly href={onGitHub(props.d, "/files")}>{`GitHub lists only ${listed().toLocaleString("en")} of the ${many(total(), "file")}`}</ListedOnly>
      </Show>
    </>
  );
}

function TreeItem(props: {
  p: Accessor<Placed<TreeRow>>;
  d: Pull;
  top: number;
  selected: boolean;
  held: { opening: (key: string) => number | undefined; leaving: (key: string) => boolean; arrived: (key: string) => boolean };
  act: (row: TreeRow) => void;
  /** The pointer is on this row, or on it no more. */
  rest: (row: TreeRow | undefined) => void;
  focused: (key: string) => void;
}) {
  const r = () => props.p().row;
  // Its key says which it is, for good.
  const file = untrack(() => "file" in r());
  const selected = createMemo(() => props.selected);
  const look = () => stylex.attrs(rowLook.base, rowLook.placed, file && s.file, selected() && rowLook.selected, props.held.leaving(r().key) && cueStyles.leave, props.held.arrived(r().key) && cueStyles.tint);
  const line = (
    <Show when={props.held.opening(r().key)}>
      {(n) => (
        <span {...stylex.attrs(s.line)}>
          <CueLine label={many(n(), "new row")} />
        </span>
      )}
    </Show>
  );
  const common = () => ({
    role: "treeitem" as const,
    "aria-selected": selected() ? ("true" as const) : ("false" as const),
    "aria-posinset": r().pos,
    "aria-setsize": r().of,
    tabindex: selected() ? 0 : -1,
    "data-row": r().key,
  });
  if (file) {
    const f = () => (r() as FileRow).file;
    const cut = () => f().path.lastIndexOf("/") + 1;
    const under = () => (r() as FileRow).folder;
    const location = useLocation();
    const github = diffAt(
      () => props.d,
      () => f().path,
    );
    const away = () => pages() || props.d.pull?.missing !== undefined;
    return (
      <a
        {...common()}
        aria-level={2}
        href={away() ? github() : viewPath(props.d) + onTab("", "files", { file: f().path })}
        state={away() ? undefined : JSON.stringify({ back: location.pathname + location.search })}
        target={away() ? "_blank" : undefined}
        rel={away() ? "noreferrer external" : undefined}
        data-perf="file"
        data-path={f().path}
        title={f().previous === undefined ? f().path : `${f().previous} → ${f().path}`}
        style={{ "--y": `${props.p().y}px`, "--h": `${r().h}px` }}
        {...look()}
        onClick={() => props.focused(r().key)}
        onPointerEnter={() => props.rest(r())}
        onPointerLeave={() => props.rest(undefined)}
      >
        {line}
        <FileMark status={f().status} />
        <span {...stylex.attrs(s.path)}>
          <span {...stylex.attrs(s.dir)}>{f().path.slice(under() === "" ? 0 : under().length + 1, cut())}</span>
          <span {...stylex.attrs(s.name)}>{f().path.slice(cut())}</span>
        </span>
        <Lines of={f()} />
      </a>
    );
  }
  const f = () => r() as FolderRow;
  return (
    <div {...common()} aria-level={1} aria-expanded={f().open ? "true" : "false"} data-perf="folder" data-path={f().folder.path} style={{ "--y": `${props.p().y}px`, "--h": `${r().h}px` }} {...look()} onClick={() => props.act(r())} onPointerEnter={() => props.rest(r())} onPointerLeave={() => props.rest(undefined)}>
      {line}
      <span aria-hidden="true" {...stylex.attrs(s.chevron)}>
        {f().open ? "▾" : "▸"}
      </span>
      <FolderParts f={f().folder} top={props.top} />
    </div>
  );
}

const s = stylex.create({
  bar: {
    gap: 10,
    alignItems: "center",
    display: "flex",
    justifyContent: "space-between",
  },
  // Without a mouse there are no keys to say (parts.tsx, `Cap`): their room stays.
  keys: {
    overflow: "hidden",
    color: colors.muted,
    fontSize: 12,
    textOverflow: "ellipsis",
    visibility: { default: "hidden", [media.keys]: "visible" },
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  enter: {
    borderColor: colors.line,
    borderRadius: 4,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 4,
    fontFamily: fonts.mono,
    fontSize: 10.5,
    lineHeight: "15px",
  },
  all: {
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 6,
    paddingInline: 10,
    alignItems: "center",
    backgroundColor: {
      default: colors.bg,
      ":hover": colors.hover,
    },
    color: colors.fg,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: fonts.ui,
    fontSize: 12,
    fontWeight: 600,
    whiteSpace: "nowrap",
    height: 28,
  },
  // A folder's files, under its name, along a line from it.
  file: {
    gap: 8,
    borderEndStartRadius: 0,
    borderStartStartRadius: 0,
    boxShadow: `inset 1px 0 0 ${colors.line}`,
    fontSize: 13,
    left: 12,
  },
  line: {
    insetInline: 0,
    position: "absolute",
    top: 0,
  },
  chevron: {
    color: colors.muted,
    flexShrink: 0,
    fontSize: 9,
    width: 10,
  },
  // Too long for the row, a path loses its folders' end before its name.
  path: {
    overflow: "hidden",
    display: "flex",
    flexBasis: 0,
    flexGrow: 1,
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  dir: {
    overflow: "hidden",
    color: colors.muted,
    flexShrink: 1,
    fontSize: 12,
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  name: {
    overflow: "hidden",
    flexShrink: 0,
    textOverflow: "ellipsis",
    maxWidth: "100%",
  },
});
