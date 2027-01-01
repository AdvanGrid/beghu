// What the view's shell (View.tsx) and its tabs' chunks share: where the view's ← goes, the
// history state each entry carries, a page's way out while there's nothing to show, and a chunk
// that didn't load.
import * as stylex from "@stylexjs/stylex";
import { Show, untrack } from "solid-js";
import { useLocation } from "@solidjs/router";
import { parseAt } from "../at";
import { Failure, reloadOnce } from "../Root";
import { ChunkFailed } from "../router";
import { colors, fonts } from "../tokens.stylex";

/** Whether an `analysis` push (`owner/name`, number) names the PR at `where`. */
export function names(where: string, repo: string, number: number): boolean {
  const p = parseAt(where);
  return p !== undefined && `${repo}#${number}`.toLowerCase() === `${p.owner}/${p.repo}#${p.number}`.toLowerCase();
}

/**
 * The view's history state: where its ← goes back to (the PR panel, with the list's view); the
 * entry's number (`step`) and how many entries it is from where the view opened (`depth`, the
 * phone's ← Back); and the run of steps it was made by, if it was (`stepping`: the next step of
 * the same run replaces it, nav.ts).
 */
export type Back = { back?: string; step?: number; depth?: number; stepping?: string };

/** The entries' numbers, which grow with time across the page's life and its reloads. */
let seq = Date.now();
export const nextStep = () => ++seq;

/** Where the view's ← goes: back to the PR's panel, with the list's view the reader came from. */
export function prHref(where: string, back: string | undefined): string {
  const pr = parseAt(where);
  return back ?? `/${pr?.owner}/${pr?.repo}/pull/${pr?.number}`;
}

/**
 * A phone's top bar while the view has nothing else to show (the graph or the phone's chunk
 * loading, or failing, or no analysis yet): the way out, "← #‹n›", as the phone's own bar has it.
 */
export function PhoneStub(props: { where: string }) {
  const location = useLocation<Back>();
  const n = () => parseAt(props.where)?.number;
  return (
    <header {...stylex.attrs(s.stub)} data-perf="phone-bar">
      <a href={prHref(props.where, location.state?.back)} {...stylex.attrs(s.back, s.stubBack)} aria-label={`Back to ${parseAt(props.where)?.repo}#${n()}`} data-perf="phone-pr">
        ← #{n()}
      </a>
    </header>
  );
}

/** Imports a chunk of the view's: one that doesn't load is a `ChunkFailed`, naming `what`. */
export const chunk =
  <T,>(what: string, load: () => Promise<T>) =>
  (): Promise<T> =>
    load().catch((e: unknown) => {
      throw new ChunkFailed(`can't load ${what}: ${String(e)}`);
    });

/**
 * A chunk of the view's (Path's, the phone's) didn't load: the URL reloads once (a deploy that
 * replaced the build is the usual cause), then it says so, with Retry.
 */
export function ChunkFailure(props: { what: string; perf: string; error: unknown; reset: () => void }) {
  const location = useLocation();
  const lost = untrack(() => props.error instanceof ChunkFailed);
  const reloading = lost && reloadOnce(location.pathname + location.search + location.hash);
  return (
    <Failure error={props.error}>
      <Show when={!reloading}>
        <div {...stylex.attrs(s.failed)} role="alert" data-perf={props.perf}>
          <p {...stylex.attrs(s.p)}>
            Couldn't load {props.what}
            {lost ? "; beghu may have been updated" : ""} ·{" "}
            <button type="button" {...stylex.attrs(s.retry)} onClick={() => props.reset()}>
              Retry
            </button>
          </p>
        </div>
      </Show>
    </Failure>
  );
}

const s = stylex.create({
  back: {
    textDecoration: { default: "none", ":hover": "underline" },
    color: colors.accent,
    flexShrink: 0,
    fontSize: 13,
    whiteSpace: "nowrap",
  },
  stub: {
    paddingInline: 12,
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    fontFamily: fonts.ui,
    borderBottomColor: colors.line,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    height: 44,
  },
  stubBack: { fontSize: 14 },
  failed: { padding: 24, color: colors.muted },
  p: { margin: 0, lineHeight: 1.5 },
  retry: {
    font: "inherit",
    padding: 0,
    borderWidth: 0,
    textDecoration: { default: "none", ":hover": "underline" },
    backgroundColor: "transparent",
    color: colors.accent,
    cursor: "pointer",
  },
});
