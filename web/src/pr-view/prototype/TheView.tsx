// PROTOTYPE. The PR view: Files is its first tab, then today's Canvas, Path and Order. The facts are
// the side panel's job (PanelBrief.tsx), so there's no overview here; a status bar keeps the PR's
// state in reach on every tab, each part opening in a drawer over it, and merging in a sheet.
// Files is every file in one scroll, its list by purpose (with an analysis) or by folder.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createSignal, For, onSettled, Show, untrack, type Element } from "solid-js";
import { colors } from "../../tokens.stylex";
import { Chevron, AreaRow, b, BypassSwitch, CheckCounts, CheckList, ChecksBar, CommitList, Conflict, Description, Kbd, Lines, MergeButton, MethodPick, Rerun, RuleList, useMergeKeys, VerdictMark } from "./bits";
import { areas, broken, bypass, rerunFailed, toast, conflicted, file, merged, openCode, setBypass, setFile, setWhere, totals, verdict, where, type PFile } from "./data";
import { DiffFiles } from "./diff/DiffView";
import { isDiffProto } from "./diff/opts";
import { FilesScroll } from "./files/Scroll";
import { moveRow, useKey } from "./keys";
import { Explorers, EXPLORERS, explore, FileRow, FilterBox, LazyDiff, onTab, sorted, SplitToggle, useCodeKeys, useFirst, WithPurposes, type PurposeFiles, type VP } from "./shell";

type Drawer = "checks" | "commits" | "desc" | "folders";

