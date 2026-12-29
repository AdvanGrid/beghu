// PROTOTYPE (#232, README.md "The phone"). The PR's panel, merging and Files on a phone (below
// 720 px), in three variants switched by the strip at the top (`?pv=a|b|c`):
//
// - A, "Under the list": the panel stays where a phone has it today, under the list. Tabs are a
//   strip. Merging is a full-screen sheet, and a bypass asks again in a dialog. Files is a screen
//   of its own, every diff in one scroll, long lines scrolling sideways, the list in a sheet.
// - B, "Pages": the PR is a page over the list, its tabs a bar at the foot. Merging is a page,
//   and a bypass is a button held down. A file is a page of its own, prev and next at the foot,
//   long lines wrapped. The map stays the PR view.
// - C, "Files in the PR view": the PR is a page over the list, the merge line a bar at the foot
//   that opens into a sheet, a bypass a slider. Files is the PR view's, beside its map: every
//   diff in one scroll, the file list in a drawer like the map's, wrapping a switch.
//   Round 2, C picked: the panel itself is the page, an issue's too; tabs swipe sideways; Files is
//   one file at a time, ending at the file's end, Viewed in the drawer's peek. A swipe drags the
//   next tab in, and goes back if let go short.
//
// Every screen past the panel is a browser history entry, so the phone's Back walks out of it.
// Checks, rules and merges are made up (data.ts); the diffs are real.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Errored, For, Loading, onSettled, Show, untrack, type Element } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { colors, fonts } from "../../tokens.stylex";
import { b, BypassSwitch, CheckCounts, CheckList, ChecksBar, CommitList, Description, FileStatus, Lines, MergeButton, MethodPick, RuleList, setNoKeys, Toast, VerdictMark } from "./bits";
import {
  areas, broken, byFolder, bypass, CONFLICTS, conflicted, counts, doMerge, merged, phase, rerunFailed, scenario, SCENARIOS, setBypass, setScenario, setVariant, toast, toggleViewed, totals, variant, verdict, viewed,
  type Area, type PFile, type PrData, type Scenario,
} from "./data";
import { WithData } from "./shell";
import { setWrapOn } from "./files/model";
import type { Case } from "./diff/rows";
import { asFile, Bar, Page } from "./diff/DiffView";
import { isDiffProto, loadCases } from "./diff/opts";

// ---- The variant, the phone, and the history entries -------------------------------------------

export const PV = { a: "Under the list", b: "Pages", c: "Files in the PR view" } as const;
type Pv = keyof typeof PV;
const readPv = (): Pv => {
  const v = new URLSearchParams(location.search).get("pv") ?? sessionStorage.getItem("proto.pv");
  return v === "a" || v === "b" || v === "c" ? v : "a";
};
const [pv, setPvS] = createSignal<Pv>(readPv());
export { pv };
const setPv = (v: Pv) => {
  sessionStorage.setItem("proto.pv", v);
  const u = new URL(location.href);
  u.searchParams.set("pv", v);
  history.replaceState({ ...history.state, ph: undefined }, "", u);
  setPh({ s: "panel" });
  setBypass(false);
  setPvS(v);
};

const PHONE = "(max-width: 719.98px)";
// `?phone=1` forces the phone layout on a wider screen (an unfolded Fold), `?phone=0` drops it.
const forced = new URLSearchParams(location.search).get("phone") ?? sessionStorage.getItem("proto.phone");
if (forced === "1" || forced === "0") sessionStorage.setItem("proto.phone", forced);
const [phone, setPhone] = createSignal(forced === "1" || matchMedia(PHONE).matches);
matchMedia(PHONE).addEventListener("change", (e) => setPhone(forced === "1" || e.matches));
/** On a phone, with the prototype on. */
export const phoneProto = () => phone() && variant() === "on";

/** Where the phone stands past the panel: a history entry each. */
interface Ph {
  s: "panel" | "merge" | "confirm" | "files" | "list";
  /** The file Files was opened at, or the file page's. */
  f?: string;
}
const [ph, setPh] = createSignal<Ph>((history.state as { ph?: Ph } | null)?.ph ?? { s: isDiffProto() ? "files" : "panel" });
addEventListener("popstate", (e) => setPh((e.state as { ph?: Ph } | null)?.ph ?? { s: "panel" }));
const push = (next: Ph) => {
  history.pushState({ ...history.state, ph: next }, "", location.href);
  setPh(next);
};
/** In place of this entry: a file page's prev and next. */
const swap = (next: Ph) => {
  history.replaceState({ ...history.state, ph: next }, "", location.href);
  setPh(next);
};
const back = () => history.back();

/** The panel's tab, kept from PR to PR. */
type Tab = "brief" | "files" | "checks" | "commits" | "talk";
const [tab, setTab] = createSignal<Tab>("brief");
const tabNow = tab;
/** The panel's own content (the properties, the body, the comments) is the Discussion tab's, in A. */
export const phoneTalkHidden = () => phoneProto() && pv() !== "b" && tab() !== "talk";
/** C: an issue or a PR is a page over the list, opened and left the same way (IssuePanel.tsx). */
export const phonePage = () => phoneProto() && pv() === "c";
const TABS: [Tab, string][] = [["brief", "Brief"], ["files", "Files"], ["checks", "Checks"], ["commits", "Commits"], ["talk", "Discussion"]];

// The controls close with their screen: the bypass is off again the next time they open.
createEffect(ph, (p, prev) => {
  if (prev && (prev.s === "merge" || prev.s === "confirm") && p.s !== "merge" && p.s !== "confirm") setBypass(false);
});

// ---- The panel ---------------------------------------------------------------------------------

export interface PhoneProps {
  number: number;
  owner: string;
  repo: string;
  title: string;
  head: string;
  description: () => Element;
  by: () => Element;
}

setNoKeys(phoneProto);

export function PhonePr(props: PhoneProps) {
  const navigate = useNavigate();
  /** The phone's PR view (today's map and drawer), its number leading back here. */
  const map = () => navigate(`/${props.owner}/${props.repo}/pull/${props.number}/view`, { state: { back: location.pathname + location.search } });
  const close = () => navigate(`/issues${location.search}`);
  return (
    <Errored fallback={(e) => <p>The prototype broke: {String(e())} {(e() as Error)?.stack}</p>}>
    <WithData number={props.number}>
      {(data) => (
        <>
          <Show when={pv() !== "c"}>
            <Strip />
          </Show>
          <Show when={pv() === "a"}>
            <A {...props} data={data} map={map} />
          </Show>
          <Show when={pv() === "b"}>
            <B {...props} data={data} map={map} close={close} />
          </Show>
          <Show when={pv() === "c"}>
            <C {...props} data={data} map={map} close={close} />
          </Show>
          <Toast />
        </>
      )}
    </WithData>
    </Errored>
  );
}

/** The prototype's own strip: the variant, the PR's state, and the app as it is. */
function Strip() {
  const order = Object.keys(PV) as Pv[];
  const step = (d: number) => setPv(order[(order.indexOf(pv()) + d + order.length) % order.length]!);
  return (
    <div {...stylex.attrs(x.strip)} data-proto-bar>
      <button type="button" {...stylex.attrs(x.stripButton)} aria-label="Previous variant" onClick={() => step(-1)}>‹</button>
      <span {...stylex.attrs(x.stripName)}>{pv().toUpperCase()} · {PV[pv()]}</span>
      <button type="button" {...stylex.attrs(x.stripButton)} aria-label="Next variant" onClick={() => step(1)}>›</button>
      <select aria-label="The PR's state" {...stylex.attrs(x.stripSelect)} value={scenario()} onChange={(e) => (setScenario(e.currentTarget.value as Scenario), e.currentTarget.blur())}>
        <For each={Object.keys(SCENARIOS) as Scenario[]}>{(k) => <option value={k} selected={k === scenario()}>{SCENARIOS[k]}</option>}</For>
      </select>
      <button type="button" {...stylex.attrs(x.stripButton)} title="The app as it is" onClick={() => setVariant("off")}>Today</button>
    </div>
  );
}

