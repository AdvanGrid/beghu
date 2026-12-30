import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Errored, lazy, Loading, onSettled, Show, untrack, type Element } from "solid-js";
import { revalidate, useLocation, useNavigate } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import { SessionEnded, forgetRemembered, getIssues, getMe, getTree, signIn, signInUrl } from "./api";
import { isViewPath } from "./analysis";
import { atOfPath, atString, idAt } from "./at";
import { FilterBar } from "./FilterBar";
import { IssueList } from "./IssueList";
import { Background } from "./WhileSyncing";
import { stale } from "./account";
import { loadAfresh, newBuildOnNavigate } from "./build";
import { cantReach, connectLive, githubDown, reconnecting } from "./live";
import { area, setCovered, touch } from "./keys";
import { appBars } from "./layout.stylex";
import { createNote, leaving, overlay } from "./overlay";
import { closePage, pages, pageTitle, takeAfter } from "./pages";
import { focusOf, modeOf } from "./query";
import { ChunkFailed } from "./router";
import { watchSelecting, wentTo } from "./selecting";
import { ThemeSwitch } from "./ThemeSwitch";
import { unsavedText } from "./unsaved";
import { colors, fonts, media } from "./tokens.stylex";

/** Tree mode is its own chunk, loaded when the URL asks for it (`?mode=tree`). */
const IssueTree = lazy(
  () =>
    import("./IssueTree").catch((e: unknown) => {
      throw new ChunkFailed(`can't load the tree: ${String(e)}`);
    }),
  { export: "IssueTree" },
);

/** The account menu is its own chunk: nothing on first paint needs it. */
const AccountMenu = lazy(() => import("./AccountMenu"), { export: "AccountMenu" });

/**
 * The app: a header over the list, with the open issue's panel (the route's content) beside the
 * list, or on a page of its own over it (`Page`, pages.ts); or, on a PR view's path, the PR view
 * alone (the route's content, full screen under the header, with no list: a cold load of the view
 * fetches none). The root `Errored` sends a signed-out tab to sign in. The panel has boundaries of
 * its own, so while its code loads, or if that fails, the list carries on. The bottom bar holds
 * the status slot. On the PR view's pages (the phone's, #186) the header gives the view its room,
 * as it has its own top bar, and so does the bottom bar without a mouse: there are no keys to
 * hint. The tab's live stream opens with the app. One banner at a time shows under the header. Leaving on purpose (a sign-out or a switch) blanks the whole app
 * first, header and banners included, so no frame of a page restored from the back-forward cache
 * shows the old account. Once beghu runs another build, the next navigation loads the document
 * afresh (build.ts).
 */
export function Root(props: { children?: Element }) {
  onSettled(connectLive);
  newBuildOnNavigate();
  const location = useLocation();
  const open = () => atOfPath(location.pathname) !== undefined;
  // Opening a PR, or its view, selects it (selecting.ts).
  watchSelecting();
  createEffect(() => location.pathname, wentTo);
  // Another view (its query string, with an issue open or not) or leaving the issue for the
  // list's own path forgets the detail a hover remembered; opening an issue uses it up
  // (IssuePanel.tsx).
  createEffect(
    () => ({ search: location.search, path: open() ? undefined : location.pathname }),
    (now, prev) => {
      if (prev && (now.search !== prev.search || (now.path !== undefined && now.path !== prev.path))) forgetRemembered();
    },
  );
  const view = () => isViewPath(location.pathname);
  const covers = createMemo(() => pages() && !view() && location.pathname !== "/issues");
  /** Whether the status slot says something: without a mouse a page shows the bottom bar only then. */
  const [says, setSays] = createSignal(false);
  return (
    <div aria-hidden={leaving() ? "true" : undefined} {...stylex.attrs(s.app, view() && s.appView, leaving() && s.blank)}>
      <Errored fallback={(err) => <RootFailure error={err()} />}>
        <Header view={view()} covered={covers()} />
        <Banner covered={covers()} />
        <main {...stylex.attrs(s.main)}>
          <Show when={!view()}>
            <div {...stylex.attrs(s.listPane)} data-perf="list-pane" inert={covers()}>
              <List />
            </div>
          </Show>
          <Page covers={covers()} says={says()}>
            <Errored fallback={(err, reset) => <PanelFailure error={err()} reset={reset} />}>
              <Loading fallback={<div {...stylex.attrs(s.panelSlot)} aria-busy="true" />}>{props.children}</Loading>
            </Errored>
          </Page>
        </main>
        <StatusBar view={view()} says={setSays} />
      </Errored>
    </div>
  );
}

