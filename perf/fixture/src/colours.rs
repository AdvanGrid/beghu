//! The files of the state PRs about colours: code in every language beghu colours ([`languages`]),
//! files at the largest size it parses ([`sizes`]), and files that take the parser more time or memory
//! than it gets ([`slow`], [`many_slow`]). All made up here, the same every time.

use crate::git::Edit;
use crate::kinds::{Change, below, file, source, word};
use std::fmt::Write as _;

/// The largest file beghu parses.
pub const LIMIT: usize = 4 << 20;
/// How many files of [`many_slow`] take too long.
const SLOW_FILES: usize = 24;

/// The code of each language's sample (`crates/code-kinds/samples`), and a change far down in it.
const SAMPLES: [(&str, &str, &str, &str); 19] = [
    sample(
        "sample.sh",
        include_str!("../../../crates/code-kinds/samples/sample.sh"),
        "rm -rf -- ",
        "rm -r -- ",
    ),
    sample(
        "sample.c",
        include_str!("../../../crates/code-kinds/samples/sample.c"),
        "case '\\0': goto done;",
        "case '\\n': goto done;",
    ),
    sample(
        "sample.cpp",
        include_str!("../../../crates/code-kinds/samples/sample.cpp"),
        "return !close(p.x);",
        "return !close(p.x + 1);",
    ),
    sample(
        "sample.css",
        include_str!("../../../crates/code-kinds/samples/sample.css"),
        "opacity 0.2s",
        "opacity 0.4s",
    ),
    sample(
        "sample.go",
        include_str!("../../../crates/code-kinds/samples/sample.go"),
        "for i := range 3 {",
        "for i := range 30 {",
    ),
    sample(
        "sample.html",
        include_str!("../../../crates/code-kinds/samples/sample.html"),
        "<input disabled value='1' />",
        "<input disabled value='2' />",
    ),
    sample(
        "sample.js",
        include_str!("../../../crates/code-kinds/samples/sample.js"),
        "delete node.parent;",
        "delete node.parent.parent;",
    ),
    sample(
        "sample.json",
        include_str!("../../../crates/code-kinds/samples/sample.json"),
        "\"nothing\": null",
        "\"nothing\": false",
    ),
    sample(
        "sample.lua",
        include_str!("../../../crates/code-kinds/samples/sample.lua"),
        "assert(Queue.new(1)",
        "assert(Queue.new(2)",
    ),
    sample(
        "sample.md",
        include_str!("../../../crates/code-kinds/samples/sample.md"),
        ">     1 // one",
        ">     2 // two",
    ),
    sample(
        "sample.php",
        include_str!("../../../crates/code-kinds/samples/sample.php"),
        "foreach ($this->parts as",
        "foreach ($this->parts() as",
    ),
    sample(
        "sample.py",
        include_str!("../../../crates/code-kinds/samples/sample.py"),
        "raise KeyError(MAX_ITEMS)",
        "raise KeyError(MAX_ITEMS + 1)",
    ),
    sample(
        "sample.rs",
        include_str!("../../../crates/code-kinds/samples/sample.rs"),
        "point!(1.0)",
        "point!(2.0)",
    ),
    sample(
        "sample.sql",
        include_str!("../../../crates/code-kinds/samples/sample.sql"),
        "SELECT n + 1;",
        "SELECT n + 2;",
    ),
    sample(
        "sample.toml",
        include_str!("../../../crates/code-kinds/samples/sample.toml"),
        "ratio = -0.5",
        "ratio = 0.5",
    ),
    sample(
        "sample.tsx",
        include_str!("../../../crates/code-kinds/samples/sample.tsx"),
        "<input type=\"text\" />",
        "<input type=\"search\" />",
    ),
    sample(
        "sample.ts",
        include_str!("../../../crates/code-kinds/samples/sample.ts"),
        "yield from + step;",
        "yield from - step;",
    ),
    sample(
        "sample.xml",
        include_str!("../../../crates/code-kinds/samples/sample.xml"),
        "fill=\"none\"",
        "fill=\"red\"",
    ),
    sample(
        "sample.yaml",
        include_str!("../../../crates/code-kinds/samples/sample.yaml"),
        "cargo test # not",
        "cargo nextest # not",
    ),
];

const fn sample(
    name: &'static str,
    text: &'static str,
    from: &'static str,
    to: &'static str,
) -> (&'static str, &'static str, &'static str, &'static str) {
    (name, text, from, to)
}

/// Files whose first change is inside a string of many lines: nothing near it says it isn't code. Each
/// has the string's lines at `{text}`.
const IN_STRINGS: [(&str, &str); 5] = [
    (
        "src/strings/report.rs",
        "pub fn report() -> &'static str {\n    r#\"\n{text}\"#\n}\n\npub fn after() -> u32 {\n    1\n}\n",
    ),
    (
        "src/strings/report.py",
        "def report():\n    return \"\"\"\n{text}\"\"\"\n\n\ndef after():\n    return 1\n",
    ),
    (
        "src/strings/report.ts",
        "export function report(): string {\n  return `\n{text}`;\n}\n\nexport function after(): number {\n  return 1;\n}\n",
    ),
    (
        "src/strings/report.go",
        "package strings\n\nfunc report() string {\n\treturn `\n{text}`\n}\n\nfunc after() int {\n\treturn 1\n}\n",
    ),
    (
        "src/strings/report.sh",
        "report() {\n  cat <<'EOF'\n{text}EOF\n}\n\nafter() {\n  return 1\n}\n",
    ),
];