type Inner = PhoneProps & { data: PrData; map: () => void };

/** The tab's content, the same in every variant. `files` opens Files at a file. */
function TabBody(p: Inner & { files: (path: string) => void; tab?: Tab }) {
  const tab = () => p.tab ?? tabNow();
  const [whole, setWhole] = createSignal(false);
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set<string>());
  const groups = () => byFolder(p.data.files);
  const top = () => Math.max(...areas(p.data.files).map((a) => a.hand));
  const t = () => totals(p.data.files);
  const toggle = (dir: string) =>
    setOpen((v) => {
      const n = new Set(v);
      if (!n.delete(dir)) n.add(dir);
      return n;
    });
  return (
    <div {...stylex.attrs(x.body)}>
      <Show when={tab() === "brief" || tab() === "files"}>
        <div {...stylex.attrs(x.facts)}>
          <b>{t().files} files</b> <Lines add={t().add} rem={t().rem} /> <span {...stylex.attrs(b.muted)}>{p.data.commits.length} commits</span>
        </div>
      </Show>
      <Show when={tab() === "brief"}>
        <Description by={p.by()} lines={4} open={whole()} toggle={() => setWhole(!whole())}>{p.description()}</Description>
        <div {...stylex.attrs(x.section)}>
          <span {...stylex.attrs(b.h3)}>Most changed</span>
          <For each={areas(p.data.files).slice(0, 5)}>{(a) => <Folder a={a} max={top()} pick={() => (setTab("files"), setOpen((v) => new Set([...v, a.path])))} />}</For>
        </div>
        <button type="button" {...stylex.attrs(x.sectionHead)} onClick={() => setTab("checks")}>
          <b>{counts().all} checks</b> <CheckCounts short /> <span {...stylex.attrs(x.more)}>›</span>
        </button>
        <ChecksBar />
        <button type="button" {...stylex.attrs(x.sectionHead)} onClick={() => setTab("commits")}>
          <b>{p.data.commits.length} commits</b> <span {...stylex.attrs(b.muted)}>the last 3</span> <span {...stylex.attrs(x.more)}>›</span>
        </button>
        <CommitList commits={p.data.commits.slice(0, 3)} max={3} terse />
      </Show>
      <Show when={tab() === "files"}>
        <div {...stylex.attrs(x.between)}>
          <span {...stylex.attrs(b.muted, b.small)}>{viewed().size ? `${viewed().size} viewed` : "Tap a folder, then a file"}</span>
          <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={() => setOpen(open().size ? new Set<string>() : new Set(groups().map((g) => g.path)))}>{open().size ? "Close all" : "Open all"}</button>
        </div>
        <div {...stylex.attrs(b.rows)}>
          <For each={groups()}>
            {(g) => (
              <>
                <Folder a={g} max={top()} open={open().has(g.path)} pick={() => toggle(g.path)} />
                <Show when={open().has(g.path)}>
                  <div {...stylex.attrs(x.inside)}>
                    <For each={g.list}>{(f) => <FileLine f={f} under={g.path} pick={() => p.files(f.path)} />}</For>
                  </div>
                </Show>
              </>
            )}
          </For>
        </div>
      </Show>
      <Show when={tab() === "checks"}>
        <ChecksBar />
        <CheckList all />
        <Show when={counts().failure > 0}>
          <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={() => (rerunFailed(), toast("Failed checks started again"))}>Re-run failed</button>
        </Show>
      </Show>
      <Show when={tab() === "commits"}>
        <CommitList commits={p.data.commits} max={30} />
      </Show>
      <Show when={tab() === "talk" && pv() === "c" && p.tab}>
        <span {...stylex.attrs(b.h3)}>Discussion</span>
        <p {...stylex.attrs(b.p, b.muted, b.small)}>The properties, the description and the comments.</p>
      </Show>
      <Show when={tab() === "talk" && pv() === "b"}>
        <Description by={p.by()} lines={10} open toggle={undefined}>{p.description()}</Description>
        <p {...stylex.attrs(b.p, b.muted, b.small)}>The properties and the comments follow here, as the panel shows them today.</p>
      </Show>
    </div>
  );
}

/** A folder on a phone: two lines, its name and lines over its bar. */
function Folder(props: { a: Area; max: number; pick: () => void; open?: boolean }) {
  const pct = () => `${Math.max(2, Math.sqrt(props.a.hand / props.max) * 100)}%`;
  return (
    <button type="button" aria-expanded={props.open === undefined ? undefined : props.open ? "true" : "false"} {...stylex.attrs(b.row, x.folder)} onClick={() => props.pick()}>
      <span {...stylex.attrs(x.folderTop)}>
        <Show when={props.open !== undefined}><span aria-hidden="true" {...stylex.attrs(b.chevron)}>{props.open ? "▼" : "▶"}</span></Show>
        <span {...stylex.attrs(b.mono, x.folderName)}><bdi>{props.a.path}</bdi></span>
        <span {...stylex.attrs(b.muted, b.small)}>{props.a.files}</span>
        <Lines add={props.a.add} rem={props.a.rem} />
      </span>
      <span {...stylex.attrs(x.bar)}>
        <span style={{ "--w": pct() }} {...stylex.attrs(x.barFill)} />
      </span>
    </button>
  );
}

/** A file in a list: its name, then the folder its heading doesn't say, quieter, on a line under it. */
function FileLine(props: { f: PFile; under?: string; pick: () => void; on?: boolean }) {
  const name = () => props.f.path.slice(props.f.path.lastIndexOf("/") + 1);
  const dir = () => {
    const d = props.f.path.slice(0, -name().length - 1);
    return props.under && d.startsWith(props.under) ? d.slice(props.under.length + 1) : d;
  };
  return (
    <button type="button" data-file={props.f.path} {...stylex.attrs(b.row, x.fileLine, props.on && b.rowOn, viewed().has(props.f.path) && x.seen)} onClick={() => props.pick()}>
      <FileStatus s={props.f.status} />
      <span {...stylex.attrs(b.rowMain)}>
        <span {...stylex.attrs(x.fileName)}>{name()}</span>
        <Show when={dir()}>
          <span {...stylex.attrs(x.fileDir)}><bdi>{dir()}</bdi></span>
        </Show>
      </span>
      <Show when={viewed().has(props.f.path)} fallback={<Lines add={props.f.add} rem={props.f.rem} />}>
        <span {...stylex.attrs(b.muted)}>✓</span>
      </Show>
    </button>
  );
}

// ---- Merging -----------------------------------------------------------------------------------

/** What the merge controls hold in every variant; `go` is the variant's way to bypass. */
function Controls(p: { head: string; go: Element }) {
  return (
    <div {...stylex.attrs(x.controls)}>
      <div {...stylex.attrs(x.verdict)}>
        <VerdictMark big />
        <div {...stylex.attrs(b.rowMain)}>
          <b>{verdict().title}</b>
          <span {...stylex.attrs(b.muted, b.small)}>{verdict().sub}</span>
        </div>
      </div>
      <Show when={!merged()}>
        <RuleList />
        <Show when={conflicted()} fallback={<MethodPick />}>
          <PhoneConflict head={p.head} />
        </Show>
        <BypassSwitch />
        <Show when={bypass()}>
          <div {...stylex.attrs(x.stripes)}>GitHub records this bypass under your name.</div>
        </Show>
        <div {...stylex.attrs(x.goSlot)}>
          <Show when={bypass()} fallback={<MergeButton wide />}>{p.go}</Show>
        </div>
      </Show>
    </div>
  );
}

