// The issue detail panel: an issue's route (`/acme/web/issues/12`, at.ts), beside the list, or on
// a page over it (pages.ts). Its own chunk, loaded lazily (router.tsx). The detail is a router `query`
// that a hover or tap on its row preloads with this chunk, so a click shows it with no placeholder; after a hover longer than
// the router keeps a preload, the remembered detail (api.ts) shows at once while a refetch
// replaces it, and if that refetch fails, the detail's failure replaces it instead.
// Comments come newest first (or oldest, by the account's preference), 15 at a time: page 2 after
// the first paint, later pages as the reader nears the end. A live push refetches the open detail
// through its last loaded comment in one request, and drops what the tab read earlier of every
// issue it names (`refetchOpenIssue`).
// The composer (with Close and Reopen) is a chunk of its own, the writes code (writes.tsx), loaded
// once the detail shows; the tab's pending writes show over the detail through overlay.ts. The
// Labels, Assignees and Milestone rows each open a picker (Pickers.tsx, another chunk, loaded the
// first time one opens); a pick shows on its own row only, which grows only itself, and its dot
// and failure in the row's marker slot, a line the row always keeps. The title and body each have
// Edit (and the title `e`), on an issue only: the editors (Editor.tsx, another chunk) open in the
// field's place, their state in editing.ts.
// Diff mode (diff/BodyDiff.tsx, another chunk, loaded the first time it's turned on) shows what
// changed in the body between two of its versions, in the body's post, for an issue or a PR: its
// toggle sits in the status row and on the sticky title bar. It's per visit (off when another
// issue opens), Edit leaves it, and it waits while the tab's own body edit is on its way.
// A PR opens in the same layout, read-only: no composer, no pickers and no write affordances
// (no Edit on its title or body). What an issue shows under its title is a PR's Discussion tab,
// one of five (pull/Tabs.tsx), on the Brief at first: only while Discussion shows does the thread
// load more, go back to where it was left, or look for the search's first match.
// What the account may do on the issue is the server's to say (roles.rs): the detail's `can` set,
// a reason for each op left out, and the role line by the status badge. An op left out keeps its
// values and loses its affordance in place (hidden, its room kept), so a role change moves nothing;
// its key is still offered, and refuses: the role line pulses and says why (`role="status"`).
// What only a PR shows (its status badge, branches and review chip, "Open on GitHub" as the
// primary action, the link out to reviews) is a chunk of its own too (Pull.tsx); an issue shows
// its linked PRs, and a PR the issues it closes, each in a property row.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Errored, For, lazy, Loading, onCleanup, onSettled, Show, untrack, type Element } from "solid-js";
import { revalidate, useLocation, useNavigate, type RouteSectionProps } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import {
  Deleted,
  Gone,
  Moved,
  NoAccess,
  SessionEnded,
  Switched,
  forgetPushed,
  getComments,
  getIssue,
  getIssueAt,
  mergeRefs,
  readAt,
  readBefore,
  refetchIssue,
  setAccountOrder,
  signIn,
  stamp,
  takeRemembered,
  type Comment,
  type CommentOrder,
  type IssueDetail,
  type IssueRef,
} from "./api";
import { Avatar, hide, issueState, PrIcon, StateIcon, withheld, type IssueState } from "./bits";
import type { SearchField } from "./bindings/SearchField";
import { StillImporting } from "./WhileImporting";
import type { User } from "./bindings/User";
import { searchOf, type Term } from "./highlight";
import { refusedKey, touch, type Action } from "./keys";
import type { Can } from "./bindings/Can";
import { editorOf, openEditor, type Field } from "./editing";
import { cantReach, coalesced, onAnalysis, onPull, onPush, resetAt } from "./live";
import { overlay, type PickProp as Prop, type ShownComment, type ShownDetail } from "./overlay";
import { focusOf, modeOf, queryOf, withMode } from "./query";
import { at, atOfPath, atString, idAt, isAt, issuePath, parseAt } from "./at";
import { ChunkFailure } from "./chunks";
import { Blocks, Linked, LinksRow, ParentCrumb, RelatesTo, SubIssues } from "./Relationships";
import { Markdown } from "./md/Markdown";
import { openLightbox } from "./md/media";
import { md } from "./md/tokens.stylex";
import { marked } from "./md/walker";
import type { Links } from "./md/links";
import { IssueNotice, resetOnChange } from "./Root";
import { stale } from "./account";
import { ChunkFailed } from "./router";
import { CueLine, cueStyles } from "./cue";
import { applyAtOnce, createDetailHeld, type Unit, type UnitCue } from "./HeldDetail";
import { openDiscussionAt, pullTab, setPullTab, takeSpotlight, type PullTab } from "./selecting";
import { ago, fullDate } from "./time";
import { colors, fonts, media } from "./tokens.stylex";
import { detailBars } from "./layout.stylex";
import { barsOver, pages, setPageTitle } from "./pages";
import { copied, copyRef } from "./copyRef";
import { keepPlace } from "./keepPlace";
import type { Places } from "./pull/swipe";

/** The narrowest either side of the divider may be. */
const MIN_SIDE = 360;
/** The divider's own width. */
const DIVIDER = 4;
/** How soon a scroll key's press must follow the last to add to its scroll: a smooth scroll's length. */
const KEY_SCROLL_RUN_MS = 1000;
/** Where the panel's width is kept on this device. */
const WIDTH_KEY = "beghu.detail-width";

/** The composer and the rest of the writes code: not needed for the detail's first paint. */
const Composer = lazy(() => import("./writes"), { export: "Composer" });
/** A lost issue's unsent text, from the same code. */
const KeptText = lazy(() => import("./writes"), { export: "KeptText" });
/**
 * The label, assignee and milestone pickers: loaded when one first opens. A failed load reloads
 * the URL once, as a route's does (a deploy replaced the build), then says so in place.
 */
const Picker = lazy(
  () =>
    import("./Pickers").catch((e: unknown) => {
      throw new ChunkFailed(`can't load the pickers: ${String(e)}`);
    }),
  { export: "Picker" },
);

/** What only a PR's panel shows: its own chunk, which an issue's panel never loads. */
const PullBadge = lazy(() => import("./Pull"), { export: "PullBadge" });
const PullBranches = lazy(() => import("./Pull"), { export: "PullBranches" });
const PullTabs = lazy(() => import("./Pull"), { export: "PullTabs" });
const OpenOnGitHub = lazy(() => import("./Pull"), { export: "OpenOnGitHub" });
const ReviewsElsewhere = lazy(() => import("./Pull"), { export: "ReviewsElsewhere" });
const OpenPrView = lazy(() => import("./Pull"), { export: "OpenPrView" });
const AnalyseButton = lazy(() => import("./Pull"), { export: "AnalyseButton" });

/** The title and body editors: loaded when one first opens; a failed load is handled as a picker's. */
const editorChunk = () =>
  import("./Editor").catch((e: unknown) => {
    throw new ChunkFailed(`can't load the editor: ${String(e)}`);
  });
const TitleEditor = lazy(editorChunk, { export: "TitleEditor" });
const BodyEditor = lazy(editorChunk, { export: "BodyEditor" });

/** Diff mode (#194): loaded the first time Diff is turned on; a failed load is handled as a picker's. */
const BodyDiff = lazy(
  () =>
    import("./diff/BodyDiff").catch((e: unknown) => {
      throw new ChunkFailed(`can't load Diff mode: ${String(e)}`);
    }),
  { export: "BodyDiff" },
);

/** The open issue and what a push naming it does: refetch its detail, or retry its failure. */
let openDetail: { id: number; onPush: () => Promise<void>; pr?: string } | undefined;

/** A PR as `analysis` pushes name it, to match the open one: `owner/repo#n`, lower case. */
const prKey = (repo: string, number: number) => `${repo}#${number}`.toLowerCase();

/** The next refetch of the open issue applies at once (HeldDetail.tsx): Back restored the page. */
let restored = false;

/**
 * What the live stream's push handler (#90) calls with the ids of the issues a push names. For
 * each, nothing the tab read before shows again: a hover's remembered detail goes, a hover read
 * still on its way won't be remembered, and the router's cached `getIssue` read is revalidated, so
 * the next open fetches afresh (api.ts, `forgetPushed`). If the open issue is among them, its
 * detail is refetched through its last loaded comment, in one request; a failed refetch keeps
 * what's on screen, except that a deleted or inaccessible issue shows its in-place state. If the
 * open issue's detail is showing its failure, the push acts as Retry. Never rejects.
 */
export function refetchOpenIssue(ids: readonly number[]): Promise<void> {
  forgetPushed(ids);
  return openDetail && ids.includes(openDetail.id) ? openDetail.onPush() : Promise.resolve();
}

// The live stream (live.ts), from when this code loads: `ids` go to `refetchOpenIssue`, and a
// reset or a `roles` push (what the account may do changed) refetches the open issue. On either,
// live.ts itself forgets every detail a hover remembered; on every push it clears the router's
// cached reads. Before this code loads no issue is open.
const unsubscribe = onPush((p) => {
  if (p.kind === "defs") return;
  // Back restored the page: the refetch its stream's reset brings applies at once, as a page that
  // loads now would show it.
  if (p.kind === "reset" && p.restored && openDetail) restored = true;
  void refetchOpenIssue(p.kind === "ids" ? p.ids : openDetail ? [openDetail.id] : []);
});
// A hot reload of this file in development subscribes its new copy instead.
import.meta.hot?.dispose(unsubscribe);
// An `analysis` push naming the open PR refetches it: the PR panel's Analyse button shows its run.
const unsubscribeAnalysis = onAnalysis((a) => {
  if (openDetail?.pr === prKey(a.repo, a.number)) void refetchOpenIssue([openDetail.id]);
});
import.meta.hot?.dispose(unsubscribeAnalysis);
// A `pull` push naming it does too: its line of facts, or the parts later added to it, changed. Of
// the detail its checks show on the Brief alone, and they may change each second: while another tab
// is open the detail waits for the Brief.
let checksMoved: number | undefined;
const unsubscribePull = onPull((p) => {
  if (openDetail?.pr !== prKey(p.repo, p.number)) return;
  if (p.parts.every((part) => part === "checks") && untrack(pullTab) !== "brief") checksMoved = openDetail.id;
  else void refetchOpenIssue([openDetail.id]);
});
import.meta.hot?.dispose(unsubscribePull);

