# Marking code's kinds on the server with tree-sitter

Research date: 2026-12-28, for wayfinder ticket #251. It follows
[`diff-drawing.md`](diff-drawing.md) (#230), which measured highlight.js in the browser. #242
agreed in principle that the server parses each side of a file whole with tree-sitter and sends
runs of (kind, length) per row. This note checks that.

"Measured" means observed here. **The host was loaded** (load average 23 to 56 on 32 cores), so
absolute times are inflated. Compare the columns, which ran at the same load.

## Answers

1. **tree-sitter is fast enough.** Both sides of PR 191 (443 files with a grammar, 12.0 MB) took
   5.1 s on one thread, a file 5 ms at p50, 45 ms at p95 and 297 ms at worst. highlight.js takes
   0.62 MB/s on the same files and host, tree-sitter 2.3 MB/s: 3.8 times faster.
2. **It can replace highlight.js, but not with the grammars' queries as shipped.** beghu needs
   its own query file per language, started from the grammar's. The shipped ones disagree on
   which pattern wins on a node, and three faults showed up at once (below).
3. **A cap is still needed, for memory and for the worst cases, not for speed.** Peak memory
   is 50 times the file's size or more, and the query step took 21 s on 100 KB of nested brackets.
   Proposed: files over 2 MB stay plain, and each file gets 1 s for parsing and querying
   together, after which it stays plain.
4. **Coverage is 92% of changed lines** and 88% of changed text files across the organization's
   repos, with 19 grammars.
5. **Posts' code blocks can move to the same kinds**, so highlight.js leaves the browser.
6. **The costs are** about 29 MB of binary, 28 crates that cargo-vet hasn't seen, and about
   10,000 lines of hand-written C scanners parsing untrusted files inside the server.

## Speed

`tree-sitter` 0.27.3, release build, one thread. "Own painter" is the harness's: one query per
file, captures painted onto a byte array. "Crate" is `tree-sitter-highlight`, with its
configurations built once. Both sides of PR 191, best of 3:

| Language | Files | MB | Parse ms | Query ms | Own painter MB/s | Crate MB/s | highlight.js MB/s |
|---|---|---|---|---|---|---|---|
| JSON | 29 | 5.35 | 664 | 594 | 4.3 | 3.4 | 0.55 |
| Rust | 152 | 3.49 | 994 | 853 | 1.9 | 0.93 | 0.99 |
| TypeScript | 126 | 1.72 | 490 | 490 | 1.8 | 1.3 | 0.46 |
| TSX | 42 | 0.91 | 269 | 275 | 1.7 | 1.2 | 0.49 |
| Markdown | 7 | 0.15 | 80 | 250 | 0.44 | 1.0 | 1.5 |
| SQL | 42 | 0.15 | 65 | 20 | 1.7 | 1.3 | 1.2 |
| TOML | 21 | 0.11 | 12 | 9 | 5.0 | 4.4 | 1.4 |
| All | 443 | 11.95 | 2,597 | 2,500 | 2.3 | 1.5 | 0.62 |

- **Writing our own painter pays.** The crate is a third slower, and it has no time limit on the
  query step.
- **Markdown is the slow one**: the harness runs the inline grammar once per block. Markdown is
  5% of changed lines.
- **Loading the queries costs about 0.5 s once a process** (SQL 105 ms, TSX, PHP and C++ about
  70 ms each). Compile each on first use.
- **A typical PR** (recent beghu merges, median about 0.24 MB of files) takes about 150 ms in
  all, the 90th percentile 1.4 s, the largest 5.3 s.
- **A first screen** (4 neighbouring files of PR 191, both sides) takes 42 ms at p50, 291 ms at
  p95 and 753 ms at worst, one after another. With a thread a file it is 24, 149 and 445 ms.

## The cap

Painting each input on its own, one thread:

| Input | Size | Parse | Query | Peak memory |
|---|---|---|---|---|
| JSON fixture, a million lines | 17.6 MB | 7.7 s | 7.3 s | 875 MB |
| SQL dump, long lines | 31 MB | stopped at 10 s | | 1.6 GB |
| SQL | 2 MB | 1.4 s | 1.0 s | 207 MB |
| Rust | 2 MB | 0.7 s | 0.7 s | 106 MB |
| Minified JavaScript, one line | 1 MB | 1.1 s | 1.2 s | 124 MB |
| Random characters as TypeScript | 1 MB | 9.6 s | 1.6 s | 213 MB |
| 100,000 `[` as JSON, or `(` as TypeScript | 0.1 MB | under 0.1 s | **21 s** | 54 MB |
| Broken emphasis and links as Markdown | 0.1 MB | 0.1 s | **10 s** | 128 MB |
| A line of 163 KB | 0.2 MB | 0.1 s | 0.1 s | 37 MB |

- **Both steps take a progress callback** (`ParseOptions`, `QueryCursorOptions`). With a 1 s
  limit, the nested brackets stopped at 1.2 s. One deadline must cover both.
- **2 MB is above every real file seen**: the largest in these PRs is 1.2 MB and 39,288 lines,
  which took 0.3 s.
- **Parse large files one at a time**, so memory doesn't add up (say over 256 KB).
- **Long lines don't slow parsing.** Keep the browser's old rule for drawing: a line over 2,000
  characters gets no runs.
- **A file that hits either limit is stored as plain** under the kinds version, so it isn't
  retried until the version changes.

## Coverage

Counted from the files of up to 300 recent PRs in each of the 24 repos that have PRs (941 PRs,
10,455 files, 1.36 M changed lines; at most 100 files a PR). Images and fonts are left out.

| | Covered | Of | |
|---|---|---|---|
| Files | 8,800 | 10,001 | 88.0% |
| Changed lines | 1,250,812 | 1,356,247 | 92.2% |

- **By changed lines:** SQL 22%, JSON 15%, Go 13%, TypeScript 10%, Python 7%, Rust 7%, TSX 6%,
  Markdown 5%, PHP 3%. SQL and JSON are mostly large data files.
- **Plain:** gettext `.po` (32k lines), files with no extension (29k), lock files (23k), `.tpl`
  (6k), `.txt`, `.patch`, `.sum`, `.astro`. A lock file that is TOML or YAML by another name
  can be mapped by name (not done here).
- **A file with no grammar is plain text**, as in the browser today.

The 19 grammar crates, all MIT, all loading on tree-sitter 0.27 (ABI 14 or 15): `rust`,
`typescript` (and TSX), `javascript` (and JSX), `json`, `yaml`, `toml-ng`, `sequel` (SQL),
`bash`, `go`, `css`, `html`, `python`, `php`, `containerfile`, `xml`, `lua`, `c`, `cpp`, `md`.

**Injections:**
- **JSX** is in the TSX and JavaScript grammars.
- **Fenced code in Markdown** takes each fence's grammar. The harness does this.
- **HTML's scripts and styles, and PHP's HTML**, need injections too. The harness's painter
  doesn't run them, and their cost isn't measured.
- **SQL in strings** is in no grammar's injections, and highlight.js doesn't do it today either.
  Leave it.

## Kinds

The seven of `web/src/md/tokens.stylex.ts` are enough. Capture names map by their first part:

| Kind | Captures |
|---|---|
| `attr` | `attribute`, `property`, `field`, `variable.parameter`, `string.special.key` |
| `comment` | `comment` |
| `keyword` | `keyword`, `conditional`, `repeat`, `include`, `exception`, `storageclass`, `tag` |
| `number` | `number`, `float`, `boolean`, `constant`, `variable.builtin` |
| `string` | `string`, `character`, `escape` |
| `title` | `function`, `constructor`, `method`, `label`, `markup.heading` |
| `type` | `type`, `module`, `namespace` |
| none | `embedded`, `punctuation`, `operator`, `variable`, `spell` (ignored, not "none") |

**Faults in the shipped queries**, each fixed in the harness:
- **Which pattern wins differs.** `tree-sitter-highlight` takes the last pattern on a node.
  Go's query is written for the first, so under that rule function names go plain. TypeScript's
  patterns must also come after JavaScript's.
- **JSON keys come out as strings**, since `(string)` follows the key pattern.
- **SQL comments go plain**, since they are captured `@comment @spell`.

TSX function names still go plain in a sample, so expect more. Each query file wants a test with
a sample of its language.

**Against highlight.js**, the share of non-blank characters of PR 191's new files with the same
kind, and, where both colour one, the same colour:

| Language | Same | Same colour where both colour |
|---|---|---|
| JSON | 99.8% | 99.8% |
| YAML | 97.4% | 99.8% |
| TypeScript | 94.6% | 97.2% |
| Go | 74.9% | 93.8% |
| Rust | 84.5% | 93.0% |
| TSX | 81.2% | 89.4% |
| SQL | 72.4% | 98.0% |
| Bash | 72.5% | 79.6% |
| TOML | 68.5% | 73.7% |
| Markdown | 80.2% | (highlight.js colours little) |

Side by side they look like the same theme. The differences are choices to make in the queries:
tree-sitter also colours function calls, fields and properties, and Rust attributes, and it
leaves the inside of `${…}` as code where highlight.js paints it as string.

## Wire and storage

- **Per blob:** for each line a run count, then a varint a run holding kind and length, with
  lengths in UTF-16 units so the browser can slice with them.
- **Stored:** PR 191's 443 blobs are 1.57 MB of runs, 645 KB after zstd level 3 (5% of the
  source). Packing and compressing took 160 ms.