function PhoneConflict(props: { head: string }) {
  const cmd = () => `git fetch origin && git switch ${props.head} && git merge origin/main`;
  return (
    <div {...stylex.attrs(x.controls)}>
      <p {...stylex.attrs(b.p, b.small)}>Conflicts in {CONFLICTS.length} files have to be resolved first. On a phone, that's GitHub's editor, or these commands at a computer:</p>
      <code {...stylex.attrs(x.cmd)}>{cmd()}</code>
      <div {...stylex.attrs(b.buttons)}>
        <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={() => (void navigator.clipboard?.writeText(cmd()), toast("Copied the commands"))}>Copy the commands</button>
        <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={() => toast("Would open GitHub's conflict editor")}>Resolve on GitHub ↗</button>
      </div>
    </div>
  );
}

const nRules = () => `${broken().length} ${broken().length === 1 ? "rule" : "rules"}`;

/** A: the red button asks again, in a dialog of its own (a history entry). */
function AskAgain() {
  return (
    <button type="button" {...stylex.attrs(x.go, x.goBypass)} disabled={phase() !== "idle"} onClick={() => push({ s: "confirm" })}>
      {phase() === "merging" ? "Merging…" : `Bypass ${nRules()} and merge…`}
    </button>
  );
}
function Confirm() {
  return (
    <div {...stylex.attrs(x.scrim, x.center)} onClick={back}>
      <div role="alertdialog" aria-label="Bypass and merge" {...stylex.attrs(x.dialog)} onClick={(e) => e.stopPropagation()}>
        <b>Merge without meeting {broken().length === 1 ? "this rule" : `these ${broken().length} rules`}?</b>
        <ul {...stylex.attrs(x.ruleList)}>
          <For each={broken()}>{(r) => <li><s>{r.text}</s> <span {...stylex.attrs(b.muted)}>{r.why}</span></li>}</For>
        </ul>
        <p {...stylex.attrs(b.p, b.small, b.muted)}>GitHub records the bypass under your name.</p>
        <div {...stylex.attrs(x.dialogButtons)}>
          <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={back}>Cancel</button>
          <button type="button" {...stylex.attrs(x.go, x.goBypass)} onClick={() => (doMerge(), back())}>Bypass and merge</button>
        </div>
      </div>
    </div>
  );
}

/** B: the red button merges only once it has been held down for a second and a half. */
function HoldToMerge() {
  const [held, setHeld] = createSignal(0);
  let raf = 0;
  let from = 0;
  const HOLD = 1500;
  const tick = (t: number) => {
    const v = Math.min(1, (t - from) / HOLD);
    setHeld(v);
    if (v >= 1) {
      doMerge();
      setHeld(0);
      return;
    }
    raf = requestAnimationFrame(tick);
  };
  const start = (e: PointerEvent) => {
    if (phase() !== "idle") return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    from = performance.now();
    raf = requestAnimationFrame(tick);
  };
  const stop = () => {
    cancelAnimationFrame(raf);
    if (held() > 0 && held() < 1) toast("Hold it down to bypass and merge");
    setHeld(0);
  };
  return (
    <button
      type="button"
      {...stylex.attrs(x.go, x.goBypass, x.hold)}
      disabled={phase() !== "idle"}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span style={{ "--p": `${held() * 100}%` }} {...stylex.attrs(x.holdFill)} />
      <span {...stylex.attrs(x.holdText)}>{phase() === "merging" ? "Merging…" : `Hold to bypass ${nRules()} and merge`}</span>
    </button>
  );
}

/** C: the knob has to be slid to the end of its track. */
function SlideToMerge() {
  const [at, setAt] = createSignal(0);
  let track!: HTMLDivElement;
  let x0 = 0;
  let drag = false;
  const KNOB = 44;
  const room = () => track.clientWidth - KNOB - 4;
  return (
    <div ref={track} {...stylex.attrs(x.track)}>
      <span {...stylex.attrs(x.trackText)}>{phase() === "merging" ? "Merging…" : `Slide to bypass ${nRules()} and merge`}</span>
      <span
        role="slider"
        aria-label={`Slide to bypass ${nRules()} and merge`}
        aria-valuenow={Math.round(at() * 100)}
        style={{ "--x": `${at() * room()}px` }}
        {...stylex.attrs(x.knob)}
        onPointerDown={(e) => {
          if (phase() !== "idle") return;
          drag = true;
          x0 = e.clientX;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => drag && setAt(Math.max(0, Math.min(1, (e.clientX - x0) / room())))}
        onPointerUp={() => {
          drag = false;
          if (at() > 0.92) doMerge();
          setAt(0);
        }}
        onPointerCancel={() => ((drag = false), setAt(0))}
      >
        »
      </span>
    </div>
  );
}

// ---- Diffs -------------------------------------------------------------------------------------

interface DRow {
  t: " " | "+" | "-" | "@";
  no?: number;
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
    if (t === "+") return { t, no: c++, i, text: r.slice(1) };
    if (t === "-") return { t, no: a++, i, text: r.slice(1) };
    a++;
    return { t: " ", no: c++, i, text: r.slice(1) };
  });
}

/**
 * One file's diff in one column, one line number (the new one; the old one on a removed line).
 * `wrap` breaks long lines under themselves; otherwise the whole diff scrolls sideways.
 */
function PhoneDiff(props: { f: PFile; wrap: boolean }) {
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
    <div {...stylex.attrs(x.diff, !props.wrap && x.diffScroll)}>
      <div {...stylex.attrs(!props.wrap && x.diffWide)}>
        <For each={rows()}>
          {(r) => (
            <Show when={r.t !== "@"} fallback={<div data-hunk {...stylex.attrs(x.hunk)}>⋯ {r.text}</div>}>
              <div {...stylex.attrs(x.dline, tint[r.t])}>
                <span {...stylex.attrs(x.no)}>{r.no}</span>
                <span {...stylex.attrs(x.sign)}>{r.t === " " ? "" : r.t === "-" ? "−" : "+"}</span>
                <span {...stylex.attrs(props.wrap ? x.wrapped : x.unwrapped)}>{code(r)}</span>
              </div>
            </Show>
          )}
        </For>
      </div>
      <Show when={props.f.more}>
        <p {...stylex.attrs(x.left)}>{props.f.more!.toLocaleString("en")} more lines{props.f.generated ? " · generated" : ""} (left out of the prototype's data)</p>
      </Show>
    </div>
  );
}

/** A file's heading in a scroll of diffs: stuck to the top while its diff is on screen. */
function FileHeading(props: { f: PFile; noCheck?: boolean }) {
  const name = () => props.f.path.slice(props.f.path.lastIndexOf("/") + 1);
  const dir = () => props.f.path.slice(0, -name().length);
  return (
    <div {...stylex.attrs(x.head)}>
      <FileStatus s={props.f.status} />
      <span {...stylex.attrs(x.headPath)}>
        <span {...stylex.attrs(x.headDir)}><bdi>{dir()}</bdi></span>
        <span {...stylex.attrs(x.headName)}>{name()}</span>
      </span>
      <Lines add={props.f.add} rem={props.f.rem} />
      <Show when={!props.noCheck}>
        <label {...stylex.attrs(x.viewed)}>
          <input type="checkbox" checked={viewed().has(props.f.path)} onChange={() => toggleViewed(props.f.path)} {...stylex.attrs(x.check)} />
          <span {...stylex.attrs(x.srOnly)}>Viewed</span>
        </label>
      </Show>
    </div>
  );
}

