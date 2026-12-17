// PROTOTYPE (#241). A highlight worker: fetches one side of a file whole, runs highlight.js and
// beghu's reader (md/hljs.ts, unchanged), and sends back each line's runs of (kind, length) as
// transferred Int32Arrays. The languages are the ones PR 191 needs, loaded up front.
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { type Kind, type Piece, pieces, splitLines } from "../../../md/hljs";

for (const [n, l] of Object.entries({ bash, css, go, ini, javascript, json, markdown, python, rust, sql, typescript, xml, yaml })) hljs.registerLanguage(n, l);
const KIND: Record<Kind, number> = { attr: 0, comment: 1, keyword: 2, number: 3, string: 4, title: 5, type: 6 };

self.onmessage = async (e: MessageEvent<{ i: number; side: string; url: string; lang: string }>) => {
  const { i, side, url, lang } = e.data;
  const t = performance.now();
  try {
    const text = await (await fetch(url)).text();
    const read = pieces(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value);
    if (!read) throw new Error("unreadable");
    const lines = splitLines(read);
    const start = new Int32Array(lines.length + 1);
    const runs: number[] = [];
    let ls = 0;
    const walk = (ps: Piece[], kind: number) => {
      for (const p of ps) {
        if (typeof p === "string") {
          // Neighbouring text of one kind is one run.
          if (runs.length > ls && runs[runs.length - 2] === kind) runs[runs.length - 1] = runs[runs.length - 1]! + p.length;
          else runs.push(kind, p.length);
        } else walk(p.children, p.kind ? KIND[p.kind] : kind);
      }
    };
    lines.forEach((l, n) => {
      start[n] = ls = runs.length;
      walk(l, -1);
    });
    start[lines.length] = runs.length;
    const r = Int32Array.from(runs);
    (self as unknown as Worker).postMessage({ i, side, start, runs: r, ms: performance.now() - t }, [start.buffer, r.buffer]);
  } catch {
    (self as unknown as Worker).postMessage({ i, side, ms: performance.now() - t });
  }
};