export function IssuePanel(props: RouteSectionProps) {
  const location = useLocation();
  // Where the route's issue is (at.ts), as a string, so the detail reads afresh only for another
  // issue. A number that isn't digits asks for an issue that can't exist; the server says Gone.
  const where = createMemo(() => atString(at(props.params.owner ?? "", props.params.repo ?? "", props.params.number ?? "")));
  return (
    <Panel label="Issue" perf="panel">
      <Errored fallback={(err, reset) => <DetailFailure error={err()} reset={reset} at={where()} search={location.search} />}>
        <Loading fallback={<div data-perf="detail-loading" {...stylex.attrs(s.loading)} aria-busy="true" />}>
          <Detail at={where()} search={location.search} />
        </Loading>
      </Errored>
    </Panel>
  );
}

/**
 * The panel beside the list, with the divider that resizes it and the width kept on this device:
 * the open issue's, and the create form's (CreateIssue.tsx). On a page it's all of it (Root.tsx).
 */
export function Panel(props: { label: string; perf: string; children: Element }) {
  const [preferred, setPreferred] = createSignal<number | undefined>(readWidth());
  const [room, setRoom] = createSignal(0);
  let panel!: HTMLElement;

  // Both sides keep at least MIN_SIDE; with no width kept, the panel takes half.
  const width = () => {
    const total = room() - DIVIDER;
    const want = preferred() ?? total / 2;
    return Math.round(Math.max(MIN_SIDE, Math.min(want, total - MIN_SIDE)));
  };

  onSettled(() => {
    const main = panel.closest("main")!;
    const ro = new ResizeObserver(() => setRoom(main.clientWidth));
    ro.observe(main);
    setRoom(main.clientWidth);
    // Another tab moved its divider: the device's width follows.
    const onStorage = (e: StorageEvent) => {
      if (e.key === WIDTH_KEY) setPreferred(readWidth());
    };
    window.addEventListener("storage", onStorage);
    return () => {
      ro.disconnect();
      window.removeEventListener("storage", onStorage);
    };
  });

  const drag = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const right = panel.closest("main")!.getBoundingClientRect().right;
    const move = (m: PointerEvent) => setPreferred(right - m.clientX);
    const done = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", done);
      handle.removeEventListener("pointercancel", done);
      writeWidth(width());
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", done);
    handle.addEventListener("pointercancel", done);
  };

  return (
    <>
      <Show when={!pages()}>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the issue panel"
          aria-valuemin={MIN_SIDE}
          aria-valuemax={Math.max(MIN_SIDE, room() - DIVIDER - MIN_SIDE)}
          aria-valuenow={width()}
          data-perf="divider"
          title="Drag to resize; double-click to reset"
          {...stylex.attrs(s.divider)}
          onPointerDown={drag}
          onDblClick={() => {
            setPreferred(undefined);
            writeWidth(undefined);
          }}
        />
      </Show>
      <section
        ref={panel}
        aria-label={props.label}
        data-perf={props.perf}
        data-keys="panel"
        {...stylex.attrs(s.panel, pages() ? s.whole : s.side(width()))}
      >
        {props.children}
      </section>
    </>
  );
}

/**
 * Where an issue's detail was left, to open it there again (Detail): by the comment at the top of
 * the view and how far above the view's top it starts, as the comments lay out late
 * (`content-visibility`) and pages load as the detail scrolls, so a pixel offset would land
 * elsewhere; or, above the comments, by pixels.
 */
type Spot = { comment?: number; offset: number };

/** Each issue's spot, for the tab's life: the last SPOTS issues left. */
const spots = new Map<number, Spot>();
const SPOTS = 100;

/** Diff turned on: the description's post comes into view, its top just under the panel's bars. */
const bodyIntoView = (scroller: HTMLElement) =>
  requestAnimationFrame(() => {
    const post = scroller.querySelector('[data-body-slot]');
    if (!post) return;
    const bars = parseFloat(getComputedStyle(scroller).getPropertyValue("--detail-bars"));
    scroller.scrollTo({ top: scroller.scrollTop + post.getBoundingClientRect().top - scroller.getBoundingClientRect().top - bars });
  });

/** Where `scroller` is: the first comment reaching into the view, or pixels when the view starts above the comments. */
function spotOf(scroller: HTMLElement): Spot {
  const top = scroller.getBoundingClientRect().top;
  for (const c of scroller.querySelectorAll<HTMLElement>("[data-comment-id]")) {
    const r = c.getBoundingClientRect();
    if (r.bottom <= top) continue;
    return r.top <= top ? { comment: Number(c.dataset.commentId), offset: top - r.top } : { offset: scroller.scrollTop };
  }
  return { offset: scroller.scrollTop };
}

/** Keeps where issue `id` was left, the newest last. */
function keepSpot(id: number, spot: Spot): void {
  spots.delete(id);
  if (spot.comment === undefined && spot.offset === 0) return;
  spots.set(id, spot);
  if (spots.size > SPOTS) spots.delete(spots.keys().next().value!);
}

/** The id of the issue `where` names (`atString`'s form), once the tab knows it. */
function idOf(where: string): number | undefined {
  const a = parseAt(where);
  return a && idAt(a);
}

