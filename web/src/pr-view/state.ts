// The PR view's state in its URL. One value for the whole view (the scope, the focus, so the
// panel never changes on a tab switch; the lens, Show, Colour by, Boxes, Outlines and the Lines
// menu), and the tab; each tab keeps its own working state (Canvas its opens, folds, zoom and
// scroll; Path its columns), which is never in the URL. Each parameter but
// the tab is written only when it isn't its default:
//
// - `tab`: always written, and read as ../viewUrl.ts says: `files` (Files, which reads its own
//   `file` and `line`; the rest of the state only rides along), `canvas`, `path` or `order` (#219
//   §5: the order of actions, once a lens, is a tab of its own). A link from before, `lens=order`,
//   reads as `tab=order` with the lens at its default when it has no `tab`; beside `tab=path` its
//   `lens=order` is dropped;
// - `at` (#219), the scope: what the canvas draws and the crumb starts at. `pr`, `purpose:<slug>`
//   (`purpose:a/b` for a sub-purpose, its `%` percent-encoded), `unclaimed` or `code` (the code
//   view). Its default, which the URL leaves out, is the focus's place (nav.ts `defaultScope`):
//   nav.ts reads it and decides when to write it; here it's only parsed and written;
// - `sel`: one typed ID, each analysis ID written once, without its own kind prefix:
//   `part:<node>`, `line:<edge>` (a line that bundles several connections, or a split's new
//   lines, as `line:<a>,<b>`; `part:<a>,<b>` likewise), `purpose:<slug>` (`purpose:<a>,<b>` for a
//   split's halves; the purpose `purpose:analysis-run` is `purpose:analysis-run`, not
//   `purpose:purpose:…`), `conflict:<id>` (likewise), `step:<scenario>/<n>` (1-based; the
//   scenario `scenario:upload`'s second step is `step:upload/2`), `group:<id>` (a column,
//   `group:column:changed`, or a box, `group:box:<column>:<slot>:<value>`), `boundary:<id>` or
//   `unclaimed`.
//   `selString` and `parseSel` are the one place that adds and strips those prefixes; a `Sel`
//   holds the analysis's IDs as they are (nav.ts `selOf` makes one from them). Each ID has its
//   `%` percent-encoded, and in a list (parts, lines, purposes) its `,` too (`part:a%2Cb` is the
//   one part `a,b`), so any ID reads back as itself, and a path-like one, or a group's with
//   commas, is written as it is;
// - `lens`, `show`, `colour`, `boxes`, `outlines`, `lines`, and `scenario` and `chapter` under
//   the Order tab (written only there); `path=a,b,c`, Path's trail (its root, then a pick per column: path/trail.ts),
//   which a pick writes with the selection it makes, as one entry. `boxes` is its two slots, `<own>,<outside>`
//   (`folder`, `none` or a facet's ID each), a slot left empty at its default (own parts by
//   Folder, outside by the analysis's required `outside-*` facet, layout/graph.ts
//   `outsideBoxFacet`, which the view passes to `parseState` and `writeState`): `boxes=none`,
//   `boxes=,none`. `lines` is the Lines menu's values turned on (`parseLines`). Both are
//   normalised, so a value that spells out the defaults is dropped like any other default.
//
// The canvas's controls (slice 8) and Path (#184) give the view-wide values their choices.
//
// History: nav.ts's table (#219 §7), at every width.

import { queryOf, tabOf, type Tab } from "../viewUrl";
export type { Tab };

/** Where the purpose view's fold stands: the whole PR, a purpose or sub-purpose, or the unclaimed parts. */
export type Place = { kind: "pr" } | { kind: "purpose"; id: string } | { kind: "unclaimed" };

/** The scope (#219, `at`): a place, whose fold the canvas draws, or the code view (layout A). */
export type Scope = Place | { kind: "code" };

/** A scope as `at` writes it: a purpose without its `purpose:` prefix's own, as `sel` does. */
export function scopeString(s: Scope): string {
  return s.kind === "purpose" ? `purpose:${encOne(bare(PREFIX.purpose, s.id))}` : s.kind;
}

/** The scope `at` names, if it names one. */
export function parseScope(v: string | null | undefined): Scope | undefined {
  if (v === "pr" || v === "unclaimed" || v === "code") return { kind: v };
  if (v?.startsWith("purpose:") && v.length > "purpose:".length) return { kind: "purpose", id: PREFIX.purpose + decOne(v.slice("purpose:".length)) };
  return undefined;
}

export const sameScope = (a: Scope | undefined, b: Scope | undefined) => (a ? scopeString(a) : "") === (b ? scopeString(b) : "");

/**
 * What's selected: what the panel shows. Each ID is the analysis's own (`purpose:analysis-run`,
 * `conflict:cli-run-start`, `scenario:upload`); `selString` writes them without that prefix.
 */