- **On the wire:** the new side's runs are 336 KB brotli, against 304 KB for highlight.js's
  (10% more).

## Posts

- **The server can do it.** `md-ast` is only used by the server, and a fence already arrives as
  `pre` > `code` with its language.
- **Wire form:** an attribute on the `code` element, `k`, holding the block's runs as one short
  string (say `12k3_5s`: a length, then a letter for the kind). The text stays one string, so
  copying, search marks and diff mode's word marks see what they see now.
- **The server cost is small.** Of 268 fenced blocks in the organization's issues and PRs,
  130 name a language that gets colour today.
- **Languages in use:** bash and sh (78), YAML, Go, SQL, TypeScript, CSV, diff, env, PromQL,
  TSX, TOML, Rust, Markdown, INI, JSONC. diff and INI have grammar crates that aren't in the list
  above (`tree-sitter-diff`, `tree-sitter-ini`).
- **What is lost:** highlight.js knows about 35 languages. A label with no grammar goes plain.
- **What is gained:** one highlighter, the same colours in posts and diffs, no recolouring after
  a post is drawn, and highlight.js and its language chunks leave the web build (core 8.6 KB
  gzipped, plus 0.3 to 4.4 KB a language).
- **highlight.js also colours the PR view's evidence snippets** (`claims.tsx`). Those come from
  the analysis, which is compressed at upload and served as stored, so their kinds must be added
  at upload, or highlight.js stays for them.

