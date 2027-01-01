// The words for the keys: the hint bar's quick keys for where the focus is, and the `?` overlay
// with every binding in effect. Its own chunk, loaded after first paint (Root.tsx); the keys
// module (keys.ts) does the work, and keyNames.ts writes the keys' names. The keymap's setup page
// (Prefs.tsx) uses `LABEL` too.
import * as stylex from "@stylexjs/stylex";
import { createSignal, For, Show } from "solid-js";
import { area, available, deniedWhy, doesNow, keysIn, touch, type Action, type Area } from "./keys";
import { showBinding } from "./keyNames";
import { writesPaused } from "./live";
import { pullTab, type PullTab } from "./selecting";
import { colors, fonts, media } from "./tokens.stylex";

/** What each touchpoint does, as the hint bar and the overlay say it. */
export const LABEL: Record<Action, string> = {
  next: "Next issue",
  previous: "Previous issue",
  first: "First issue",
  last: "Last issue",
  openIssue: "Into the issue",
  toList: "Back to the list",
  focusFilter: "Filter",
  create: "New issue",
  toggleMode: "List / Tree",
  focusIssue: "Focus on this issue",
  collapse: "Collapse",
  expand: "Expand",
  labels: "Labels",
  assignees: "Assignees",
  milestone: "Milestone",
  blockedBy: "Blocked by…",
  blocking: "Blocking…",
  relatesTo: "Relates to…",
  comment: "Comment",
  editTitle: "Edit title",
  closeReopen: "Close / reopen",
  send: "Send comment",
  saveEdit: "Save",
  cancelEdit: "Cancel editing",
  imageOpen: "Open image",
  imageClose: "Close image",
  scrollDown: "Scroll the issue down",
  scrollUp: "Scroll the issue up",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  zoomReset: "Reset zoom",
  zoomFit: "Fit the drawing",
  openFold: "Open or fold the selection",
  outLevel: "Up one crumb",
  canvasEscape: "Unpin, close a card or clear the selection",
  partLeft: "Select the part to the left",
  partRight: "Select the part to the right",
  partUp: "Select the part above",
  partDown: "Select the part below",
  nextLine: "Select the part's next line",
  previousLine: "Select the part's previous line",
  nextStep: "Select the next step",
  previousStep: "Select the previous step",
  help: "All keys",
  diff: "Diff on / off",
  fromOlder: "Older end: older",
  fromNewer: "Older end: newer",
  toOlder: "Newer end: older",
  toNewer: "Newer end: newer",
  nextChange: "Next change",
  previousChange: "Previous change",
  prTab1: "PR's first tab: Brief",
  prTab2: "PR's second tab: Files",
  prTab3: "PR's third tab: Checks",
  prTab4: "PR's fourth tab: Commits",
  prTab5: "PR's fifth tab: Discussion",
  filesTab: "Files",
  checksTab: "Checks",
  commitsTab: "Commits",
  wholeDescription: "Whole description",
  openOnGitHub: "Open on GitHub",
  openFolder: "Open the folder or file",
  allFolders: "All folders",
  prView: "PR view",
  nextFile: "Next file",
  previousFile: "Previous file",
  wholeFile: "Whole file",
  foldGroup: "Fold or open the folder",
};

/** The keys that write: dimmed while writes are paused (a banner shows), as their buttons are. */
const WRITES: ReadonlySet<Action> = new Set(["closeReopen", "send", "saveEdit"]);

/** Why a write key does nothing now, if it doesn't. */
function paused(action: Action): string | undefined {
  return WRITES.has(action) && writesPaused() ? "Writes are paused" : undefined;
}

/** Why a key does nothing now: the account's role doesn't allow it here, or writes are paused. */
function off(action: Action): string | undefined {
  return deniedWhy(action) ?? paused(action);
}

/** The quick keys the hint bar offers in each area, those on offer and working there. */
const LIST_QUICK: Action[] = ["next", "previous", "scrollDown", "scrollUp", "collapse", "expand", "openIssue", "focusFilter", "create", "toggleMode", "focusIssue", "help"];
const QUICK: Record<"page" | "list" | "panel" | "composer" | "editor" | "lightbox" | "text" | "canvas" | "files", Action[]> = {
  page: LIST_QUICK,
  list: LIST_QUICK,
  // Diff mode's change keys are on offer only while it's on.
  panel: ["next", "previous", "scrollDown", "scrollUp", "labels", "assignees", "milestone", "comment", "editTitle", "closeReopen", "diff", "nextChange", "previousChange", "imageOpen", "focusIssue", "toList", "help"],
  lightbox: ["imageClose"],
  files: ["nextFile", "previousFile", "nextChange", "foldGroup", "focusFilter", "help"],
  // The PR view's page has its tabs' keys (none of them the first).
  canvas: ["nextStep", "previousStep", "openFold", "nextLine", "outLevel", "zoomIn", "zoomOut", "zoomFit", "canvasEscape", "prTab1", "prTab2", "prTab3", "prTab4", "prView", "help"],
  // Only bindings with Ctrl or Cmd work while typing.
  composer: ["send", "openIssue", "focusFilter", "help"],
  editor: ["saveEdit", "cancelEdit", "help"],
  text: ["focusFilter", "help"],
};