/** What the bar over a page calls what isn't an issue or a PR, by path. */
const PAGE_NAMES: Record<string, string> = { "/repos": "Synced repos", "/new": "New issue", "/prefs": "Preferences", "/cli/login": "Sign in the beghu CLI" };

/**
 * What the route shows: beside the list, as if this weren't there; or, with pages (pages.ts), over
 * the app's header and list, under a bar that leads back to the list. The list stays laid out and
 * scrolled under it, inert. It's here, not in the panel's code, so there's a way back while that
 * code loads, or if it fails. Under a page's content is room for a bar of its own at its foot.
 */
function Page(props: { covers: boolean; says: boolean; children: Element }) {
  const location = useLocation();
  const navigate = useNavigate();
  const list = () => `/issues${location.search}`;
  const close = () => untrack(() => closePage(list(), (to) => navigate(to, { scroll: false })));
  let page!: HTMLDivElement;
  // Nothing has the focus once what had it went, or is under the page.
  const unfocused = () => document.activeElement === null || document.activeElement === document.body || document.activeElement === page;
  createEffect(
    () => ({ covers: props.covers, path: location.pathname }),
    ({ covers, path }, was) => {
      setCovered(covers);
      // The keys work in the page (the issue's own detail takes the focus from it).
      if (covers && !was?.covers && !page.contains(document.activeElement)) page.focus({ preventScroll: true });
      if (!was?.covers || path !== "/issues") return;
      // Closed: the focus is the row's of the issue it showed, if the list has it there.
      const then = takeAfter();
      if (then) return queueMicrotask(then);
      const a = atOfPath(was.path);
      const id = a && untrack(() => idAt(a));
      if (id !== undefined && unfocused()) document.querySelector<HTMLElement>(`[data-perf="row"][data-id="${id}"]`)?.focus({ preventScroll: true });
    },
  );
  const at = () => atOfPath(location.pathname);
  const title = () => {
    const a = at();
    const t = pageTitle();
    return a && t && t.at === atString(a).toLowerCase() ? t.title : undefined;
  };
  return (
    <div
      ref={page}
      tabindex={props.covers ? -1 : undefined}
      data-perf="page"
      data-keys={props.covers ? "panel" : undefined}
      {...stylex.attrs(props.covers ? s.page : s.beside)}
      style={{ "--under": props.says ? "0px" : `-${appBars.foot}px` }}
      onKeyDown={(e) => {
        // Escape out of a text field leaves it; the next closes the page.
        if (e.key !== "Escape" || e.defaultPrevented || !props.covers || area() !== "text") return;
        e.preventDefault();
        page.focus({ preventScroll: true });
      }}
    >
      <Show when={props.covers}>
        <Offer run={close} />
        <div {...stylex.attrs(s.pageBar)} data-perf="page-bar">
          <a
            href={list()}
            noscroll
            {...stylex.attrs(s.pageBack)}
            data-perf="page-back"
            onClick={(e) => {
              if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              close();
            }}
          >
            ‹ Issues
          </a>
          <span {...stylex.attrs(s.pageTitle)} data-perf="page-title">
            <Show when={at()} fallback={PAGE_NAMES[location.pathname]}>
              {(a) => (
                <>
                  <span {...stylex.attrs(s.pageRef)}>
                    {a().repo}#{a().number}
                  </span>{" "}
                  {title()}
                </>
              )}
            </Show>
          </span>
        </div>
      </Show>
      {props.children}
    </div>
  );
}

/** Offers `toList` while a page is open: whatever the list offers, the page closes first. */
function Offer(props: { run: () => void }) {
  touch("toList", () => props.run());
  return null;
}

/** Which banner shows: the first that holds, in the spec's order. */
function banner(): "switched" | "signed_out" | "sign_in_again" | "cant_reach" | "github" | undefined {
  return stale() ?? (cantReach() ? "cant_reach" : githubDown() ? "github" : undefined);
}

