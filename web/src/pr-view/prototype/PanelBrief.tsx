// PROTOTYPE (README.md). The list's (and the tree's) PR panel: the merge line, then tabs. Brief is
// the facts and the description's first lines; Files is the folders, closed at first, walked with
// Shift+J and Shift+K, O or Enter opening a folder in place and a file in the PR view's Files; Discussion is what the panel was.
import * as stylex from "@stylexjs/stylex";
import { createSignal, For, onSettled, Show, untrack, type Element } from "solid-js";
import { colors } from "../../tokens.stylex";
import { AreaRow, b, BypassSwitch, CheckCounts, CheckList, ChecksBar, CommitList, Conflict, Description, Head, Kbd, KeySheet, Lines, MergeButton, MethodPick, Rerun, RuleList, Toast, useMergeKeys, VerdictMark } from "./bits";
import { areas, broken, byFolder, bypass, conflicted, counts, file, merged, rerunFailed, setBypass, setFile, setWhere, toast, totals, variant, verdict, viewed, type PrData } from "./data";
import { useKey } from "./keys";
import { FileRow, WithData } from "./shell";

type Tab = "brief" | "files" | "checks" | "commits" | "talk";
/** Kept from PR to PR, and while the PR view is open: coming back lands on the same tab. */
const [tab, setTab] = createSignal<Tab>("brief");
const [whole, setWhole] = createSignal(false);
/** The Files tab's open folders and its selected row, the last PR's. */
const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set<string>());
const [cursor, setCursor] = createSignal<string>();
let lastPr: number | undefined;
/** The panel's own content (the properties, the body, the comments) is the Discussion tab's. */
export const talkHidden = () => variant() === "on" && tab() !== "talk";

interface Props {
  number: number;
  head: string;
  description: () => Element;
  by: () => Element;
  /** Goes to the PR view. */
  view: () => void;
}

export function PanelBrief(props: Props) {
  return (
    <WithData number={props.number}>
      {(data) => (
        <div {...stylex.attrs(s.box)} data-proto-panel>
          <Tabs {...props} data={data} />
          <KeySheet />
          <Toast />
        </div>
      )}
    </WithData>
  );
}

/** The panel's way into the PR view, for its status row: always to its Files. */
export function ViewButton(props: { view: () => void }) {
  const go = () => (setWhere("files"), props.view());
  useKey("Places", "p", "PR view", go, () => variant() === "on");
  return (
    <button type="button" {...stylex.attrs(b.button)} data-perf="proto-view" onClick={go}>
      PR view <Kbd k="p" />
    </button>
  );
}

const TABS = [["brief", "Brief", "1"], ["files", "Files", "g"], ["checks", "Checks", "x"], ["commits", "Commits", "h"], ["talk", "Discussion", "2"]] as const;