fn in_string(new: bool) -> String {
    let mut out = String::new();
    for k in 0..16 {
        let _ = match new && k == 9 {
            true => writeln!(out, "  if true return {k} // {} now", word(k)),
            false => writeln!(out, "  if true return {k} // {}", word(k)),
        };
    }
    out
}

/// Code in every language, files whose first change is inside a string, and a Dockerfile, which has no
/// kinds.
pub fn languages() -> Change {
    let all = |new: bool| -> Vec<Edit> {
        let samples = SAMPLES.iter().map(|(name, text, from, to)| {
            assert!(text.contains(from), "{name} has no {from}");
            let text = if new {
                text.replacen(from, to, 1)
            } else {
                (*text).into()
            };
            file(&format!("src/samples/{name}"), text)
        });
        let strings = IN_STRINGS
            .iter()
            .map(|(path, text)| file(path, text.replace("{text}", &in_string(new))));
        let port = if new { 8_081 } else { 8_080 };
        let docker = format!(
            "FROM rust:1.98 AS build\nWORKDIR /src\nCOPY . .\nRUN cargo build --release\n\nFROM debian:stable-slim\nCOPY --from=build /src/target/release/app /app\nENV PORT=\"{port}\"\nCMD [\"/app\"]\n"
        );
        samples
            .chain(strings)
            .chain([file("Dockerfile", docker)])
            .collect()
    };
    Change {
        before: all(false),
        after: all(true),
    }
}

/// SQL of `bytes` bytes, with one line changed near its end.
fn sql(seed: u64, bytes: usize, new: bool) -> String {
    let mut out = String::with_capacity(bytes);
    for k in 0u64.. {
        let s = |n: u64| (seed + k) * 16 + n;
        let line = match k % 40 {
            0 => format!("INSERT INTO readings (id, station, kind, value, at) VALUES -- {k}\n"),
            39 => format!("  ({k}, 'last', NULL, 0, now());\n"),
            _ => format!(
                "  ({k}, '{}-{}', '{}', {}.{:03}, '2026-{:02}-{:02}'),\n",
                word(s(1)),
                below(s(2), 9_999),
                word(s(3)),
                below(s(4), 10_000),
                below(s(5), 1_000),
                1 + below(s(6), 12),
                1 + below(s(7), 28),
            ),
        };
        // What's left goes to one comment.
        if out.len() + line.len() + 120 > bytes {
            break;
        }
        out += &line;
    }
    out += match new {
        true => "SELECT count(*) FROM readings WHERE value > 9;\n",
        false => "SELECT count(*) FROM readings WHERE value > 1;\n",
    };
    let left = bytes - out.len() - 4;
    out + "-- " + &"=".repeat(left) + "\n"
}

/// SQL at the largest size beghu parses, and one byte over it, behind a small file with more changes:
/// the first screen is without them.
pub fn sizes() -> Change {
    let both = |new| {
        [
            file("db/seeds/readings.sql", sql(1, LIMIT, new)),
            file("db/seeds/stations.sql", sql(2, LIMIT + 1, new)),
        ]
    };
    Change {
        before: both(false).into(),
        after: [file("src/seeds/seeds.ts", source("seeds", 60))]
            .into_iter()
            .chain(both(true))
            .collect(),
    }
}

/// HTML where Lua should be: at each tag the parser goes back over what it skipped to find a way to
/// go on. It takes far longer than beghu gives a file, on any machine, and next to no memory.
pub fn tags(k: usize, lines: usize) -> String {
    format!(
        "local nest{k} =\n{}",
        format!("{}\n", "<a>".repeat(27)).repeat(lines)
    )
}

/// Brackets that never close: the parser keeps each open to the end, in more memory than beghu gives
/// a file of this size.
fn brackets(new: bool) -> String {
    let first = if new { "// Deeper now." } else { "// Deep." };
    let lines = format!("{}\n", "(".repeat(80)).repeat(1_500);
    format!("{first}\nexport const deep =\n{lines}")
}

/// Files the parser gives up on, one for its time and one for its memory, and a large one it doesn't.
pub fn slow() -> Change {
    let rows = |new: bool| -> String {
        let row = |k: u64| {
            let n = if new && k == 9_000 {
                1
            } else {
                below(k, 9_999)
            };
            format!(
                "  {{ \"id\": {k}, \"name\": \"{}-{n}\", \"at\": [{}, null, true] }},\n",
                word(k),
                below(k + 7, 99)
            )
        };
        let rows: String = (0..20_000).map(row).collect();
        format!("[\n{rows}  {{}}\n]\n")
    };
    let nest = |new: bool| {
        let first = if new { "-- Longer now." } else { "-- Long." };
        format!("{first}\n{}", tags(0, 14_000))
    };
    let both = |new| {
        [
            file("src/generated/deep.ts", brackets(new)),
            file("src/generated/nest.lua", nest(new)),
            file("src/generated/rows.json", rows(new)),
        ]
    };
    Change {
        before: both(false).into(),
        after: [file("src/reader/reader.ts", source("reader", 30))]
            .into_iter()
            .chain(both(true))
            .collect(),
    }
}

/// Many files that take the parser all of its time, all new.
pub fn many_slow() -> Change {
    let nests =
        (0..SLOW_FILES).map(|k| file(&format!("src/generated/nest-{k:02}.lua"), tags(k, 1_500)));
    Change {
        before: Vec::new(),
        after: [file("src/reader/reader.ts", source("reader", 30))]
            .into_iter()
            .chain(nests)
            .collect(),
    }
}