/**
 * One banner at a time under the header (`role="alert"`), in precedence order: the tab is on
 * another account (or signed out, or its account must sign in again), beghu can't be reached
 * (after 15 s), GitHub is unreachable. Each one disables Save and Send, and keeps any text.
 */
function Banner(props: { covered: boolean }) {
  return (
    <Show when={banner()}>
      {(which) => (
        <p role="alert" data-perf="banner" data-banner={which()} {...stylex.attrs(s.banner, props.covered && s.bannerOver)}>
          <Show when={which() === "switched"}>
            This tab is on another account —{" "}
            <button type="button" {...stylex.attrs(s.link)} onClick={() => location.reload()}>
              Reload
            </button>
          </Show>
          <Show when={which() === "signed_out"}>
            You signed out in another tab —{" "}
            <a href={signInUrl()} rel="external" {...stylex.attrs(s.link)}>
              Sign in
            </a>
          </Show>
          <Show when={which() === "sign_in_again"}>
            GitHub access for this account ended. Your text is kept —{" "}
            <a href={signInUrl()} rel="external" {...stylex.attrs(s.link)}>
              Sign in again
            </a>
          </Show>
          <Show when={which() === "cant_reach"}>Can't reach beghu. What's shown may be out of date; your text is kept.</Show>
          <Show when={which() === "github"}>GitHub is unreachable. Writes are paused until it's back; your text is kept.</Show>
        </p>
      )}
    </Show>
  );
}

/**
 * The hint bar's keys and the `?` overlay: their own chunk, loaded after first paint. Until it
 * lands (or if it fails) the bar shows only the status slot; the keys work all the same.
 */
const Hints = lazy(
  () =>
    import("./Hints").catch((e: unknown) => {
      throw new ChunkFailed(`can't load the key hints: ${String(e)}`);
    }),
  { export: "Hints" },
);

/**
 * The always-shown bottom bar. Its left end is the status slot: quiet states, one at a time. Once
 * the tab can write, the writes code fills it, failed writes first, a failed create among them,
 * then a create made while its form was closed (overlay.ts); otherwise that create's word comes
 * first, then a lost connection before the import (whose progress it can't hear meanwhile), and
 * the import before the sync state. Its right side shows the quick keys for where the focus is
 * (Hints.tsx).
 */
function StatusBar(props: { view: boolean; says: (says: boolean) => void }) {
  let slot!: HTMLSpanElement;
  onSettled(() => {
    const look = () => props.says(slot.textContent !== "");
    const watch = new MutationObserver(look);
    watch.observe(slot, { childList: true, subtree: true, characterData: true });
    look();
    return () => watch.disconnect();
  });
  return (
    <footer {...stylex.attrs(s.bar, props.view && s.offWithoutKeys)} data-perf="app-footer">
      <span ref={slot} role="status" data-perf="status" {...stylex.attrs(s.status)}>
        <Show
          when={overlay()?.Status}
          fallback={
            <Show
              when={createNote()?.Note}
              fallback={
                <Show when={reconnecting()} fallback={<Background />}>
                  reconnecting…
                </Show>
              }
            >
              {(note) => <Dynamic component={note()} />}
            </Show>
          }
        >
          {(status) => <Dynamic component={status()} />}
        </Show>
      </span>
      <Errored fallback={null}>
        <Loading fallback={null}>
          <Hints />
        </Loading>
      </Errored>
    </footer>
  );
}

/** Where a URL's reload for its failed code is noted, so it happens at most once (spec #86). */
const RELOADED = "beghu.chunk-reload:";

/**
 * Reloads `target` (the URL the failed navigation was headed to) in place of this history entry,
 * unless this tab already did for that URL. A deploy that replaced the build is the usual cause,
 * and a fresh shell names the new chunks (`loadAfresh`, build.ts). Without session storage
 * there's no guard, so no reload. Nor while the tab holds unsaved text (unsaved.ts): the failure
 * offers Retry instead.
 */
export function reloadOnce(target: string): boolean {
  if (unsavedText()) return false;
  try {
    if (sessionStorage.getItem(RELOADED + target) !== null) return false;
    sessionStorage.setItem(RELOADED + target, "1");
  } catch {
    return false;
  }
  loadAfresh(target, true);
  return true;
}