function Tabs(p: Props & { data: PrData }) {
  const [m, setM] = createSignal(false);
  for (const [id, name, k] of TABS) useKey("Tabs", k, name, () => setTab(id));
  useKey("This PR", "m", "Merge…", () => (setBypass(false), setM(!m())));
  useKey("This PR", "v", "The whole description / its first lines", () => (setTab("brief"), setWhole(!whole())));
  useKey("This PR", "e", "Re-run failed checks", () => (rerunFailed(), toast("Failed checks started again")));
  useMergeKeys(m);

  let list: HTMLDivElement | undefined;
  const groups = () => byFolder(p.data.files);
  /** What the keys walk: every folder, and the files of the open ones. A folder ends with "/". */
  const rows = () => groups().flatMap((g) => [`${g.path}/`, ...(open().has(g.path) ? g.list.map((f) => f.path) : [])]);
  const on = () => (rows().includes(cursor() ?? "") ? cursor()! : rows()[0]!);
  const select = (row: string, block: ScrollLogicalPosition = "nearest") => {
    setCursor(row);
    requestAnimationFrame(() => list?.querySelector(row.endsWith("/") ? `[data-dir="${CSS.escape(row.slice(0, -1))}"]` : `[data-file="${CSS.escape(row)}"]`)?.scrollIntoView({ block }));
  };
  const step = (d: 1 | -1) => {
    const next = rows()[rows().indexOf(on()) + d];
    if (next) select(next);
  };
  const toggle = (dir: string) => {
    setOpen((v) => {
      const n = new Set(v);
      if (!n.delete(dir)) n.add(dir);
      return n;
    });
    select(`${dir}/`);
  };
  /** The PR view's Files, at `path` (or where the reader last was). */
  const read = (path?: string) => {
    if (path) (setCursor(path), setFile(path));
    setWhere("files");
    p.view();
  };
  const act = (row: string) => (row.endsWith("/") ? toggle(row.slice(0, -1)) : read(row));
  // Another PR starts with every folder closed. Back from the PR view, the file last read there
  // is the one selected, its folder open.
  onSettled(() => {
    const f = untrack(file);
    const g = f && untrack(groups).find((x) => x.list.some((y) => y.path === f));
    if (lastPr !== untrack(() => p.number)) {
      lastPr = untrack(() => p.number);
      setOpen(new Set<string>());
      setCursor(undefined);
      setFile(undefined);
    } else if (f && g) {
      setOpen((v) => new Set([...v, g.path]));
      select(f, "center");
    }
  });
  const files = () => tab() === "files";
  // Enter stays a focused control's own, but the list's row beside the panel gives it up.
  const free = () => {
    const el = document.activeElement;
    return files() && (!el?.closest("a,button,input,select,summary") || el.closest("[data-keys=list],[data-file],[data-dir]") !== null);
  };
  useKey("Files", "Shift+j", "Next folder or file", () => step(1), files);
  useKey("Files", "Shift+k", "Previous folder or file", () => step(-1), files);
  useKey("Files", "o", "Open the folder, or the file's diff", () => act(on()), files);
  useKey("Files", "Enter", "Open the folder, or the file's diff", () => act(on()), free);
  const all = () => setOpen(open().size ? new Set<string>() : new Set(groups().map((g) => g.path)));
  useKey("Files", "Shift+e", "Open / close every folder", all, files);

  const t = () => totals(p.data.files);
  const top = () => Math.max(...areas(p.data.files).map((a) => a.hand));
  const facts = (
    <div {...stylex.attrs(s.between)}>
      <span {...stylex.attrs(s.facts)}>
        <b>{t().files} files</b> <Lines add={t().add} rem={t().rem} /> <span {...stylex.attrs(b.muted)}>{p.data.commits.length} commits</span>
      </span>
    </div>
  );
  return (
    <>
      <div {...stylex.attrs(s.card, bypass() && s.danger)}>
        <div {...stylex.attrs(s.verdict)}>
          <VerdictMark />
          <div {...stylex.attrs(s.grow)}>
            <div {...stylex.attrs(s.strong)}>{verdict().title}</div>
            <div {...stylex.attrs(b.muted, b.small)}>{verdict().sub}</div>
          </div>
          <button type="button" {...stylex.attrs(b.button)} onClick={() => (setBypass(false), setM(!m()))}>{m() ? "Close" : merged() ? "Details" : "Merge…"} <Kbd k="m" /></button>
        </div>
        <Show when={m() && !merged()}>
          <RuleList />
          <Show when={conflicted()} fallback={<MethodPick />}><Conflict branch={p.head} /></Show>
          <Show when={broken().length}><BypassSwitch keys /></Show>
          <MergeButton keys wide />
        </Show>
      </div>
      <div role="tablist" aria-label="The PR" {...stylex.attrs(s.tabs)}>
        <For each={TABS}>
          {([id, name, k]) => (
            <button type="button" role="tab" aria-selected={tab() === id ? "true" : "false"} {...stylex.attrs(s.tab, tab() === id && s.tabOn)} onClick={() => setTab(id)}>
              {name} <Kbd k={k} />
            </button>
          )}
        </For>
      </div>
      <Show when={tab() === "brief" || tab() === "files"}>{facts}</Show>
      <Show when={tab() === "brief"}>
        <Description by={p.by()} lines={15} open={whole()} toggle={() => setWhole(!whole())}>{p.description()}</Description>
        <div {...stylex.attrs(b.rows)}>
          <For each={areas(p.data.files).slice(0, 5)}>
            {(a) => <AreaRow a={a} max={top()} pick={() => (setTab("files"), setOpen((v) => new Set([...v, a.path])), select(`${a.path}/`, "start"))} />}
          </For>
        </div>
        <Head more="All checks" k="x" go={() => setTab("checks")}><b>{counts().all} checks</b><CheckCounts /></Head>
        <ChecksBar />
        <Head more="All commits" k="h" go={() => setTab("commits")}><b>{p.data.commits.length} commits</b><span {...stylex.attrs(b.muted)}>the last 3</span></Head>
        <CommitList commits={p.data.commits.slice(0, 3)} max={3} terse />
      </Show>
      <Show when={tab() === "files"}>
        <div {...stylex.attrs(s.between)}>
          <span {...stylex.attrs(b.muted, b.small)}>
            <Kbd k="Shift+j" /> <Kbd k="Shift+k" /> move · <Kbd k="o" /> or <Kbd k="Enter" /> open{viewed().size ? ` · ${viewed().size} viewed` : ""}
          </span>
          <button type="button" {...stylex.attrs(b.button)} onClick={all}>{open().size ? "Close all" : "Open all"} <Kbd k="Shift+e" /></button>
        </div>
        <div ref={(el) => (list = el)} {...stylex.attrs(b.rows)}>
          <For each={groups()}>
            {(g) => (
              <>
                <AreaRow a={g} max={top()} open={open().has(g.path)} on={on() === `${g.path}/`} pick={() => toggle(g.path)} />
                <Show when={open().has(g.path)}>
                  <div {...stylex.attrs(s.inside)}>
                    <For each={g.list}>{(f) => <FileRow f={f} under={g.path} on={on() === f.path} pick={() => read(f.path)} />}</For>
                  </div>
                </Show>
              </>
            )}
          </For>
        </div>
      </Show>
      <Show when={tab() === "checks"}><ChecksBar /><CheckList all /><div><Rerun /></div></Show>
      <Show when={tab() === "commits"}><CommitList commits={p.data.commits} max={30} /></Show>
    </>
  );
}

