// The claims and their evidence: one background read of the analysis's claims file, started as
// soon as the graph is in (the view's Body), and every place that shows claim text or evidence in
// its own small boundary. While the claims are on their way a place shows a skeleton; if they
// fail, each place says "Couldn't load the evidence" with Retry, and one Retry refetches the one
// file, which resets every place. Nothing retries by itself. The drawing, the walkthrough and the
// counts (from the graph's claim stubs) never wait on them.
import * as stylex from "@stylexjs/stylex";
import { createContext, createEffect, createMemo, createSignal, Errored, For, Loading, Show, useContext, type Accessor } from "solid-js";
import { request } from "../api";
import type { Claims } from "../analysis";
import type { Claim, Evidence } from "../bindings/analysis";
import { Failure } from "../Root";
import type { Model } from "./model";
import { githubBlob, Reveal, repoPath, ui } from "./ui";
import { colors, fonts } from "../tokens.stylex";

/** The claims read, shared by every place that shows them. */
export interface ClaimsRead {
  /** The claims by ID: suspends while the file is on its way, throws its failure. */
  byId: Accessor<Map<string, Claim>>;
  /** Fetches the file again: every place's boundary resets. */
  retry: () => void;
  /** Which read is current: changes with each retry and each new claims file (Show it). */
  attempt: Accessor<string>;
}

const ClaimsContext = createContext<ClaimsRead>();

/** Starts the claims' read as soon as `url` (the graph's `claimsUrl`) is known, and again for a new one. */
export function createClaims(url: Accessor<string>): ClaimsRead {
  const [attempt, setAttempt] = createSignal(0);
  // One read per URL and attempt: a failed memo runs again for each new place that reads it,
  // which must not fetch again (no retry loop); only Retry does.
  let read: { url: string; attempt: number; claims: Promise<Map<string, Claim>> } | undefined;
  const byId = createMemo(() => {
    const at = { url: url(), attempt: attempt() };
    if (read?.url !== at.url || read.attempt !== at.attempt) {
      read = { ...at, claims: request<Claims>(at.url).then((file) => new Map(file.claims.map((c) => [c.id, c]))) };
    }
    return read.claims;
  });
  return { byId, retry: () => setAttempt((n) => n + 1), attempt: () => `${url()}#${attempt()}` };
}

export function ClaimsProvider(props: { read: ClaimsRead; children: import("solid-js").Element }) {
  return <ClaimsContext value={props.read}>{props.children}</ClaimsContext>;
}

function useClaims(): ClaimsRead {
  const c = useContext(ClaimsContext);
  if (!c) throw new Error("claims read outside the PR view");
  return c;
}

/**
 * The paths the code evidence of a list of claims shows. Suspends while the claims are on their
 * way and throws their failure, so ask only when the graph alone can't say.
 */
export function useEvidencePaths(): (ids: readonly string[]) => string[] {
  const read = useClaims();
  return (ids) => {
    const map = read.byId();
    return ids.flatMap((id) => map.get(id)?.evidence.flatMap((e) => (e.kind === "code" ? [e.path] : [])) ?? []);
  };
}

/** What a list of claims holds, from the graph's stubs: "2 claims · code ×3". Never waits. */
export function claimCount(m: Model, ids: readonly string[]): string {
  let code = 0;
  let description = 0;
  let issue = 0;
  let undetermined = 0;
  for (const id of ids) {
    const s = m.stubs.get(id);
    if (!s) continue;
    code += s.code;
    description += s.description;
    issue += s.issue;
    if (s.status === "undetermined") undetermined++;
  }
  const parts = [`${ids.length} ${ids.length === 1 ? "claim" : "claims"}`];
  if (code) parts.push(`code ×${code}`);
  if (description) parts.push(`description ×${description}`);
  if (issue) parts.push(`issue ×${issue}`);
  if (undetermined) parts.push(`${undetermined} undetermined`);
  return parts.join(" · ");
}

/**
 * A place's claims: each claim's text, one line, its evidence opening in place. In its own
 * boundary: a skeleton while the claims are on their way, "Couldn't load the evidence" with Retry
 * if they failed.
 */