/** A PR's tabs by place, or the PR view's four: one hint for them all. */
const TABS: Action[] = ["prTab1", "prTab2", "prTab3", "prTab4", "prTab5"];

/** The panel's quick keys while it shows a PR, by its tab. */
const PULL_QUICK: Record<PullTab, Action[]> = {
  brief: ["next", "previous", "scrollDown", "scrollUp", "prTab1", "prView", "wholeDescription", "help"],
  files: ["next", "previous", "scrollDown", "scrollUp", "openFolder", "allFolders", "prView", "help"],
  checks: ["next", "previous", "scrollDown", "scrollUp", "prView", "help"],
  commits: ["next", "previous", "scrollDown", "scrollUp", "prView", "help"],
  discussion: [...QUICK.panel.slice(0, -1), "prView", "help"],
};
/** Whether the panel shows a PR: it alone has a fifth tab. */
const onPull = () => available("prTab5");

/** The PR view with the focus nowhere in particular, but on Files. */
const VIEW: Action[] = ["prTab1", "prView", "help"];
const onView = () => available("prTab1") && !onPull();

/** The PR view's page (pr-view/phone/Phone.tsx) with the focus nowhere in particular: it offers a PR's tab keys but the first. */
const VIEW_PAGE: Action[] = ["prTab2", "prTab3", "prTab4", "help"];
const onViewPage = () => available("prTab2") && !available("prTab1");

/** A widget's own keys: what the hint bar shows while it has the focus. */
type Syntax = { syntax: string; does: string; off?: string };

/** The search syntax, while the filter box has the focus. */
const SEARCH: Syntax[] = [
  { syntax: "word", does: "starts a word" },
  { syntax: '"a phrase"', does: "as written" },
  { syntax: "-word", does: "leaves out" },
  { syntax: "in:title,body,comments", does: "where to look" },
  { syntax: "match:blend|best|off", does: "Match mode" },
];

/** A picker's keys (the pickers handle these themselves, as a listbox does). */
const PICKER: Syntax[] = [
  { syntax: "Type", does: "Filter" },
  { syntax: "↑ ↓", does: "Move" },
  { syntax: "Enter", does: "Pick" },
  { syntax: "Esc", does: "Close" },
];

/**
 * The overlay's sections: the actions in each, or a widget's own keys, with the areas each is
 * about (the first decides which keys show). The one for where the focus was comes first, a PR's
 * (`pull`) before an issue's while the panel shows a PR, and the PR view's (`view`) only there. `only`: the keys are the section's only while its
 * `action` is on offer, and what they do then.
 */
const SECTIONS: { name: string; areas: Area[]; actions: Action[]; own?: Syntax[]; pull?: true; view?: true; viewPage?: true; only?: { action: Action; does: Partial<Record<Action, string>> } }[] = [
  { name: "List", areas: ["list", "page"], actions: ["next", "previous", "scrollDown", "scrollUp", "first", "last", "collapse", "expand", "openIssue", "create", "toggleMode", "focusIssue"] },
  { name: "Issue", areas: ["panel"], actions: ["scrollDown", "scrollUp", "labels", "assignees", "milestone", "blockedBy", "blocking", "relatesTo", "comment", "editTitle", "closeReopen", "imageOpen", "toList"] },
  { name: "PR", pull: true, areas: ["panel"], actions: [...TABS, "filesTab", "checksTab", "commitsTab", "wholeDescription", "prView", "openOnGitHub"] },
  {
    name: "PR's files",
    pull: true,
    areas: ["panel"],
    actions: ["scrollDown", "scrollUp", "openFolder", "allFolders"],
    only: { action: "allFolders", does: { scrollDown: "Next folder or file", scrollUp: "Previous folder or file" } },
  },
  { name: "Diff", areas: ["panel"], actions: ["diff", "fromOlder", "fromNewer", "toOlder", "toNewer", "nextChange", "previousChange"] },
  { name: "Image", areas: ["lightbox"], actions: ["imageClose"] },
  { name: "PR view", view: true, areas: ["page", "canvas", "files"], actions: [...TABS.slice(0, 4), "prView"] },
  { name: "PR view's Files", view: true, areas: ["files"], actions: ["nextFile", "previousFile", "nextChange", "previousChange", "wholeFile", "focusFilter", "foldGroup", "allFolders", "openOnGitHub"] },
  { name: "PR view's canvas", areas: ["canvas"], actions: ["partLeft", "partRight", "partUp", "partDown", "nextLine", "previousLine", "nextStep", "previousStep", "openFold", "outLevel", "zoomIn", "zoomOut", "zoomReset", "zoomFit", "canvasEscape"] },
  { name: "PR view's page", areas: ["page", "canvas"], actions: VIEW_PAGE.slice(0, 3), viewPage: true },
  { name: "Comment box", areas: ["composer"], actions: ["send", "openIssue"] },
  { name: "Title or description editor", areas: ["editor"], actions: ["saveEdit", "cancelEdit"] },
  { name: "Picker", areas: ["picker"], actions: [], own: PICKER },
  { name: "Anywhere", areas: ["page", "filter", "text"], actions: ["focusFilter", "help"] },
];

