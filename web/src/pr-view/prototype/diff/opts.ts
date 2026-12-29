// PROTOTYPE (#253). Which candidate is on for each question, in the URL (`?dv=abbaa`, in the order
// of QUESTIONS) and for the tab, and what the reader opened in each file.
import { createSignal } from "solid-js";
import type { Case, Open, Opts, Question } from "./rows";

export const QUESTIONS: Question[] = ["expand", "words", "space", "image", "move"];
export const TITLE: Record<Question, string> = { expand: "Unchanged lines", words: "Changed words", space: "Whitespace", image: "Images", move: "Moved code and files" };
export type Letter = "a" | "b" | "c" | "d";
export const CANDIDATES: Record<Question, [Letter, string, string][]> = {
  expand: [
    ["a", "20 at a time", "Arrows open 20 more lines up or down, or all of them."],
    ["b", "All at once", "One press opens the whole gap, another closes it."],
    ["c", "To the function", "Opens as far as the function around the change starts or ends, by name."],
  ],
  words: [
    ["a", "Line by line", "GitHub's way: only when as many lines were added as removed, first with first."],
    ["b", "Lines that match", "Each removed line is compared with the added line most like it. Side by side, they sit opposite each other."],
    ["c", "Across lines", "The whole change is compared at once, so a line broken in three shows only what's new."],
    ["d", "Not marked", "Only whole lines are tinted."],
  ],
  space: [
    ["a", "One quiet row", "Always: a line that's only re-indented is one uncoloured row, its new space tinted."],
    ["b", "A Hide switch", "Your own choice, for every file: those lines count as unchanged and fold away."],
    ["c", "As any change", "Red and green, like the rest."],
  ],
  image: [
    ["a", "Side by side", "Before and after, next to each other."],
    ["b", "Slider", "One on the other, a line to drag between them."],
    ["c", "Flip and outline", "One picture that flips between before and after, what changed outlined."],
  ],
  move: [
    ["a", "Not marked", "Removed in one place and added in the other."],
    ["b", "Marked in both", "Both places are blue and lead to each other. Edits inside stay red and green."],
    ["c", "Folded where it left", "As B, but the place it left is one row."],
  ],
};
const start = (): Record<Question, Letter> => {
  const v = new URLSearchParams(location.search).get("dv") ?? sessionStorage.getItem("proto.dv") ?? "";
  return Object.fromEntries(QUESTIONS.map((q, i) => [q, (CANDIDATES[q].some(([l]) => l === v[i]) ? v[i] : "a") as Letter])) as Record<Question, Letter>;
};
const [picks, setPicks] = createSignal(start());
export { picks };
export function pick(q: Question, l: Letter) {
  const next = { ...picks(), [q]: l };
  setPicks(next);
  const v = QUESTIONS.map((x) => next[x]).join("");
  sessionStorage.setItem("proto.dv", v);
  const u = new URL(location.href);
  u.searchParams.set("dv", v);
  history.replaceState(history.state, "", u);
}
export const step = (q: Question, d: 1 | -1) => {
  const l = CANDIDATES[q], i = l.findIndex(([x]) => x === picks()[q]);
  pick(q, l[(i + d + l.length) % l.length]![0]);
};
/** Whitespace B's switch: a person's own, for every file. */
const [hideSpace, setHideSpace] = createSignal(true);
export { hideSpace, setHideSpace };
export const optsNow = (): Opts => ({
  expand: picks().expand as Opts["expand"],
  words: picks().words,
  space: picks().space === "a" ? "quiet" : picks().space === "b" && hideSpace() ? "hide" : "show",
  move: picks().move as Opts["move"],
});

/** What's open in each file stays open until the page is reloaded. */
const opened = new Map<string, Open>();
export const openIn = (path: string): Open => {
  let o = opened.get(path);
  if (!o) opened.set(path, (o = { gaps: new Map(), moves: new Set() }));
  return o;
};
export const isDiffProto = () => new URLSearchParams(location.search).get("files") === "d";
let cases: Promise<Case[]> | undefined;
export const loadCases = () => (cases ??= fetch("/proto-files/cases/cases.json").then((r) => r.json() as Promise<Case[]>));