export function ClaimList(props: { m: Model; ids: readonly string[] }) {
  return (
    <Show when={props.ids.length > 0}>
      <div {...stylex.attrs(s.place)} data-perf="claims">
        <Errored fallback={(err, reset) => <EvidenceFailure error={err()} reset={reset} />}>
          <Loading fallback={<Skeleton n={Math.min(props.ids.length, 3)} />}>
            <Claimed m={props.m} ids={props.ids} />
          </Loading>
        </Errored>
      </div>
    </Show>
  );
}

function Claimed(props: { m: Model; ids: readonly string[] }) {
  const read = useClaims();
  const list = () => {
    const map = read.byId();
    return props.ids.map((id) => map.get(id)).filter((c): c is Claim => c !== undefined);
  };
  return (
    <ul {...stylex.attrs(ui.list)}>
      <For each={list()}>{(c) => <ClaimItem m={props.m} c={c} />}</For>
    </ul>
  );
}

/** A claim, one line: a click or Enter opens its evidence in place below it. */
function ClaimItem(props: { m: Model; c: Claim }) {
  const undetermined = () => props.c.status === "undetermined";
  return (
    <li data-perf="claim" data-claim={props.c.id}>
      <Reveal
        perf="claim-row"
        line={
          <>
            <Show when={undetermined()}>
              <span {...stylex.attrs(s.undetermined)}>couldn't determine: </span>
            </Show>
            {props.c.text}{" "}
            <span {...stylex.attrs(ui.muted, ui.small)}>
              · {props.c.evidence.length} {props.c.evidence.length === 1 ? "source" : "sources"}
            </span>
          </>
        }
      >
        <Show when={props.c.lookedAt}>{(l) => <p {...stylex.attrs(ui.p, ui.muted, ui.small)}>Looked at: {l()}</p>}</Show>
        <EvidenceList m={props.m} list={props.c.evidence} backs={props.c.text} />
      </Reveal>
    </li>
  );
}

/** What a source box shows: one kind of source, or (`stated`) the claims only stated, with their quotes. */
export type SourceKind = "description" | "issue" | "code" | "stated";

/**
 * What a walk's source chip opens (#183), under the paragraph: for `description` or one issue
 * (`issue`, `owner/repo#N`), each quote with the claim it backs; for `code`, each claim with code
 * evidence and its lines, shown; for `stated`, each claim (all only stated) with its quotes. In
 * its own boundary, as `ClaimList`. Quotes from one source run under one "Quoted from" line;
 * `named` is a source (`description`, or an issue's `owner/repo#N`) the reader sees named already
 * (a conflict's side), which the quotes don't name again. `flat`: no box round it.
 */
export function SourceBox(props: { m: Model; ids: readonly string[]; kind: SourceKind; issue?: string; named?: string; flat?: boolean }) {
  return (
    <div {...stylex.attrs(s.place, !props.flat && s.box)} data-perf="source-box" data-kind={props.kind}>
      <Errored fallback={(err, reset) => <EvidenceFailure error={err()} reset={reset} />}>
        <Loading fallback={<Skeleton n={Math.min(props.ids.length, 3)} />}>
          <Sourced {...props} />
        </Loading>
      </Errored>
    </div>
  );
}

