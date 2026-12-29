// PROTOTYPE. The pieces the three variants share; each variant lays them out its own way.
import * as stylex from "@stylexjs/stylex";
import { createMemo, createSignal, For, onSettled, Show, type Element } from "solid-js";
import { Avatar } from "../../bits";
import { ago } from "../../time";
import { colors, fonts } from "../../tokens.stylex";
import { pathSegments, repoPath, Ticks } from "../ui";
import { commitChecks,
  auto, behind, blocked, broken, bypass, canBypass, checks, CONFLICTS, conflicted, counts, doMerge, merged, method, METHODS, phase, rerunFailed, rules,
  SCENARIOS, scenario, setAuto, setBypass, setMethod, setScenario, setVariant, split, toast, toastText, toggleViewed, variant, VARIANTS, verdict, viewed,
  type Area, type Check, type CheckState, type Commit, type PFile, type Scenario, type Totals,
} from "./data";
import { arrive, DRAWINGS, drawing } from "./files/model";

const SHORT = { p: "pages", a: "one scroll, windowed", c: "one scroll, everything drawn" } as const;
import { offers, show, useKey } from "./keys";

/** PROTOTYPE (phone): no keys on a phone, so no key caps. */
let noKeys: () => boolean = () => false;
export const setNoKeys = (f: () => boolean) => (noKeys = f);
export function Kbd(props: { k: string; on?: "fill" }) {
  return (
    <Show when={!noKeys()}><kbd aria-hidden="true" {...stylex.attrs(b.kbd, props.on === "fill" && b.kbdFill)}>
      {show(props.k)}
    </kbd></Show>
  );
}

const nf = (n: number) => n.toLocaleString("en");
export function Lines(props: { add: number; rem: number; big?: boolean }) {
  return (
    <span {...stylex.attrs(b.lines, props.big && b.linesBig)}>
      <Show when={props.add > 0}>
        <span {...stylex.attrs(b.add)}>+{nf(props.add)}</span>
      </Show>{" "}
      <Show when={props.rem > 0}>
        <span {...stylex.attrs(b.rem)}>−{nf(props.rem)}</span>
      </Show>
    </span>
  );
}

/** Five blocks, as GitHub's: how much of a change adds and removes. */
export function Ratio(props: { add: number; rem: number }) {
  const n = () => (props.add + props.rem === 0 ? 0 : Math.round((props.add / (props.add + props.rem)) * 5));
  return (
    <span aria-hidden="true" {...stylex.attrs(b.ratio)}>
      <For each={[0, 1, 2, 3, 4]}>{(i) => <span {...stylex.attrs(b.ratioBlock, i < n() ? b.ratioAdd : b.ratioRem)} />}</For>
    </span>
  );
}

// ---- Checks ------------------------------------------------------------------------------------

export const CHECK_WORD: Record<CheckState, string> = { failure: "failed", running: "running", queued: "queued", waiting: "waiting", success: "passed", skipped: "skipped" };
const GLYPH: Record<CheckState, string> = { failure: "✕", running: "", queued: "·", waiting: "·", success: "✓", skipped: "–" };

export function CheckIcon(props: { state: CheckState }) {
  return (
    <span role="img" aria-label={CHECK_WORD[props.state]} title={CHECK_WORD[props.state]} {...stylex.attrs(b.icon, icon[props.state])}>
      {GLYPH[props.state]}
    </span>
  );
}

/** "1 failed · 1 running · 9 passed", each with its icon. */
export function CheckCounts(props: { short?: boolean }) {
  const list = () =>
    ([["failure", counts().failure], ["running", counts().running], ["waiting", counts().waiting], ["success", counts().success], ["skipped", props.short ? 0 : counts().skipped]] as [CheckState, number][]).filter(([, n]) => n > 0);
  return (
    <span {...stylex.attrs(b.counts)}>
      <For each={list()} keyed={(x) => x[0]}>
        {(x) => (
          <span {...stylex.attrs(b.countOne)}>
            <CheckIcon state={x()[0]} />
            {x()[1]}
            {props.short ? "" : ` ${CHECK_WORD[x()[0]]}`}
          </span>
        )}
      </For>
    </span>
  );
}

/** One bar, a segment per check, in the list's order. */
export function ChecksBar() {
  return (
    <span aria-hidden="true" {...stylex.attrs(b.checksBar)}>
      <For each={checks()} keyed={(c) => c.name}>
        {(c) => <span {...stylex.attrs(b.seg, seg[c().state])} />}
      </For>
    </span>
  );
}

function CheckRow(props: { c: Check }) {
  return (
    <button type="button" data-row {...stylex.attrs(b.row)} onClick={() => toast(`Would open ${props.c.name}'s log`)}>
      <CheckIcon state={props.c.state} />
      <span {...stylex.attrs(b.rowMain)}>
        <span {...stylex.attrs(b.rowTitle)}>{props.c.name}</span>
        <span {...stylex.attrs(b.muted, b.small, props.c.state === "failure" && b.bad)}>{props.c.note}</span>
      </span>
      <Show when={props.c.required}>
        <span {...stylex.attrs(b.tag)}>required</span>
      </Show>
    </button>
  );
}