function Detail(props: { at: string; search: string }) {
  /** The issue showing a remembered detail, until its refetch is under way. */
  let fromMemory: number | undefined;
  /**
   * The refetch that was to replace a remembered detail failed: `d` throws it, once, to the
   * detail's Errored. Its Retry re-runs `d`, which then reads afresh.
   */
  let failure: { error: unknown } | undefined;
  /** Bumped to re-run `d`, to throw a `failure`. */
  const [rerun, setRerun] = createSignal(0);
  /** The issue last opened at its top; `d` reading afresh (a new id, or a Retry) clears it. */
  let shown: number | undefined;
  // Follows the route's id; later comment pages and refetches write into it. The read is
  // untracked: only a new id, or a rerun, replaces the detail, never a revalidation of the read
  // (a push revalidates it, and refetches the detail in its own way).
  const [d, setD] = createSignal<IssueDetail>(() => {
    rerun();
    // Leaving the issue on screen (the old detail is still there): keep where it was.
    // (`shown` is set only once the detail has rendered, so `scroller` is there.)
    // Mid-way back to an earlier spot, that spot still stands.
    if (shown !== undefined && threadOpen && scroller.isConnected) keepSpot(shown, back ?? spotOf(scroller));
    shown = undefined;
    if (failure) {
      const { error } = failure;
      failure = undefined;
      throw error;
    }
    const where = props.at;
    const id = untrack(() => idOf(where));
    // An issue the tab hasn't read a row or detail of: read by where it is (the router's preload
    // began it).
    if (id === undefined) {
      fromMemory = undefined;
      return untrack(() => getIssueAt(where));
    }
    const remembered = takeRemembered(id);
    fromMemory = remembered && id;
    return remembered ?? untrack(() => getIssue(id));
  });
  /** The detail on screen; undefined while it shows its failure, or isn't there yet. */
  const current = (): IssueDetail | undefined => {
    try {
      return d();
    } catch {
      return undefined;
    }
  };
  const [lost, setLost] = createSignal<Gone | NoAccess>();
  let scroller!: HTMLDivElement;
  /** The issue whose next comment page is on its way. */
  let loadingFor: number | undefined;
  /** Whether the thread shows: an issue's, or a PR's on Discussion. */
  let threadOpen = false;
  /** Where each of the open PR's other tabs was left. */
  const tops = new Map<PullTab, number>();
  let tabWas: PullTab | undefined;
  /** Where a swipe drew the tab it's opening: it opens just there. */
  let swiped: { tab: PullTab; at: number } | undefined;
  /** The next refetch is the one that replaces what the issue opened with: it applies at once. */
  let opensAtOnce = false;

  /**
   * Looking for the search's first match to bring into view: from when an issue opens or the
   * search changes until a match is on screen, or the user scrolls the detail themselves, or the
   * issue's opening reads have settled with no match. Each of those reads landing looks again,
   * so a match that comment page 2 brings is still found; nothing is fetched to find one, and
   * nothing that lands later (a live push's refetch, a later page) ever moves the detail.
   */
  let seeking = false;
  /**
   * The open issue's opening reads still on their way: its first comment page, and the refetch
   * that replaces a remembered detail.
   */
  let opening: { due: number } | undefined;
  /** The one look scheduled, to cancel before scheduling another. */
  let frame: number | undefined;
  // A scroll lands near, not on, a match far down: the comments it passes skip layout until
  // they come near (`content-visibility`), and lay out a frame or two after it lands, moving
  // the match. So it looks again each frame until the match has stayed put on screen.
  const seek = (tries = 30, last?: number) => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!seeking) return;
      const at = scrollToMatch(scroller);
      // No match yet: wait for the opening reads, if any are still on their way.
      if (at === undefined) seeking = opening !== undefined;
      else if (at === last || tries === 0) seeking = false;
      else seek(tries - 1, at);
    });
  };
  /** One of the opening reads `o` counts has landed, or failed: once all have, a last look. */
  const settle = (o: { due: number }) => {
    if (o !== opening || --o.due > 0) return;
    opening = undefined;
    seek();
  };

  /**
   * Going back to where the open issue was left (`spots`): from when it opens until the spot is on
   * screen and stays put, or the user scrolls the detail themselves. A comment that isn't loaded
   * yet is further down: the detail goes to its loaded end, which asks for the next page, and
   * each page landing looks again.
   */
  let back: Spot | undefined;
  let backFrame: number | undefined;
  const goBack = (tries = 30, last?: number) => {
    if (backFrame !== undefined) cancelAnimationFrame(backFrame);
    backFrame = requestAnimationFrame(() => {
      backFrame = undefined;
      const spot = back;
      if (!spot) return;
      if (spot.comment === undefined) {
        scroller.scrollTop = spot.offset;
        if (scroller.scrollTop === last || tries === 0) back = undefined;
        else goBack(tries - 1, scroller.scrollTop);
        return;
      }
      const c = scroller.querySelector(`[data-comment-id="${spot.comment}"]`);
      if (!c) {
        // Not loaded: to the end, for the next page; none left (it was deleted), stay there.
        scroller.scrollTop = scroller.scrollHeight;
        if (current()?.comments.next === null) back = undefined;
        return;
      }
      const off = c.getBoundingClientRect().top - scroller.getBoundingClientRect().top + spot.offset;
      scroller.scrollTop += off;
      if (Math.abs(off) < 1 || tries === 0) back = undefined;
      else goBack(tries - 1);
    });
  };

  onCleanup(() => {
    seeking = false;
    opening = undefined;
    back = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (backFrame !== undefined) cancelAnimationFrame(backFrame);
  });
  const userScrolls = (el: HTMLDivElement) => {
    const user = () => {
      seeking = false;
      back = undefined;
    };
    el.addEventListener("scroll", () => tabWas && tops.set(tabWas, el.scrollTop), { passive: true });
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) el.addEventListener(type, user, { passive: true });
    // Each scroll's end keeps where the issue is, so closing the panel keeps it too.
    el.addEventListener("scrollend", () => {
      if (shown !== undefined && threadOpen && back === undefined) keepSpot(shown, spotOf(el));
    });
  };
  // A new search on the open issue looks for its first match (an issue opening does, below).
  let searched: string | undefined;
  createEffect(
    () => JSON.stringify(searchOf(queryOf(props.search)).terms),
    (key) => {
      const changed = searched !== undefined && key !== searched;
      searched = key;
      if (changed && threadOpen) {
        seeking = true;
        seek();
      }
    },
  );

  /** Near the loaded end (within about one screen), ask for the next page. */
  const nearEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < scroller.clientHeight;

  const loadMore = async () => {
    const have = current();
    const after = have?.comments.next ?? null;
    if (!have || !threadOpen || loadingFor === have.id || after === null) return;
    loadingFor = have.id;
    try {
      const page = await getComments(have.id, have.comment_order, after);
      const now = d();
      // Only onto the end it was asked for: a refetch may have replaced the thread meanwhile.
      if (now.id !== have.id || now.comments.next !== after) return;
      const comments = {
        comments: merge(now.comments.comments, page.comments),
        next: page.next,
        refs: mergeRefs(now.comments.refs, page.refs),
        media: { ...now.comments.media, ...page.media },
      };
      setD(stamp({ ...now, comments }, readAt(now)));
    } catch (e) {
      // A failed page never replaces what's on screen; the next scroll asks again.
      if (e instanceof SessionEnded) signIn();
      return;
    } finally {
      if (loadingFor === have.id) loadingFor = undefined;
    }
    // Still near the end (a short page, a tall screen): keep going.
    requestAnimationFrame(() => {
      if (nearEnd()) void loadMore();
    });
  };

  /**
   * Replaces the detail with a fresh read: by default through its last loaded comment. A signed-
   * out read goes to sign in, and a deleted or inaccessible issue shows its in-place state; any
   * other failure rejects, for the caller to decide, as long as the issue is still on screen.
   */
  const refetch = async (read: (have: IssueDetail, last?: Comment) => Promise<IssueDetail> = (have, last) => refetchIssue(have.id, have.comment_order, last)) => {
    // The read that replaces what the issue opened with, and the first after Back restored the
    // page, apply at once: the user opened it as it is now.
    const now = opensAtOnce || restored;
    opensAtOnce = restored = false;
    const have = current();
    if (!have) return;
    const last = have.comments.comments.at(-1);
    let fresh: IssueDetail;
    try {
      fresh = await read(have, last);
    } catch (e) {
      if (e instanceof SessionEnded) signIn();
      else if (current()?.id !== have.id) return;
      else if (e instanceof Gone || e instanceof NoAccess) setLost(e);
      else throw e;
      return;
    }
    const shown = current();
    // Re-sorted meanwhile (`resort`): the thread on screen is in another order now.
    if (shown?.id !== have.id || shown.comment_order !== have.comment_order) return;
    setLost(undefined);
    // Pages that landed after the refetch left stay, after the comment it went through.
    const got = fresh.comments.comments;
    const at = last === undefined ? -1 : shown.comments.comments.findIndex((c) => c.id === last.id);
    const tail = got.at(-1)?.id === last?.id && at >= 0 ? shown.comments.comments.slice(at + 1) : [];
    const next = stamp(
      {
        ...fresh,
        comments: {
          comments: merge(got, tail),
          next: tail.length > 0 ? shown.comments.next : fresh.comments.next,
          refs: tail.length > 0 ? mergeRefs(shown.comments.refs, fresh.comments.refs) : fresh.comments.refs,
          media: tail.length > 0 ? { ...shown.comments.media, ...fresh.comments.media } : fresh.comments.media,
        },
      },
      readAt(fresh),
    );
    setD(now ? applyAtOnce(next) : next);
  };

  /**
   * Shows the thread in `order`, from its top: the account's comment order just changed in this
   * tab. Other tabs keep theirs until they open an issue afresh. Rejects if the read fails, with
   * what's on screen kept.
   */
  const resort = async (order: CommentOrder) => {
    const have = current();
    if (!have || have.comment_order === order) return;
    const fresh = await refetchIssue(have.id, order);
    if (current()?.id !== have.id) return;
    setD(fresh);
    requestAnimationFrame(() => {
      if (nearEnd()) void loadMore();
    });
  };

  /**
   * What a live push calls: the default refetch, whose failure keeps what's on screen. A burst of
   * pushes costs one refetch now and one after it, so an older read never lands over a newer one.
   */
  const refetchForPush = coalesced(() => refetch());

  /**
   * The thread of `detail` opens: back to where it was left, if it was; else, under a search, to
   * its first match once it's loaded, which the `due` opening reads may bring. Then its comment
   * page 2, once it has painted. A swipe has it on screen already, and it `stays` there.
   */
  const openThread = (detail: IssueDetail, due: number, stays = false) => {
    const wanted = detail.kind === "pr" ? takeSpotlight() : undefined;
    back = stays ? undefined : spots.get(detail.id);
    seeking = !stays && back === undefined;
    if (wanted === "body") {
      // Diff mode, turned on from another tab.
      back = undefined;
      seeking = false;
      bodyIntoView(scroller);
    } else if (wanted && atString(atOfPath(wanted.path) ?? detail).toLowerCase() === atString(detail).toLowerCase()) {
      back = { comment: wanted.comment, offset: 0 };
      seeking = false;
    }
    const o = { due };
    opening = o;
    if (back) goBack();
    else if (seeking) seek();
    requestAnimationFrame(() => setTimeout(() => void loadMore().finally(() => settle(o))));
    return o;
  };
  /** The thread isn't on show: nothing of it is looked for. */
  const closeThread = () => {
    seeking = false;
    opening = undefined;
    back = undefined;
  };
  /** How far the panel scrolls until a PR's tabs stick to its top. */
  const stuckAt = () => {
    const mark = scroller.querySelector('[data-perf="pull-tabs-top"]');
    // Whole pixels, as WebKit scrolls by: a part of one less and the tabs aren't quite there.
    return mark ? Math.ceil(mark.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - barsOver(false)) : 0;
  };

  const places: Places = {
    // With the title in view the page stays as it is, so the tabs stay under the finger; else the
    // tab opens where it was left, or at its start.
    opensAt: (tab) => {
      const stuck = stuckAt();
      return scroller.scrollTop < stuck ? scroller.scrollTop : Math.max(tops.get(tab) ?? 0, stuck);
    },
    open: (tab, at) => {
      swiped = { tab, at };
      setPullTab(tab);
    },
  };

  // Each issue opens at its top, or where it was left, and fetches comment page 2 once it has
  // painted; so does a Retry. A PR opens at its top on the tab the last one showed, and each of
  // its tabs keeps its place.
  // (The effect also runs for every write to `d`, a page or a refetch: those keep their place.)
  createEffect(
    () => ({ detail: d(), tab: pullTab() }),
    ({ detail, tab }) => {
      const id = detail.id;
      const pr = detail.kind === "pr";
      threadOpen = !pr || tab === "discussion";
      if (id === shown) {
        if (tab !== tabWas && pr) {
          tabWas = tab;
          // No higher than its tabs, which the tab's first look keeps where they are.
          const drawn = swiped?.tab === tab ? swiped.at : undefined;
          swiped = undefined;
          scroller.scrollTop = drawn ?? tops.get(tab) ?? Math.min(scroller.scrollTop, stuckAt());
          if (threadOpen) openThread(detail, 1, drawn !== undefined);
          else closeThread();
          return;
        }
        if (seeking) seek();
        if (back) goBack();
        return;
      }
      shown = id;
      tabWas = pr ? tab : undefined;
      tops.clear();
      scroller.scrollTop = 0;
      const o = threadOpen ? openThread(detail, fromMemory === id ? 2 : 1) : closeThread();
      setLost(undefined);
      openDetail = { id, onPush: refetchForPush, pr: detail.kind === "pr" ? prKey(`${detail.owner}/${detail.repo}`, detail.number) : undefined };
      // A remembered detail is on screen (its first page), maybe minutes old: replace it with the
      // read the click's own preload started (the router's cache keys on every argument: pass the
      // id alone). If that fails, the detail shows the failure, with Retry, which opens the issue
      // afresh, page 2 and all.
      if (fromMemory === id) {
        fromMemory = undefined;
        opensAtOnce = true;
        untrack(() => refetch((have) => getIssue(have.id)))
          .catch((e: unknown) => {
            failure = { error: e };
            setRerun((n) => n + 1);
          })
          .finally(() => o && settle(o));
      } else if (readBefore(detail, resetAt())) {
        // Its read began before a push named it or the stream reset, while nothing was open for
        // that push to refetch (the read was on its way, or the panel's code was): refetch it now.
        opensAtOnce = true;
        void untrack(refetchForPush);
      }
    },
  );
  onSettled(() => () => {
    if (openDetail?.onPush === refetchForPush) openDetail = undefined;
  });

  return (
    <Show when={lost()} fallback={<Body d={d()} search={props.search} resort={resort} again={refetchForPush} places={places} scroller={(el) => {
            scroller = el;
            userScrolls(el);
          }} onScroll={() => nearEnd() && void loadMore()} />}>
      {(e) => <LostIssue error={e()} search={props.search} id={current()?.id} />}
    </Show>
  );
}

/** Comments in thread order, each once: `more` after `have`, minus any `have` already holds. */
function merge(have: Comment[], more: Comment[]): Comment[] {
  if (more.length === 0) return have;
  const seen = new Set(have.map((c) => c.id));
  return [...have, ...more.filter((c) => !seen.has(c.id))];
}

/**
 * Brings the detail's first marked match into view, unless it's already on screen (the title's
 * is), and gives where it is then (a moved one's top is NaN: it's still on its way), or
 * undefined for none.
 */
function scrollToMatch(scroller: HTMLDivElement): number | undefined {
  // The walker's marks only: a post may have `<mark>`s of its own.
  const mark = scroller.querySelector('mark[data-perf="match"]');
  if (!mark) return undefined;
  const box = mark.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  if (box.top >= view.top && box.bottom <= view.bottom) return box.top;
  mark.scrollIntoView({ block: "center" });
  return NaN;
}