export function TheView(p: VP) {
  const [drawer, setDrawer] = createSignal<Drawer>();
  const [sheet, setSheet] = createSignal(false);
  let side: HTMLElement | undefined;
  const flip = (d: Drawer) => {
    setDrawer(drawer() === d ? undefined : d);
    requestAnimationFrame(() => side?.querySelector<HTMLElement>("[data-row]")?.focus({ preventScroll: true }));
  };
  const closeSheet = () => (setBypass(false), setSheet(false));
  useKey("Places", "p", "Back to the side panel", p.leave);
  useKey("Places", "1", "Files", () => setWhere("files"));
  for (const x of EXPLORERS) useKey("Places", x.key, x.name, () => explore(p.nav(), (n) => n.tab(x.id)));
  useKey("This PR", "m", "Merge…", () => (sheet() ? closeSheet() : setSheet(true)));
  useKey("This PR", "x", "Checks", () => flip("checks"));
  useKey("This PR", "h", "Commits", () => flip("commits"));
  useKey("This PR", "v", "Description", () => flip("desc"));
  useKey("This PR", "e", "Re-run failed checks", () => (rerunFailed(), toast("Failed checks started again")));
  useKey("This PR", "u", "Update the branch from main", () => toast("Would merge main into the branch"));
  useKey("This PR", "y", "Copy the git commands for a conflict", () => toast("Copied the commands"), conflicted);
  useKey("This PR", "Shift+o", "Open on GitHub", () => toast("Would open GitHub"));
  useKey("This PR", "g", "Changes by folder", () => flip("folders"));
  useKey("Moving", "Escape", "Close the drawer", () => setDrawer(undefined), () => drawer() !== undefined);
  useKey("Moving", "j", "Next row", () => side && moveRow(side, 1), () => drawer() !== undefined);
  useKey("Moving", "k", "Previous row", () => side && moveRow(side, -1), () => drawer() !== undefined);
  useMergeKeys(sheet);
  useKey("Merging", "Escape", "Close merging", closeSheet, sheet);

  const t = () => totals(p.data.files);
  const list = () => areas(p.data.files);
  const max = () => Math.max(...list().map((a) => a.hand));
  return (
    <>
      <header {...stylex.attrs(s.bar)}>
        <a href={p.back} {...stylex.attrs(b.accent, s.back)}>← {p.repo.split("/")[1]}#{p.number} <Kbd k="p" /></a>
        <span {...stylex.attrs(s.title)} title={p.title}>{p.title}</span>
        <span {...stylex.attrs(b.grow)} />
        <nav role="tablist" aria-label="Views" {...stylex.attrs(s.tabs)}>
          <T on={where() === "files"} name="Files" k="1" pick={() => setWhere("files")} />
          <For each={EXPLORERS}>{(x) => <T on={onTab(p, x.id)} name={x.name} k={x.key} pick={() => explore(p.nav(), (n) => n.tab(x.id))} />}</For>
        </nav>
      </header>
      <div {...stylex.attrs(s.mid)}>
        <Show when={where() === "files"}>
          <CodeC {...p} />
        </Show>
        <Explorers {...p} />
        <Show when={drawer()}>
          {(d) => (
            <aside ref={(el) => (side = el)} aria-label="Detail" {...stylex.attrs(s.drawer)}>
              <div {...stylex.attrs(s.drawerHead)}>
                <b>{{ checks: "Checks", commits: `${p.data.commits.length} commits`, desc: "Description", folders: "Changes by folder" }[d()]}</b>
                <span {...stylex.attrs(b.grow)} />
                <Show when={d() === "checks"}><Rerun /></Show>
                <button type="button" {...stylex.attrs(b.button)} onClick={() => setDrawer(undefined)}>Close <Kbd k="Escape" /></button>
              </div>
              <div {...stylex.attrs(s.drawerBody)}>
                <Show when={d() === "checks"}><ChecksBar /><CheckList all /></Show>
                <Show when={d() === "commits"}><CommitList commits={p.data.commits} max={40} /></Show>
                <Show when={d() === "desc"}><Description lines={15} open>{p.description()}</Description></Show>
                <Show when={d() === "folders"}>
                  <For each={list()}>{(a) => <AreaRow a={a} max={max()} pick={() => (setDrawer(undefined), openCode(sorted(a.list)[0]!.path))} />}</For>
                </Show>
              </div>
            </aside>
          )}
        </Show>
      </div>
      <footer {...stylex.attrs(s.status)}>
        <Seg k="m" act={() => setSheet(true)}><VerdictMark /><span {...stylex.attrs(s.strong)}>{verdict().title}</span></Seg>
        <Seg k="x" on={drawer() === "checks"} act={() => flip("checks")}><CheckCounts short /></Seg>
        <Seg k="g" on={drawer() === "folders"} act={() => flip("folders")}>{t().files} files <Lines add={t().add} rem={t().rem} /></Seg>
        <Seg k="h" on={drawer() === "commits"} act={() => flip("commits")}>{p.data.commits.length} commits</Seg>
        <Seg k="v" on={drawer() === "desc"} act={() => flip("desc")}>Description</Seg>
        <span {...stylex.attrs(b.grow)} />
        <span {...stylex.attrs(b.muted)}>All keys <Kbd k="?" /></span>
      </footer>
      <Show when={sheet()}>
        <div {...stylex.attrs(s.scrim)} onClick={closeSheet}>
          <div role="dialog" aria-label="Merge" {...stylex.attrs(s.sheet, bypass() && s.sheetDanger)} onClick={(e) => e.stopPropagation()}>
            <Show when={bypass()}>
              <div {...stylex.attrs(s.hazard)}>Bypassing {broken().length} {broken().length === 1 ? "rule" : "rules"} of {p.base}. GitHub records it under your name.</div>
            </Show>
            <div {...stylex.attrs(s.sheetBody)}>
              <div {...stylex.attrs(s.sheetHead)}>
                <VerdictMark big />
                <div>
                  <div {...stylex.attrs(s.sheetTitle)}>{verdict().title}</div>
                  <div {...stylex.attrs(b.muted)}>{p.repo}#{p.number} into {p.base}</div>
                </div>
              </div>
              <Show when={!merged()}>
                <RuleList />
                <Show when={conflicted()} fallback={<MethodPick keys />}><Conflict branch={p.head} /></Show>
                <BypassSwitch keys />
              </Show>
              <div {...stylex.attrs(s.sheetFoot)}>
                <button type="button" {...stylex.attrs(b.button, s.cancel)} onClick={closeSheet}>{merged() ? "Close" : "Cancel"} <Kbd k="Escape" /></button>
                <MergeButton keys />
              </div>
            </div>
          </div>
        </div>
      </Show>
    </>
  );
}

