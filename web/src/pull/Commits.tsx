// The Commits tab: a PR's commits, the newest first, each with its lines. beghu lists them all from
// the repo's history, up to 10,000. Until it can read the repo's code they're GitHub's own list, the
// newest 250 and no lines. Beside each is how its checks went, from the checks' own read (checks.ts),
// which the list doesn't wait for. The end of a list that isn't all of them says so. A commit opens on
// GitHub, in the PR.
import * as stylex from "@stylexjs/stylex";
import { createMemo, Show, untrack } from "solid-js";
import type { PullCommit } from "../bindings/PullCommit";
import type { PullCommits } from "../bindings/PullCommits";
import { Avatar } from "../bits";
import { CueLine, cueStyles } from "../cue";
import type { DetailIntent } from "../HeldDetail";
import { ago, fullDate } from "../time";
import { colors, fonts } from "../tokens.stylex";
import { createChecks } from "./checks";
import { CommitChecksParts } from "./ChecksParts";
import { createHeldList, END } from "./held";
import { commitsOf, followed } from "./lists";
import { Behind, CommitLines, ListedOnly, many, Nothing, onGitHub, row as rowLook, type Pull } from "./parts";
import { Rows, type RowsApi } from "./Rows";

const ROW_H = 44;

export function Commits(props: { d: Pull; digest: string; scroller: HTMLElement; intent: DetailIntent; again: () => Promise<void> }) {
  const list = followed<PullCommits>(
    () => props.digest,
    (digest) => commitsOf(untrack(() => props.d), digest),
    () => props.again(),
  );
  return (
    <Show when={list.value()}>
      {(commits) => (
        <>
          <Show when={list.behind()}>
            <Behind what="commits" retry={list.retry} />
          </Show>
          <CommitList d={props.d} commits={commits()} scroller={props.scroller} intent={props.intent} />
        </>
      )}
    </Show>
  );
}

function CommitList(props: { d: Pull; commits: PullCommits; scroller: HTMLElement; intent: DetailIntent }) {
  let api: RowsApi | undefined;
  const checks = createChecks(untrack(() => props.d));
  const newestFirst = createMemo(() => [...props.commits.commits].reverse());
  const held = createHeldList<readonly PullCommit[]>({
    target: newestFirst,
    keys: (l) => l.map((c) => c.sha),
    // A commit never changes, but its lines come after it.
    mix: (shown, target) => {
      const now = new Map(target.map((c) => [c.sha, c]));
      return shown.map((c) => now.get(c.sha) ?? c);
    },
    reading: props.intent.reading,
    view: () => api,
  });
  const rows = createMemo(() => held.shown().map((c) => ({ key: c.sha, h: ROW_H, c })));
  const total = () => props.d.pull?.commits ?? 0;
  const listed = () => props.commits.commits.length;
  /** The most GitHub lists of a PR's commits: a longer list is the history's. */
  const fromGitHub = () => listed() <= 250;
  return (
    <>
      <Show when={rows().length === 0 && total() === 0}>
        <Nothing>No commits</Nothing>
      </Show>
      <Rows
        rows={rows()}
        scroller={props.scroller}
        scrollTo={props.intent.scrollTo}
        api={(a) => (api = a)}
        attrs={{ role: rows().length > 0 ? "list" : undefined, "aria-label": rows().length > 0 ? "Commits, newest first" : undefined, "data-perf": "commit-list", "data-rows": String(rows().length) }}
        after={<Show when={held.opening(END)}>{(n) => <CueLine label={many(n(), "new commit")} />}</Show>}
      >
        {(p) => {
          const c = () => p().row.c;
          const title = () => c().message.split("\n", 1)[0]!;
          return (
            <div
              role="listitem"
              aria-posinset={p().i + 1}
              aria-setsize={rows().length}
              data-row={c().sha}
              style={{ "--y": `${p().y}px`, "--h": `${ROW_H}px` }}
              {...stylex.attrs(rowLook.placed, held.leaving(c().sha) && cueStyles.leave, held.arrived(c().sha) && cueStyles.tint)}
            >
              <Show when={held.opening(c().sha)}>{(n) => <CueLine label={many(n(), "new commit")} />}</Show>
              <a href={onGitHub(props.d, `/commits/${c().sha}`)} target="_blank" rel="noreferrer external" data-perf="commit" {...stylex.attrs(rowLook.base, s.commit)}>
                <Avatar login={c().author.login ?? c().author.name} size={14} />
                <span {...stylex.attrs(s.main)}>
                  <span {...stylex.attrs(s.title)} title={c().message}>
                    {title()}
                  </span>
                  <span {...stylex.attrs(s.facts)}>
                    <span {...stylex.attrs(s.sha)}>{c().sha.slice(0, 7)}</span> · {c().author.login ?? c().author.name} ·{" "}
                    <time datetime={new Date(c().at * 1000).toISOString()} title={fullDate(c().at)}>
                      {ago(c().at)} ago
                    </time>
                  </span>
                </span>
                <CommitChecksParts of={checks.value()?.commits[c().sha]} />
                <CommitLines of={c()} />
              </a>
            </div>
          );
        }}
      </Rows>
      <Show when={total() > listed()}>
        <ListedOnly href={onGitHub(props.d, "/commits")}>{`${fromGitHub() ? "GitHub lists only the" : "These are the"} newest ${listed().toLocaleString("en")} of the ${many(total(), "commit")}`}</ListedOnly>
      </Show>
    </>
  );
}

const s = stylex.create({
  commit: {
    height: "100%",
  },
  main: {
    gap: 1,
    display: "flex",
    flexBasis: 0,
    flexDirection: "column",
    flexGrow: 1,
    fontSize: 13,
    minWidth: 0,
  },
  title: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  facts: {
    overflow: "hidden",
    color: colors.muted,
    fontSize: 12,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  sha: {
    fontFamily: fonts.mono,
    fontSize: 11.5,
  },
});