function Sourced(props: { m: Model; ids: readonly string[]; kind: SourceKind; issue?: string; named?: string }) {
  const read = useClaims();
  const claims = () => {
    const map = read.byId();
    return props.ids.map((id) => map.get(id)).filter((c): c is Claim => c !== undefined);
  };
  const matches = (e: Evidence) =>
    props.kind === "stated" ? e.kind !== "code" : e.kind === props.kind && (e.kind !== "issue" || props.issue === undefined || `${e.repo}#${e.number}`.toLowerCase() === props.issue.toLowerCase());
  const items = () => claims().flatMap((c) => c.evidence.filter(matches).map((e) => ({ c, e })));
  return (
    <Show
      when={props.kind === "code" || props.kind === "stated"}
      fallback={
        <ul {...stylex.attrs(ui.list)}>
          <For each={items()}>
            {(x, i) => (
              <li data-perf="source-quote" data-claim={x.c.id}>
                <EvidenceItem m={props.m} e={x.e} head={heads(items().map((y) => y.e), props.named)[i()]} backs={x.c.text} />
                <p {...stylex.attrs(ui.p, ui.small)}>
                  <span {...stylex.attrs(ui.muted)}>It backs: </span>
                  {x.c.text}
                </p>
              </li>
            )}
          </For>
        </ul>
      }
    >
      <ul {...stylex.attrs(ui.list)}>
        <For each={claims().filter((c) => c.evidence.some(matches))}>
          {(c) => (
            <li {...stylex.attrs(ui.stack)} data-perf="source-claim" data-claim={c.id}>
              <p {...stylex.attrs(ui.p)}>
                <Show when={c.status === "undetermined"}>
                  <span {...stylex.attrs(s.undetermined)}>couldn't determine: </span>
                </Show>
                {c.text}
              </p>
              <EvidenceList m={props.m} list={c.evidence.filter(matches)} backs={c.text} />
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

/** A quote's source as one key: `description`, or the issue's `owner/repo#N`, lower case. */
const sourceKey = (e: Evidence) => (e.kind === "issue" ? `${e.repo}#${e.number}`.toLowerCase() : e.kind);

/** Which of a run of evidence names its source: a quote whose source isn't `named` nor the one before's. */
function heads(list: readonly Evidence[], named?: string): boolean[] {
  return list.map((e, i) => e.kind === "code" || (sourceKey(e) !== named?.toLowerCase() && (i === 0 || sourceKey(list[i - 1]!) !== sourceKey(e))));
}

/** A claim's evidence: quotes from one source under one "Quoted from". */
function EvidenceList(props: { m: Model; list: readonly Evidence[]; backs: string }) {
  return <For each={props.list}>{(e, i) => <EvidenceItem m={props.m} e={e} head={heads(props.list)[i()]} backs={props.backs} />}</For>;
}

/**
 * One piece of evidence: code at its exact SHA, or a quote with its source (`head`: named above
 * it; else a quote under the one before's). Its note, unless it only says `backs`, the claim.
 */
function EvidenceItem(props: { m: Model; e: Evidence; head?: boolean; backs?: string }) {
  const g = props.m.g;
  return (
    <div {...stylex.attrs(s.evidence)} data-perf="evidence" data-kind={props.e.kind}>
      <Show when={props.e.kind === "code" && props.e} fallback={<Quote m={props.m} e={props.e} head={props.head ?? true} backs={props.backs} />}>
        {(code) => {
          const sha = () => (code().side === "base" ? g.mergeBase : g.headSha);
          const lines = () => code().snippet.split("\n");
          return (
            <>
              <div {...stylex.attrs(ui.row, ui.small)}>
                <span {...stylex.attrs(s.side)}>{code().side === "base" ? "before" : "after"}</span>
                <a
                  href={`${githubBlob(g.repo, sha(), code().path)}#L${code().start}-L${code().end}`}
                  target="_blank"
                  rel="noreferrer external"
                  {...stylex.attrs(ui.link, ui.mono)}
                  data-perf="evidence-link"
                >
                  {code().path}:{code().start}
                  {code().end !== code().start ? `–${code().end}` : ""} ↗
                </a>
                <span {...stylex.attrs(ui.muted)} data-perf="checked">
                  {g.snippets === "checked" ? "checked by the uploader's tool" : "not checked"}
                </span>
              </div>
              <Show when={code().note && !same(code().note!, props.backs)}>
                <p {...stylex.attrs(ui.p, ui.muted, ui.small)}>{code().note}</p>
              </Show>
              <pre {...stylex.attrs(s.pre)}>
                <For each={lines()}>
                  {(line, i) => (
                    <div {...stylex.attrs(s.line)}>
                      <span {...stylex.attrs(s.lineNo)} aria-hidden="true">
                        {code().start + i()}
                      </span>
                      {line}
                    </div>
                  )}
                </For>
              </pre>
            </>
          );
        }}
      </Show>
    </div>
  );
}

/** Whether a note says just what the claim says. */
const same = (note: string, claim?: string) => claim !== undefined && note.trim().replace(/[.\s]+$/, "").toLowerCase() === claim.trim().replace(/[.\s]+$/, "").toLowerCase();

function Quote(props: { m: Model; e: Evidence; head: boolean; backs?: string }) {
  const source = () => {
    const e = props.e;
    if (e.kind === "issue") return { text: `${e.repo}#${e.number}`, href: `https://github.com/${repoPath(e.repo)}/issues/${e.number}` };
    return { text: "the PR's description", href: undefined };
  };
  const quote = () => (props.e.kind === "code" ? "" : props.e.quote);
  return (
    <>
      <Show when={props.head}>
        <div {...stylex.attrs(ui.row, ui.small)} data-perf="quoted-from">
          <span {...stylex.attrs(ui.muted)}>Quoted from</span>
          <Show when={source().href} fallback={<span>{source().text}</span>}>
            {(href) => (
              <a href={href()} target="_blank" rel="noreferrer external" {...stylex.attrs(ui.link)}>
                {source().text} ↗
              </a>
            )}
          </Show>
        </div>
      </Show>
      <blockquote {...stylex.attrs(s.quote)}>{quote()}</blockquote>
      <Show when={props.e.note && !same(props.e.note, props.backs)}>
        <p {...stylex.attrs(ui.p, ui.muted, ui.small)}>{props.e.note}</p>
      </Show>
    </>
  );
}

/** While the claims are on their way: a line per claim, at most three. */
function Skeleton(props: { n: number }) {
  return (
    <div {...stylex.attrs(ui.stack)} aria-busy="true" data-perf="claims-loading">
      <For each={Array.from({ length: props.n }, (_, i) => i)}>{() => <div {...stylex.attrs(s.bone)} />}</For>
    </div>
  );
}

/**
 * The claims didn't load: Retry refetches the one file, which resets every place; so does a new
 * file (Show it's newer analysis).
 */
function EvidenceFailure(props: { error: unknown; reset: () => void }) {
  const read = useClaims();
  createEffect(read.attempt, (now, prev) => {
    if (prev !== undefined && now !== prev) props.reset();
  });
  return (
    <Failure error={props.error}>
      <p {...stylex.attrs(ui.p, ui.small, ui.muted)} role="alert" data-perf="claims-failed">
        Couldn't load the evidence ·{" "}
        <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} onClick={() => read.retry()}>
          Retry
        </button>
      </p>
    </Failure>
  );
}

const s = stylex.create({
  place: { marginTop: 2 },
  box: {
    padding: 8,
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    backgroundColor: colors.bgRaised,
    marginTop: 6,
  },
  undetermined: { color: colors.warn, fontWeight: 600 },
  evidence: { gap: 4, display: "flex", flexDirection: "column", marginBottom: 6 },
  side: {
    borderRadius: 4,
    paddingInline: 5,
    backgroundColor: colors.bgRaised,
    color: colors.muted,
    fontSize: 11,
  },
  pre: {
    margin: 0,
    borderColor: colors.line,
    borderRadius: 6,
    borderStyle: "solid",
    borderWidth: 1,
    paddingBlock: 6,
    backgroundColor: colors.bgRaised,
    fontFamily: fonts.mono,
    fontSize: 11.5,
    lineHeight: 1.5,
    overflowX: "auto",
  },
  line: { paddingInlineEnd: 8, whiteSpace: "pre" },
  lineNo: {
    paddingInline: 8,
    color: colors.muted,
    display: "inline-block",
    textAlign: "end",
    userSelect: "none",
    minWidth: 32,
  },
  quote: {
    margin: 0,
    paddingBlock: 2,
    borderInlineStartColor: colors.line,
    borderInlineStartStyle: "solid",
    borderInlineStartWidth: 3,
    lineHeight: 1.45,
    paddingInlineStart: 8,
    whiteSpace: "pre-wrap",
  },
  bone: { borderRadius: 4, backgroundColor: colors.hover, height: 14, width: "80%" },
});