/** The keys that run `action` now in `where`, as people read them. */
function keysOf(action: Action, where: Area): string[] {
  return keysIn(action, where).map(showBinding);
}

/** The tab keys on offer in one: "1–5", or each tab's while they aren't digits in a row. */
function tabKeys(where: Area): string {
  const keys = TABS.filter(available).map((a) => keysOf(a, where)[0] ?? "");
  const row = keys.every((k, i) => /^\d$/.test(k) && Number(k) === Number(keys[0]) + i);
  return row ? `${keys[0]}–${keys.at(-1)}` : keys.filter(Boolean).join(" ");
}

/**
 * The hint bar's right side, beside the status slot: the quick keys for where the focus is, those
 * on offer (a PR's panel offers no write keys); the search syntax in the filter box; a picker's
 * keys in a picker. Also mounts the `?` overlay.
 */
export function Hints() {
  const offered = (where: Area, actions: Action[]): Syntax[] =>
    actions
      .filter((x) => available(x) && keysOf(x, where).length > 0 && !(x !== "prTab1" && TABS.includes(x) && available("prTab1")))
      .map((x) => (x === "prTab1" ? { syntax: tabKeys(where), does: "Tabs" } : { syntax: keysOf(x, where).join(" "), does: doesNow(x) ?? LABEL[x], off: off(x) }));
  const quick = (): Syntax[] => {
    const a = area();
    if (a === "filter") return SEARCH;
    if (a === "picker") return [...PICKER, ...offered(a, ["help"])];
    if (a === "help") return [{ syntax: "Esc", does: "Close" }];
    if (a === "panel" && onPull()) return offered(a, PULL_QUICK[pullTab()]);
    return offered(a, a !== "page" ? QUICK[a] : onViewPage() ? VIEW_PAGE : onView() ? VIEW : QUICK[a]);
  };
  return (
    <>
      <span role="group" data-perf="hints" data-area={area()} aria-label={area() === "filter" ? "Search syntax" : "Keys"} {...stylex.attrs(s.hints)}>
        <For each={quick()}>
          {(h) => (
            <span aria-disabled={h.off ? "true" : undefined} title={h.off} {...stylex.attrs(s.hint, h.off !== undefined && s.off)}>
              <kbd {...stylex.attrs(s.key)}>{h.syntax}</kbd> {h.does}
            </span>
          )}
        </For>
      </span>
      <Help />
    </>
  );
}

/**
 * The `?` overlay: every binding in effect, the section for where the focus was first. What
 * isn't on offer there is dimmed, with the reason. Escape closes it and gives the focus back.
 */