/** The checks: what needs a look first, the passed ones folded under one line. */
export function CheckList(props: { all?: boolean }) {
  const [open, setOpen] = createSignal(false);
  const first = () => checks().filter((c) => props.all || (c.state !== "success" && c.state !== "skipped"));
  const rest = () => (props.all ? [] : checks().filter((c) => c.state === "success" || c.state === "skipped"));
  return (
    <div {...stylex.attrs(b.rows)}>
      <For each={first()} keyed={(c) => c.name}>{(c) => <CheckRow c={c()} />}</For>
      <Show when={rest().length > 0}>
        <button type="button" data-row {...stylex.attrs(b.row, b.muted)} aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
          <CheckIcon state="success" />
          <span {...stylex.attrs(b.rowMain)}>
            {counts().success} passed{counts().skipped ? `, ${counts().skipped} skipped` : ""}
          </span>
          <span aria-hidden="true">{open() ? "⌄" : "›"}</span>
        </button>
      </Show>
      <Show when={open()}>
        <For each={rest()} keyed={(c) => c.name}>{(c) => <CheckRow c={c()} />}</For>
      </Show>
    </div>
  );
}

export function Rerun() {
  return (
    <Show when={counts().failure > 0}>
      <button type="button" {...stylex.attrs(b.button)} onClick={rerunFailed}>
        Re-run failed <Kbd k="e" />
      </button>
    </Show>
  );
}

// ---- Commits -----------------------------------------------------------------------------------

/** A commit's checks: how many ran of how many, and how many failed. */
function CommitChecks(props: { i: number; sha: string }) {
  const c = () => commitChecks(props.i, props.sha);
  return (
    <span {...stylex.attrs(b.commitChecks, b.small)}>
      <Show when={c()} fallback={<span {...stylex.attrs(b.muted)}>no checks</span>}>
        {(x) => (
          <>
            <Show when={x().failed > 0}><span {...stylex.attrs(b.bad)}>{x().failed} failed</span></Show>
            <span {...stylex.attrs(b.muted)}>{x().run}/{x().all} run</span>
            <CheckIcon state={x().failed ? "failure" : x().run < x().all ? "running" : "success"} />
          </>
        )}
      </Show>
    </span>
  );
}

/** A section's heading in the brief: what's in it, and the key to the whole of it. */
export function Head(props: { children: Element; more: string; k: string; go: () => void }) {
  return (
    <div {...stylex.attrs(b.head)}>
      {props.children}
      <span {...stylex.attrs(b.grow)} />
      <button type="button" {...stylex.attrs(b.headMore)} onClick={() => props.go()}>{props.more} <Kbd k={props.k} /></button>
    </div>
  );
}

export function CommitList(props: { commits: Commit[]; max: number; terse?: boolean }) {
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? props.commits : props.commits.slice(0, props.max));
  return (
    <div {...stylex.attrs(b.rows)}>
      <For each={shown()}>
        {(c, i) => (
          <button type="button" data-row {...stylex.attrs(b.row)} onClick={() => toast(`Would show ${c.sha} alone in Files`)}>
            <Avatar login={c.author} size={14} />
            <span {...stylex.attrs(b.rowMain)}>
              <span {...stylex.attrs(b.rowTitle)} title={c.title}>
                <Ticks text={c.title} />
              </span>
              <Show when={!props.terse}>
                <span {...stylex.attrs(b.muted, b.small)}>
                  <span {...stylex.attrs(b.mono)}>{c.sha}</span> · {ago(c.at)} · <Lines add={c.add} rem={c.rem} />
                </span>
              </Show>
            </span>
            <CommitChecks i={i()} sha={c.sha} />
            <Show when={props.terse}>
              <span {...stylex.attrs(b.muted, b.small, b.when)}>{ago(c.at)}</span>
            </Show>
          </button>
        )}
      </For>
      <Show when={!props.terse && !all() && props.commits.length > props.max}>
        <button type="button" data-row {...stylex.attrs(b.row, b.accent)} onClick={() => setAll(true)}>
          All {props.commits.length} commits ›
        </button>
      </Show>
    </div>
  );
}

// ---- Files -------------------------------------------------------------------------------------

export function Chevron(props: { open: boolean }) {
  return <span aria-hidden="true" {...stylex.attrs(b.chevron)}>{props.open ? "▼" : "▶"}</span>;
}

/** One folder's share: its name, its files, its lines, and a bar against the biggest. */
export function AreaRow(props: { a: Area; max: number; pick: () => void; on?: boolean; open?: boolean }) {
  const pct = () => `${Math.max(2, Math.sqrt(props.a.hand / props.max) * 100)}%`;
  return (
    <button type="button" data-row data-dir={props.a.path} aria-expanded={props.open === undefined ? undefined : props.open ? "true" : "false"} {...stylex.attrs(b.row, b.area, props.on && b.rowOn)} onClick={() => props.pick()}>
      <Show when={props.open !== undefined}><Chevron open={props.open!} /></Show>
      <span {...stylex.attrs(b.mono, b.areaName)}>{props.a.path}</span>
      <span {...stylex.attrs(b.areaBar)}>
        <span style={{ "--w": pct() }} {...stylex.attrs(b.areaFill)}>
          <Ratioed a={props.a} />
        </span>
      </span>
      <span {...stylex.attrs(b.muted, b.small, b.areaFiles)}>
        {props.a.files} {props.a.files === 1 ? "file" : "files"}{props.a.hand ? "" : ", generated"}
      </span>
      <span {...stylex.attrs(b.areaLines)}>
        <Lines add={props.a.add} rem={props.a.rem} />
      </span>
    </button>
  );
}
function Ratioed(props: { a: Totals }) {
  return (
    <>
      <span style={{ "--g": String(props.a.add) }} {...stylex.attrs(b.fillAdd)} />
      <span style={{ "--g": String(props.a.rem) }} {...stylex.attrs(b.fillRem)} />
    </>
  );
}