function Body(props: {
  d: IssueDetail;
  search: string;
  resort: (order: CommentOrder) => Promise<void>;
  /** Reads the detail again, as a push does. */
  again: () => Promise<void>;
  scroller: (el: HTMLDivElement) => void;
  onScroll: () => void;
  /** Where a swipe opens a PR's tab. */
  places: Places;
}) {
  let scroller!: HTMLDivElement;
  const isPr = () => props.d.kind === "pr";
  /** Whether what an issue shows under its title does: on a PR, its Discussion tab is on. */
  const thread = () => !isPr() || pullTab() === "discussion";
  // The latest read, with its layout changes held while the user may be about to act (#110). The
  // composer, under the scroller, is the panel too.
  const held = createDetailHeld({ target: () => props.d, scroller: () => scroller, region: (t) => scroller.parentElement?.contains(t) ?? false, shows: () => ({ thread: thread(), brief: isPr() && pullTab() === "brief" }) });
  // Another tab shows what's new at once.
  createEffect(pullTab, () => queueMicrotask(held.release));
  createEffect(
    () => pullTab() === "brief" && props.d.id,
    (id) => {
      if (id === false) return;
      if (id === checksMoved) void refetchOpenIssue([id]);
      checksMoved = undefined;
    },
  );
  /** When the read on screen began: the tab's writes show over anything older. */
  const at = () => readAt(held.shown());
  const d = createMemo((): ShownDetail => overlay()?.detailWithWrites(held.shown(), at()) ?? held.shown());
  // The writes code learns which read the detail shows, so it can drop the writes it has caught
  // up with.
  createEffect(
    () => ({ o: overlay(), issue: held.shown().id, at: at() }),
    ({ o, issue, at }) => o?.detailShown(issue, at),
  );
  // The filter bar's free text, marked in the fields it searched.
  const search = createMemo(() => searchOf(queryOf(props.search)));
  const terms = (field: SearchField): Term[] => (search().fields[field] ? search().terms : []);
  const state = () => issueState(d());
  // On a page the issue is all there is: the focus is its own, as if the keys had gone into it.
  onSettled(() => {
    const at = document.activeElement;
    if (untrack(pages) && (at === null || at === document.body || at === scroller.closest('[data-perf="page"]'))) scroller.focus({ preventScroll: true });
  });
  createEffect(
    () => ({ at: atString(d()).toLowerCase(), title: d().title }),
    (now) => void setPageTitle(now),
  );
  keepPlace(() => scroller, isPr);
  // Into the issue from the list: the arrows and Page keys then scroll it.
  touch("openIssue", () => scroller.focus());
  // Focus view on this issue: the tree down from it, the chain kept if Focus view is on already.
  const focusHref = () => `${issuePath(d())}${withMode(props.search, "focus", atString(d()))}`;
  const focused = () => modeOf(props.search) === "focus" && isAt(d().id, focusOf(props.search));
  const navigate = useNavigate();
  touch("focusIssue", () => {
    if (!untrack(focused)) navigate(untrack(focusHref), { scroll: false });
  });
  // Shift+J and Shift+K: the issue scrolls by part of its height, from the list too.
  // A press soon after the last adds to where that scroll is going, not to where it has got to: a
  // smooth scroll restarted from its current place on every press (or a held key's repeats) falls
  // short. (Not `scrollend`: the browser fires it for a scroll a press cut short, after that
  // press.) A press after a pause starts from wherever the issue is, a wheel's scroll included.
  let aim = 0;
  let pressed = -Infinity;
  const scrollBy = (dir: 1 | -1) => {
    const now = performance.now();
    const from = now - pressed < KEY_SCROLL_RUN_MS ? aim : scroller.scrollTop;
    pressed = now;
    aim = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, from + dir * Math.round(scroller.clientHeight * 0.4)));
    scroller.scrollTo({ top: aim, behavior: "smooth" });
  };
  touch("scrollDown", () => scrollBy(1));
  touch("scrollUp", () => scrollBy(-1));
  // Whether a post shows an image the lightbox opens: `imageOpen` is offered only then.
  const [hasImages, setHasImages] = createSignal(false);
  onSettled(() => {
    const look = () => setHasImages(scroller.querySelector("img[data-zoom]") !== null);
    const watch = new MutationObserver(() => {
      look();
      keepFocus();
    });
    watch.observe(scroller, { childList: true, subtree: true });
    look();
    return () => watch.disconnect();
  });
  // On a PR, what had the focus here went with what it was in (its tab, another PR's, a row a push
  // took): the focus is the panel's then, not the page's, so its keys still work.
  let focusedIn: HTMLElement | undefined;
  const keepFocus = () => {
    if (!untrack(isPr) || !focusedIn || focusedIn.isConnected) return;
    focusedIn = undefined;
    if (document.activeElement === document.body) scroller.focus({ preventScroll: true });
  };
  onSettled(() => {
    const el = scroller;
    const came = (e: FocusEvent) => (focusedIn = e.target as HTMLElement);
    // Chromium says so of an element that's removed too, and only that one is gone a moment later.
    const went = () =>
      queueMicrotask(() => {
        if (focusedIn?.isConnected && document.activeElement !== focusedIn) focusedIn = undefined;
      });
    el.addEventListener("focusin", came);
    el.addEventListener("focusout", went);
    return () => {
      el.removeEventListener("focusin", came);
      el.removeEventListener("focusout", went);
    };
  });
  /** The property row whose picker is open. */
  const [picking, setPicking] = createSignal<Prop>();
  /** Diff mode is on (diff/BodyDiff.tsx): for this visit to the issue only. */
  const [diffing, setDiffing] = createSignal(false);
  // Another issue opens with every picker closed, and Diff off. (The effect runs for every new
  // read of the detail, a refetch of the same issue too: only a new id closes them.)
  let pickingOn = untrack(() => props.d.id);
  createEffect(
    () => props.d.id,
    (id) => {
      if (id === pickingOn) return;
      pickingOn = id;
      setPicking(undefined);
      setDiffing(false);
    },
  );
  const setOpen = (prop: Prop) => (open: boolean) => setPicking(open ? prop : undefined);
  /** `field`'s editor of the open issue, while it shows: not while its edit is on its way. */
  const editing = (field: Field) => {
    const e = d().kind === "issue" ? editorOf(d().id, field) : undefined;
    return e !== undefined && !e.saving;
  };
  /** Whether an edit of `field` is on its way: Edit waits for it. */
  const saving = (field: Field) => editorOf(d().id, field)?.saving === true;
  // An editor that's open already takes the focus back. A title opens with the title as it
  // shows, pending writes on it: a title edit GitHub has confirmed is the title the next edit is
  // made over, before the refetch that shows it lands.
  const edit = (field: Field, title?: string) => {
    if (editing(field)) return scroller.querySelector<HTMLElement>(`[data-perf="${field}-editor"] [data-perf="edit-box"]`)?.focus();
    openEditor(d().id, field, title);
  };
  const editTitle = () => edit("title", d().title);
  // Edit leaves Diff mode: the editor opens on the current body.
  const editBody = () => {
    setDiffing(false);
    edit("body");
  };
  const backToIssue = () => scroller.focus();
  // Diff compares confirmed versions only: not while the tab's own body edit is on its way.
  const diffWhy = () => (d().typedBody === undefined ? undefined : "The description's edit is still on its way");
  const toggleDiff = () => {
    if (untrack(diffWhy) !== undefined) return;
    // Diff is in Discussion: from another tab it's there, and on.
    const away = !untrack(thread);
    if (away) openDiscussionAt("body");
    const on = away || !untrack(diffing);
    setDiffing(on);
    if (on && !away) bodyIntoView(scroller);
  };
  touch("diff", toggleDiff, diffWhy);
  const byline = () => (
    <Byline author={d().author}>
      opened <Ago at={d().created_at} />
    </Byline>
  );
  /** The description as it reads: in its post, and on a PR's Brief. */
  const description = (inPost: boolean) => (
    <div {...stylex.attrs(s.words, inPost && s.text)} data-perf="body">
      <Show when={d().typedBody === undefined} fallback={<div {...stylex.attrs(s.plain)}>{d().typedBody}</div>}>
        <Show
          when={d().body.length > 0}
          fallback={
            <>
              <Show when={held.body()?.line}>{(line) => <CueLine label={line().label} />}</Show>
              <span {...stylex.attrs(s.postMuted)}>No description provided.</span>
            </>
          }
        >
          <Markdown md={d().body} links={links(d(), d().refs, d().media, props.search)} terms={terms("body")} keyed="b:" marks={held.body()} />
        </Show>
      </Show>
    </div>
  );
  /** The properties, the description and the comments: under an issue's title, and a PR's Discussion. */
  const conversation = () => (
    <>
      <dl {...stylex.attrs(s.props)}>
        <PropRow prop="assignees" title="Assignees" d={d()} at={at()} open={picking() === "assignees"} setOpen={setOpen("assignees")} unit="assignees" cue={held.unitCue("assignees")} tint={held.unitTint("assignees")}>
          <For each={d().assignees} keyed={(u) => u.login} fallback={<span {...stylex.attrs(s.muted)}>No one</span>}>
            {(u) => (
              <span {...stylex.attrs(s.person)} data-perf="assignee">
                <Avatar login={u().login} />
                {u().login}
              </span>
            )}
          </For>
        </PropRow>
        <PropRow prop="labels" title="Labels" d={d()} at={at()} open={picking() === "labels"} setOpen={setOpen("labels")} unit="labels" cue={held.unitCue("labels")} tint={held.unitTint("labels")}>
          <For each={d().labels} keyed={(l) => l.name} fallback={<span {...stylex.attrs(s.muted, s.noLabels)}>None</span>}>
            {(l) => (
              <span {...stylex.attrs(s.pill)} data-perf="label">
                <span {...stylex.attrs(s.dot(`#${l().color}`))} />
                {l().name}
              </span>
            )}
          </For>
        </PropRow>
        <PropRow prop="milestone" title="Milestone" d={d()} at={at()} open={picking() === "milestone"} setOpen={setOpen("milestone")}>
          <Show when={d().milestone} fallback={<span {...stylex.attrs(s.muted)}>None</span>}>
            {(m) => <span data-perf="milestone-title">{m().title}</span>}
          </Show>
        </PropRow>
        {/* Relationship writes: an issue's only, as every write. */}
        <Show when={d().kind === "issue"}>
          <dt {...stylex.attrs(s.key)}>Links</dt>
          <dd {...stylex.attrs(s.value)} data-perf="links" data-k="p:links">
            <LinksRow d={d()} at={at()} write={allows(d(), "relationships")} />
          </dd>
        </Show>
        <Show
          when={d().pr}
          fallback={
            <>
              <dt {...stylex.attrs(s.key)}>Linked PRs</dt>
              <dd {...unitAttrs("linked", held.unitCue("linked"), held.unitTint("linked"), s.value)}>
                <Linked items={d().linked_prs} search={props.search} empty="None" perf="linked-prs" />
              </dd>
            </>
          }
        >
          <dt {...stylex.attrs(s.key)}>Closes</dt>
          <dd {...unitAttrs("linked", held.unitCue("linked"), held.unitTint("linked"), s.value)}>
            <Linked items={d().closes} search={props.search} empty="Nothing" perf="closes" />
          </dd>
        </Show>
      </dl>
      {/* Units of their own (#110): an empty one keeps a spot of no height, where a first item
          is cued and opens. */}
      <HeldUnit unit="blocks" cue={held.unitCue("blocks")} tint={held.unitTint("blocks")}>
        <Blocks d={d()} search={props.search} write={allows(d(), "relationships")} />
      </HeldUnit>
      <HeldUnit unit="relates" cue={held.unitCue("relates")} tint={held.unitTint("relates")}>
        <RelatesTo d={d()} search={props.search} write={allows(d(), "relationships")} />
      </HeldUnit>
      {/* The body is a post like each comment: on its tint, its byline inside. */}
      <div {...stylex.attrs(s.bodySlot)} data-body-slot>
        <div {...stylex.attrs(s.post)}>
          <div {...stylex.attrs(s.postHead)} data-k="byline">
            <Byline author={d().author}>
              opened <Ago at={d().created_at} /> · {d().comment_total} {d().comment_total === 1 ? "comment" : "comments"}
              <Dynamic component={overlay()?.EditNote} issue={d().id} field="body" at={at()} />
            </Byline>
            <Show when={d().kind === "issue" && !editing("body")}>
              <button
                type="button"
                {...stylex.attrs(s.edit, s.editOnPost, !allows(d(), "edit") && hide.withheld)}
                data-perf="edit-body"
                {...withheld(!allows(d(), "edit"))}
                disabled={!allows(d(), "edit") || saving("body")}
                onClick={editBody}
                aria-label="Edit the description"
              >
                Edit
              </button>
            </Show>
          </div>
          <Show
            when={editing("body")}
            fallback={
              <Show
                when={!diffing()}
                fallback={
                  <div {...stylex.attrs(s.text)}>
                    <Errored fallback={(err, reset) => <ChunkFailure error={err()} reset={reset} what="diff" />}>
                      <Loading fallback={<span {...stylex.attrs(s.postMuted)} aria-busy="true">Loading…</span>}>
                        <BodyDiff
                          id={d().id}
                          body={d().body}
                          digest={d().body_digest}
                          links={(h) => links(d(), mergeRefs(h.refs, d().refs), { ...h.media, ...d().media }, props.search)}
                        />
                      </Loading>
                    </Errored>
                  </div>
                }
              >
                {description(true)}
              </Show>
            }
          >
            <div {...stylex.attrs(s.text)}>
              <Errored fallback={(err, reset) => <ChunkFailure error={err()} reset={reset} what="editor" />}>
                <Loading fallback={<span {...stylex.attrs(s.postMuted)} aria-busy="true">Loading…</span>}>
                  <BodyEditor raw={props.d} d={d()} done={backToIssue} />
                </Loading>
              </Errored>
            </div>
          </Show>
        </div>
      </div>
      <Show when={!d().pr}>
        <HeldUnit unit="subs" cue={held.unitCue("subs")} tint={held.unitTint("subs")}>
          <SubIssues d={d()} search={props.search} write={allows(d(), "relationships")} />
        </HeldUnit>
      </Show>
      <h3 {...stylex.attrs(s.section)} data-k="comments-head">
        Comments{" "}
        <span {...stylex.attrs(s.muted, s.count)} data-perf="comment-total">
          {d().comment_total}
        </span>
        <CommentOrderSwitch order={d().comment_order} resort={props.resort} />
        <Show when={d().pr}>
          <ReviewsElsewhere href={githubUrl(d())} />
        </Show>
      </h3>
      <div {...stylex.attrs(s.comments)} data-perf="comments" data-perf-loaded={d().comments.comments.length}>
        <For each={d().comments.comments} keyed={(c) => c.id}>
          {(c) => (
            <>
              <Show when={held.lineBefore(c().id)}>{(label) => <CueLine label={label()} inset />}</Show>
              {/* The comment's gap is inside its slot: it opens and closes with it. */}
              <div data-k={`c:${c().id}`} {...stylex.attrs(s.commentSlot)}>
                <CommentView
                  c={c()}
                  at={at()}
                  links={links(d(), d().comments.refs, d().comments.media, props.search, c().id)}
                  terms={terms("comments")}
                  leaving={held.leaving(c().id)}
                  arrived={held.arrived(c().id)}
                />
              </div>
            </>
          )}
        </For>
        <Show when={held.lineBefore("end")}>{(label) => <CueLine label={label()} inset />}</Show>
      </div>
      <Show when={d().comments.next !== null}>
        <p {...stylex.attrs(s.more)} aria-live="polite">
          Loading more comments…
        </p>
      </Show>
    </>
  );
  // The title scrolled out of view (the marker under it is above the view): the sticky bar shows.
  let titleEnd!: HTMLDivElement;
  const [past, setPast] = createSignal(false);
  onSettled(() => {
    const io = new IntersectionObserver(([e]) => setPast(!e!.isIntersecting && e!.boundingClientRect.top < (e!.rootBounds?.top ?? 0)), { root: scroller });
    io.observe(titleEnd);
    return () => io.disconnect();
  });
  return (
    <>
      <div
        ref={(el) => {
          scroller = el;
          props.scroller(el);
        }}
        tabindex={-1}
        {...stylex.attrs(s.scroller)}
        data-perf="detail"
        data-id={d().id}
        onScroll={props.onScroll}
        style={{ "--detail-bars": `${barsOver(isPr())}px` }}
      >
        {/* Once the title is scrolled away: a slim bar with the issue's state, number and title,
            over the top of the detail (its slot takes no room); a click goes back to the top. */}
        <div {...stylex.attrs(s.stickySlot)}>
          <button
            type="button"
            {...stylex.attrs(s.sticky, past() && s.stickyShown)}
            data-perf="sticky-head"
            aria-hidden={past() ? undefined : "true"}
            tabindex={-1}
            title="Back to the top"
            onClick={() => scroller.scrollTo({ top: 0 })}
          >
            <Show when={d().pr} fallback={<StateIcon state={state()} />}>
              {(pr) => <PrIcon status={pr().status} />}
            </Show>
            <span {...stylex.attrs(s.stickyRef)}>
              {d().repo}#{d().number}
            </span>
            <span {...stylex.attrs(s.stickyTitle)}>{d().title}</span>
          </button>
          <DiffToggle on={diffing() && thread()} why={diffWhy()} toggle={toggleDiff} perf="diff-toggle-sticky" sticky shown={past()} />
        </div>
        {/* Nothing here moves when a value changes length: the badge has a fixed width and comes
            first, and each property is one row of its own, so more labels only grow their row. */}
        <div {...stylex.attrs(s.status, d().pr && s.statusPr)} data-k="status">
          <Show
            when={d().pr}
            fallback={
              <span {...stylex.attrs(s.badge, badgeBg[state()])} data-perf="badge" aria-describedby={`state-note-${d().id}`}>
                <StateIcon state={state()} plain />
                {BADGE_TEXT[state()]}
              </span>
            }
          >
            {(pr) => <PullBadge status={pr().status} />}
          </Show>
          <button
            type="button"
            {...stylex.attrs(s.ref, d().pr && s.keepsWhole)}
            data-perf="detail-ref"
            title={`${d().owner}/${d().repo}#${d().number} · click to copy the number`}
            onClick={(e) => copyRef(e, d())}
          >
            {copied() === d().id ? "Copied" : `${d().repo}#${d().number}`}
          </button>
          <a
            href={focusHref()}
            noscroll
            {...stylex.attrs(s.focus, focused() && s.focusOn, d().pr && s.keepsWhole)}
            data-perf="focus-issue"
            aria-current={focused() ? "true" : undefined}
            title={focused() ? "Focus view is on this issue" : "Show this issue's sub-issues or blocking chain as a tree of its own"}
          >
            Focus issue
          </a>
          <Show when={d().locked}>
            <span {...stylex.attrs(s.locked)} data-perf="locked" title="Conversation locked on GitHub">
              Locked
            </span>
          </Show>
          <RoleLine d={d()} />
          <Show when={!d().pr}>
            <Dynamic component={overlay()?.StateNote} issue={d().id} at={at()} />
          </Show>
          <span {...stylex.attrs(s.spacer)} />
          <span {...stylex.attrs(s.actions, d().pr && s.actionsPr)}>
            <DiffToggle on={diffing() && thread()} why={diffWhy()} toggle={toggleDiff} perf="diff-toggle" />
            <Show
              when={d().pr}
              fallback={
                <a href={githubUrl(d())} target="_blank" rel="noreferrer external" {...stylex.attrs(s.action)} title="Open on GitHub">
                  GitHub ↗
                </a>
              }
            >
              <OpenPrView d={d()} />
              <AnalyseButton d={d()} />
              <OpenOnGitHub href={githubUrl(d())} />
            </Show>
            <a href={`/issues${props.search}`} noscroll {...stylex.attrs(s.action, s.close)} aria-label={d().kind === "pr" ? "Close the PR panel" : "Close the issue"} title="Close">
              ×
            </a>
          </span>
        </div>
        <HeldUnit unit="parent" cue={held.unitCue("parent")} tint={held.unitTint("parent")}>
          <ParentCrumb d={d()} search={props.search} write={allows(d(), "relationships")} />
        </HeldUnit>
        <Show when={d().kind === "issue"}>
          <Offer action="editTitle" run={editTitle} why={() => d().denied.edit} />
        </Show>
        <Show
          when={editing("title")}
          fallback={
            <div {...stylex.attrs(s.titleRow)} data-k="title">
              <h2 {...stylex.attrs(s.title)} data-perf="title">
                {marked(d().title, terms("title"))}
                <Dynamic component={overlay()?.EditNote} issue={d().id} field="title" at={at()} />
              </h2>
              <Show when={d().kind === "issue"}>
                <button
                  type="button"
                  {...stylex.attrs(s.edit, !allows(d(), "edit") && hide.withheld)}
                  data-perf="edit-title"
                  {...withheld(!allows(d(), "edit"))}
                  disabled={!allows(d(), "edit") || saving("title")}
                  onClick={editTitle}
                  aria-label="Edit the title"
                >
                  Edit
                </button>
              </Show>
            </div>
          }
        >
          <Errored fallback={(err, reset) => <ChunkFailure error={err()} reset={reset} what="editor" />}>
            <Loading>
              <TitleEditor raw={props.d} d={d()} done={backToIssue} />
            </Loading>
          </Errored>
        </Show>
        <div ref={titleEnd} />
        <Show when={d().pr}>
          {(pr) => (
            <>
              <PullBranches pr={pr()} />
              <PullTabs
                d={d()}
                scroller={() => scroller}
                intent={held.intent}
                again={props.again}
                by={byline}
                description={() => description(false)}
                discussion={conversation}
                places={props.places}
                unit={(unit, children) => (
                  <HeldUnit unit={unit} cue={held.unitCue(unit)} tint={held.unitTint(unit)}>
                    {children}
                  </HeldUnit>
                )}
              />
            </>
          )}
        </Show>
        <Show when={!isPr()}>{conversation()}</Show>
        <StillImporting />
        <Show when={hasImages() && thread()}>
          <OfferImage scroller={scroller} />
        </Show>
      </div>
      {/* PRs take no writes in beghu. If the composer's code doesn't load, it says so in its
          place, and the detail stays. */}
      <Show when={d().kind === "issue"}>
        <Errored
          fallback={(_, reset) => (
            <p {...stylex.attrs(s.more)} role="alert">
              Couldn't load the comment box ·{" "}
              <button type="button" {...stylex.attrs(s.link)} onClick={() => reset()}>
                Retry
              </button>
            </p>
          )}
        >
          <Loading>
            <Composer d={d()} />
          </Loading>
        </Errored>
      </Show>
    </>
  );
}

