// Reading highlight.js's output (hljs.ts) under hostile input. An allowed exception to testing
// through public seams (AGENTS.md): highlight.js only ever hands the reader its own escaped
// output, so no fixture or browser path can feed it markup to refuse. `npm run test:lint`. And
// cutting that output into lines (`splitLines`) where a span runs over a newline: the browser
// suite shows one recorded snippet, never a multi-line string, a comment over a blank line or a
// nested `${}`, so those run here, on highlight.js's own output.
import assert from "node:assert/strict";
import { it } from "node:test";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import { kindOf, pieces, splitLines, type Kind, type Piece } from "./hljs.ts";

hljs.registerLanguage("javascript", javascript);

/** The text a reading shows, spans dropped. */
const text = (list: Piece[]): string => list.map((p) => (typeof p === "string" ? p : text(p.children))).join("");

it("reads highlight.js's spans and entities as coloured text", () => {
  const read = pieces('<span class="hljs-keyword">fn</span> a &lt; b &amp;&amp; <span class="hljs-string">&quot;x&#x27;&gt;</span>');
  assert.ok(read);
  assert.equal(text(read), "fn a < b && \"x'>");
  assert.deepEqual(read[0], { kind: "keyword", children: ["fn"] });
});

it("refuses anything but text and class-only spans", () => {
  for (const html of [
    "<img src=x onerror=alert(1)>",
    '<img src="x" onerror="alert(1)">',
    "</span><script>alert(1)</script>",
    '<span class="hljs-keyword"></span><script>alert(1)</script>',
    '<span class="hljs-keyword" onclick="alert(1)">fn</span>',
    '<span style="color: red">fn</span>',
    '<span class="hljs-keyword"onmouseover="alert(1)">fn</span>',
    '<span class="hljs-keyword" >fn</span>',
    "<SPAN class=\"hljs-keyword\">fn</SPAN>",
    '<a href="javascript:alert(1)">x</a>',
  ]) {
    assert.equal(pieces(html), undefined, html);
  }
});

it("refuses unbalanced spans", () => {
  assert.equal(pieces("a</span>b"), undefined);
  assert.equal(pieces('<span class="hljs-string">a'), undefined);
  assert.equal(pieces('<span class="hljs-string">a</span></span>'), undefined);
});

it("refuses entities highlight.js never writes", () => {
  for (const html of ["&nbsp;", "&#60;script&#62;", "&#x3c;", "&lt", "a & b", "&amp"]) {
    assert.equal(pieces(html), undefined, html);
  }
});

it("keeps a span with a class it doesn't know as plain text", () => {
  assert.deepEqual(pieces('<span class="evil x">a</span>'), [{ kind: undefined, children: ["a"] }]);
});

it("colours only highlight.js's own scopes", () => {
  assert.equal(kindOf("hljs-keyword"), "keyword");
  assert.equal(kindOf("hljs-title function_"), "title");
  assert.equal(kindOf("hljs-title class_"), "type");
  assert.equal(kindOf("hljs-variable language_"), "number");
  assert.equal(kindOf("hljs-variable"), undefined);
  assert.equal(kindOf("keyword"), undefined);
  assert.equal(kindOf("x hljs-keyword"), undefined);
  assert.equal(kindOf(""), undefined);
  for (const inherited of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(kindOf(`hljs-${inherited}`), undefined, inherited);
  }
});

/** `code` coloured as JavaScript and cut into lines. */
function lines(code: string): Piece[][] {
  const read = pieces(hljs.highlight(code, { language: "javascript" }).value);
  assert.ok(read);
  const out = splitLines(read);
  // Every line holds its own text, and nothing else.
  assert.deepEqual(out.map(text), code.split("\n"));
  return out;
}

/** The kinds of the spans a line opens inside, outermost first (a reopened span leads its line). */
function opening(line: Piece[]): (Kind | undefined)[] {
  const first = line[0];
  return first === undefined || typeof first === "string" ? [] : [first.kind, ...opening(first.children)];
}

it("cuts a multi-line template literal into lines, the string reopened on the next", () => {
  const out = lines("const s = `one\ntwo`;");
  assert.deepEqual(opening(out[0]!), ["keyword"]);
  assert.deepEqual(out[1], [{ kind: "string", children: ["two`"] }, ";"]);
});

it("keeps a block comment's blank line inside the comment, and closes it where the comment ends", () => {
  const out = lines("/* a\n\n   b */\nx = 1;");
  assert.equal(out.length, 4);
  assert.deepEqual(out[1], [{ kind: "comment", children: [] }]);
  assert.deepEqual(out[2], [{ kind: "comment", children: ["   b */"] }]);
  assert.deepEqual(opening(out[3]!), []);
});

it("reopens every span a newline cuts inside a nested ${}, in order", () => {
  const out = lines("const s = `a ${f(`b\n${c}`)} d`;");
  // The outer string, its substitution (a span with no colour of its own) and the inner string
  // are all open across the newline; `${c}`, the inner string's own substitution, starts it.
  assert.equal(kindOf("hljs-subst"), undefined);
  assert.deepEqual(opening(out[1]!), ["string", undefined, "string", undefined]);
  assert.deepEqual(out[0]!.at(-1), { kind: "string", children: ["`a ", { kind: undefined, children: ["${f(", { kind: "string", children: ["`b"] }] }] });
  assert.equal(text(out[1]!), "${c}`)} d`;");
});