/** Every diff in one scroll, each drawn once near the screen. Reports the file at the top. */
function Stream(props: { files: PFile[]; wrap: boolean; at?: string; onTop: (path: string) => void; scroller: (el: HTMLDivElement) => void; foot?: number }) {
  let el!: HTMLDivElement;
  onSettled(() => {
    props.scroller(el);
    const to = untrack(() => props.at);
    if (to) el.querySelector(`[data-section="${CSS.escape(to)}"]`)?.scrollIntoView();
    const on = () => {
      const top = el.getBoundingClientRect().top + 2;
      const secs = [...el.querySelectorAll<HTMLElement>("[data-section]")];
      const cur = secs.findLast((s) => s.getBoundingClientRect().top <= top) ?? secs[0];
      if (cur) props.onTop(cur.dataset.section!);
    };
    el.addEventListener("scroll", on, { passive: true });
    on();
    return () => el.removeEventListener("scroll", on);
  });
  return (
    <div ref={el} style={{ "--foot": `${props.foot ?? 0}px` }} {...stylex.attrs(x.stream)}>
      <For each={props.files}>{(f) => <Section f={f} wrap={props.wrap} />}</For>
    </div>
  );
}
function Section(props: { f: PFile; wrap: boolean }) {
  const [near, setNear] = createSignal(false);
  let el!: HTMLElement;
  onSettled(() => {
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && (setNear(true), io.disconnect()), { rootMargin: "1200px" });
    io.observe(el);
    return () => io.disconnect();
  });
  return (
    <section ref={el} data-section={props.f.path} {...stylex.attrs(x.sectionBox)}>
      <FileHeading f={props.f} />
      <Show when={!viewed().has(props.f.path)}>
        <Show when={near()} fallback={<div style={{ "--h": `${props.f.rows.length * 18}px` }} {...stylex.attrs(x.ghost)} />}>
          <PhoneDiff f={props.f} wrap={props.wrap} />
        </Show>
      </Show>
    </section>
  );
}
const goTo = (el: HTMLElement | undefined, path: string) => el?.querySelector(`[data-section="${CSS.escape(path)}"]`)?.scrollIntoView();
/** The files in the panel's order: by folder, the biggest folders first. */
const ordered = (d: PrData) => byFolder(d.files).flatMap((g) => g.list);

/** The file list, by folder, with a filter: A's sheet and C's drawer. */
function FileList(props: { data: PrData; on?: string; pick: (path: string) => void }) {
  const [q, setQ] = createSignal("");
  const groups = () => byFolder(props.data.files.filter((f) => f.path.toLowerCase().includes(q().toLowerCase())));
  return (
    <>
      <input type="search" placeholder="Filter files" aria-label="Filter files" value={q()} onInput={(e) => setQ(e.currentTarget.value)} {...stylex.attrs(x.input)} />
      <For each={groups()}>
        {(g) => (
          <>
            <div {...stylex.attrs(x.groupHead)}><bdi>{g.path}</bdi> <span {...stylex.attrs(b.muted)}>{g.files}</span></div>
            <For each={g.list}>{(f) => <FileLine f={f} under={g.path} on={f.path === props.on} pick={() => props.pick(f.path)} />}</For>
          </>
        )}
      </For>
    </>
  );
}

// ---- A: under the list -------------------------------------------------------------------------

function A(p: Inner) {
  const s = () => ph().s;
  return (
    <div {...stylex.attrs(x.aPanel)}>
      <div {...stylex.attrs(x.aLine, bypass() && x.danger)}>
        <VerdictMark />
        <div {...stylex.attrs(b.rowMain)}>
          <b {...stylex.attrs(b.rowTitle)}>{verdict().title}</b>
          <span {...stylex.attrs(b.muted, b.small, b.rowTitle)}>{verdict().sub}</span>
        </div>
        <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={() => push({ s: "merge" })}>{merged() ? "Details" : "Merge…"}</button>
      </div>
      <Tabs />
      <TabBody {...p} files={(f) => push({ s: "files", f })} />
      <Show when={s() === "merge" || s() === "confirm"}>
        <div {...stylex.attrs(x.screen)}>
          <Top back="Close" title={`Merge #${p.number}`} />
          <div {...stylex.attrs(x.scroll, x.pad, bypass() && x.dangerFrame)}>
            <Controls head={p.head} go={<AskAgain />} />
          </div>
        </div>
      </Show>
      <Show when={s() === "confirm"}>
        <Confirm />
      </Show>
      <Show when={s() === "files" || s() === "list"}>
        <FilesA {...p} />
      </Show>
    </div>
  );
}

function FilesA(p: Inner) {
  const [top, setTop] = createSignal(untrack(() => ph().f) ?? "");
  let scroller: HTMLDivElement | undefined;
  const fs = () => ordered(p.data);
  const i = () => fs().findIndex((f) => f.path === top());
  return (
    <div {...stylex.attrs(x.screen)}>
      <header {...stylex.attrs(x.top)}>
        <button type="button" {...stylex.attrs(x.topBack)} onClick={back}>‹ #{p.number}</button>
        <span {...stylex.attrs(x.topTitle)}>Files <span {...stylex.attrs(b.muted)}>{i() + 1} of {fs().length}</span></span>
        <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={() => push({ s: "list", f: top() })}>List</button>
        <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={p.map}>Map</button>
      </header>
      <Stream files={fs()} wrap={false} at={untrack(() => ph().f)} onTop={setTop} scroller={(el) => (scroller = el)} />
      <Show when={ph().s === "list"}>
        <div {...stylex.attrs(x.scrim)} onClick={back}>
          <div {...stylex.attrs(x.sheet)} onClick={(e) => e.stopPropagation()}>
            <div {...stylex.attrs(x.grab)} />
            <FileList data={p.data} on={top()} pick={(f) => (back(), requestAnimationFrame(() => goTo(scroller, f)))} />
          </div>
        </div>
      </Show>
    </div>
  );
}