/**
 * The thread's order, newest or oldest first: an account preference. Switching it re-sorts this
 * tab's thread at once and stores it for the account; other tabs pick it up as they next open an
 * issue. If it can't be stored, the thread goes back to the order it was in, and says so.
 */
function CommentOrderSwitch(props: { order: CommentOrder; resort: (order: CommentOrder) => Promise<void> }) {
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const other = (): CommentOrder => (props.order === "newest" ? "oldest" : "newest");
  const change = async () => {
    const was = props.order;
    const to = other();
    setBusy(true);
    setFailed(false);
    // Stored and re-sorted side by side. A re-sort that fails keeps the thread as it is (the next
    // open shows the new order); a preference that isn't stored puts the thread back.
    const [saved, shown] = await Promise.allSettled([setAccountOrder(to), props.resort(to)]);
    if (saved.status === "rejected") {
      if (saved.reason instanceof SessionEnded) signIn();
      setFailed(true);
      if (shown.status === "fulfilled") await props.resort(was).catch(() => {});
    }
    setBusy(false);
  };
  return (
    <>
      <button
        type="button"
        data-perf="comment-order"
        data-order={props.order}
        title={`Show ${other()} first, in every tab of this account`}
        aria-label={`Show ${other()} comments first (now ${props.order} first)`}
        disabled={busy() || stale() !== undefined || cantReach()}
        {...stylex.attrs(s.muted, s.order)}
        onClick={() => void change()}
      >
        {props.order === "newest" ? "newest first" : "oldest first"} ⇅
      </button>
      <Show when={failed()}>
        <span role="alert" data-perf="comment-order-failed" {...stylex.attrs(s.orderFailed)}>
          Couldn't change the order
        </span>
      </Show>
    </>
  );
}