function T(props: { on: boolean; name: string; k: string; pick: () => void }) {
  return (
    <button type="button" role="tab" aria-selected={props.on ? "true" : "false"} {...stylex.attrs(s.tab, props.on && s.tabOn)} onClick={() => props.pick()}>
      {props.name} <Kbd k={props.k} />
    </button>
  );
}
function Seg(props: { k: string; act: () => void; on?: boolean; children: Element }) {
  return (
    <button type="button" {...stylex.attrs(s.seg, props.on && b.rowOn)} onClick={() => props.act()}>
      {props.children} <Kbd k={props.k} />
    </button>
  );
}

function CodeC(p: VP) {
  // #253: the rest of the diff view, on its own made-up PR.
  if (isDiffProto()) return <DiffFiles {...p} />;
  // #241: the Files scroll at full size, drawn three ways.
  if (new URLSearchParams(location.search).has("files"))
    return (
      <WithPurposes graph={p.graph} none={<FilesScroll {...p} />}>
        {(ps) => <FilesScroll {...p} purposes={ps} />}
      </WithPurposes>
    );
  return (
    <WithPurposes graph={p.graph} none={<Stream {...p} />}>
      {(ps) => <Stream {...p} purposes={ps} />}
    </WithPurposes>
  );
}

/** How the list is grouped, kept from PR to PR. */
const [by, setBy] = createSignal<"purpose" | "folder">("purpose");