function Tabs(props: { foot?: boolean }) {
  return (
    <div role="tablist" aria-label="The PR" data-tabs={props.foot ? undefined : "pr"} {...stylex.attrs(props.foot ? x.footTabs : x.tabs)}>
      <For each={TABS}>
        {([id, name]) => (
          <button type="button" role="tab" aria-selected={tab() === id ? "true" : "false"} {...stylex.attrs(props.foot ? x.footTab : x.tab, tab() === id && (props.foot ? x.footTabOn : x.tabOn))} onClick={() => pickTab(id)}>
            <Show when={props.foot}>
              <span aria-hidden="true" {...stylex.attrs(x.footIcon)}>{ICON[id]}</span>
            </Show>
            {name}
            <Show when={id === "checks" && counts().failure > 0}>
              <span {...stylex.attrs(x.badge, props.foot && x.badgeFoot)}>{counts().failure}</span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}
const ICON: Record<Tab, string> = { brief: "◧", files: "▤", checks: "✓", commits: "⎇", talk: "❝" };

function Top(props: { back: string; title: string; children?: Element; go?: () => void }) {
  return (
    <header {...stylex.attrs(x.top)}>
      <button type="button" {...stylex.attrs(x.topBack)} onClick={() => (props.go ?? back)()}>‹ {props.back}</button>
      <span {...stylex.attrs(x.topTitle)}>{props.title}</span>
      {props.children}
    </header>
  );
}

// ---- B: pages ----------------------------------------------------------------------------------

function B(p: Inner & { close: () => void }) {
  const s = () => ph().s;
  return (
    <div {...stylex.attrs(x.screen)}>
      <Top back="Issues" go={p.close} title={`#${p.number} ${p.title}`}>
        <button type="button" {...stylex.attrs(b.button, x.tall)} onClick={p.map}>Map</button>
      </Top>
      <button type="button" {...stylex.attrs(x.bLine, bypass() && x.danger)} onClick={() => push({ s: "merge" })}>
        <VerdictMark />
        <span {...stylex.attrs(b.rowMain)}>
          <b {...stylex.attrs(b.rowTitle)}>{verdict().title}</b>
          <span {...stylex.attrs(b.muted, b.small, b.rowTitle)}>{verdict().sub}</span>
        </span>
        <span {...stylex.attrs(x.more)}>{merged() ? "›" : "Merge ›"}</span>
      </button>
      <div {...stylex.attrs(x.scroll)}>
        <TabBody {...p} files={(f) => push({ s: "files", f })} />
      </div>
      <Tabs foot />
      <Show when={s() === "merge"}>
        <div {...stylex.attrs(x.screen)}>
          <Top back={`#${p.number}`} title="Merge" />
          <div {...stylex.attrs(x.scroll, x.pad, bypass() && x.dangerFrame)}>
            <Controls head={p.head} go={<HoldToMerge />} />
          </div>
        </div>
      </Show>
      <Show when={s() === "files"}>
        <FilePage {...p} />
      </Show>
    </div>
  );
}

/** B's file: one to a page, wrapped, prev and next at the foot (in place of the page's entry). */
function FilePage(p: Inner) {
  const fs = () => ordered(p.data);
  const i = () => Math.max(0, fs().findIndex((f) => f.path === ph().f));
  const f = () => fs()[i()]!;
  const to = (d: number) => {
    const n = fs()[i() + d];
    if (n) swap({ s: "files", f: n.path });
  };
  const name = () => f().path.slice(f().path.lastIndexOf("/") + 1);
  return (
    <div {...stylex.attrs(x.screen)}>
      <Top back="Files" title={name()}>
        <span {...stylex.attrs(b.muted, b.small)}>{i() + 1}/{fs().length}</span>
      </Top>
      <Show when={f()} keyed>
        {(file) => (
          <div {...stylex.attrs(x.scroll)}>
            <div {...stylex.attrs(x.pageHead)}>
              <FileStatus s={file.status} />
              <span {...stylex.attrs(x.fileDir)}><bdi>{file.path.slice(0, -name().length)}</bdi></span>
              <span {...stylex.attrs(b.grow)} />
              <Lines add={file.add} rem={file.rem} />
            </div>
            <PhoneDiff f={file} wrap />
          </div>
        )}
      </Show>
      <div {...stylex.attrs(x.pager)}>
        <button type="button" {...stylex.attrs(b.button, x.tall)} disabled={i() === 0} onClick={() => to(-1)}>‹ Prev</button>
        <button
          type="button"
          {...stylex.attrs(b.button, x.tall, x.grow, viewed().has(f().path) && x.on)}
          onClick={() => {
            const was = viewed().has(f().path);
            toggleViewed(f().path);
            if (!was) to(1);
          }}
        >
          {viewed().has(f().path) ? "✓ Viewed" : "Viewed, next"}
        </button>
        <button type="button" {...stylex.attrs(b.button, x.tall)} disabled={i() === fs().length - 1} onClick={() => to(1)}>Next ›</button>
      </div>
    </div>
  );
}

// ---- C: pages, Files in the PR view -----------------------------------------------------------

/** C's top: the prototype's strip, then the page's way back to the list. An issue's too. */
export function PhoneTop(props: { number: number; repo: string; title: string; search: string }) {
  const navigate = useNavigate();
  return (
    <>
      <Strip />
      <Top back="Issues" go={() => navigate(`/issues${props.search}`)} title={`${props.repo}#${props.number} ${props.title}`} />
    </>
  );
}

/** A tab, its strip and the page brought to it: the tabs at the top, the tab in view. */
function pickTab(id: Tab) {
  setTab(id);
  requestAnimationFrame(() => {
    const list = document.querySelector<HTMLElement>('[data-tabs="pr"]');
    const mark = document.querySelector<HTMLElement>("[data-tabs-mark]");
    const page = mark?.closest<HTMLElement>("[data-swipe-tabs]");
    if (list) {
      const on = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (on) list.scrollTo({ left: on.offsetLeft - (list.clientWidth - on.offsetWidth) / 2, behavior: "smooth" });
    }
    if (mark && page) {
      const off = mark.getBoundingClientRect().top - page.getBoundingClientRect().top;
      if (off < 0) page.scrollTop += off;
    }
  });
}

// A swipe sideways on the page moves to the next or previous tab: not where the swipe starts in
// something that scrolls sideways itself (a code block, a table, the tab strip).
const sideways = (el: globalThis.Element | null, stop: globalThis.Element) => {
  for (let e = el; e && e !== stop; e = e.parentElement) {
    if (e instanceof HTMLElement && e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)) return true;
  }
  return false;
};
/** The tab a swipe drags in, while it drags: drawn beside the current one. */
const [peer, setPeer] = createSignal<{ tab: Tab; side: 1 | -1 }>();
let swipe: { x: number; y: number; lock?: "x" | "y"; page: HTMLElement; dx: number; vx: number; t: number; lift: number } | undefined;
const neighbour = (d: 1 | -1) => TABS[TABS.findIndex(([id]) => id === tab()) + d]?.[0];
const slide = (page: HTMLElement, px: number, ms: number) => {
  page.style.setProperty("--swipe-t", `${ms}ms`);
  page.style.setProperty("--swipe-x", `${px}px`);
};
document.addEventListener(
  "touchstart",
  (e) => {
    swipe = undefined;
    const t = e.touches[0];
    const el = e.target as globalThis.Element;
    const page = el.closest?.<HTMLElement>("[data-swipe-tabs]");
    if (!t || e.touches.length > 1 || !page || !phonePage() || ph().s !== "panel" || el.closest("input, textarea, select") || sideways(el, page)) return;
    swipe = { x: t.clientX, y: t.clientY, page, dx: 0, vx: 0, t: performance.now(), lift: 0 };
  },
  { passive: true },
);
document.addEventListener(
  "touchmove",
  (e) => {
    const s = swipe;
    const t = e.touches[0];
    if (!s || !t || s.lock === "y") return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (!s.lock) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) return void (s.lock = "y");
      if (Math.abs(dx) < 10 || getSelection()?.toString()) return;
      s.lock = "x";
      // The neighbour lines up with the top of what shows, under the stuck tabs.
      const body = s.page.querySelector<HTMLElement>("[data-swipe-body]");
      const tabs = s.page.querySelector<HTMLElement>('[data-tabs="pr"]');
      if (body && tabs) s.lift = Math.max(0, tabs.getBoundingClientRect().bottom - body.getBoundingClientRect().top);
      s.page.style.setProperty("--peer-top", `${s.lift}px`);
    }
    e.preventDefault();
    const now = performance.now();
    s.vx = (dx - s.dx) / Math.max(1, now - s.t);
    s.t = now;
    s.dx = dx;
    const side = dx < 0 ? 1 : -1;
    const next = neighbour(side);
    if (next) {
      if (peer()?.tab !== next) setPeer({ tab: next, side });
      slide(s.page, dx, 0);
    } else {
      setPeer(undefined);
      slide(s.page, dx * 0.25, 0); // the last tab: it gives a little, and comes back
    }
  },
  { passive: false },
);
const settle = () => {
  const s = swipe;
  swipe = undefined;
  if (!s || s.lock !== "x") return;
  const w = s.page.clientWidth;
  const side = s.dx < 0 ? 1 : -1;
  const next = neighbour(side);
  const go = next && (Math.abs(s.dx) > w * 0.35 || (Math.abs(s.vx) > 0.4 && Math.sign(s.vx) === -side && Math.abs(s.dx) > 30));
  if (!go) {
    slide(s.page, 0, 180);
    setTimeout(() => setPeer(undefined), 200);
    return;
  }
  slide(s.page, -side * w, 180);
  setTimeout(() => {
    setPeer(undefined);
    setTab(next);
    slide(s.page, 0, 0);
    s.page.scrollTop -= s.lift;
    const list = document.querySelector<HTMLElement>('[data-tabs="pr"]');
    const on = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (list && on) list.scrollTo({ left: on.offsetLeft - (list.clientWidth - on.offsetWidth) / 2, behavior: "smooth" });
  }, 190);
};
document.addEventListener("touchend", settle, { passive: true });
document.addEventListener("touchcancel", settle, { passive: true });