export type Sel =
  | { kind: "part"; ids: string[] }
  | { kind: "line"; ids: string[] }
  | { kind: "purpose"; ids: string[] }
  | { kind: "conflict"; id: string }
  | { kind: "step"; scenario: string; n: number }
  | { kind: "group"; id: string }
  | { kind: "boundary"; id: string }
  | { kind: "unclaimed" };

/** The view's state as its URL holds it. */
export interface ViewState {
  tab: Tab;
  /** Files' file and line, only under its tab. */
  file?: string;
  line?: string;
  /** The scope as the URL has it: absent at its default (nav.ts `readScope` reads it). */
  at?: Scope;
  sel?: Sel;
  /** The rest, as the URL has them: absent at their defaults. */
  lens?: string;
  show?: string;
  colour?: string;
  boxes?: string;
  outlines?: string;
  lines?: string;
  scenario?: string;
  chapter?: string;
  path?: string;
}

/** The parameters that replace the history entry rather than push one. */
export const REPLACING = ["lens", "show", "colour", "boxes", "outlines", "lines", "scenario", "chapter"] as const;
export type Replacing = (typeof REPLACING)[number];

/** Each view-wide value's default, which the URL leaves out (`boxes` and `lines`: `normalise`). */
const DEFAULTS: Partial<Record<Replacing, string>> = { lens: "modules", show: "all", colour: "change", outlines: "none" };

/** The prefix an analysis gives the IDs of a kind of selection, which `sel` leaves out. */
const PREFIX = { purpose: "purpose:", conflict: "conflict:", step: "scenario:" } as const;

/** `id` without `prefix`, if it has it. */
const bare = (prefix: string, id: string) => (id.startsWith(prefix) ? id.slice(prefix.length) : id);

/**
 * The IDs `sel`'s `id` may name in an analysis: as written (with the prefix added back), then as
 * the URL has it, for an analysis whose IDs don't carry the prefix (only purposes' must).
 */
export function candidates(kind: keyof typeof PREFIX, id: string): string[] {
  const raw = bare(PREFIX[kind], id);
  return raw === id ? [id] : [id, raw];
}

/** An ID in a list as `sel` writes it: its `,` and `%` percent-encoded. */
const encId = (id: string) => id.replace(/[%,]/g, (c) => (c === "," ? "%2C" : "%25"));
/** Back again; any other `%` stays as it is, so a hand-edited link never throws. */
const decId = (x: string) => x.replace(/%(25|2C)/gi, (_, h: string) => (h === "25" ? "%" : ","));
/** A lone ID (a conflict's, group's, boundary's or scenario's), which nothing splits: its `%` only. */
const encOne = (id: string) => id.replace(/%/g, "%25");
const decOne = (x: string) => x.replace(/%25/g, "%");

/**
 * A selection as `sel` writes it. `enc` writes each ID in place of `sel`'s own encoding (Path's
 * trail passes its own, which escapes more: path/trail.ts).
 */
export function selString(s: Sel, enc?: (id: string) => string): string {
  const many = enc ?? encId, one = enc ?? encOne;
  switch (s.kind) {
    case "part":
    case "line":
      return `${s.kind}:${s.ids.map(many).join(",")}`;
    case "purpose":
      return `purpose:${s.ids.map((id) => many(bare(PREFIX.purpose, id))).join(",")}`;
    case "conflict":
      return `conflict:${one(bare(PREFIX.conflict, s.id))}`;
    case "group":
      return `group:${one(s.id)}`;
    case "boundary":
      return `boundary:${one(s.id)}`;
    case "step":
      return `step:${one(bare(PREFIX.step, s.scenario))}/${s.n}`;
    case "unclaimed":
      return "unclaimed";
  }
}

/**
 * The selection `sel` names, if it names one: its IDs decoded with `dec` (`selString`'s `enc`'s
 * inverse), their analysis prefixes back on.
 */
export function parseSel(v: string | null | undefined, dec?: (x: string) => string): Sel | undefined {
  if (!v) return undefined;
  if (v === "unclaimed") return { kind: "unclaimed" };
  const colon = v.indexOf(":");
  if (colon <= 0) return undefined;
  const kind = v.slice(0, colon);
  const rest = v.slice(colon + 1);
  if (!rest) return undefined;
  const list = () =>
    rest
      .split(",")
      .filter((x) => x !== "")
      .map(dec ?? decId);
  const one = dec ?? decOne;
  switch (kind) {
    case "part":
    case "line": {
      const ids = list();
      return ids.length ? { kind, ids } : undefined;
    }
    case "purpose": {
      const ids = list().map((x) => PREFIX.purpose + x);
      return ids.length ? { kind, ids } : undefined;
    }
    case "conflict":
      return { kind, id: PREFIX.conflict + one(rest) };
    case "group":
    case "boundary":
      return { kind, id: one(rest) };
    case "step": {
      const m = /^(.+)\/(\d+)$/.exec(rest);
      return m && Number(m[2]) >= 1 ? { kind: "step", scenario: PREFIX.step + one(m[1]!), n: Number(m[2]) } : undefined;
    }
    default:
      return undefined;
  }
}