function Stream(p: VP & { purposes?: PurposeFiles[] }) {
  const [q, setQ] = createSignal("");
  /** The groups folded in the list; their diffs stay in the scroll. */
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set<string>());
  /** Whether a folded group holds the file being read: its heading is marked in its place. */
  function standsFor(name: string) {
    return folded().has(name) && here() === name;
  }
  const fold = (name: string) => setFolded((v) => { const n = new Set(v); if (!n.delete(name)) n.add(name); return n; });
  const here = () => groups().find((g) => g.list.some((f) => f.path === file()))?.name;
    const groups = (): { name: string; under?: string; list: PFile[] }[] => {
    const all = sorted(p.data.files, q());
    if (!p.purposes || by() === "folder") return areas(all).map((a) => ({ name: a.path, under: a.path, list: sorted(a.list) }));
    const left = new Set(all);
    const out = p.purposes.map((x) => {
      const mine = new Set(x.files);
      const list = [...left].filter((f) => mine.has(f.path));
      for (const f of list) left.delete(f);
      return { name: x.name, list };
    });
    return [...out, { name: "No purpose named", list: [...left] }].filter((g) => g.list.length);
  };
  const flat = () => groups().flatMap((g) => g.list);
  useFirst(flat);
  let pane!: HTMLDivElement, side!: HTMLDivElement, box!: HTMLInputElement;
  let jump = 0;
  const go = (path: string) => {
    setFile(path);
    jump = Date.now();
    pane.querySelector(`[data-section="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "start" });
    show(path);
  };
  const show = (path: string) => requestAnimationFrame(() => side.querySelector(`[data-file="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" }));
  // The list follows the scroll.
  const onScroll = () => {
    if (Date.now() - jump < 700) return;
    const top = pane.getBoundingClientRect().top + 60;
    const at = [...pane.querySelectorAll<HTMLElement>("[data-section]")].findLast((x) => x.getBoundingClientRect().top <= top);
    if (at && at.dataset.section !== file()) (setFile(at.dataset.section!), show(at.dataset.section!));
  };
  useCodeKeys({ step: (d) => { const n = flat()[flat().findIndex((f) => f.path === file()) + d]; if (n) go(n.path); }, scroller: () => pane, filter: () => box.focus() });
  // Comes in at the file picked in the side panel, or the one last read here; a new grouping keeps
  // the reader's file in view.
  const land = () => void requestAnimationFrame(() => untrack(file) && go(untrack(file)!));
  onSettled(() => { land(); });
  createEffect(by, () => { land(); }, { defer: true });
  useKey("Files", "c", "Fold / unfold this group", () => here() && fold(here()!), () => where() === "files");
  useKey("Files", "Shift+e", "Fold / unfold all groups", () => setFolded(folded().size ? new Set<string>() : new Set(groups().map((g) => g.name))), () => where() === "files");
  useKey("Files", "f", "Group by purpose / folder", () => setBy(by() === "purpose" ? "folder" : "purpose"), () => where() === "files" && !!p.purposes);
  return (
    <div {...stylex.attrs(s.code)}>
      <div {...stylex.attrs(s.side)}>
        <FilterBox ref={(el) => (box = el)} q={q()} set={setQ} done={() => {}} />
        <div {...stylex.attrs(s.sideBar)}>
          <Show when={p.purposes} fallback={<span {...stylex.attrs(b.muted, b.small)}>By folder</span>}>
            <div role="radiogroup" aria-label="Group files by" {...stylex.attrs(s.by)}>
              <For each={["purpose", "folder"] as const}>
                {(x) => (
                  <button type="button" role="radio" aria-checked={by() === x ? "true" : "false"} {...stylex.attrs(s.byOne, by() === x && s.byOn)} onClick={() => setBy(x)}>
                    {x === "purpose" ? "Purpose" : "Folder"}
                  </button>
                )}
              </For>
            </div>
            <Kbd k="f" />
            <span {...stylex.attrs(b.grow)} />
          </Show>
          <SplitToggle />
        </div>
        <div ref={side} {...stylex.attrs(s.list)}>
          <For each={groups()}>
            {(g) => (
              <>
                <button type="button" aria-expanded={folded().has(g.name) ? "false" : "true"} {...stylex.attrs(s.gName, standsFor(g.name) && b.rowOn)} onClick={() => fold(g.name)}>
                  <Chevron open={!folded().has(g.name)} />
                  <span {...stylex.attrs(b.grow)}>{g.name} <span {...stylex.attrs(b.muted)}>{g.list.length}</span></span>
                  <Lines add={totals(g.list).add} rem={totals(g.list).rem} />
                </button>
                <Show when={!folded().has(g.name)}>
                  <For each={g.list}>{(f) => <FileRow f={f} under={g.under} on={file() === f.path} pick={() => go(f.path)} />}</For>
                </Show>
              </>
            )}
          </For>
        </div>
      </div>
      <div ref={pane} {...stylex.attrs(s.pane)} onScroll={onScroll}>
        <For each={flat()}>{(f) => <LazyDiff f={f} current={file() === f.path} />}</For>
      </div>
    </div>
  );
}