/**
 * The panel failed outside its own boundaries: its code didn't load (the URL reloads once, then
 * offers Retry), or something else broke in it. The notice names what the panel held: an issue,
 * repo picking, the create form, preferences or the PR view. The list stays usable, and opening anything else
 * tries again.
 */
function PanelFailure(props: { error: unknown; reset: () => void }) {
  const location = useLocation();
  resetOnChange(() => location.pathname + location.search, props.reset);
  // Decided once, as the failure shows: a reload leaves the page, and Retry must not flash first.
  const reloading = untrack(() => props.error instanceof ChunkFailed) && reloadOnce(location.pathname + location.search + location.hash);
  return (
    <div {...stylex.attrs(s.panelSlot)} aria-busy={reloading ? "true" : undefined}>
      <Show when={!reloading}>
        <Show when={PAGES[location.pathname] ?? (isViewPath(location.pathname) ? "the PR view" : undefined)} fallback={<IssueNotice error={props.error} retry={props.reset} />}>
          {(what) => <PageNotice what={what()} error={props.error} retry={props.reset} out={isViewPath(location.pathname) ? location.pathname.replace(/\/view$/, "") : undefined} />}
        </Show>
      </Show>
    </div>
  );
}

/** Resets a failure's boundary when `key` changes: opening something else tries again. */
export function resetOnChange(key: () => unknown, reset: () => void): void {
  createEffect(key, (now, prev) => {
    if (prev !== undefined && now !== prev) reset();
  });
}

/** The open issue couldn't load: says so, with Retry (or, signed out, goes to sign in). */
export function IssueNotice(props: { error: unknown; retry: () => void }) {
  return (
    <Failure error={props.error}>
      <p {...stylex.attrs(s.notice)} role="alert">
        Couldn't load this issue ·{" "}
        <button type="button" {...stylex.attrs(s.link)} onClick={() => props.retry()}>
          Retry
        </button>
      </p>
    </Failure>
  );
}

/** The panel's pages besides an issue, by path: what each is called in its failure notice. */
const PAGES: Record<string, string> = { "/repos": "repo picking", "/new": "the create form", "/prefs": "preferences" };

/**
 * A page's code couldn't load (repo picking, the create form, preferences, the PR view): says so,
 * with Retry (or, signed out, goes to sign in). The PR view's also leads back to the PR (`out`):
 * on a phone there's no header to leave by.
 */
function PageNotice(props: { what: string; error: unknown; retry: () => void; out?: string }) {
  return (
    <Failure error={props.error}>
      <p {...stylex.attrs(s.notice)} role="alert">
        Couldn't load {props.what} ·{" "}
        <button type="button" {...stylex.attrs(s.link)} onClick={() => props.retry()}>
          Retry
        </button>
        <Show when={props.out}>
          {(out) => (
            <>
              {" · "}
              <a href={out()} {...stylex.attrs(s.link)} data-perf="view-failed-out">
                Back to the PR
              </a>
            </>
          )}
        </Show>
      </p>
    </Failure>
  );
}

function Header(props: { view: boolean; covered: boolean }) {
  return (
    <header {...stylex.attrs(s.header, props.view && s.offOnPages)} data-perf="app-header" inert={props.covered}>
      <span {...stylex.attrs(s.brand)}>beghu</span>
      <span {...stylex.attrs(s.spacer)} />
      <a href="/repos" {...stylex.attrs(s.headerLink)} data-perf="repos-link">
        Repos
      </a>
      <a href="/prefs" {...stylex.attrs(s.headerLink)} data-perf="prefs-link">
        Preferences
      </a>
      <Errored fallback={(err, reset) => <AccountFailure error={err()} reset={reset} />}>
        <Loading fallback={<span />}>
          <Account />
        </Loading>
      </Errored>
      <ThemeSwitch />
    </header>
  );
}

/**
 * The active account, opening the account menu: switch, add an account, sign out, Disconnect.
 * The menu's code loads on the first hover, focus or click.
 */