function Help() {
  let dialog!: HTMLDialogElement;
  let from: Area = "page";
  let back: HTMLElement | null = null;
  const rank = (sec: (typeof SECTIONS)[number]) => (sec.areas.includes(from) ? 2 : 0) + ((sec.pull && onPull()) || (sec.viewPage && from === "page") ? 1 : 0);
  const order = () => SECTIONS.filter((sec) => (!sec.viewPage || onViewPage()) && (!sec.view || onView()) && !(sec.pull && onView())).sort((a, b) => rank(b) - rank(a));
  /** A section's keys, but those another's have taken over for now, for the same area (`only`). */
  const actionsOf = (sec: (typeof SECTIONS)[number]) =>
    sec.actions.filter((a) => sec.only || !SECTIONS.some((o) => o.only && available(o.only.action) && o.only.does[a] !== undefined && o.areas[0] === sec.areas[0]));
  const [shown, setShown] = createSignal(false);
  touch("help", () => {
    if (dialog.open) return;
    from = area();
    back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setShown(true);
    dialog.showModal();
  });
  return (
    <dialog
      ref={dialog}
      aria-label="Keyboard shortcuts"
      data-keys="help"
      data-perf="key-help"
      {...stylex.attrs(s.dialog)}
      onClose={() => {
        setShown(false);
        back?.focus({ preventScroll: true });
      }}
    >
      <Show when={shown()}>
        <h2 {...stylex.attrs(s.title)}>Keyboard shortcuts</h2>
        <For each={order()}>
          {(sec) => (
            <section>
              <h3 {...stylex.attrs(s.section)}>{sec.name}</h3>
              <table {...stylex.attrs(s.table)}>
                <tbody>
                  <For each={sec.own ?? []}>
                    {(k) => (
                      <tr>
                        <td {...stylex.attrs(s.does)}>{k.does}</td>
                        <td {...stylex.attrs(s.keys)}>
                          <kbd {...stylex.attrs(s.key)}>{k.syntax}</kbd>
                        </td>
                      </tr>
                    )}
                  </For>
                  <For each={actionsOf(sec)}>
                    {(a) => {
                      const keys = () => keysOf(a, sec.areas[0]!);
                      // Dimmed: nothing offers it (not built yet, or a PR's write keys), the role
                      // doesn't allow it here, no key runs it where the focus was, or it writes
                      // and writes are paused.
                      const denied = () => deniedWhy(a);
                      const why = () =>
                        !available(a) || (sec.only && !available(sec.only.action)) ? "Nothing here offers this" : (denied() ?? (keysIn(a, from).length === 0 ? "Not with the focus where it was" : paused(a)));
                      const off = () => why() !== undefined;
                      return (
                        <tr aria-disabled={off() ? "true" : undefined} title={why()} {...stylex.attrs(off() && s.off)}>
                          <td {...stylex.attrs(s.does)}>{sec.only?.does[a] ?? doesNow(a) ?? LABEL[a]}</td>
                          <td {...stylex.attrs(s.keys)}>
                            <Show when={keys().length > 0} fallback={<span {...stylex.attrs(s.unbound)}>unbound</span>}>
                              <span {...stylex.attrs(s.chord)}>
                                <For each={keys()}>{(k) => <kbd {...stylex.attrs(s.key)}>{k}</kbd>}</For>
                              </span>
                            </Show>
                            <Show when={off()}>
                              <span {...stylex.attrs(s.unbound)} data-perf="key-off">
                                {" "}
                                · {denied() ?? (why() === paused(a) ? "paused" : "not here")}
                              </span>
                            </Show>
                          </td>
                        </tr>
                      );
                    }}
                  </For>
                </tbody>
              </table>
            </section>
          )}
        </For>
        <p {...stylex.attrs(s.foot)}>
          Single keys don't fire while you type in a text field or a picker.{" "}
          <a href="/prefs" data-perf="change-keys" {...stylex.attrs(s.link)} onClick={() => dialog.close()}>
            Change keys
          </a>
        </p>
      </Show>
    </dialog>
  );
}

const s = stylex.create({
  hints: {
    gap: 14,
    overflow: "hidden",
    color: colors.muted,
    display: { default: "none", [media.keys]: "flex" },
    fontSize: 11.5,
    marginInlineStart: "auto",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  hint: {
    flexShrink: 0,
  },
  key: {
    color: colors.fg,
    fontFamily: fonts.mono,
    fontSize: 11.5,
  },
  dialog: {
    padding: 20,
    borderColor: colors.line,
    borderRadius: 8,
    borderStyle: "solid",
    borderWidth: 1,
    backgroundColor: colors.pop,
    boxShadow: `0 8px 30px ${colors.popShadow}`,
    color: colors.fg,
    fontFamily: fonts.ui,
    fontSize: 13,
    maxHeight: "80dvh",
    width: "min(520px, calc(100vw - 32px))",
    "::backdrop": {
      backgroundColor: colors.popShadow,
    },
  },
  title: {
    margin: 0,
    fontSize: 15,
  },
  section: {
    margin: 0,
    color: colors.muted,
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    marginTop: 14,
  },
  table: {
    borderCollapse: "collapse",
    marginTop: 4,
    width: "100%",
  },
  does: {
    paddingBlock: 3,
  },
  keys: {
    paddingBlock: 3,
    textAlign: "end",
  },
  chord: {
    gap: 8,
    display: "inline-flex",
  },
  off: {
    opacity: 0.5,
  },
  unbound: {
    color: colors.muted,
    fontSize: 11.5,
  },
  link: {
    color: colors.accent,
  },
  foot: {
    margin: 0,
    color: colors.muted,
    fontSize: 11.5,
    marginTop: 14,
  },
});
