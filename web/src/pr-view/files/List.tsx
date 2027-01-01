// The PR view's file list: the PR's folders as the server grouped them, open at first, each with
// its files, and over them a filter. Folding one only shortens the list: `J` and `K` go through
// every file all the same, a folded one's folder marked in its place. It's a tree with one tab
// stop, the open file, whose own keys are the arrows.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, onSettled, Show, untrack, type Accessor, type Element } from "solid-js";
import type { PullFile } from "../../bindings/PullFile";
import type { PullFolder } from "../../bindings/PullFolder";
import { Cap } from "../../Cap";
import { touch } from "../../keys";
import { filesView } from "../../layout.stylex";
import { diffAt, FileMark } from "../../pull/file";
import { createHeldList } from "../../pull/held";
import { folderName, Lines, many, row as rowLook, type Pull } from "../../pull/parts";
import { Rows, type Placed, type RowsApi } from "../../pull/Rows";
import { colors, fonts } from "../../tokens.stylex";

const FOLDER_H = 28;
const FILE_H = 24;
/** The rest on a row that means it may be opened (selecting.ts). */
const HOVER_MS = 65;

type FolderRow = { key: string; h: number; folder: PullFolder; open: boolean };
type FileRow = { key: string; h: number; file: PullFile; folder: string };
type ListRow = FolderRow | FileRow;

const fileKey = (path: string) => `f:${path}`;
const folderKey = (path: string) => `d:${path}`;

export interface ListProps {
  d: Pick<Pull, "owner" | "repo" | "number">;
  /** The folders, those with a file the filter leaves. */
  folders: readonly PullFolder[];
  /** How many files that is, and how many there are. */
  found: number;
  of: number;
  q: string;
  setQ: (q: string) => void;
  folded: ReadonlySet<string>;
  setFolded: (folded: ReadonlySet<string>) => void;
  /** The open file. */
  cur: string;
  open: (path: string) => void;
  /** The pointer rests on a file. */
  rest: (path: string) => void;
  step: (by: 1 | -1) => void;
  shown: boolean;
  /** beghu can't read the code: a file leads to its diff on GitHub. */
  elsewhere: boolean;
  /** Over the list: why there are no diffs, or that they can't be read. */
  children?: Element;
}

