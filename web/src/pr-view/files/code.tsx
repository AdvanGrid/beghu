// A line of code in its colours, as the server worked them out from the whole file
// (crates/code-kinds): its text, each run that has a kind an element, the rest plain.
import * as stylex from "@stylexjs/stylex";
import type { Element } from "solid-js";
import { cxMap } from "../../cx";
import { hl } from "../../md/tokens.stylex";

/** A run of each kind, by the letter the server sends. */
const k = stylex.create({
  a: { color: hl.attr },
  c: { color: hl.comment },
  k: { color: hl.keyword },
  n: { color: hl.number },
  s: { color: hl.string },
  t: { color: hl.title },
  y: { color: hl.type },
});
const RUN = cxMap(["a", "c", "k", "n", "s", "t", "y"], (letter) => [k[letter]]);

/** `text` in the colours of `word`, its runs: `3k1_9t`. What comes after the last is plain. */
export function codeOf(text: string | undefined, word: string | undefined): Element {
  if (!text || !word) return text;
  const out: Element[] = [];
  let at = 0;
  for (let i = 0; i < word.length; i++) {
    let long = 0;
    for (let c = word.charCodeAt(i) - 48; c >= 0 && c <= 9; c = word.charCodeAt(++i) - 48) long = long * 10 + c;
    const run = text.slice(at, (at += long));
    const letter = word[i] as keyof typeof RUN | "_";
    out.push(letter === "_" ? run : <span class={RUN[letter]}>{run}</span>);
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