export function sameSel(a: Sel | undefined, b: Sel | undefined): boolean {
  return (a ? selString(a) : "") === (b ? selString(b) : "");
}

/**
 * The view's state from its URL's query string. `outside` is the analysis's default facet for
 * Boxes' outside slot (`outsideBoxFacet`), here and in `writeState`.
 */
export function parseState(search: string, outside?: string): ViewState {
  const p = new URLSearchParams(search);
  const st: ViewState = { tab: tabOf(search), sel: parseSel(p.get("sel")) };
  if (st.tab === "files") {
    st.file = p.get("file") ?? undefined;
    st.line = p.get("line") ?? undefined;
  }
  // The order of actions was a lens before #219: an old link's `lens=order` is the Order tab when
  // the link names no tab (`tabOf`), and dropped beside one (Path's).
  if (p.get("lens") === "order") p.delete("lens");
  const at = parseScope(p.get("at"));
  if (at) st.at = at;
  for (const k of REPLACING) {
    const v = normalise(k, p.get(k) ?? undefined, outside);
    if (v !== undefined) st[k] = v;
  }
  const path = p.get("path");
  if (path) st.path = path;
  return st;
}

/** The query string for `st` (with its `?`), each parameter but the tab only when not its default. */
export function writeState(st: ViewState, outside?: string): string {
  const p = new URLSearchParams();
  p.set("tab", st.tab);
  if (st.tab === "files" && st.file !== undefined) p.set("file", st.file);
  if (st.tab === "files" && st.line !== undefined) p.set("line", st.line);
  if (st.at) p.set("at", scopeString(st.at));
  if (st.sel) p.set("sel", selString(st.sel));
  // `scenario` and `chapter` belong to the Order tab.
  for (const k of REPLACING) {
    const v = normalise(k, st[k], outside);
    if (v === undefined) continue;
    if ((k === "scenario" || k === "chapter") && st.tab !== "order") continue;
    p.set(k, v);
  }
  if (st.path) p.set("path", st.path);
  return queryOf(p);
}

/** `v` as the URL writes `k`: undefined at its default (or empty), `outside` Boxes' outside slot's. */
function normalise(k: Replacing, v: string | undefined, outside: string | undefined): string | undefined {
  if (v === undefined || v === "") return undefined;
  if (k === "lines") {
    const on = new Set(v.split(","));
    const out = LINES_ORDER.filter((x) => on.has(x));
    const def = LINES_ORDER.filter((x) => LINES_DEFAULT.when.has(x) || LINES_DEFAULT.kind.has(x));
    // Nothing it knows turned on is a choice too (every line hidden), unlike an absent `lines`.
    return out.join(",") === def.join(",") ? undefined : out.length ? out.join(",") : "none";
  }
  if (k === "boxes") {
    const [own = "", outer = ""] = v.split(",");
    const slots = [own === "folder" ? "" : own, outer === outside ? "" : outer];
    while (slots.length && slots.at(-1) === "") slots.pop();
    return slots.length ? slots.join(",") : undefined;
  }
  return v === DEFAULTS[k] ? undefined : v;
}

/** What the Lines menu shows: by when each line happens and by its kind. */
export interface Lines {
  when: ReadonlySet<string>;
  kind: ReadonlySet<string>;
}

export const WHENS = ["runtime", "build", "test"] as const;
const KINDS = ["call", "data", "event"] as const;
/** The order `lines` writes its values in. */
const LINES_ORDER: readonly string[] = [...WHENS, ...KINDS];

/** The Lines menu's default: run-time lines of every kind (build and test hidden). */
const LINES_DEFAULT: Lines = { when: new Set(["runtime"]), kind: new Set(KINDS) };

/**
 * The Lines menu as `lines` writes it: the values turned on, comma-separated (`runtime,test,call,
 * data,event`); absent, its default.
 */
export function parseLines(v: string | undefined): Lines {
  if (!v) return LINES_DEFAULT;
  const on = new Set(v.split(","));
  const pick = (all: readonly string[]) => new Set(all.filter((x) => on.has(x)));
  return { when: pick(WHENS), kind: pick(KINDS) };
}

/** Why the Lines menu hides a line ("hidden: test"), or undefined when it shows it. */
export function hiddenBy(e: { when: string; kind: string }, lines: Lines): string | undefined {
  if (!lines.when.has(e.when)) return `hidden: ${e.when}`;
  if (!lines.kind.has(e.kind)) return `hidden: ${e.kind}`;
  return undefined;
}