export function List(props: ListProps) {
  let filter!: HTMLInputElement;
  let scroller!: HTMLDivElement;
  let api: RowsApi | undefined;
  // A push changes the list at once, the row at its top staying where it is.
  const held = createHeldList<readonly PullFolder[]>({
    target: () => props.folders,
    keys: (folders) => folders.flatMap((f) => [folderKey(f.path), ...f.files.map((x) => fileKey(x.path))]),
    mix: (_, next) => next,
    reading: () => false,
    view: () => api,
  });
  const rows = createMemo(() =>
    held.shown().flatMap((f): ListRow[] => {
      const open = !props.folded.has(f.path);
      const folder: FolderRow = { key: folderKey(f.path), h: FOLDER_H, folder: f, open };
      return open ? [folder, ...f.files.map((file) => ({ key: fileKey(file.path), h: FILE_H, file, folder: f.path }))] : [folder];
    }),
  );
  const folderOf = createMemo(() => new Map(props.folders.flatMap((f) => f.files.map((x) => [x.path, f.path] as const))));
  /** The open file's row: its own, or its folder's while that's folded. */
  const marked = createMemo(() => {
    const folder = folderOf().get(props.cur);
    return folder !== undefined && props.folded.has(folder) ? folderKey(folder) : fileKey(props.cur);
  });
  createEffect(marked, (key) => {
    // The focus goes along if a row has it.
    const focused = document.activeElement?.closest("[data-row]") && scroller.contains(document.activeElement);
    // Out of the effect, where a scroll doesn't draw its rows (Rows.tsx's `flush`).
    queueMicrotask(() => {
      api?.reveal(key);
      if (focused) api?.element(key)?.focus({ preventScroll: true });
    });
  });

  const fold = (path: string, shut = !untrack(() => props.folded).has(path)) => {
    const next = new Set(untrack(() => props.folded));
    if (shut) next.add(path);
    else next.delete(path);
    props.setFolded(next);
  };
  const foldCurrent = () => {
    const folder = untrack(() => folderOf().get(props.cur));
    if (folder !== undefined) fold(folder);
  };
  const foldAll = () => props.setFolded(untrack(() => props.folded).size === 0 ? new Set(untrack(() => props.folders).map((f) => f.path)) : new Set());

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key === "ArrowDown") props.step(1);
    else if (e.key === "ArrowUp") props.step(-1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const folder = folderOf().get(props.cur);
      if (folder !== undefined) fold(folder, e.key === "ArrowLeft");
    } else return;
    e.preventDefault();
  };
  let hovering: ReturnType<typeof setTimeout> | undefined;
  onSettled(() => () => clearTimeout(hovering));

  return (
    <div {...stylex.attrs(s.side)} data-perf="files-side">
      <Show when={props.shown}>
        <Keys
          filter={() => {
            filter.focus();
            filter.select();
          }}
          fold={foldCurrent}
          foldAll={foldAll}
        />
      </Show>
      <div {...stylex.attrs(s.filterRow)}>
        <input
          ref={filter}
          type="search"
          placeholder="Filter files"
          aria-label="Filter files"
          autocomplete="off"
          spellcheck="false"
          value={props.q}
          {...stylex.attrs(s.filter)}
          data-perf="files-filter"
          onInput={(e) => props.setQ(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const first = untrack(() => props.folders)[0]?.files[0];
              if (first) props.open(first.path);
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              if (e.currentTarget.value !== "") props.setQ("");
              else e.currentTarget.blur();
            } else return;
            e.preventDefault();
          }}
        />
        <Cap action="focusFilter" />
      </div>
      <div {...stylex.attrs(s.under)}>
        <span role="status" data-perf="files-count">
          {props.q.trim() !== "" ? `${props.found.toLocaleString("en")} of ${props.of.toLocaleString("en")}` : many(props.of, "file")}
        </span>
        <button type="button" {...stylex.attrs(s.all)} data-perf="fold-all" onClick={foldAll}>
          {props.folded.size === 0 ? "Fold all" : "Open all"} <Cap action="allFolders" />
        </button>
      </div>
      {props.children}
      <div ref={scroller} {...stylex.attrs(s.scroller)} data-perf="files-list">
        <Show when={props.found === 0 && props.of > 0}>
          <p {...stylex.attrs(s.none)} data-perf="files-none">
            No file matches “{props.q.trim()}”
          </p>
        </Show>
        <Rows
          rows={rows()}
          scroller={scroller}
          over={0}
          keep={marked()}
          scrollTo={(top) => (scroller.scrollTop = top)}
          api={(a) => (api = a)}
          attrs={{ role: rows().length > 0 ? "tree" : undefined, "aria-label": rows().length > 0 ? "Files by folder" : undefined, "data-perf": "files-tree", "data-rows": String(rows().length) }}
          onKeyDown={onKey}
        >
          {(p) => (
            <Item
              p={p}
              d={props.d}
              on={marked() === p().row.key}
              elsewhere={props.elsewhere}
              open={(path) => props.open(path)}
              fold={(path) => fold(path)}
              rest={(path) => {
                clearTimeout(hovering);
                if (path !== undefined) hovering = setTimeout(() => props.rest(path), HOVER_MS);
              }}
            />
          )}
        </Rows>
      </div>
    </div>
  );
}

function Keys(props: { filter: () => void; fold: () => void; foldAll: () => void }) {
  touch("focusFilter", () => props.filter(), undefined, "Filter files");
  touch("foldGroup", () => props.fold());
  touch("allFolders", () => props.foldAll(), undefined, "Fold or open every folder");
  return null;
}