const s = stylex.create({
  bar: { gap: 10, paddingInline: 14, alignItems: "center", display: "flex", flexShrink: 0, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1, height: 42 },
  back: { textDecoration: "none", flexShrink: 0, fontSize: 13 },
  title: { overflow: "hidden", fontSize: 14, fontWeight: 600, textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  tabs: { gap: 2, display: "flex", flexShrink: 0 },
  tab: { font: "inherit", borderRadius: 6, borderWidth: 0, paddingBlock: 4, paddingInline: 9, backgroundColor: { default: "transparent", ":hover": colors.hover }, color: colors.muted, cursor: "pointer", fontSize: 12.5, fontWeight: 600 },
  tabOn: { backgroundColor: { default: colors.selected, ":hover": colors.selected }, color: colors.fg },
  mid: { display: "flex", flexGrow: 1, fontSize: 13, position: "relative", minHeight: 0 },
  strong: { fontWeight: 650 },
  drawer: { insetBlock: 0, backgroundColor: colors.bg, borderInlineStartColor: colors.line, borderInlineStartStyle: "solid", borderInlineStartWidth: 1, boxShadow: `-8px 0 24px ${colors.popShadow}`, display: "flex", flexDirection: "column", position: "absolute", zIndex: 8, right: 0, width: "min(520px, 92vw)", },
  drawerHead: { gap: 8, paddingInline: 16, alignItems: "center", display: "flex", flexShrink: 0, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1, height: 46 },
  drawerBody: { padding: 16, gap: 10, display: "flex", flexDirection: "column", overflowY: "auto", },
  status: { gap: 2, paddingInline: 8, alignItems: "center", backgroundColor: colors.bgRaised, display: "flex", flexShrink: 0, fontSize: 12, borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, height: 34 },
  seg: { font: "inherit", borderRadius: 6, borderWidth: 0, gap: 7, paddingInline: 9, alignItems: "center", backgroundColor: { default: "transparent", ":hover": colors.hover }, color: colors.fg, cursor: "pointer", display: "inline-flex", whiteSpace: "nowrap", height: 26 },
  scrim: { inset: 0, backgroundColor: colors.popShadow, display: "flex", justifyContent: "center", position: "fixed", zIndex: 40, paddingTop: "14vh", },
  sheet: { borderRadius: 12, overflow: "hidden", alignSelf: "flex-start", backgroundColor: colors.pop, boxShadow: `0 12px 40px ${colors.popShadow}`, color: colors.fg, fontSize: 13, width: "min(500px, 94vw)" },
  sheetDanger: { boxShadow: `0 0 0 2px ${colors.danger}, 0 12px 40px ${colors.popShadow}` },
  hazard: { paddingBlock: 10, paddingInline: 20, backgroundColor: colors.dangerBg, backgroundImage: `repeating-linear-gradient(-45deg, ${colors.accentFg} 0 8px, transparent 8px 16px)`, backgroundRepeat: "no-repeat", backgroundSize: "100% 8px", color: colors.accentFg, fontWeight: 650, paddingBlockStart: 18, },
  sheetBody: { padding: 20, gap: 14, display: "flex", flexDirection: "column", },
  sheetHead: { gap: 12, alignItems: "center", display: "flex" },
  sheetTitle: { fontSize: 16, fontWeight: 650 },
  sheetFoot: { gap: 8, display: "flex", justifyContent: "flex-end" },
  cancel: { height: 34 },
  code: { display: "flex", flexGrow: 1, minWidth: 0 },
  by: { borderColor: colors.line, borderRadius: 6, borderStyle: "solid", borderWidth: 1, overflow: "hidden", display: "flex" },
  byOne: { font: "inherit", borderWidth: 0, paddingInline: 9, backgroundColor: { default: colors.bg, ":hover": colors.hover }, color: colors.muted, cursor: "pointer", fontSize: 12, height: 26 },
  byOn: { backgroundColor: { default: colors.selected, ":hover": colors.selected }, color: colors.fg, fontWeight: 600 },
  side: { borderInlineEndColor: colors.line, borderInlineEndStyle: "solid", borderInlineEndWidth: 1, display: "flex", flexDirection: "column", flexShrink: 0, width: 380, },
  sideBar: { gap: 6, paddingInline: 8, alignItems: "center", display: "flex", flexShrink: 0, paddingBottom: 8 },
  list: { paddingInline: 6, display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0, overflowY: "auto", paddingBottom: 60, },
  gName: { font: "inherit", borderRadius: 6, borderWidth: 0, gap: 6, paddingBlock: 5, paddingInline: 8, alignItems: "baseline", backgroundColor: { default: "transparent", ":hover": colors.hover }, color: colors.fg, cursor: "pointer", display: "flex", flexShrink: 0, fontSize: 12, fontWeight: 650, lineHeight: 1.3, textAlign: "start", marginTop: 8 },
  pane: { flexGrow: 1, minWidth: 0, overflowY: "auto", },
});
