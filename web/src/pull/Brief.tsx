// The Brief, a PR panel's first tab: the size of it (over the tab, Tabs.tsx), what it says of
// itself, where its changes are, how its checks stand and its last commits. All of it comes with the
// detail.
import * as stylex from "@stylexjs/stylex";
import { createSignal, For, onSettled, Show, type Element } from "solid-js";
import { Avatar } from "../bits";
import { Cap } from "../Cap";
import type { Unit } from "../HeldDetail";
import { ago, fullDate } from "../time";
import { pages } from "../pages";
import { colors, media } from "../tokens.stylex";
import { ChecksBar, ChecksHead, ChecksMissing, CommitChecksParts, totalOf } from "./ChecksParts";
import { CommitLines, FolderParts, folderName, many, onGitHub, row, type Pull } from "./parts";

/** How many lines of the description show at first, beside the list and on a page; one more isn't worth a cut. */
const LINES = 15;
const LINES_PAGE = 4;

export function Brief(props: {
  d: Pull;
  by: Element;
  description: Element;
  /** A part held on its own (HeldDetail.tsx). */
  unit: (unit: Unit, children: Element) => Element;
  whole: boolean;
  setWhole: (whole: boolean) => void;
  openFolder: (path: string) => void;
  allChecks: () => void;
  allCommits: () => void;
}) {
  const top = () => Math.max(...(props.d.pull?.busiest ?? []).map((f) => f.written), 0);
  return (
    <>
      <Description by={props.by} whole={props.whole} setWhole={props.setWhole}>
        {props.description}
      </Description>
      {props.unit(
        "folders",
        <Show when={props.d.pull?.busiest.length}>
          <div role="group" aria-label="The folders with the most changes" data-perf="busiest" {...stylex.attrs(s.rows)}>
            <For each={props.d.pull?.busiest ?? []} keyed={(f) => f.path}>
              {(f) => (
                <button type="button" {...stylex.attrs(row.base, s.row)} data-perf="busy-folder" data-path={f().path} title={`Show ${folderName(f().path)} in Files`} onClick={() => props.openFolder(f().path)}>
                  <FolderParts f={f()} top={top()} />
                </button>
              )}
            </For>
          </div>
        </Show>,
      )}
      {props.unit(
        "checks",
        <>
          <Show when={props.d.pull?.checks.missing}>{(missing) => <ChecksMissing missing={missing()} d={props.d} />}</Show>
          <Show when={props.d.pull?.checks.counts}>
            {(counts) => (
              <Show when={totalOf(counts()) > 0} fallback={<p {...stylex.attrs(s.none)} data-perf="checks-none">No checks ran on the newest commit</p>}>
                <div {...stylex.attrs(s.checks)} data-perf="brief-checks">
                  <ChecksHead counts={counts()}>
                    <button type="button" {...stylex.attrs(s.more)} data-perf="all-checks" onClick={() => props.allChecks()}>
                      All checks <Cap action="checksTab" />
                    </button>
                  </ChecksHead>
                  <ChecksBar counts={counts()} />
                </div>
              </Show>
            )}
          </Show>
        </>,
      )}
      {props.unit(
        "commits",
        <Show when={props.d.pull?.last_commits.length}>
          <div data-perf="last-commits">
            <div {...stylex.attrs(s.head)}>
              <b>{many(props.d.pull?.commits ?? 0, "commit")}</b>
              <Show when={(props.d.pull?.commits ?? 0) > (props.d.pull?.last_commits.length ?? 0)}>
                <span {...stylex.attrs(s.muted)}>the last {props.d.pull?.last_commits.length}</span>
              </Show>
              <button type="button" {...stylex.attrs(s.more)} data-perf="all-commits" onClick={() => props.allCommits()}>
                All commits <Cap action="commitsTab" />
              </button>
            </div>
            <div {...stylex.attrs(s.rows)}>
              <For each={props.d.pull?.last_commits ?? []} keyed={(c) => c.sha}>
                {(c) => (
                  <a href={onGitHub(props.d, `/commits/${c().sha}`)} target="_blank" rel="noreferrer external" {...stylex.attrs(row.base, s.row)} data-perf="last-commit" data-sha={c().sha}>
                    <Avatar login={c().author.login ?? c().author.name} size={14} />
                    <span {...stylex.attrs(s.title)} title={c().title}>
                      {c().title}
                    </span>
                    <CommitChecksParts of={c().checks} />
                    <CommitLines of={c()} />
                    <time {...stylex.attrs(s.when)} datetime={new Date(c().at * 1000).toISOString()} title={fullDate(c().at)}>
                      {ago(c().at)}
                    </time>
                  </a>
                )}
              </For>
            </div>
          </div>
        </Show>,
      )}
    </>
  );
}