function Item(props: {
  p: Accessor<Placed<ListRow>>;
  d: Pick<Pull, "owner" | "repo" | "number">;
  on: boolean;
  elsewhere: boolean;
  open: (path: string) => void;
  fold: (path: string) => void;
  rest: (path: string | undefined) => void;
}) {
  const on = createMemo(() => props.on);
  const common = () => ({
    role: "treeitem" as const,
    "aria-selected": on() ? ("true" as const) : ("false" as const),
    tabindex: on() ? 0 : -1,
    "data-row": props.p().row.key,
  });
  const y = () => `${props.p().y}px`;
  const h = () => `${props.p().row.h}px`;
  // Its key says which it is, for good.
  if (untrack(() => "file" in props.p().row)) {
    const r = () => props.p().row as FileRow;
    const f = () => r().file;
    const cut = () => f().path.lastIndexOf("/") + 1;
    const github = diffAt(
      () => props.d,
      () => f().path,
    );
    const inside = () => (
      <>
        <FileMark status={f().status} />
        <span {...stylex.attrs(s.path)}>
          {/* Too long, it loses its start: the text runs from the end (`rtl`), and the marks keep its slashes in place. */}
          <Show when={f().path.slice(r().folder === "" ? 0 : r().folder.length + 1, cut())}>
            {(dir) => (
              <span {...stylex.attrs(s.dir)}>
                <bdi>{dir()}</bdi>
              </span>
            )}
          </Show>
          <span {...stylex.attrs(s.name)}>{f().path.slice(cut())}</span>
        </span>
        <Lines of={f()} />
      </>
    );
    const shared = () => ({
      ...common(),
      "aria-level": 2 as const,
      "data-perf": "files-file",
      "data-path": f().path,
      title: f().previous === undefined ? f().path : `${f().previous} → ${f().path}`,
      ...stylex.attrs(rowLook.base, rowLook.placed, s.file, on() && rowLook.selected),
      onClick: () => props.open(f().path),
    });
    return (
      <Show
        when={props.elsewhere}
        fallback={
          <div {...shared()} style={{ "--y": y(), "--h": h() }} onPointerEnter={() => props.rest(f().path)} onPointerLeave={() => props.rest(undefined)}>
            {inside()}
          </div>
        }
      >
        <a {...shared()} href={github()} target="_blank" rel="noreferrer external" style={{ "--y": y(), "--h": h() }}>
          {inside()}
        </a>
      </Show>
    );
  }
  const r = () => props.p().row as FolderRow;
  const sum = () => r().folder.files.reduce((n, f) => ({ additions: n.additions + f.additions, deletions: n.deletions + f.deletions }), { additions: 0, deletions: 0 });
  return (
    <div
      {...common()}
      aria-level={1}
      aria-expanded={r().open ? "true" : "false"}
      data-perf="files-folder"
      data-path={r().folder.path}
      style={{ "--y": y(), "--h": h() }}
      {...stylex.attrs(rowLook.base, rowLook.placed, s.folder, on() && rowLook.selected)}
      onClick={() => props.fold(r().folder.path)}
    >
      <span aria-hidden="true" {...stylex.attrs(s.chevron)}>
        {r().open ? "▾" : "▸"}
      </span>
      <span {...stylex.attrs(s.folderName)} title={folderName(r().folder.path)}>
        {folderName(r().folder.path)}
      </span>
      <span {...stylex.attrs(s.count)}>{r().folder.files.length.toLocaleString("en")}</span>
      <span {...stylex.attrs(s.grow)} />
      <Lines of={sum()} />
    </div>
  );
}

const s = stylex.create({
  side: {
    borderInlineEndColor: colors.line,
    borderInlineEndStyle: "solid",
    borderInlineEndWidth: 1,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    minHeight: 0,
    width: filesView.list,
  },
  filterRow: { gap: 6, paddingInline: 8, alignItems: "center", display: "flex", flexShrink: 0, paddingTop: 8 },
  filter: {
    borderColor: { default: colors.line, ":focus": colors.accent },
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    outline: "none",
    paddingInline: 8,
    backgroundColor: colors.bg,
    boxSizing: "border-box",
    color: colors.fg,
    flexGrow: 1,
    fontFamily: fonts.ui,
    fontSize: 13,
    height: 28,
    minWidth: 0,
  },
  under: {
    paddingInline: 8,
    alignItems: "center",
    color: colors.muted,
    display: "flex",
    flexShrink: 0,
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
    justifyContent: "space-between",
    height: 32,
  },
  all: {
    borderRadius: 6,
    borderWidth: 0,
    gap: 6,
    paddingInline: 6,
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: fonts.ui,
    fontSize: 12,
    height: 24,
  },
  none: { margin: 0, padding: 12, color: colors.muted, fontSize: 13 },
  scroller: { paddingInline: 4, flexBasis: 0, flexGrow: 1, minHeight: 0, overflowX: "hidden", overflowY: "auto", paddingBottom: 12 },
  file: { gap: 8, fontSize: 13, paddingInlineStart: 10 },
  folder: { gap: 6, fontSize: 12, fontWeight: 600 },
  chevron: { color: colors.muted, flexShrink: 0, fontSize: 9, width: 10 },
  folderName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  count: { color: colors.muted, flexShrink: 0, fontVariantNumeric: "tabular-nums", fontWeight: 400 },
  grow: { flexGrow: 1 },
  path: { overflow: "hidden", display: "flex", flexBasis: 0, flexGrow: 1, whiteSpace: "nowrap", minWidth: 0 },
  dir: { overflow: "hidden", color: colors.muted, direction: "rtl", flexShrink: 1, fontSize: 12, textOverflow: "ellipsis", minWidth: 0 },
  name: { overflow: "hidden", flexShrink: 0, textOverflow: "ellipsis", maxWidth: "100%" },
});