function Account() {
  const me = createMemo(() => getMe());
  const [open, setOpen] = createSignal(false);
  const warm = () => void import("./AccountMenu").catch(() => {});
  return (
    <span {...stylex.attrs(s.accountWrap)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        title="Accounts"
        {...stylex.attrs(s.accountButton)}
        onPointerEnter={warm}
        onFocus={warm}
        onClick={() => setOpen((v) => !v)}
      >
        <span data-perf="account">{me().account.login}</span>
        <span aria-hidden="true"> ▾</span>
      </button>
      <Show when={open()}>
        <Loading fallback={null}>
          <AccountMenu me={me()} close={() => setOpen(false)} />
        </Loading>
      </Show>
    </span>
  );
}

/** The header's account failed to load. Signed out, the list's own failure goes to sign in. */
function AccountFailure(props: { error: unknown; reset: () => void }) {
  return (
    <Show when={!(props.error instanceof SessionEnded)} fallback={<span />}>
      <button
        type="button"
        {...stylex.attrs(s.link)}
        title="Couldn't load your account"
        onClick={() => {
          void revalidate(getMe.key);
          props.reset();
        }}
      >
        Retry
      </button>
    </Show>
  );
}

function List() {
  const location = useLocation();
  // The open issue's id, once the tab knows it: at once when it opens from a row, else when its
  // detail comes (at.ts). A memo, read by every row: a conditional written in the props below
  // would compile to a new computation on each read.
  const openId = createMemo(() => {
    const a = atOfPath(location.pathname);
    return a ? idAt(a) : undefined;
  });
  // The bar sits outside the list's boundary, so a view that fails to load can be changed.
  return (
    <div {...stylex.attrs(s.listColumn)}>
      <FilterBar />
      <Errored fallback={(err, reset) => <ListFailure error={err()} reset={reset} />}>
        <Show when={modeOf(location.search) !== "list"} fallback={<IssueList search={location.search} openId={openId()} />}>
          {/* Focus view on no issue yet: it says how to pick one. */}
          <Show when={modeOf(location.search) !== "focus" || focusOf(location.search) !== undefined} fallback={<NoFocus />}>
            <Loading fallback={<div {...stylex.attrs(s.listColumn)} aria-busy="true" />}>
              <IssueTree search={location.search} openId={openId()} />
            </Loading>
          </Show>
        </Show>
      </Errored>
    </div>
  );
}

/** Focus view with no issue in focus. */
function NoFocus() {
  return (
    <p {...stylex.attrs(s.notice)} data-perf="no-focus">
      Open an issue and choose <strong>Focus issue</strong> beside its number to see the issues under it or the chain it blocks.
    </p>
  );
}

/**
 * A failed read: a signed-out one goes to sign in, or, in a tab that went stale instead (its
 * banner offers sign-in, account.ts), says so; any other shows `children`.
 */
export function Failure(props: { error: unknown; children: Element }) {
  return (
    <Show
      when={!(props.error instanceof SessionEnded)}
      fallback={
        <Show when={!stale()} fallback={<p {...stylex.attrs(s.notice)}>Sign in again to see this.</p>}>
          <SigningIn />
        </Show>
      }
    >
      {props.children}
    </Show>
  );
}

function ListFailure(props: { error: unknown; reset: () => void }) {
  return (
    <Failure error={props.error}>
      <p {...stylex.attrs(s.notice)} role="alert">
        Couldn't load this view ·{" "}
        <button
          type="button"
          {...stylex.attrs(s.link)}
          onClick={() => {
            // Drop the failed read from the query cache, so the retry fetches again.
            void revalidate(getIssues.key);
            void revalidate(getTree.key);
            props.reset();
          }}
        >
          Retry
        </button>
      </p>
    </Failure>
  );
}

/** A signed-out load: off to sign in, once, coming back to this URL afterwards. */
function SigningIn() {
  signIn();
  return (
    <p {...stylex.attrs(s.notice)}>
      Signing you in… If nothing happens,{" "}
      <a href={signInUrl()} rel="external" {...stylex.attrs(s.link)}>
        sign in
      </a>
      .
    </p>
  );
}

function RootFailure(props: { error: unknown }) {
  return (
    <Failure error={props.error}>
      <p {...stylex.attrs(s.notice)} role="alert">
        Something broke ·{" "}
        <button type="button" {...stylex.attrs(s.link)} onClick={() => location.reload()}>
          Reload
        </button>
      </p>
    </Failure>
  );
}

const s = stylex.create({
  // Leaving on purpose: nothing of the app paints, the page's own background only.
  blank: {
    visibility: "hidden",
  },
  // The page covers the screen (index.html's `viewport-fit=cover`): the app keeps out of a phone's
  // notch and home indicator by their insets, each 0 on a screen without them.
  app: {
    backgroundColor: colors.bg,
    boxSizing: "border-box",
    color: colors.fg,
    display: "flex",
    flexDirection: "column",
    fontFamily: fonts.ui,
    fontSize: 13,
    lineHeight: 1.4,
    height: "100dvh",
    paddingBottom: "env(safe-area-inset-bottom)",
    paddingLeft: "env(safe-area-inset-left)",
    paddingRight: "env(safe-area-inset-right)",
    paddingTop: "env(safe-area-inset-top)",
  },
  // The PR view's page reaches the screen's foot: its drawer keeps its own rows clear of it.
  appView: {
    paddingBottom: { default: "env(safe-area-inset-bottom)", [media.pages]: 0 },
  },
  // The header on the PR view: not on its page, which has its own top bar.
  offOnPages: {
    display: { default: "flex", [media.pages]: "none" },
  },
  // The bottom bar there: with a mouse, on a page too.
  offWithoutKeys: {
    display: { default: "flex", [media.pages]: { default: "none", [media.keys]: "flex" } },
  },
  header: {
    gap: 12,
    paddingInline: 14,
    alignItems: "center",
    backgroundColor: colors.bgRaised,
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: appBars.header,
  },
  brand: {
    fontSize: 15,
    fontWeight: 700,
    letterSpacing: "-0.01em",
  },
  spacer: {
    flexGrow: 1,
  },
  accountWrap: {
    position: "relative",
  },
  accountButton: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    cursor: "pointer",
  },
  banner: {
    margin: 0,
    paddingBlock: 4,
    paddingInline: 14,
    backgroundColor: colors.bgRaised,
    color: colors.danger,
    flexShrink: 0,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
  },
  // Over the app's header while a page covers that, so the page is under it.
  bannerOver: {
    order: -1,
  },
  headerLink: {
    textDecoration: "none",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
  },
  main: {
    display: "flex",
    flexGrow: 1,
    position: "relative",
    minHeight: 0,
  },
  beside: {
    display: "contents",
  },
  // From the app's header down: to the bottom bar, or over it with no mouse and nothing to say.
  page: {
    backgroundColor: colors.bg,
    display: "flex",
    flexDirection: "column",
    outlineStyle: "none",
    position: "absolute",
    zIndex: 40,
    bottom: { default: "var(--under)", [media.keys]: 0 },
    left: 0,
    right: 0,
    top: `calc(-1px * ${appBars.header})`,
  },
  pageBar: {
    gap: 10,
    paddingInline: 14,
    alignItems: "center",
    backgroundColor: colors.bgRaised,
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: appBars.page,
  },
  pageBack: {
    paddingBlock: 12,
    textDecoration: { default: "none", ":hover": "underline" },
    color: colors.accent,
    flexShrink: 0,
    fontSize: 15,
    fontWeight: 600,
    whiteSpace: "nowrap",
  },
  pageTitle: {
    overflow: "hidden",
    fontWeight: 600,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  pageRef: {
    color: colors.muted,
    fontWeight: 400,
  },
  listColumn: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // Beside the panel the list takes what the panel leaves.
  listPane: {
    display: "flex",
    flexBasis: 0,
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // The panel's place while its code loads, or after that failed: the panel's share of the room.
  panelSlot: {
    backgroundColor: colors.bg,
    flexBasis: 0,
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  bar: {
    gap: 14,
    paddingInline: 14,
    alignItems: "center",
    backgroundColor: colors.bgRaised,
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    borderTopColor: colors.line,
    borderTopStyle: "solid",
    borderTopWidth: 1,
    height: appBars.foot,
  },
  // Keeps its width whatever the hints beside it are: a press on one of its buttons moves the focus
  // and so changes them, and the button has to stay under the pointer for the click.
  status: {
    color: colors.muted,
    flexShrink: 0,
    fontSize: 12,
    maxWidth: "100%",
  },
  notice: {
    margin: 0,
    padding: 24,
    color: colors.muted,
  },
  link: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: "underline",
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
  },
});