export function FileStatus(props: { s: PFile["status"] }) {
  const t = () => ({ added: "+", removed: "−", modified: "~", renamed: "→" })[props.s];
  return (
    <span title={props.s} aria-label={props.s} {...stylex.attrs(b.status, props.s === "added" ? b.add : props.s === "removed" ? b.rem : b.warn)}>
      {t()}
    </span>
  );
}

// ---- The description ----------------------------------------------------------------------------

/**
 * The description in a container of its own: the app's rendered Markdown, cut to its first
 * `lines` with the rest in place (`v`), or whole without `toggle`. A short one isn't cut.
 */
export function Description(props: { children: Element; by?: Element; lines: number; open: boolean; toggle?: () => void }) {
  const [long, setLong] = createSignal(false);
  let inner!: HTMLDivElement;
  onSettled(() => {
    const line = parseFloat(getComputedStyle(inner).lineHeight) || 20;
    const ro = new ResizeObserver(() => setLong(inner.offsetHeight > line * (props.lines + 1)));
    ro.observe(inner);
    return () => ro.disconnect();
  });
  const cut = () => long() && !props.open && !!props.toggle;
  return (
    <section aria-label="Description" {...stylex.attrs(b.desc)}>
      <div {...stylex.attrs(b.descHead)}>{props.by ?? "Description"}</div>
      <div style={{ "--clip": `${props.lines * 1.55}em` }} {...stylex.attrs(b.descBody, cut() && b.descClipped)}>
        <div ref={inner}>{props.children}</div>
      </div>
      <Show when={long() && props.toggle}>
        <button type="button" {...stylex.attrs(b.descMore)} onClick={() => props.toggle!()}>
          {props.open ? "Show less" : "Read all of it"} <Kbd k="v" />
        </button>
      </Show>
    </section>
  );
}

// ---- Diffs -------------------------------------------------------------------------------------

interface DRow {
  t: " " | "+" | "-" | "@";
  a?: number;
  b?: number;
  /** Its line in the text highlighted. */
  i: number;
  text: string;
}
function parse(rows: string[]): DRow[] {
  let a = 0, c = 0;
  return rows.map((r, i): DRow => {
    if (r.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(r);
      a = Number(m?.[1] ?? 1);
      c = Number(m?.[2] ?? 1);
      return { t: "@", i, text: m?.[3] ?? "" };
    }
    const t = r[0] as "+" | "-" | " ";
    const text = r.slice(1);
    if (t === "+") return { t, b: c++, i, text };
    if (t === "-") return { t, a: a++, i, text };
    return { t: " ", a: a++, b: c++, i, text };
  });
}
/** Side by side: each run of removed lines beside the added ones after it. */
function pairs(rows: DRow[]): [DRow | undefined, DRow | undefined][] {
  const out: [DRow | undefined, DRow | undefined][] = [];
  for (let i = 0; i < rows.length; ) {
    const r = rows[i]!;
    if (r.t === " " || r.t === "@") {
      out.push([r, r]);
      i++;
      continue;
    }
    const del: DRow[] = [], add: DRow[] = [];
    while (rows[i]?.t === "-") del.push(rows[i++]!);
    while (rows[i]?.t === "+") add.push(rows[i++]!);
    for (let k = 0; k < Math.max(del.length, add.length); k++) out.push([del[k], add[k]]);
  }
  return out;
}