/** C's PR: in the panel's own page (IssuePanel.tsx), tabs under the title, the merge bar at the foot. */
function C(p: Inner & { close: () => void }) {
  const s = () => ph().s;
  return (
    <>
      <div data-tabs-mark />
      <Tabs />
      <div data-swipe-body {...stylex.attrs(x.swipe)}>
        <TabBody {...p} files={(f) => push({ s: "files", f })} />
        <Show when={peer()} keyed>
          {(n) => (
            <div aria-hidden="true" {...stylex.attrs(x.peer, n.side > 0 ? x.peerRight : x.peerLeft)}>
              <TabBody {...p} tab={n.tab} files={() => {}} />
            </div>
          )}
        </Show>
      </div>
      <MergeBar onOpen={() => push({ s: "merge" })} />
      <Show when={s() === "merge"}>
        <div {...stylex.attrs(x.scrim)} onClick={back}>
          <div {...stylex.attrs(x.sheet, bypass() && x.dangerFrame)} onClick={(e) => e.stopPropagation()}>
            <div {...stylex.attrs(x.grab)} />
            <Controls head={p.head} go={<SlideToMerge />} />
          </div>
        </div>
      </Show>
      <Show when={s() === "files"}>
        <FilesC {...p} />
      </Show>
    </>
  );
}

function MergeBar(props: { onOpen: () => void }) {
  return (
    <button type="button" {...stylex.attrs(x.mergeBar, x.mergeBarFixed)} onClick={() => props.onOpen()}>
      <VerdictMark />
      <span {...stylex.attrs(b.rowMain)}>
        <b {...stylex.attrs(b.rowTitle)}>{verdict().title}</b>
        <span {...stylex.attrs(b.muted, b.small, b.rowTitle)}>{verdict().sub}</span>
      </span>
      <span {...stylex.attrs(x.mergePill, verdict().tone === "good" && x.mergePillGood)}>{merged() ? "Details" : "Merge"}</span>
    </button>
  );
}

/**
 * C's Files: the PR view's, beside its map. One file at a time, its scroll ending with the file:
 * Viewed and the next file at its foot. The list is a drawer, like the map's; the file is this
 * history entry's (in place), so Back leaves Files.
 */
function FilesC(p: Inner) {
  // #253: the rest of the diff view, on its own made-up PR.
  if (isDiffProto()) {
    const cs = createMemo(() => loadCases());
    return <Loading fallback={null}><Show when={cs()} keyed>{(l) => <FilesBody {...p} data={{ ...p.data, files: l.map(asFile) }} cases={l} />}</Show></Loading>;
  }
  return <FilesBody {...p} />;
}
function FilesBody(p: Inner & { cases?: Case[] }) {
  const [wrap, setWrap] = createSignal(true);
  onSettled(() => { if (p.cases) setWrapOn(true); });
  const [up, setUp] = createSignal(false);
  const fs = () => (p.cases ? p.data.files : ordered(p.data));
  const i = () => Math.max(0, fs().findIndex((f) => f.path === ph().f));
  const f = () => fs()[i()]!;
  const to = (d: number) => {
    const n = fs()[i() + d];
    if (n) swap({ s: "files", f: n.path });
  };
  const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  return (
    <div {...stylex.attrs(x.screen)}>
      <header {...stylex.attrs(x.top)}>
        <button type="button" {...stylex.attrs(x.topBack)} onClick={back}>‹ #{p.number}</button>
        <div role="tablist" aria-label="The PR view" {...stylex.attrs(x.seg)}>
          <button type="button" role="tab" aria-selected="true" {...stylex.attrs(x.segOne, x.segOn)}>Files</button>
          <button type="button" role="tab" aria-selected="false" {...stylex.attrs(x.segOne)} onClick={p.map}>Map</button>
        </div>
        <span {...stylex.attrs(b.grow)} />
        <button type="button" aria-pressed={wrap() ? "true" : "false"} {...stylex.attrs(b.button, x.tall, wrap() && x.on)} onClick={() => (setWrap(!wrap()), setWrapOn(wrap()))}>Wrap</button>
      </header>
      <Show when={f()} keyed>
        {(file) => p.cases ? (
          <>
            <Page c={p.cases[i()]!} at={i() + 1} n={fs().length} go={to} phone />
            <Bar q={p.cases[i()]!.q} what={p.cases[i()]!.what} phone />
          </>
        ) : (
          <div style={{ "--foot": "64px" }} {...stylex.attrs(x.stream)}>
            <FileHeading f={file} noCheck />
            <Show when={wrap()} keyed>
              {(w) => <PhoneDiff f={file} wrap={w} />}
            </Show>
          </div>
        )}
      </Show>
      <div {...stylex.attrs(x.drawer, up() && x.drawerUp)}>
        <div {...stylex.attrs(x.peek)}>
          <button type="button" {...stylex.attrs(b.button, x.tall)} aria-label="Previous file" disabled={i() === 0} onClick={() => to(-1)}>‹</button>
          <label {...stylex.attrs(x.viewed)}>
            <input type="checkbox" checked={viewed().has(f().path)} onChange={() => toggleViewed(f().path)} {...stylex.attrs(x.check)} />
            <span {...stylex.attrs(x.srOnly)}>Viewed</span>
          </label>
          <button type="button" {...stylex.attrs(x.peekMain)} aria-expanded={up() ? "true" : "false"} onClick={() => setUp(!up())}>
            <span {...stylex.attrs(x.grabIn)} />
            <span {...stylex.attrs(b.rowTitle)}><b>{name(f().path)}</b> <span {...stylex.attrs(b.muted, b.small)}>{i() + 1} of {fs().length} · {viewed().size} viewed</span></span>
          </button>
          <button type="button" {...stylex.attrs(b.button, x.tall)} aria-label="Next file" disabled={i() === fs().length - 1} onClick={() => to(1)}>›</button>
        </div>
        <Show when={up()}>
          <div {...stylex.attrs(x.drawerList)}>
            <FileList data={p.data} on={f().path} pick={(path) => (setUp(false), swap({ s: "files", f: path }))} />
          </div>
        </Show>
      </div>
    </div>
  );
}

// ---- Styles ------------------------------------------------------------------------------------