/** The description in a box of its own, its first lines until all of it is asked for. */
function Description(props: { by: Element; whole: boolean; setWhole: (whole: boolean) => void; children: Element }) {
  // Cut until it's measured, so a long one never shows whole first.
  const [lines, setLines] = createSignal<number>();
  const long = () => {
    const n = lines();
    return n === undefined ? undefined : n > (pages() ? LINES_PAGE : LINES) + 1;
  };
  let text!: HTMLDivElement;
  let box!: HTMLElement;
  onSettled(() => {
    const measure = () => setLines(text.offsetHeight / parseFloat(getComputedStyle(text).lineHeight));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(text);
    return () => watch.disconnect();
  });
  // Block bodies: StyleX evaluates an expression-bodied arrow read inside `attrs`.
  const cut = () => {
    return !props.whole && long() !== false;
  };
  return (
    <section ref={box} aria-label="Description" data-perf="description" data-cut={cut() && long() ? "true" : undefined} {...stylex.attrs(s.box)}>
      <div {...stylex.attrs(s.by)} data-k="byline">
        {props.by}
      </div>
      <div
        {...stylex.attrs(s.body, cut() && s.cut, cut() && long() === true && s.fade)}
        onFocusIn={(e) => {
          // The focus reached a link in what's cut off: all of it, so it can be seen.
          if (cut() && e.target.getBoundingClientRect().bottom > e.currentTarget.getBoundingClientRect().bottom) props.setWhole(true);
        }}
      >
        <div ref={text}>{props.children}</div>
      </div>
      <Show when={long()}>
        <button
          type="button"
          {...stylex.attrs(s.all)}
          data-perf="whole-description"
          aria-expanded={props.whole ? "true" : "false"}
          onClick={() => {
            const less = props.whole;
            props.setWhole(!less);
            // What's left of it is in view again.
            if (less) requestAnimationFrame(() => box.scrollIntoView({ block: "nearest" }));
          }}
        >
          {props.whole ? "Show less" : "Read all of it"} <Cap action="wholeDescription" />
        </button>
      </Show>
    </section>
  );
}

const s = stylex.create({
  box: {
    borderColor: colors.line,
    borderRadius: 8,
    borderStyle: "solid",
    borderWidth: 1,
    overflow: "clip",
    flexShrink: 0,
    // Under the panel's bars (`detailBars`), and clear of them, when it's scrolled to.
    scrollMarginTop: "calc(var(--detail-bars) + 10px)",
  },
  by: {
    paddingBlock: 7,
    paddingInline: 14,
    backgroundColor: colors.bgRaised,
    fontSize: 12,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
  },
  body: {
    paddingBlock: 12,
    paddingInline: 14,
  },
  // `clip`, not `hidden`: nothing scrolls inside it.
  cut: {
    overflow: "clip",
    maxHeight: { default: `calc(${LINES} * 1.55em)`, [media.pages]: `calc(${LINES_PAGE} * 1.55em)` },
  },
  fade: {
    maskImage: `linear-gradient(${colors.fg} 82%, transparent)`,
  },
  all: {
    font: "inherit",
    borderWidth: 0,
    paddingBlock: 8,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: colors.accent,
    cursor: "pointer",
    borderTopColor: colors.line,
    borderTopStyle: "solid",
    borderTopWidth: 1,
    width: "100%",
  },
  rows: {
    display: "flex",
    flexDirection: "column",
  },
  row: {
    height: 28,
  },
  head: {
    gap: 10,
    alignItems: "center",
    display: "flex",
    marginBottom: 4,
  },
  muted: {
    color: colors.muted,
  },
  // As high with none as with some, so the first check moves nothing (HeldDetail.tsx).
  checks: {
    gap: 4,
    display: "flex",
    flexDirection: "column",
    minHeight: 32,
  },
  none: {
    margin: 0,
    alignItems: "center",
    color: colors.muted,
    display: "flex",
    fontSize: 12,
    minHeight: 32,
  },
  more: {
    font: "inherit",
    borderRadius: 6,
    borderWidth: 0,
    paddingBlock: 3,
    paddingInline: 6,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: colors.accent,
    cursor: "pointer",
    fontSize: 12,
    marginInlineStart: "auto",
  },
  title: {
    overflow: "hidden",
    flexBasis: 0,
    flexGrow: 1,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  when: {
    color: colors.muted,
    flexShrink: 0,
    fontSize: 12,
    textAlign: "end",
    minWidth: 28,
  },
});