/** One file's diff, coloured once its language is in. */
export function DiffBody(props: { f: PFile }) {
  const rows = createMemo(() => parse(props.f.rows));
  const [tok, setTok] = createSignal<Node[][]>();
  onSettled(() => {
    const f = props.f;
    void import("../../md/code")
      .then((c) => c.highlightLines(f.rows.map((r) => (r.startsWith("@@") ? "" : r.slice(1))).join("\n"), f.path))
      .then((l) => l && setTok(() => l));
  });
  const code = (r: DRow): Element => (tok()?.[r.i]?.map((n) => n.cloneNode(true)) ?? r.text) as Element;
  return (
    <div {...stylex.attrs(d.body)} data-diff>
      <Show
        when={split() && props.f.add > 0 && props.f.rem > 0}
        fallback={
          <For each={rows()}>
            {(r) => (
              <div data-hunk={r.t === "@" ? "" : undefined} {...stylex.attrs(d.line, tint[r.t])}>
                <Show when={r.t !== "@"} fallback={<span {...stylex.attrs(d.hunk)}>⋯ {r.text}</span>}>
                  <span {...stylex.attrs(d.no)}>{r.a}</span>
                  <span {...stylex.attrs(d.no)}>{r.b}</span>
                  <span {...stylex.attrs(d.sign)}>{r.t}</span>
                  <span>{code(r)}</span>
                </Show>
              </div>
            )}
          </For>
        }
      >
        <For each={pairs(rows())}>
          {([l, r]) => (
            <Show
              when={l?.t !== "@"}
              fallback={
                <div data-hunk {...stylex.attrs(d.line, tint["@"])}>
                  <span {...stylex.attrs(d.hunk)}>⋯ {l!.text}</span>
                </div>
              }
            >
              <div {...stylex.attrs(d.pair)}>
                <Half r={l} no={l?.a} code={code} />
                <Half r={r} no={r?.b} code={code} />
              </div>
            </Show>
          )}
        </For>
      </Show>
      <Show when={props.f.more}>
        <p {...stylex.attrs(d.more)}>
          {nf(props.f.more!)} more lines{props.f.generated ? " · generated" : ""} (left out of the prototype's data)
        </p>
      </Show>
    </div>
  );
}
function Half(props: { r: DRow | undefined; no: number | undefined; code: (r: DRow) => Element }) {
  return (
    <div {...stylex.attrs(d.half, props.r ? tint[props.r.t] : d.none)}>
      <span {...stylex.attrs(d.no)}>{props.no}</span>
      <span {...stylex.attrs(d.wrap)}>{props.r ? props.code(props.r) : ""}</span>
    </div>
  );
}

/** A file's bar over its diff: its name, its lines, and Viewed. */
export function FileHead(props: { f: PFile; current?: boolean; fold?: () => void; folded?: boolean }) {
  return (
    <div {...stylex.attrs(d.head, props.current && d.headOn)}>
      <Show when={props.fold}>
        <button type="button" {...stylex.attrs(b.plain)} aria-label={props.folded ? "Open" : "Fold"} onClick={() => props.fold!()}>
          {props.folded ? "▸" : "▾"}
        </button>
      </Show>
      <FileStatus s={props.f.status} />
      <span {...stylex.attrs(b.mono, d.path)} title={props.f.path}>
        {props.f.path}
      </span>
      <Lines add={props.f.add} rem={props.f.rem} />
      <span {...stylex.attrs(b.grow)} />
      <label {...stylex.attrs(d.viewed)}>
        <input type="checkbox" checked={viewed().has(props.f.path)} onChange={() => toggleViewed(props.f.path)} /> Viewed
        <Show when={props.current}>
          <Kbd k="w" />
        </Show>
      </label>
    </div>
  );
}

// ---- Merging -----------------------------------------------------------------------------------

const SIGN = { good: "✓", wait: "", bad: "!", done: "✓" } as const;
export function VerdictMark(props: { big?: boolean }) {
  return (
    <span aria-hidden="true" {...stylex.attrs(v.mark, v[verdict().tone], props.big && v.big)}>
      {verdict().tone === "wait" ? <span {...stylex.attrs(v.spin)} /> : SIGN[verdict().tone]}
    </span>
  );
}

export function RuleList() {
  return (
    <ul {...stylex.attrs(v.rules)}>
      <For each={rules()} keyed={(r) => r.text}>
        {(r) => (
          <li {...stylex.attrs(v.rule)}>
            <CheckIcon state={r().is === "met" ? "success" : r().is === "broken" ? "failure" : "running"} />
            <span {...stylex.attrs(bypass() && r().is !== "met" && v.struck)}>{r().text}</span>
            <span {...stylex.attrs(b.muted, b.small)}>{bypass() && r().is !== "met" ? <b {...stylex.attrs(b.bad)}>skipped by you</b> : r().why}</span>
          </li>
        )}
      </For>
      <li {...stylex.attrs(v.rule)}>
        <CheckIcon state={conflicted() ? "failure" : "success"} />
        <span>No conflicts with main</span>
        <span {...stylex.attrs(b.muted, b.small)}>{conflicted() ? `${CONFLICTS.length} files` : behind() ? `${behind()} commits behind, merges cleanly` : "up to date"}</span>
      </li>
    </ul>
  );
}

export function Conflict(props: { branch: string }) {
  const cmd = () => `git fetch origin && git switch ${props.branch} && git merge origin/main`;
  return (
    <div {...stylex.attrs(v.conflict)}>
      <For each={CONFLICTS}>
        {(p) => (
          <div {...stylex.attrs(v.rule)}>
            <CheckIcon state="failure" />
            <span {...stylex.attrs(b.mono)}>{p}</span>
          </div>
        )}
      </For>
      <div {...stylex.attrs(b.buttons)}>
        <button type="button" {...stylex.attrs(b.button)} onClick={() => (void navigator.clipboard?.writeText(cmd()), toast("Copied the commands"))}>
          Copy the git commands <Kbd k="y" />
        </button>
        <button type="button" {...stylex.attrs(b.button)} onClick={() => toast("Would open GitHub's conflict editor")}>
          Resolve on GitHub ↗
        </button>
      </div>
    </div>
  );
}

export function MethodPick(props: { keys?: boolean }) {
  return (
    <div role="radiogroup" aria-label="How to merge" {...stylex.attrs(v.methods)}>
      <For each={METHODS}>
        {(x) => (
          <button type="button" role="radio" aria-checked={method() === x.id ? "true" : "false"} title={x.says} {...stylex.attrs(v.method, method() === x.id && v.methodOn)} onClick={() => setMethod(x.id)}>
            {x.name} <Show when={props.keys}><Kbd k={x.key} /></Show>
          </button>
        )}
      </For>
    </div>
  );
}

/** The switch that arms a bypass: what it says is what it does. */
export function BypassSwitch(props: { keys?: boolean }) {
  return (
    <Show when={broken().length > 0 && !conflicted() && !merged()}>
      <Show
        when={canBypass()}
        fallback={<p {...stylex.attrs(b.p, b.muted, b.small)}>Only a repository admin can merge past these rules.</p>}
      >
        <label {...stylex.attrs(v.bypass, bypass() && v.bypassOn)}>
          <input type="checkbox" checked={bypass()} onChange={(e) => setBypass(e.currentTarget.checked)} />
          <span>
            Merge without meeting {broken().length === 1 ? "this rule" : `these ${broken().length} rules`} (admin bypass)
          </span>
          <Show when={props.keys}>
            <Kbd k="b" />
          </Show>
        </label>
      </Show>
    </Show>
  );
}

const METHOD_VERB = { squash: "Squash and merge", merge: "Merge", rebase: "Rebase and merge" } as const;

/** The one merge button: green when the rules are met, waiting or off when not, red and striped when it bypasses them. */
export function MergeButton(props: { keys?: boolean; wide?: boolean }) {
  const waits = () => broken().length > 0 && broken().every((r) => r.is === "waiting");
  return (
    <Show when={!merged()}>
      <Show when={!bypass() && waits()}>
        <button type="button" {...stylex.attrs(v.go, v.goAuto, props.wide && v.wide)} onClick={() => setAuto(!auto())}>
          {auto() ? "Cancel auto-merge" : "Merge when checks pass"} <Show when={props.keys}><Kbd k="Mod+Enter" on="fill" /></Show>
        </button>
      </Show>
      <Show when={bypass()}>
        <button type="button" {...stylex.attrs(v.go, v.goBypass, props.wide && v.wide)} disabled={phase() !== "idle"} onClick={doMerge}>
          {phase() === "merging" ? "Merging…" : `Bypass ${broken().length} ${broken().length === 1 ? "rule" : "rules"} and merge`}
          <Show when={props.keys}><Kbd k="Mod+Shift+Enter" on="fill" /></Show>
        </button>
      </Show>
      <Show when={!bypass() && !waits()}>
        <button type="button" {...stylex.attrs(v.go, props.wide && v.wide)} disabled={blocked() || phase() !== "idle"} onClick={doMerge}>
          {phase() === "merging" ? "Merging…" : METHOD_VERB[method()]}
          <Show when={props.keys && !blocked()}><Kbd k="Mod+Enter" on="fill" /></Show>
        </button>
      </Show>
    </Show>
  );
}

/** The merge keys, while the merge controls are open (`on`). */
export function useMergeKeys(on: () => boolean) {
  const open = () => on() && !merged();
  useKey("Merging", "Mod+Enter", "Merge, or merge when the checks pass", () => {
    if (!blocked()) doMerge();
    else if (!conflicted() && broken().every((r) => r.is === "waiting")) setAuto(!auto());
    else toast(conflicted() ? "Conflicts have to be resolved first" : "Blocked by rules. B turns the bypass on");
  }, open);
  useKey("Merging", "Mod+Shift+Enter", "Merge, bypassing rules", () => (bypass() ? doMerge() : toast(canBypass() ? "Turn the bypass on first (B)" : "You can't bypass rules here")), open);
  useKey("Merging", "b", "Bypass on / off", () => {
    if (!broken().length || conflicted()) toast("Nothing to bypass");
    else if (!canBypass()) toast("Only a repository admin can bypass rules here");
    else setBypass(!bypass());
  }, open);
  for (const x of METHODS) useKey("Merging", x.key, x.name, () => setMethod(x.id), open);
}

// ---- The prototype's own: toast, keys, switcher ------------------------------------------------

export function Toast() {
  return (
    <Show when={toastText()}>
      {(t) => (
        <div role="status" {...stylex.attrs(p.toast)}>
          {t()}
        </div>
      )}
    </Show>
  );
}

/** Every key on offer, by group (`?`). */
export function KeySheet() {
  const [open, setOpen] = createSignal(false);
  useKey("Anywhere", "?", "These keys", () => setOpen(!open()));
  useKey("Anywhere", "Escape", "Close these keys", () => setOpen(false), open);
  const groups = () => {
    const by = new Map<string, Map<string, string>>();
    for (const o of offers()) {
      if (o.key === "Escape" || !(o.when?.() ?? true)) continue;
      if (!by.has(o.group)) by.set(o.group, new Map());
      by.get(o.group)!.set(o.key, o.says());
    }
    return [...by];
  };
  return (
    <Show when={open()}>
      <div {...stylex.attrs(p.scrim)} onClick={() => setOpen(false)}>
        <div role="dialog" aria-label="Keys" {...stylex.attrs(p.sheet)} onClick={(e) => e.stopPropagation()}>
          <For each={groups()}>
            {([name, keys]) => (
              <section>
                <h3 {...stylex.attrs(b.h3)}>{name}</h3>
                <For each={[...keys]}>
                  {([k, says]) => (
                    <div {...stylex.attrs(p.keyRow)}>
                      <span>{says}</span>
                      <Kbd k={k} />
                    </div>
                  )}
                </For>
              </section>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}

// PROTOTYPE (#241): the Files scroll's drawings read their URL once, so a change reloads.
const hasFiles = () => new URLSearchParams(location.search).has("files");
function goParam(k: string, v: string) {
  const u = new URL(location.href);
  if (v) u.searchParams.set(k, v);
  else u.searchParams.delete(k);
  if (k === "files" && v) u.searchParams.set("place", "files");
  location.assign(u.pathname + u.search);
}

export function Switcher() {
  const ss = Object.keys(SCENARIOS) as Scenario[];
  return (
    <div {...stylex.attrs(p.bar)} data-proto-bar>
      <button type="button" {...stylex.attrs(p.barButton)} title="Switch between the prototype and the app as it is" onClick={() => setVariant(variant() === "on" ? "off" : "on")}>
        {VARIANTS[variant()]} ⇄
      </button>
      <Show when={variant() === "on"}>
        <span {...stylex.attrs(p.barRule)} />
        <select aria-label="The PR's state" {...stylex.attrs(p.barSelect)} value={scenario()} onChange={(e) => (setScenario(e.currentTarget.value as Scenario), e.currentTarget.blur())}>
          <For each={ss}>{(x) => <option value={x} selected={x === scenario()}>PR: {SCENARIOS[x]}</option>}</For>
        </select>
        <span {...stylex.attrs(p.barRule)} />
        <select aria-label="How Files draws the diff" {...stylex.attrs(p.barSelect)} onChange={(e) => goParam("files", e.currentTarget.value)}>
          <option value="" selected={!hasFiles()}>Files: as before</option>
          <option value="d" selected={new URLSearchParams(location.search).get("files") === "d"}>Files: the rest of the diff (#253)</option>
          <For each={["p", "a", "c"] as const}>{(d) => <option value={d} title={DRAWINGS[d]} selected={hasFiles() && new URLSearchParams(location.search).get("files") !== "d" && drawing() === d}>Files: {SHORT[d]}</option>}</For>
        </select>
        <Show when={hasFiles() && new URLSearchParams(location.search).get("files") !== "d"}>
          <select aria-label="How the diffs arrive" {...stylex.attrs(p.barSelect)} onChange={(e) => goParam("arrive", e.currentTarget.value)}>
            <option value="kept" selected={arrive() === "kept"}>Arrive: kept ahead</option>
            <option value="select" selected={arrive() === "select"}>Arrive: nothing kept</option>
            <option value="slow" selected={arrive() === "slow"}>Arrive: GitHub slow</option>
          </select>
        </Show>
      </Show>
    </div>
  );
}

export const branchHref = (repo: string, branch: string) => `https://github.com/${repoPath(repo)}/tree/${pathSegments(branch)}`;

const spin = stylex.keyframes({ to: { transform: "rotate(360deg)" } });
const icon = stylex.create({
  failure: { backgroundColor: colors.dangerBg, color: colors.accentFg },
  running: { borderColor: colors.unowned, borderStyle: "solid", borderWidth: 2, animationDuration: "1.1s", animationIterationCount: "infinite", animationName: { default: spin, "@media (prefers-reduced-motion: reduce)": "none" }, animationTimingFunction: "linear", borderTopColor: "transparent", },
  queued: { borderColor: colors.unowned, borderStyle: "solid", borderWidth: 1.5, color: colors.unowned },
  waiting: { borderColor: colors.unowned, borderStyle: "dashed", borderWidth: 1.5, color: colors.unowned },
  success: { color: colors.open, fontSize: 13 },
  skipped: { color: colors.muted },
});
const seg = stylex.create({
  failure: { backgroundColor: colors.danger },
  running: { backgroundColor: colors.unowned },
  queued: { backgroundColor: colors.unowned, opacity: 0.5 },
  waiting: { backgroundColor: colors.unowned, opacity: 0.3 },
  success: { backgroundColor: colors.open },
  skipped: { backgroundColor: colors.line },
});

export const b = stylex.create({
  kbd: { borderColor: colors.line, borderRadius: 4, borderStyle: "solid", borderWidth: 1, paddingInline: 4, color: colors.muted, display: "inline-block", fontFamily: fonts.mono, fontSize: 10.5, fontWeight: 500, lineHeight: "15px", textAlign: "center", whiteSpace: "nowrap", minWidth: 8, },
  kbdFill: { borderColor: "currentColor", color: "inherit", opacity: 0.8 },
  lines: { fontSize: 12, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
  linesBig: { fontSize: "inherit" },
  add: { color: colors.open },
  rem: { color: colors.danger },
  warn: { color: colors.warn },
  bad: { color: colors.danger },
  ratio: { gap: 1, display: "inline-flex" },
  ratioBlock: { borderRadius: 1, height: 8, width: 8 },
  ratioAdd: { backgroundColor: colors.open },
  ratioRem: { backgroundColor: colors.danger },
  icon: { borderRadius: 999, alignItems: "center", boxSizing: "border-box", display: "inline-flex", flexShrink: 0, fontSize: 9, fontWeight: 700, justifyContent: "center", lineHeight: 1, height: 14, width: 14 },
  counts: { gap: 10, display: "inline-flex", flexWrap: "wrap" },
  countOne: { gap: 4, alignItems: "center", display: "inline-flex", whiteSpace: "nowrap" },
  checksBar: { gap: 2, display: "flex", height: 5 },
  seg: { borderRadius: 2, flexBasis: 0, flexGrow: 1 },
  rows: { display: "flex", flexDirection: "column" },
  row: {
    font: "inherit",
    borderRadius: 6,
    borderWidth: 0,
    gap: 8,
    outline: { default: "none", ":focus-visible": `2px solid ${colors.accent}` },
    paddingBlock: 5,
    paddingInline: 8,
    alignItems: "center",
    backgroundColor: { default: "transparent", ":focus-visible": colors.selected, ":hover": colors.hover },
    color: colors.fg,
    cursor: "pointer",
    display: "flex",
    textAlign: "start",
    minWidth: 0,
  },
  rowOn: { backgroundColor: colors.selected },
  rowMain: { gap: 1, display: "flex", flexBasis: 0, flexDirection: "column", flexGrow: 1, minWidth: 0 },
  rowTitle: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  tag: { borderColor: colors.line, borderRadius: 999, borderStyle: "solid", borderWidth: 1, paddingInline: 6, color: colors.muted, fontSize: 10.5 },
  area: { gap: 10 },
  chevron: { color: colors.muted, flexShrink: 0, fontSize: 9, width: 10 },
  commitChecks: { gap: 6, alignItems: "center", display: "inline-flex", flexShrink: 0, whiteSpace: "nowrap" },
  when: { flexShrink: 0, textAlign: "end", width: 28 },
  head: { gap: 10, alignItems: "center", display: "flex", marginTop: 6 },
  headMore: { font: "inherit", borderRadius: 6, borderWidth: 0, paddingBlock: 3, paddingInline: 6, backgroundColor: { default: "transparent", ":hover": colors.hover }, color: colors.accent, cursor: "pointer", fontSize: 12 },
  areaName: { overflow: "hidden", flexBasis: "34%", flexGrow: 0, flexShrink: 0, textOverflow: "ellipsis", whiteSpace: "nowrap" },
  areaBar: { display: "flex", flexBasis: 0, flexGrow: 1, height: 6, minWidth: 20 },
  areaFill: { borderRadius: 3, overflow: "hidden", display: "flex", width: "var(--w)" },
  fillAdd: { backgroundColor: colors.open, flexBasis: 0, flexGrow: "var(--g)" },
  fillRem: { backgroundColor: colors.danger, flexBasis: 0, flexGrow: "var(--g)" },
  areaFiles: { textAlign: "end", whiteSpace: "nowrap", minWidth: 52 },
  areaLines: { textAlign: "end", width: 98 },
  status: { flexShrink: 0, fontWeight: 700, textAlign: "center", width: 10 },
  muted: { color: colors.muted },
  accent: { color: colors.accent },
  small: { fontSize: 12 },
  mono: { fontFamily: fonts.mono, fontSize: 12 },
  grow: { flexGrow: 1 },
  p: { margin: 0, lineHeight: 1.5, overflowWrap: "anywhere" },
  h: { fontWeight: 650, marginTop: 4 },
  li: { listStyle: "disc", display: "list-item", marginInlineStart: 18, },
  desc: { borderColor: colors.line, borderRadius: 8, borderStyle: "solid", borderWidth: 1, overflow: "hidden", flexShrink: 0 },
  descHead: { paddingBlock: 7, paddingInline: 14, backgroundColor: colors.bgRaised, color: colors.muted, fontSize: 12, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1 },
  descBody: { paddingBlock: 12, paddingInline: 14, fontSize: 13, lineHeight: 1.55 },
  descClipped: { overflow: "hidden", maskImage: `linear-gradient(${colors.fg} 82%, transparent)`, maxHeight: "var(--clip)" },
  descMore: { font: "inherit", borderWidth: 0, paddingBlock: 8, backgroundColor: { default: "transparent", ":hover": colors.hover }, color: colors.accent, cursor: "pointer", borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, width: "100%" },
  link: { font: "inherit", padding: 0, borderWidth: 0, textDecoration: { default: "none", ":hover": "underline" }, backgroundColor: "transparent", color: colors.accent, cursor: "pointer", marginTop: 6 },
  plain: { font: "inherit", padding: 0, borderWidth: 0, backgroundColor: "transparent", color: colors.muted, cursor: "pointer", width: 14 },
  button: { borderColor: colors.line, borderRadius: 6, borderStyle: "solid", borderWidth: 1, gap: 6, paddingInline: 10, alignItems: "center", backgroundColor: { default: colors.bg, ":hover": colors.hover }, color: colors.fg, cursor: "pointer", display: "inline-flex", fontFamily: fonts.ui, fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", height: 28, },
  buttons: { gap: 8, display: "flex", flexWrap: "wrap" },
  h3: { margin: 0, color: colors.muted, fontSize: 11, fontWeight: 650, letterSpacing: "0.04em", textTransform: "uppercase" },
});

const tint = stylex.create({
  " ": {},
  "+": { backgroundColor: colors.diffAddBg },
  "-": { backgroundColor: colors.diffDelBg },
  "@": { backgroundColor: colors.bgRaised, color: colors.muted },
});
const d = stylex.create({
  body: { backgroundColor: colors.bg, fontFamily: fonts.mono, fontSize: 12, lineHeight: "19px", overflowX: "auto" },
  line: { whiteSpace: "pre", minWidth: "max-content" },
  no: { paddingInline: 6, boxSizing: "border-box", color: colors.muted, display: "inline-block", flexShrink: 0, textAlign: "end", userSelect: "none", width: 46 },
  sign: { color: colors.muted, display: "inline-block", userSelect: "none", width: 14 },
  hunk: { paddingInline: 12, fontSize: 11.5 },
  pair: { display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" },
  half: { display: "flex", minHeight: 19 },
  wrap: { overflowWrap: "anywhere", whiteSpace: "pre-wrap", minWidth: 0, },
  none: { backgroundColor: colors.bgRaised },
  more: { margin: 0, padding: 10, color: colors.muted, fontFamily: fonts.ui, fontSize: 12 },
  head: { gap: 8, paddingInline: 12, alignItems: "center", backgroundColor: colors.bgRaised, boxSizing: "border-box", display: "flex", position: "sticky", zIndex: 1, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1, height: 36, top: 0 },
  headOn: { boxShadow: `inset 3px 0 0 ${colors.accent}` },
  path: { overflow: "hidden", fontWeight: 600, textOverflow: "ellipsis", whiteSpace: "nowrap" },
  viewed: { gap: 5, alignItems: "center", color: colors.muted, cursor: "pointer", display: "flex", flexShrink: 0, fontSize: 12 },
});

const v = stylex.create({
  mark: { borderRadius: 999, alignItems: "center", boxSizing: "border-box", color: colors.accentFg, display: "inline-flex", flexShrink: 0, fontSize: 12, fontWeight: 800, justifyContent: "center", height: 20, width: 20 },
  big: { fontSize: 17, height: 30, width: 30 },
  good: { backgroundColor: colors.openBg },
  wait: { borderColor: colors.unowned, borderStyle: "solid", borderWidth: 2, animationDuration: "1.1s", animationIterationCount: "infinite", animationName: { default: spin, "@media (prefers-reduced-motion: reduce)": "none" }, animationTimingFunction: "linear", borderTopColor: "transparent", },
  bad: { backgroundColor: colors.dangerBg },
  done: { backgroundColor: colors.doneBg },
  spin: { display: "none" },
  rules: { margin: 0, padding: 0, gap: 6, listStyle: "none", display: "flex", flexDirection: "column" },
  rule: { gap: 8, alignItems: "center", display: "flex", flexWrap: "wrap", lineHeight: 1.35 },
  struck: { textDecoration: "line-through" },
  conflict: { gap: 8, display: "flex", flexDirection: "column" },
  methods: { borderColor: colors.line, borderRadius: 7, borderStyle: "solid", borderWidth: 1, overflow: "hidden", display: "flex" },
  method: { font: "inherit", borderWidth: 0, gap: 5, paddingBlock: 5, paddingInline: 8, alignItems: "center", backgroundColor: { default: colors.bg, ":hover": colors.hover }, color: colors.muted, cursor: "pointer", display: "flex", flexGrow: 1, fontSize: 12, justifyContent: "center", whiteSpace: "nowrap" },
  methodOn: { backgroundColor: { default: colors.selected, ":hover": colors.selected }, color: colors.fg, fontWeight: 600 },
  bypass: { borderColor: colors.line, borderRadius: 7, borderStyle: "dashed", borderWidth: 1, gap: 8, paddingBlock: 7, paddingInline: 10, alignItems: "center", cursor: "pointer", display: "flex", fontSize: 12.5, lineHeight: 1.35 },
  bypassOn: { borderColor: colors.danger, borderStyle: "solid", backgroundColor: colors.diffDelBg, color: colors.danger, fontWeight: 600 },
  go: { borderRadius: 7, borderWidth: 0, gap: 8, paddingInline: 14, alignItems: "center", backgroundColor: { default: colors.openBg, ":disabled": colors.hover }, color: { default: colors.accentFg, ":disabled": colors.muted }, cursor: { default: "pointer", ":disabled": "default" }, display: "inline-flex", fontFamily: fonts.ui, fontSize: 13, fontWeight: 650, justifyContent: "center", whiteSpace: "nowrap", height: 34 },
  goAuto: { backgroundColor: colors.accentBg, color: colors.accentFg },
  goBypass: { backgroundColor: colors.dangerBg, backgroundImage: `repeating-linear-gradient(-45deg, ${colors.accentFg} 0 5px, transparent 5px 10px)`, backgroundRepeat: "no-repeat", backgroundSize: "12px 100%", color: colors.accentFg, paddingInlineStart: 26, },
  wide: { width: "100%" },
});

const p = stylex.create({
  toast: { borderRadius: 8, paddingBlock: 8, paddingInline: 14, backgroundColor: colors.fg, boxShadow: `0 6px 20px ${colors.popShadow}`, color: colors.bg, fontSize: 13, position: "fixed", transform: "translateX(-50%)", zIndex: 60, bottom: 56, left: "50%" },
  scrim: { inset: 0, alignItems: "center", backgroundColor: colors.popShadow, display: "flex", justifyContent: "center", position: "fixed", zIndex: 50, },
  sheet: { padding: 20, borderRadius: 10, gap: 20, backgroundColor: colors.pop, boxShadow: `0 8px 30px ${colors.popShadow}`, columnWidth: 240, fontSize: 13, maxHeight: "76vh", overflowY: "auto", width: "min(760px, 92vw)" },
  keyRow: { paddingBlock: 3, display: "flex", justifyContent: "space-between" },
  bar: { borderRadius: 999, gap: 8, paddingBlock: 4, paddingInline: 12, alignItems: "center", backgroundColor: colors.fg, boxShadow: `0 6px 24px ${colors.popShadow}`, color: colors.bg, display: "flex", fontFamily: fonts.ui, fontSize: 12.5, position: "fixed", transform: "translateX(-50%)", zIndex: 70, left: "50%", top: 5, },
  barButton: { font: "inherit", borderRadius: 999, borderWidth: 0, paddingInline: 8, backgroundColor: "transparent", color: "inherit", cursor: "pointer", fontSize: 15, whiteSpace: "nowrap" },
  barRule: { backgroundColor: colors.muted, height: 16, width: 1 },
  barSelect: { font: "inherit", borderRadius: 6, borderWidth: 0, paddingBlock: 2, backgroundColor: colors.fg, color: colors.bg, cursor: "pointer" },
});
