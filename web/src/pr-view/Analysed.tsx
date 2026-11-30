// "analysed at ‹short SHA›, ‹age›", how far behind, and Analyse again or the live run: the PR
// view's top bar (View.tsx) and the phone's View section (phone/Elements.tsx) both show it. The
// phone gets it from View.tsx as a prop, never importing it: a static import of anything in the
// view's chunk from the phone's (which the view loads) makes Rolldown split the view's chunk in
// two, a second request on every load of the view.
import * as stylex from "@stylexjs/stylex";
import { createSignal, onSettled, Show } from "solid-js";
import type { IssueDetail } from "../api";
import { AnalyseButton } from "../Analyse";
import type { Graph } from "../analysis";
import { ago, fullDate } from "../time";
import { ui } from "./ui";

export function Analysed(props: { graph: Graph; detail: IssueDetail }) {
  const [tick, setTick] = createSignal(0);
  onSettled(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  });
  // The detail's own summary says how far behind only for the analysis shown.
  const behind = () => {
    const a = props.detail.pr?.analysis;
    return a && a.id === props.graph.id ? a.behind : undefined;
  };
  return (
    <>
      <span {...stylex.attrs(ui.muted, ui.small, s.nowrap)} title={fullDate(props.graph.createdAt)} data-perf="view-analysed">
        analysed at <code {...stylex.attrs(ui.mono)}>{short(props.graph.headSha)}</code>, {(tick(), since(props.graph.createdAt))}
      </span>
      <Show when={behind() !== undefined && behind() !== "counting" && behind()}>
        {(b) => (
          <span {...stylex.attrs(ui.warnChip)} data-perf="view-behind" title={b() === "outdated" ? "The analysed head is no longer among the PR's commits" : "The PR has moved past the analysed head"}>
            {b() === "outdated" ? "outdated" : `${b()} ${b() === 1 ? "commit" : "commits"} behind`}
          </span>
        )}
      </Show>
      <AnalyseButton d={props.detail} inView />
    </>
  );
}

const short = (sha: string) => sha.slice(0, 7);

const since = (t: number) => {
  const a = ago(t);
  return a === "now" ? "just now" : `${a} ago`;
};

const s = stylex.create({
  nowrap: { whiteSpace: "nowrap" },
});