const s = stylex.create({
  box: { gap: 12, marginBlock: 12, paddingInline: 16, display: "flex", flexDirection: "column", fontSize: 13, },
  card: { padding: 12, borderColor: colors.line, borderRadius: 8, borderStyle: "solid", borderWidth: 1, gap: 8, display: "flex", flexDirection: "column" },
  danger: { borderColor: colors.danger, boxShadow: `0 0 0 1px ${colors.danger}` },
  between: { gap: 10, alignItems: "center", display: "flex", justifyContent: "space-between" },
  facts: { gap: 8, alignItems: "baseline", display: "inline-flex", fontSize: 14 },
  verdict: { gap: 10, alignItems: "center", display: "flex" },
  grow: { flexBasis: 0, flexGrow: 1, minWidth: 0 },
  strong: { fontWeight: 650 },
  tabs: { gap: 2, display: "flex", flexWrap: "wrap", borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1 },
  tab: { font: "inherit", borderWidth: 0, paddingBlock: 6, paddingInline: 8, backgroundColor: { default: "transparent", ":hover": colors.hover }, color: colors.muted, cursor: "pointer", fontWeight: 600, borderBottomColor: "transparent", borderBottomStyle: "solid", borderBottomWidth: 2, marginBottom: -1 },
  tabOn: { color: colors.fg, borderBottomColor: colors.accent },
  inside: { borderInlineStartColor: colors.line, borderInlineStartStyle: "solid", borderInlineStartWidth: 1, display: "flex", flexDirection: "column", marginInlineStart: 12, paddingInlineStart: 6, marginBottom: 8, },
});
