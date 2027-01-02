// The Checks tab: the checks of a PR's head, the failed first, then what runs or waits, then what
// passed. They move as GitHub says so (checks.ts), and the times of the ones that run count up here,
// asking nobody. While someone is about to act on the panel (intent mode, held.ts) a row keeps its
// place whatever its check does, and the list is put in order once they've rested.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import type { PullCheck } from "../bindings/PullCheck";
import type { PullChecks } from "../bindings/PullChecks";
import type { DetailIntent } from "../HeldDetail";
import { fetchOf } from "../selecting";
import { colors } from "../tokens.stylex";
import { countsOf, createChecks, spell } from "./checks";
import { ChecksBar, CheckMark, ChecksHead, ChecksMissing } from "./ChecksParts";
import { createWaiting } from "./Facts";
import { Nothing, onGitHub, row as rowLook, TabFailure, whyFailed, type Pull } from "./parts";
import { Rows } from "./Rows";

const ROW_H = 44;

export function Checks(props: { d: Pull; scroller: HTMLElement; intent: DetailIntent }) {
  const checks = createChecks(untrack(() => props.d));
  const waiting = createWaiting(
    () => fetchOf(props.d, "checks") ?? fetchOf(props.d),
    () => "Reading the checks from GitHub…",
    "answer",
  );
  return (
    <Show
      when={checks.value()}
      fallback={
        <Show when={checks.failed()} fallback={<div aria-busy="true" data-perf="tab-loading" />}>
          {(e) => <TabFailure what="checks" error={e()} reset={checks.retry} on={() => props.d.pull?.digest} />}
        </Show>
      }
    >
      {(all) => (
        <>
          <Show when={checks.failed()}>
            {(e) => (
              <p {...stylex.attrs(s.note)} role="status" data-perf="checks-behind">
                Couldn't load how they stand now: {whyFailed(e())} ·{" "}
                <button type="button" {...stylex.attrs(s.link)} onClick={checks.retry}>
                  Retry
                </button>
              </p>
            )}
          </Show>
          <Show when={all().missing}>{(missing) => <ChecksMissing missing={missing()} d={props.d} />}</Show>
          <Show when={!all().read && !all().missing}>
            <p {...stylex.attrs(s.note)} role="status" data-perf="checks-reading">
              {waiting()}
            </p>
          </Show>
          <Show when={all().checks.length > 0} fallback={<Show when={all().read && !all().missing}><NoChecks d={props.d} /></Show>}>
            <List all={all()} scroller={props.scroller} intent={props.intent} />
          </Show>
        </>
      )}
    </Show>
  );
}

function NoChecks(props: { d: Pull }) {
  return (
    <>
      <Nothing>No checks ran on the newest commit</Nothing>
      <a href={onGitHub(props.d, "/checks")} target="_blank" rel="noreferrer external" {...stylex.attrs(s.link, s.elsewhere)}>
        Checks on GitHub ↗
      </a>
    </>
  );
}

/** Each check by a key of its own: of two with one name, which beghu can't tell apart yet, the second has another. */
function keyed(all: PullCheck[]): Map<string, PullCheck> {
  const out = new Map<string, PullCheck>();
  for (const c of all) {
    const name = [c.workflow, c.name, c.of].join("\n");
    let key = name;
    for (let n = 2; out.has(key); n++) key = `${name}\n${n}`;
    out.set(key, c);
  }
  return out;
}