/**
 * One property row: its name, which opens its picker on an issue (a PR takes no writes), as does
 * its key (`l`, `a`, `m`) with the focus in the panel (without the role, the name is plain text and
 * the key refuses); and its
 * values, then what the tab's picks on it show (a pending dot, a failed pick with Retry). The
 * picker opens beside the values, over what's there, so nothing moves.
 */
function PropRow(props: {
  prop: Prop;
  title: string;
  d: ShownDetail;
  at: number;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The unit it is, if its changes are held (#110), with its cue and tint. */
  unit?: Unit;
  cue?: UnitCue;
  tint?: boolean;
  children: Element;
}) {
  let button: HTMLButtonElement | undefined;
  let value: HTMLElement | undefined;
  // The marker slot describes the row's opener: a failed pick is read out with it.
  const noteId = () => `prop-note-${props.prop}-${props.d.id}`;
  const close = (refocus: boolean) => {
    props.setOpen(false);
    if (refocus) button?.focus();
  };
  // The row's key: opens the picker, or puts the focus back in it (its filter box) if it's open.
  // While the picker's code is still loading, or failed to, there's no filter box yet and the key
  // does nothing: the picker focuses its filter itself once it's there, and a failure has Retry.
  const open = () => {
    if (props.open) value?.querySelector<HTMLElement>('[data-keys="picker"] input')?.focus();
    else props.setOpen(true);
  };
  return (
    <>
      <dt {...stylex.attrs(s.key)}>
        <Show when={props.d.kind === "issue"} fallback={props.title}>
          <Offer action={props.prop} run={open} why={() => props.d.denied[props.prop]} />
          <Show
            when={allows(props.d, props.prop)}
            fallback={
              <span data-perf={`pick-${props.prop}`} data-withheld="true" title={props.d.denied[props.prop]}>
                {props.title}
              </span>
            }
          >
            <button
              ref={button}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={props.open ? "true" : "false"}
              aria-describedby={noteId()}
              data-perf={`pick-${props.prop}`}
              {...stylex.attrs(s.keyButton)}
              onClick={() => props.setOpen(!props.open)}
            >
              {props.title}
            </button>
          </Show>
        </Show>
      </dt>
      <dd
        ref={value}
        {...(props.unit ? unitAttrs(props.unit, props.cue, props.tint ?? false, s.value, s.anchor) : { "data-k": `p:${props.prop}`, ...stylex.attrs(s.value, s.anchor) })}
        data-perf={props.prop}
      >
        {props.children}
        {/* Before the marker slot: the picker opens on the values' line, after the last of them. */}
        <Show when={props.open && allows(props.d, props.prop)}>
          <Errored fallback={(err, reset) => <ChunkFailure error={err()} reset={reset} />}>
            <Loading>
              <Picker prop={props.prop} d={props.d} onClose={close} opener={button} />
            </Loading>
          </Errored>
        </Show>
        {/* The row's marker slot: one line it always keeps, so a pick's dot or failure moves
            nothing. Only an issue takes picks. */}
        <Show when={props.d.kind === "issue"}>
          <span id={noteId()} {...stylex.attrs(s.noteSlot)} data-perf="prop-note">
            <Dynamic component={overlay()?.PropNote} issue={props.d.id} prop={props.prop} at={props.at} />
          </span>
        </Show>
      </dd>
    </>
  );
}

/**
 * Diff mode's toggle (diff/BodyDiff.tsx), pressed while it's on: in the status row, and a copy on
 * the sticky title bar (`sticky`), shown with it. Off while `why` says it can't be used.
 */
function DiffToggle(props: { on: boolean; why: string | undefined; toggle: () => void; perf: string; sticky?: boolean; shown?: boolean }) {
  return (
    <button
      type="button"
      {...stylex.attrs(s.diff, props.on && s.diffOn, props.sticky && s.diffSticky, props.sticky && props.shown && s.stickyShown)}
      data-perf={props.perf}
      aria-pressed={props.on ? "true" : "false"}
      aria-hidden={props.sticky && !props.shown ? "true" : undefined}
      tabindex={props.sticky ? -1 : undefined}
      disabled={props.why !== undefined}
      title={props.why ?? (props.on ? "Back to the current description" : "Compare the description with its earlier versions")}
      onClick={() => props.toggle()}
    >
      Diff
    </button>
  );
}

/**
 * Offers `imageOpen` (keys.ts) while a post shows an image: it opens the focused image, or else
 * the first one in view in `scroller`.
 */
function OfferImage(props: { scroller: HTMLDivElement }) {
  touch("imageOpen", () => {
    const focused = document.activeElement;
    if (focused instanceof HTMLImageElement && focused.dataset.zoom !== undefined && props.scroller.contains(focused)) {
      openLightbox(focused);
      return;
    }
    const view = props.scroller.getBoundingClientRect();
    const first = [...props.scroller.querySelectorAll<HTMLImageElement>("img[data-zoom]")].find((img) => {
      const box = img.getBoundingClientRect();
      return box.bottom > view.top && box.top < view.bottom;
    });
    if (first) openLightbox(first);
  });
  return null;
}

/**
 * A part of the detail held, cued and animated on its own (HeldDetail.tsx): marked as the unit, its
 * cue an outline (`change`, `leave`) or, while it's empty, a labelled line in its spot.
 */
function HeldUnit(props: { unit: Unit; cue: UnitCue | undefined; tint: boolean; children: Element }) {
  return (
    <div {...unitAttrs(props.unit, props.cue, props.tint, s.unit)}>
      <Show when={typeof props.cue === "object" ? props.cue.line : undefined}>{(label) => <CueLine label={label()} inset />}</Show>
      {props.children}
    </div>
  );
}

/** A unit's markers and styles: `data-unit`, its anchor key, and its cue and tint over `base`. */
function unitAttrs(unit: Unit, cue: UnitCue | undefined, tint: boolean, ...base: stylex.StyleXStyles[]) {
  const outline = typeof cue === "string" ? cue : undefined;
  return {
    "data-unit": unit,
    "data-k": `u:${unit}`,
    "data-cue": outline,
    ...stylex.attrs(...base, outline !== undefined && cueStyles[outline], tint && cueStyles.tint),
  };
}

/**
 * Offers `action` (keys.ts) while it's shown: a PR's rows don't show it, so offer no write keys.
 * While `why` gives a reason the role doesn't allow it, its key refuses instead.
 */
function Offer(props: { action: Action; run: () => void; why?: () => string | undefined }) {
  touch(
    props.action,
    () => props.run(),
    () => props.why?.(),
  );
  return null;
}

/** Whether the detail offers `can` (roles.rs decides; the tab only looks it up). */
export function allows(d: Pick<IssueDetail, "can">, can: Can): boolean {
  return d.can.includes(can);
}

/** What a refused key was for, as the role line names it. */
const REFUSED: Partial<Record<Action, string>> = {
  labels: "Labels",
  assignees: "Assignees",
  milestone: "Milestone",
  blockedBy: "Links",
  blocking: "Links",
  relatesTo: "Links",
  comment: "Comment",
  send: "Comment",
  editTitle: "Edit",
  closeReopen: "Close / reopen",
  diff: "Diff",
};

/** How long a refused key's reason shows in the role line. */
const REFUSAL_MS = 4000;

/**
 * The role line by the status badge: what the account's role means on this issue ("Read on cli",
 * "Archived repo · read-only"), nothing when it allows everything. A key the role refuses pulses
 * it and shows why in its place for a few seconds, and a `role="status"` region beside it announces
 * the reason (only the reason). It shrinks before anything else in the row, so nothing moves.
 */
function RoleLine(props: { d: ShownDetail }) {
  const [shown, setShown] = createSignal<string>();
  const [pulse, setPulse] = createSignal(false);
  const refused = () => shown() !== undefined;
  /** Refusals from before this detail showed aren't its own. */
  const seen = untrack(refusedKey)?.n ?? 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(refusedKey, (r) => {
    if (!r || r.n <= seen) return;
    clearTimeout(timer);
    setShown(`${REFUSED[r.action] ?? "Not allowed"}: ${r.why}`);
    // Off, then on in the next frame: the pulse plays again for each refusal.
    setPulse(false);
    requestAnimationFrame(() => setPulse(true));
    timer = setTimeout(() => {
      setShown(undefined);
      setPulse(false);
    }, REFUSAL_MS);
  });
  onCleanup(() => clearTimeout(timer));
  return (
    <>
      <span data-perf="role-line" data-refused={refused() ? "true" : undefined} {...stylex.attrs(s.roleLine, refused() && s.refused, pulse() && s.pulse)}>
        {shown() ?? props.d.role_line ?? ""}
      </span>
      {/* Only a refusal is announced: opening another issue, or a role change, isn't news. */}
      <span role="status" data-perf="role-refusal" {...stylex.attrs(s.visuallyHidden)}>
        {shown() ?? ""}
      </span>
    </>
  );
}

/**
 * What the links and media in a post of `d` resolve against: their place, the list's view, `refs`,
 * the `media` map, and the post on GitHub (comment `comment`, or the body).
 */
function links(
  d: Pick<IssueDetail, "owner" | "repo" | "number" | "kind">,
  refs: IssueDetail["refs"],
  media: IssueDetail["media"],
  search: string,
  comment?: number,
): Links {
  return {
    place: { owner: d.owner, repo: d.repo, number: d.number },
    search,
    refs: (key) => refs[key],
    media: (src) => media[src],
    onGitHub: `${githubUrl(d)}${comment === undefined ? "" : `#issuecomment-${comment}`}`,
  };
}

function CommentView(props: { c: ShownComment; at: number; links: Links; terms: Term[]; leaving: boolean; arrived: boolean }) {
  const body = () => ("body" in props.c ? props.c.body : undefined);
  const typed = () => ("typed" in props.c ? props.c.typed : undefined);
  return (
    <article
      {...stylex.attrs(s.post, s.comment, props.leaving && cueStyles.leave, props.arrived && cueStyles.tint)}
      data-perf="comment"
      data-id={props.c.id}
      data-comment-id={props.c.id}
      data-op={props.c.op}
      data-cue={props.leaving ? "leave" : undefined}
    >
      <Byline author={props.c.author}>
        <Ago at={props.c.created_at} />
        <Show when={props.c.op}>{(op) => <Dynamic component={overlay()?.CommentNote} op={op()} at={props.at} />}</Show>
      </Byline>
      {/* A comment GitHub hasn't confirmed has no AST yet: its text shows as typed. */}
      <Show when={body()} fallback={<div {...stylex.attrs(s.text, s.plain)}>{marked(typed() ?? "", props.terms)}</div>}>
        {(md) => (
          <div {...stylex.attrs(s.text)}>
            <Markdown md={md()} links={props.links} terms={props.terms} />
          </div>
        )}
      </Show>
    </article>
  );
}

/** Who wrote something (a deleted GitHub account shows as "ghost"), then `children`, muted. */
function Byline(props: { author: User | null; children: Element }) {
  const login = () => props.author?.login ?? "ghost";
  return (
    <div {...stylex.attrs(s.byline)}>
      <Avatar login={login()} size={20} />
      <span>
        <b {...stylex.attrs(s.who)}>{login()}</b> <span {...stylex.attrs(s.postMuted)}>{props.children}</span>
      </span>
    </div>
  );
}

/** How long ago, with the full date on hover. */
function Ago(props: { at: number }) {
  return (
    <time datetime={new Date(props.at * 1000).toISOString()} title={fullDate(props.at)}>
      {ago(props.at)} ago
    </time>
  );
}

/** Where an issue or PR is on GitHub. */
function githubUrl(i: Pick<IssueRef, "kind" | "owner" | "repo" | "number">): string {
  return `https://github.com/${i.owner}/${i.repo}/${i.kind === "pr" ? "pull" : "issues"}/${i.number}`;
}

/**
 * The detail failed to load: a deleted or inaccessible issue says so in place, and so does one a
 * stale tab can't read, keeping the tab's text on it; anything else offers Retry. A new issue
 * opened from the list tries again, and so does a push naming this one.
 */
function DetailFailure(props: { error: unknown; reset: () => void; at: string; search: string }) {
  resetOnChange(() => props.at, props.reset);
  /** The issue's id, if the tab read it before (a read by where it is can fail first). */
  const id = () => idOf(props.at);
  const retry = () => {
    // Drop the failed read from the query cache, so the retry fetches again.
    const known = untrack(id);
    void revalidate(known === undefined ? getIssueAt.keyFor(props.at) : getIssue.keyFor(known));
    props.reset();
  };
  onSettled(() => {
    // An issue the tab never learned the id of no push names.
    const mine = { id: untrack(id) ?? NaN, onPush: async () => retry() };
    openDetail = mine;
    return () => {
      if (openDetail === mine) openDetail = undefined;
    };
  });
  return (
    <Show
      when={props.error instanceof Gone || props.error instanceof NoAccess}
      fallback={
        <Show when={stale() !== undefined || props.error instanceof Switched} fallback={<IssueNotice error={props.error} retry={retry} />}>
          <StaleIssue id={id()} />
        </Show>
      }
    >
      <LostIssue error={props.error as Gone | NoAccess} search={props.search} id={id()} />
    </Show>
  );
}

/**
 * An issue or PR a stale tab couldn't read, in place of the panel: what the banner offers to see
 * it again, and any text the tab hadn't sent on it, to copy (a PR has none: it's read-only).
 */
function StaleIssue(props: { id: number | undefined }) {
  return (
    <div {...stylex.attrs(s.notice)} role="status" data-perf="detail-stale">
      <p {...stylex.attrs(s.lostTitle)}>
        {stale() === "switched" || stale() === undefined ? "This tab is on another account: reload it to see this." : "Sign in again to see this."}
      </p>
      <Errored fallback={() => null}>
        <Loading>
          <Show when={props.id}>{(id) => <KeptText issue={id()} />}</Show>
        </Loading>
      </Errored>
    </div>
  );
}

/** What a lost issue says happened to it. */
function lostWhy(e: Gone | NoAccess): string {
  if (e instanceof NoAccess) return "This issue is in a repo that isn't synced.";
  if (e instanceof Deleted) return "This issue was deleted.";
  if (e instanceof Moved) return e.id === undefined ? "This issue moved out of your synced repos." : "This issue moved.";
  return "This issue was deleted, or it moved out of your synced repos.";
}

/**
 * A deleted issue, one moved (to where it is now: in-app when it's still in the synced repos, else
 * a link out to GitHub), or one outside the synced repos, in place of the detail. Any text the tab
 * hadn't sent on it stays, to copy.
 */
function LostIssue(props: { error: Gone | NoAccess; search: string; id: number | undefined }) {
  const elsewhere = () => {
    const e = props.error;
    if (e instanceof NoAccess) return e.issue;
    return e instanceof Moved && e.id === undefined ? e.issue : undefined;
  };
  const movedHere = () => (props.error instanceof Moved && props.error.id !== undefined ? props.error : undefined);
  return (
    <div {...stylex.attrs(s.notice)} role="status" data-perf="detail-lost">
      <p {...stylex.attrs(s.lostTitle)}>{lostWhy(props.error)}</p>
      <Show when={movedHere()}>
        {(m) => (
          <p {...stylex.attrs(s.elsewhere)}>
            It's {m().issue.owner}/{m().issue.repo}#{m().issue.number} now · {m().issue.title} ·{" "}
            <a href={`${issuePath(m().issue)}${props.search}`} noscroll {...stylex.attrs(s.link)}>
              Open it
            </a>
          </p>
        )}
      </Show>
      <Show when={elsewhere()}>
        {(i) => (
          <p {...stylex.attrs(s.elsewhere)}>
            {i().owner}/{i().repo}#{i().number} · {i().title} ·{" "}
            <a href={githubUrl(i())} target="_blank" rel="noreferrer external" {...stylex.attrs(s.link)}>
              Open on GitHub
            </a>
          </p>
        )}
      </Show>
      {/* The writes code is loaded by then if the tab wrote anything here; if it can't load,
          there's nothing of the tab's to show. */}
      <Errored fallback={() => null}>
        <Loading>
          <Show when={props.id}>{(id) => <KeptText issue={id()} />}</Show>
        </Loading>
      </Errored>
      <a href={`/issues${props.search}`} noscroll {...stylex.attrs(s.link)}>
        Back to the list
      </a>
    </div>
  );
}

function readWidth(): number | undefined {
  try {
    const v = Number(localStorage.getItem(WIDTH_KEY));
    return v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}

function writeWidth(px: number | undefined) {
  try {
    if (px === undefined) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(px));
  } catch {
    // Storage blocked: the width lasts until the tab closes.
  }
}

const BADGE_TEXT: Record<IssueState, string> = { open: "Open", done: "Closed", notPlanned: "Not planned" };

const rolePulse = stylex.keyframes({
  "50%": { opacity: 0.35 },
});

const s = stylex.create({
  divider: {
    backgroundColor: {
      default: colors.line,
      ":hover": colors.accent,
    },
    cursor: "col-resize",
    flexShrink: 0,
    touchAction: "none",
    width: DIVIDER,
  },
  panel: {
    backgroundColor: colors.bg,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
  side: (width: number) => ({
    flexShrink: 0,
    width,
  }),
  whole: {
    flexBasis: 0,
    flexGrow: 1,
  },
  loading: {
    flexGrow: 1,
  },
  scroller: {
    flexGrow: 1,
    // On a page the focus is here unless it's on something in it: a ring round it all says nothing.
    outlineStyle: { default: null, [media.pages]: "none" },
    overflowAnchor: "none",
    overflowY: "auto",
  },
  // The sticky bar's slot: stuck to the scroller's top, taking no room, so nothing moves as the
  // bar shows.
  stickySlot: {
    // A page's own bar says it all.
    display: { default: "block", [media.pages]: "none" },
    position: "sticky",
    zIndex: 3,
    height: 0,
    top: 0,
  },
  sticky: {
    font: "inherit",
    borderWidth: 0,
    gap: 6,
    paddingBlock: 0,
    alignItems: "center",
    backgroundColor: colors.bgRaised,
    boxShadow: `0 2px 6px ${colors.popShadow}`,
    boxSizing: "border-box",
    color: colors.fg,
    cursor: "pointer",
    display: "flex",
    fontSize: 12,
    opacity: 0,
    paddingInlineEnd: 72,
    paddingInlineStart: 16,
    position: "absolute",
    textAlign: "start",
    transitionDuration: "120ms",
    transitionProperty: "opacity, visibility",
    visibility: "hidden",
    whiteSpace: "nowrap",
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: detailBars.titleBar,
    left: 0,
    right: 0,
    top: 0,
  },
  stickyShown: {
    opacity: 1,
    visibility: "visible",
  },
  // Diff mode's toggle: a small pill, filled while it's on.
  diff: {
    font: "inherit",
    borderColor: colors.line,
    borderRadius: 4,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 1,
    paddingInline: 8,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": colors.hover,
    },
    color: colors.muted,
    cursor: {
      default: "pointer",
      ":disabled": "default",
    },
    flexShrink: 0,
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: "0.06em",
    opacity: {
      default: null,
      ":disabled": 0.5,
    },
    textTransform: "uppercase",
  },
  diffOn: {
    borderColor: colors.accentBg,
    backgroundColor: {
      default: colors.accentBg,
      ":hover:not(:disabled)": colors.accentBg,
    },
    color: colors.accentFg,
  },
  // The copy on the sticky title bar, at its right end, shown with it.
  diffSticky: {
    opacity: 0,
    position: "absolute",
    transitionDuration: "120ms",
    transitionProperty: "opacity, visibility",
    visibility: "hidden",
    right: 16,
    top: 6,
  },
  stickyRef: {
    color: colors.muted,
    flexShrink: 0,
    fontFamily: fonts.mono,
    fontSize: 11.5,
  },
  stickyTitle: {
    overflow: "hidden",
    fontWeight: 600,
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  status: {
    gap: 10,
    paddingBlock: 12,
    paddingInline: 16,
    alignItems: "center",
    display: "flex",
    flexWrap: { default: "nowrap", [media.pages]: "wrap" },
    whiteSpace: "nowrap",
  },
  // A PR's row also holds the Analyse button, whose label gives way first (Analyse.tsx), and
  // wraps in a panel too narrow for it all.
  statusPr: {
    flexWrap: "wrap",
    rowGap: 8,
  },
  // The row's actions (Diff, a PR's Analyse button and Open on GitHub, an issue's GitHub link,
  // and Close) wrap as one, kept at the row's end: none is left alone on a line of its own.
  actions: {
    gap: 10,
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    marginInlineStart: "auto",
  },
  // A page closes by its own bar.
  close: {
    display: { default: "inline", [media.pages]: "none" },
  },
  // On a PR's row they may narrow, down to the row's width, so the Analyse button's label is
  // what gives way.
  actionsPr: {
    flexShrink: 1,
    maxWidth: "100%",
    minWidth: 0,
  },
  // A PR's number and Focus issue keep their text whole: the Analyse button gives way instead.
  keepsWhole: {
    flexShrink: 0,
  },
  badge: {
    borderRadius: 999,
    gap: 5,
    paddingInline: 10,
    alignItems: "center",
    boxSizing: "border-box",
    color: colors.accentFg,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: 12,
    fontWeight: 600,
    height: 24,
    width: 112,
  },
  ref: {
    padding: 0,
    borderWidth: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
    color: colors.muted,
    cursor: "copy",
    flexShrink: { default: 1, [media.pages]: 0 },
    fontFamily: fonts.mono,
    fontSize: 12,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  spacer: {
    flexGrow: 1,
  },
  // The role line: muted, one line, the first thing in the row to give way.
  roleLine: {
    borderRadius: 4,
    overflow: "hidden",
    paddingInline: 4,
    color: colors.muted,
    flexShrink: 1,
    fontSize: 12,
    lineHeight: "20px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  // Read by screen readers only: the refusal's live region.
  visuallyHidden: {
    overflow: "hidden",
    clipPath: "inset(50%)",
    position: "absolute",
    whiteSpace: "nowrap",
    height: 1,
    width: 1,
  },
  // A refused key's reason, in the role line's place.
  refused: {
    backgroundColor: colors.mark,
    color: colors.fg,
  },
  pulse: {
    animationDuration: "0.5s",
    animationIterationCount: 2,
    animationName: {
      default: rolePulse,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
  },
  locked: {
    borderColor: colors.line,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 8,
    color: colors.muted,
    flexShrink: 0,
    fontSize: 12,
    lineHeight: "20px",
  },
  // "Focus issue", beside the number: pressed while Focus view is on this issue. In a narrow
  // panel it gives way, as the number does.
  focus: {
    borderColor: {
      default: colors.line,
      ":hover": colors.accent,
    },
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    overflow: "hidden",
    paddingInline: 8,
    textDecoration: "none",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    flexShrink: 1,
    fontSize: 12,
    lineHeight: "20px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  focusOn: {
    borderColor: colors.accent,
    backgroundColor: colors.selected,
    color: colors.fg,
  },
  action: {
    textDecoration: "none",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    fontSize: 12,
  },
  // The title, and its Edit at the end of the first line.
  titleRow: {
    gap: 8,
    paddingInline: 16,
    alignItems: "flex-start",
    display: "flex",
    paddingBottom: 12,
  },
  title: {
    margin: 0,
    flexGrow: 1,
    fontSize: 18,
    fontWeight: 600,
    lineHeight: 1.3,
    overflowWrap: "anywhere",
    minWidth: 0,
  },
  // Edit beside the title or the body's byline: small and muted until hovered.
  edit: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    cursor: {
      default: "pointer",
      ":disabled": "default",
    },
    flexShrink: 0,
    fontSize: 12,
    lineHeight: "23px",
    opacity: {
      default: null,
      ":disabled": 0.5,
    },
  },
  // On a post's tint frame, where the app's muted falls short of 4.5:1.
  editOnPost: {
    color: {
      default: md.muted,
      ":hover": colors.fg,
    },
  },
  postHead: {
    gap: 8,
    alignItems: "center",
    display: "flex",
    justifyContent: "space-between",
  },
  props: {
    margin: 0,
    paddingInline: 16,
    display: "grid",
    gridTemplateColumns: "88px minmax(0, 1fr)",
    paddingBottom: 8,
  },
  key: {
    paddingBlock: 4,
    color: colors.muted,
    fontSize: 12,
    lineHeight: "20px",
  },
  // A row's name as the button that opens its picker: it reads as the name, with a hover.
  keyButton: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    cursor: "pointer",
    textAlign: "start",
  },
  value: {
    margin: 0,
    gap: 4,
    paddingBlock: 4,
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    minWidth: 0,
  },
  // A property row's marker slot: a line of its own under the row's values, always there.
  noteSlot: {
    gap: 4,
    overflow: "hidden",
    alignItems: "center",
    display: "flex",
    flexBasis: "100%",
    fontSize: 12,
    lineHeight: "16px",
    whiteSpace: "nowrap",
    height: 16,
    minWidth: 0,
  },
  // What a row's picker opens under.
  anchor: {
    position: "relative",
  },
  person: {
    gap: 5,
    alignItems: "center",
    display: "inline-flex",
    paddingInlineEnd: 6,
  },
  pill: {
    borderColor: colors.line,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    gap: 5,
    paddingInline: 7,
    alignItems: "center",
    display: "inline-flex",
    fontSize: 11.5,
    height: 18,
  },
  // A dynamic style sets only `color`, painted through currentColor: see the list's label dot
  // (IssueList.tsx) for why.
  dot: (color: string) => ({
    borderRadius: "50%",
    backgroundColor: "currentColor",
    color,
    flexShrink: 0,
    height: 8,
    width: 8,
  }),
  byline: {
    gap: 8,
    alignItems: "center",
    display: "flex",
  },
  // The body's post, under the relationships.
  bodySlot: {
    paddingBlock: 10,
    paddingInline: 16,
    borderTopColor: colors.line,
    borderTopStyle: "solid",
    borderTopWidth: 1,
  },
  // A post (the body or a comment): its own faint surface, no border, its byline inside.
  post: {
    borderRadius: 8,
    paddingInline: 14,
    backgroundColor: md.tint,
    paddingBottom: 14,
    paddingTop: 10,
  },
  who: {
    fontWeight: 600,
  },
  muted: {
    color: colors.muted,
    fontWeight: 400,
  },
  // Muted text on a post's tint frame, where the app's muted (4.47:1) falls short of 4.5:1.
  postMuted: {
    color: md.muted,
    fontWeight: 400,
  },
  // As tall as a label's pill (18 px and its border), so the first label picked, or the last
  // removed, moves nothing below the row.
  noLabels: {
    lineHeight: "20px",
  },
  words: {
    overflowWrap: "anywhere",
  },
  text: {
    overflowWrap: "anywhere",
    paddingTop: 8,
  },
  // A comment's text as typed, before GitHub confirms it.
  plain: {
    whiteSpace: "pre-wrap",
  },
  section: {
    margin: 0,
    paddingBlock: 10,
    paddingInline: 16,
    backgroundColor: colors.bgRaised,
    fontSize: 13,
    fontWeight: 600,
    borderTopColor: colors.line,
    borderTopStyle: "solid",
    borderTopWidth: 1,
  },
  // Room for four digits and more, each as wide as the next, so the order label never moves.
  count: {
    display: "inline-block",
    fontVariantNumeric: "tabular-nums",
    minWidth: "5ch",
  },
  order: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: {
      default: "none",
      ":hover:not(:disabled)": "underline",
    },
    backgroundColor: "transparent",
    cursor: {
      default: "pointer",
      ":disabled": "default",
    },
    fontSize: 12,
    marginInlineStart: 8,
  },
  orderFailed: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: 400,
    marginInlineStart: 8,
  },
  // Off-screen comments skip layout and paint, with a size estimate standing in for them.
  comment: {
    containIntrinsicSize: "auto 140px",
    contentVisibility: "auto",
  },
  commentSlot: {
    paddingInline: 16,
    display: "flow-root",
    paddingBottom: 10,
  },
  // A unit's margins stay inside it: it opens and closes with its gap, and empty takes no room.
  unit: {
    display: "flow-root",
  },
  comments: {
    paddingTop: 10,
  },
  more: {
    margin: 0,
    paddingBlock: 12,
    paddingInline: 16,
    color: colors.muted,
  },
  notice: {
    margin: 0,
    padding: 24,
    color: colors.muted,
  },
  elsewhere: {
    margin: 0,
    overflowWrap: "anywhere",
    paddingBottom: 8,
  },
  lostTitle: {
    margin: 0,
    color: colors.fg,
    fontWeight: 600,
    paddingBottom: 8,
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

const badgeBg = stylex.create({
  open: { backgroundColor: colors.openBg },
  done: { backgroundColor: colors.doneBg },
  notPlanned: { backgroundColor: colors.notPlannedBg },
});