## Cost

- **Build:** a clean release build of the harness with all 19 grammars took 75 s with `-j8` on
  the loaded host. CI caches it afterwards. A C compiler is already needed for SQLite.
- **Binary:** the harness is 30 MB, 29 MB stripped, nearly all of it grammar tables. SQL's is
  the largest (13 MB of the objects), then C++ (3.3 MB) and TypeScript (2.8 MB). Not measured
  against the server's binary.
- **New crates:** the grammars, `tree-sitter`, `tree-sitter-language`, `streaming-iterator`,
  `regex` and its three, plus newer `cc` and `find-msvc-tools`. All their licences pass `cargo deny`.
- **cargo-vet:** none of the 28 has an audit in the imported sets. Most of their bulk is
  generated tables. The hand-written part is the scanners.
- **Untrusted input:** 16 of the 19 grammars have hand-written C scanners, about 10,000 lines
  (YAML 2,242, Markdown 2,081, Bash 1,217). They would parse any file of a PR, a stranger's
  included, in the process that holds tokens. A time limit doesn't guard against a memory-safety
  bug. Running the parsers in a separate process, or as WebAssembly, would; neither is measured
  here.
- **On `main`, `cargo deny` already fails** on RUSTSEC-2026-0716 in `ammonia` 4.2.5 (yanked
  too). That isn't caused by this.

## Method

The harness is in a scratch directory, not the repo.

1. **Data.** Both sides of every text file in PR 191 (`82790b6e..41a21f65`) and in the last 60
   merges on `main`, read with `git cat-file` from this clone.
2. **Painter.** A Rust binary: parse, run the highlight query with `QueryCursor`, sort captures
   by start, then length, then pattern, keep one a node, paint a byte array, then cut into runs.
   Markdown runs the block grammar, the inline one on each `inline` node, and each fence's own.
3. **highlight.js** 11.12.0 through `web/src/md/hljs.ts` (`pieces`, `splitLines`), under Node.
4. **Comparison.** Character by character over the new side of PR 191, white space left out.
5. **Hostile inputs** are made up: repeated real code, random characters, repeated brackets.
6. **Counts.** `gh api graphql` over the organization's repos: extensions, changed lines and
   fence labels only.