const STRIP = 30;
const tint = stylex.create({
  " ": {},
  "+": { backgroundColor: colors.diffAddBg },
  "-": { backgroundColor: colors.diffDelBg },
  "@": {},
});
const x = stylex.create({
  strip: { gap: 4, paddingInline: 6, alignItems: "center", backgroundColor: colors.fg, boxSizing: "border-box", color: colors.bg, display: "flex", fontFamily: fonts.ui, fontSize: 12, position: "fixed", zIndex: 90, height: STRIP, left: 0, right: 0, top: 0 },
  stripButton: { font: "inherit", borderRadius: 6, borderWidth: 0, paddingInline: 8, backgroundColor: "transparent", color: "inherit", cursor: "pointer", fontSize: 14, height: 26 },
  stripName: { overflow: "hidden", flexGrow: 1, fontWeight: 650, textAlign: "center", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  stripSelect: { font: "inherit", borderRadius: 6, borderWidth: 0, backgroundColor: colors.fg, color: colors.bg, maxWidth: 110 },

  screen: { backgroundColor: colors.bg, color: colors.fg, display: "flex", flexDirection: "column", fontFamily: fonts.ui, fontSize: 14, position: "fixed", zIndex: 40, bottom: 0, left: 0, right: 0, top: STRIP },
  top: { gap: 8, paddingInline: 8, alignItems: "center", backgroundColor: colors.bgRaised, boxSizing: "border-box", display: "flex", flexShrink: 0, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1, height: 48 },
  topBack: { font: "inherit", borderWidth: 0, paddingInline: 6, backgroundColor: "transparent", color: colors.accent, cursor: "pointer", flexShrink: 0, fontWeight: 600, whiteSpace: "nowrap", height: 40 },
  topTitle: { overflow: "hidden", flexBasis: 0, flexGrow: 1, fontWeight: 650, textOverflow: "ellipsis", whiteSpace: "nowrap" },
  scroll: { flexBasis: 0, flexGrow: 1, overflowY: "auto", minHeight: 0 },
  pad: { padding: 16 },
  tall: { fontSize: 13, height: 36 },
  grow: { flexGrow: 1, justifyContent: "center" },
  on: { borderColor: colors.accent, backgroundColor: colors.selected },
  more: { color: colors.accent, flexShrink: 0, fontSize: 13, fontWeight: 600, marginInlineStart: "auto" },

  body: { gap: 12, padding: 14, display: "flex", flexDirection: "column", fontSize: 14 },
  facts: { gap: 8, alignItems: "baseline", display: "flex", flexWrap: "wrap", fontSize: 15 },
  section: { gap: 2, display: "flex", flexDirection: "column" },
  sectionHead: { font: "inherit", borderWidth: 0, gap: 8, padding: 0, alignItems: "center", backgroundColor: "transparent", color: colors.fg, cursor: "pointer", display: "flex", flexWrap: "wrap", textAlign: "start", marginTop: 6, minHeight: 36 },
  between: { gap: 10, alignItems: "center", display: "flex", justifyContent: "space-between" },
  folder: { gap: 4, paddingBlock: 8, alignItems: "stretch", flexDirection: "column" },
  folderTop: { gap: 8, alignItems: "center", display: "flex", minWidth: 0 },
  folderName: { overflow: "hidden", direction: "rtl", flexBasis: 0, flexGrow: 1, textAlign: "left", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  bar: { borderRadius: 2, backgroundColor: colors.hover, display: "flex", height: 4 },
  barFill: { borderRadius: 2, backgroundColor: colors.open, width: "var(--w)" },
  inside: { borderInlineStartColor: colors.line, borderInlineStartStyle: "solid", borderInlineStartWidth: 1, display: "flex", flexDirection: "column", marginInlineStart: 10, paddingInlineStart: 4, marginBottom: 6 },
  fileLine: { paddingBlock: 7, minHeight: 44 },
  fileName: { overflow: "hidden", fontSize: 14, textOverflow: "ellipsis", whiteSpace: "nowrap" },
  fileDir: { overflow: "hidden", color: colors.muted, direction: "rtl", fontFamily: fonts.mono, fontSize: 11.5, textAlign: "left", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  seen: { opacity: 0.55 },

  tabs: { gap: 2, overflowX: "auto", backgroundColor: colors.bg, display: "flex", flexShrink: 0, position: "sticky", scrollbarWidth: "none", zIndex: 2, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1, top: 0 },
  tab: { font: "inherit", borderWidth: 0, gap: 6, paddingInline: 12, alignItems: "center", backgroundColor: "transparent", color: colors.muted, cursor: "pointer", display: "flex", flexShrink: 0, fontWeight: 600, borderBottomColor: "transparent", borderBottomStyle: "solid", borderBottomWidth: 2, height: 44 },
  tabOn: { color: colors.fg, borderBottomColor: colors.accent },
  footTabs: { backgroundColor: colors.bgRaised, display: "flex", flexShrink: 0, borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, paddingBottom: "env(safe-area-inset-bottom)" },
  footTab: { font: "inherit", borderWidth: 0, gap: 2, padding: 0, alignItems: "center", backgroundColor: "transparent", color: colors.muted, cursor: "pointer", display: "flex", flexBasis: 0, flexDirection: "column", flexGrow: 1, fontSize: 10.5, fontWeight: 600, justifyContent: "center", position: "relative", height: 54 },
  footTabOn: { color: colors.accent },
  footIcon: { fontSize: 18, lineHeight: 1 },
  badgeFoot: { position: "absolute", top: 4, left: "calc(50% + 6px)" },
  badge: { borderRadius: 999, paddingInline: 5, backgroundColor: colors.dangerBg, color: colors.accentFg, fontSize: 10, fontWeight: 700, lineHeight: "16px" },

  aPanel: { gap: 0, display: "flex", flexDirection: "column" },
  aLine: { gap: 10, padding: 12, alignItems: "center", display: "flex", borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1 },
  bLine: { font: "inherit", borderWidth: 0, gap: 10, paddingBlock: 10, paddingInline: 12, alignItems: "center", backgroundColor: colors.bg, color: colors.fg, cursor: "pointer", display: "flex", flexShrink: 0, textAlign: "start", borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1 },
  danger: { boxShadow: `inset 0 0 0 2px ${colors.danger}` },
  dangerFrame: { boxShadow: `inset 0 0 0 3px ${colors.danger}` },
  mergeBar: { font: "inherit", borderWidth: 0, gap: 10, paddingBlock: 10, paddingInline: 12, alignItems: "center", backgroundColor: colors.bgRaised, color: colors.fg, cursor: "pointer", display: "flex", flexShrink: 0, textAlign: "start", borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, paddingBottom: "calc(10px + env(safe-area-inset-bottom))" },
  mergeBarFixed: { position: "fixed", zIndex: 5, bottom: 0, left: 0, right: 0 },
  mergePill: { borderRadius: 999, paddingInline: 16, alignItems: "center", backgroundColor: colors.hover, display: "flex", flexShrink: 0, fontWeight: 650, height: 36 },
  mergePillGood: { backgroundColor: colors.openBg, color: colors.accentFg },

  controls: { gap: 14, display: "flex", flexDirection: "column" },
  verdict: { gap: 12, alignItems: "center", display: "flex" },
  stripes: { borderRadius: 6, padding: 8, backgroundColor: colors.diffDelBg, backgroundImage: `repeating-linear-gradient(-45deg, ${colors.diffDelBg} 0 8px, transparent 8px 16px)`, color: colors.danger, fontSize: 13, fontWeight: 650 },
  goSlot: { display: "flex", flexDirection: "column" },
  go: { borderRadius: 8, borderWidth: 0, paddingInline: 16, alignItems: "center", backgroundColor: colors.openBg, color: colors.accentFg, cursor: "pointer", display: "flex", fontFamily: fonts.ui, fontSize: 15, fontWeight: 650, justifyContent: "center", height: 48 },
  goBypass: { backgroundColor: colors.dangerBg, backgroundImage: `repeating-linear-gradient(-45deg, ${colors.accentFg} 0 5px, transparent 5px 10px)`, backgroundRepeat: "no-repeat", backgroundSize: "14px 100%", paddingInlineStart: 28 },
  hold: { overflow: "hidden", position: "relative", touchAction: "none", userSelect: "none", WebkitUserSelect: "none", width: "100%" },
  holdFill: { backgroundColor: colors.popShadow, position: "absolute", bottom: 0, left: 0, top: 0, width: "var(--p)" },
  holdText: { position: "relative" },
  track: { borderRadius: 999, alignItems: "center", backgroundColor: colors.dangerBg, display: "flex", justifyContent: "center", position: "relative", touchAction: "none", userSelect: "none", height: 48 },
  trackText: { color: colors.accentFg, fontSize: 14, fontWeight: 650, paddingInlineStart: 40 },
  knob: { borderRadius: 999, alignItems: "center", backgroundColor: colors.accentFg, color: colors.danger, cursor: "grab", display: "flex", fontSize: 20, fontWeight: 800, justifyContent: "center", position: "absolute", transform: "translateX(var(--x))", height: 44, left: 2, top: 2, width: 44 },
  cmd: { borderRadius: 6, padding: 8, backgroundColor: colors.bgRaised, fontFamily: fonts.mono, fontSize: 12, overflowWrap: "anywhere" },

  scrim: { backgroundColor: colors.popShadow, display: "flex", flexDirection: "column", justifyContent: "flex-end", position: "fixed", zIndex: 60, bottom: 0, left: 0, right: 0, top: STRIP },
  center: { alignItems: "center", justifyContent: "center", padding: 20 },
  sheet: { borderTopLeftRadius: 14, borderTopRightRadius: 14, gap: 4, paddingBlock: 8, paddingInline: 12, backgroundColor: colors.pop, boxShadow: `0 -8px 30px ${colors.popShadow}`, display: "flex", flexDirection: "column", maxHeight: "86%", overflowY: "auto", paddingBottom: "calc(16px + env(safe-area-inset-bottom))" },
  grab: { borderRadius: 3, alignSelf: "center", backgroundColor: colors.line, flexShrink: 0, marginBottom: 8, height: 5, width: 40 },
  dialog: { borderRadius: 12, gap: 10, padding: 18, backgroundColor: colors.pop, boxShadow: `0 8px 30px ${colors.popShadow}`, display: "flex", flexDirection: "column", fontSize: 14, borderTopColor: colors.danger, borderTopStyle: "solid", borderTopWidth: 4, maxWidth: 360 },
  ruleList: { margin: 0, paddingInlineStart: 18, fontSize: 13, lineHeight: 1.6 },
  dialogButtons: { gap: 8, display: "flex", justifyContent: "flex-end" },

  stream: { flexBasis: 0, flexGrow: 1, overflowY: "auto", minHeight: 0, paddingBottom: "var(--foot)" },
  sectionBox: { borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1 },
  ghost: { height: "var(--h)" },
  head: { gap: 8, paddingInline: 10, alignItems: "center", backgroundColor: colors.bgRaised, boxSizing: "border-box", display: "flex", position: "sticky", zIndex: 1, borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1, height: 44, top: 0 },
  headPath: { alignItems: "baseline", display: "flex", flexBasis: 0, flexGrow: 1, minWidth: 0 },
  headDir: { overflow: "hidden", color: colors.muted, direction: "rtl", flexShrink: 1, fontFamily: fonts.mono, fontSize: 11, textAlign: "start", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  headName: { overflow: "hidden", flexShrink: 0, fontSize: 13.5, fontWeight: 650, textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "75%" },
  viewed: { alignItems: "center", display: "flex", flexShrink: 0, justifyContent: "center", height: 44, width: 36 },
  swipe: { position: "relative", transform: "translateX(var(--swipe-x, 0px))", transition: "transform var(--swipe-t, 0ms) ease-out" },
  peer: { position: "absolute", top: "var(--peer-top, 0px)", width: "100%" },
  peerRight: { left: "100%" },
  peerLeft: { right: "100%" },
  check: { height: 20, width: 20 },
  srOnly: { overflow: "hidden", clipPath: "inset(50%)", position: "absolute", height: 1, width: 1 },
  pageHead: { gap: 8, paddingBlock: 8, paddingInline: 10, alignItems: "center", backgroundColor: colors.bgRaised, display: "flex", borderBottomColor: colors.line, borderBottomStyle: "solid", borderBottomWidth: 1 },
  pager: { gap: 8, padding: 8, backgroundColor: colors.bgRaised, display: "flex", flexShrink: 0, borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1, paddingBottom: "calc(8px + env(safe-area-inset-bottom))" },

  diff: { backgroundColor: colors.bg, fontFamily: fonts.mono, fontSize: 12, lineHeight: "18px" },
  diffScroll: { overflowX: "auto" },
  diffWide: { minWidth: "max-content" },
  dline: { display: "grid", gridTemplateColumns: "34px 14px minmax(0, 1fr)" },
  no: { paddingInlineEnd: 4, color: colors.muted, textAlign: "end", userSelect: "none", fontSize: 10.5 },
  sign: { color: colors.muted, textAlign: "center", userSelect: "none" },
  wrapped: { overflowWrap: "anywhere", whiteSpace: "pre-wrap", minWidth: 0 },
  unwrapped: { whiteSpace: "pre", paddingInlineEnd: 12 },
  hunk: { paddingBlock: 2, paddingInline: 10, backgroundColor: colors.bgRaised, color: colors.muted, fontSize: 11 },
  left: { margin: 0, padding: 10, color: colors.muted, fontFamily: fonts.ui, fontSize: 12 },

  seg: { borderColor: colors.line, borderRadius: 8, borderStyle: "solid", borderWidth: 1, overflow: "hidden", display: "flex" },
  segOne: { font: "inherit", borderWidth: 0, paddingInline: 14, backgroundColor: colors.bg, color: colors.muted, cursor: "pointer", fontWeight: 600, height: 34 },
  segOn: { backgroundColor: colors.selected, color: colors.fg },
  drawer: { borderTopLeftRadius: 14, borderTopRightRadius: 14, backgroundColor: colors.pop, boxShadow: `0 -6px 24px ${colors.popShadow}`, display: "flex", flexDirection: "column", position: "absolute", zIndex: 3, bottom: 0, left: 0, right: 0, paddingBottom: "env(safe-area-inset-bottom)" },
  drawerUp: { height: "62%" },
  peek: { gap: 6, paddingBlock: 8, paddingInline: 8, alignItems: "center", display: "flex", flexShrink: 0 },
  peekMain: { font: "inherit", borderWidth: 0, gap: 4, padding: 0, alignItems: "center", backgroundColor: "transparent", color: colors.fg, cursor: "pointer", display: "flex", flexBasis: 0, flexDirection: "column", flexGrow: 1, minWidth: 0, height: 44 },
  grabIn: { borderRadius: 3, backgroundColor: colors.line, flexShrink: 0, height: 4, width: 36 },
  drawerList: { gap: 2, paddingInline: 10, display: "flex", flexDirection: "column", flexGrow: 1, overflowY: "auto", minHeight: 0 },
  input: { borderColor: colors.line, borderRadius: 8, borderStyle: "solid", borderWidth: 1, paddingInline: 10, backgroundColor: colors.bg, boxSizing: "border-box", color: colors.fg, flexShrink: 0, fontFamily: fonts.ui, fontSize: 16, marginBottom: 6, height: 40, width: "100%" },
  groupHead: { paddingBlock: 6, paddingInline: 4, color: colors.muted, fontFamily: fonts.mono, fontSize: 11.5, marginTop: 6 },
});

