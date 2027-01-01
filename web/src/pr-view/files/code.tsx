// A line of code in its colours, as the server worked them out from the whole file
// (crates/code-kinds): its text, each run that has a kind an element, the rest plain.
import * as stylex from "@stylexjs/stylex";
import type { Element } from "solid-js";
import { cx } from "../../cx";
import { hl } from "../../md/tokens.stylex";

const k = stylex.create({
  attr: { color: hl.attr },
  comment: { color: hl.comment },
  keyword: { color: hl.keyword },
  number: { color: hl.number },
  string: { color: hl.string },
  title: { color: hl.title },
  type: { color: hl.type },
});
const ATTR = cx(k.attr);
const COMMENT = cx(k.comment);
const KEYWORD = cx(k.keyword);
const NUMBER = cx(k.number);
const STRING = cx(k.string);
const TITLE = cx(k.title);
const TYPE = cx(k.type);
/** A run of each kind, by the letter the server sends: one template each, so none keeps an effect. */
const RUN: Record<string, (text: string) => Element> = {
  a: (text) => <span class={ATTR}>{text}</span>,
  c: (text) => <span class={COMMENT}>{text}</span>,
  k: (text) => <span class={KEYWORD}>{text}</span>,
  n: (text) => <span class={NUMBER}>{text}</span>,
  s: (text) => <span class={STRING}>{text}</span>,
  t: (text) => <span class={TITLE}>{text}</span>,
  y: (text) => <span class={TYPE}>{text}</span>,
};

/** `text` in the colours of `word`, its runs: `3k1_9t`. What comes after the last is plain. */
export function codeOf(text: string | undefined, word: string | undefined): Element {
  if (!text || !word) return text;
  const out: Element[] = [];
  let at = 0;
  for (let i = 0; i < word.length; i++) {
    let long = 0;
    for (let c = word.charCodeAt(i) - 48; c >= 0 && c <= 9; c = word.charCodeAt(++i) - 48) long = long * 10 + c;
    const run = text.slice(at, (at += long));
    out.push(RUN[word[i]!]?.(run) ?? run);
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