function List(props: { all: PullChecks; scroller: HTMLElement; intent: DetailIntent }) {
  const counts = createMemo(() => countsOf(props.all.checks));
  const now = createNow(() => counts().running + counts().queued + counts().waiting > 0);
  let order: string[] = [];
  const rows = createMemo(() => {
    const byKey = keyed(props.all.checks);
    // Under a hand the rows stay where they are, and new ones come after them.
    if (!props.intent.reading()) order = [...order.filter((k) => byKey.has(k)), ...[...byKey.keys()].filter((k) => !order.includes(k))];
    else order = [...byKey.keys()];
    return order.map((key) => ({ key, h: ROW_H, c: byKey.get(key)! }));
  });
  return (
    <>
      <ChecksHead counts={counts()} />
      <ChecksBar counts={counts()} />
      <Rows
        rows={rows()}
        scroller={props.scroller}
        scrollTo={props.intent.scrollTo}
        api={() => undefined}
        attrs={{ role: "list", "aria-label": "Checks", "data-perf": "check-list", "data-rows": String(rows().length) }}
      >
        {(p) => (
          <div role="listitem" aria-posinset={p().i + 1} aria-setsize={rows().length} data-row={p().row.key} style={{ "--y": `${p().y}px`, "--h": `${ROW_H}px` }} {...stylex.attrs(rowLook.placed)}>
            <Show when={p().row.c.url} fallback={<div {...stylex.attrs(rowLook.base, s.check, s.still)}>{one(p().row.c)}</div>}>
              {(url) => (
                <a href={url()} target="_blank" rel="noreferrer external" {...stylex.attrs(rowLook.base, s.check)}>
                  {one(p().row.c)}
                </a>
              )}
            </Show>
          </div>
        )}
      </Rows>
    </>
  );

  function one(c: PullCheck) {
    return (
      <>
        <CheckMark state={c.state} />
        <span {...stylex.attrs(s.main)} data-perf="check" data-name={c.name} data-state={c.state}>
          <span {...stylex.attrs(s.name)}>
            <Show when={c.workflow}>{(w) => <span {...stylex.attrs(s.workflow)}>{w()} / </span>}</Show>
            {c.name}
            <Show when={c.of}>{(of) => <span {...stylex.attrs(s.workflow)}> ({of()})</span>}</Show>
          </span>
          <span {...stylex.attrs(s.says, c.state === "failed" && s.failed)} title={c.title} data-perf="check-says">
            {says(c, now())}
          </span>
        </span>
        <Show when={c.required}>
          <span {...stylex.attrs(s.required)} data-perf="check-required">
            required
          </span>
        </Show>
      </>
    );
  }
}

/** GitHub's words for how a check ended that say more than "failed" or "passed". */
const WORDS: Record<string, string> = {
  timed_out: "timed out",
  cancelled: "cancelled",
  action_required: "needs a person on GitHub",
  startup_failure: "couldn't start",
  stale: "never finished",
  neutral: "neutral",
};

/** A check's second line: what it waits for, how long it took or has run, and its output's title. */
export function says(c: PullCheck, now: number): string {
  const since = c.started_at === undefined ? undefined : spell((c.completed_at ?? now) - c.started_at);
  const parts: (string | undefined)[] = [];
  const word = c.word === undefined ? undefined : WORDS[c.word];
  switch (c.state) {
    case "queued":
      parts.push(c.actions ? "waiting for a runner" : "queued", since);
      break;
    case "waiting":
      parts.push(c.word === "expected" ? "waiting to be reported" : "waiting for an approval", since);
      break;
    case "running":
      parts.push(since === undefined ? "running" : `${since} so far`);
      break;
    case "skipped":
      parts.push("skipped");
      break;
    default:
      // A commit status says when it was set, not how long it took.
      parts.push(word ?? (c.completed_at === undefined && c.title === undefined ? c.state : undefined), c.completed_at === undefined ? undefined : since);
  }
  return [...parts, c.title].filter((p) => p !== undefined).join(" · ");
}

/** The time in Unix seconds, each second while `on`. */
function createNow(on: () => boolean): () => number {
  const seconds = () => Math.floor(Date.now() / 1000);
  const [now, setNow] = createSignal(seconds());
  createEffect(on, (going) => {
    if (!going) return;
    setNow(seconds());
    const every = setInterval(() => setNow(seconds()), 1000);
    return () => clearInterval(every);
  });
  return now;
}

const s = stylex.create({
  note: {
    margin: 0,
    color: colors.muted,
    fontSize: 12,
    lineHeight: "20px",
  },
  link: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: {
      default: "none",
      ":hover": "underline",
    },
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
  },
  elsewhere: {
    alignSelf: "flex-start",
  },
  check: {
    height: "100%",
  },
  still: {
    backgroundColor: "transparent",
    cursor: "default",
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
  name: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  workflow: {
    color: colors.muted,
  },
  says: {
    overflow: "hidden",
    color: colors.muted,
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  failed: {
    color: colors.danger,
  },
  required: {
    borderColor: colors.line,
    borderRadius: 999,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 7,
    color: colors.muted,
    flexShrink: 0,
    fontSize: 11,
    lineHeight: "18px",
  },
});
