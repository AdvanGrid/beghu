//! The files of two state PRs, each as it was and as it is: one of every kind a PR's file can be
//! ([`kinds`]), and one of 17.6 MB ([`huge`]). All made up here, the same every time.

use crate::git::Edit;
use crate::splitmix;
use std::fmt::Write as _;

/// What the PR's base has, and what the PR makes of it.
pub struct Change {
    pub before: Vec<Edit>,
    pub after: Vec<Edit>,
}

/// More changed lines than beghu draws: this many of `data/prices/prices.csv` are replaced.
pub const REPLACED: usize = 30_500;
/// The unchanged lines in the middle of `src/settings.ts`: more than one request brings.
pub const LONG_GAP: usize = 2_500;
/// How long the long line of `src/lib/words.json` is.
pub const LONG_LINE: usize = 5_000;

pub(crate) fn file(path: &str, bytes: impl Into<Vec<u8>>) -> Edit {
    Edit::Bytes {
        path: path.into(),
        mode: "100644",
        bytes: bytes.into(),
    }
}

pub(crate) fn below(seed: u64, n: u64) -> u64 {
    splitmix(seed) % n
}

const WORDS: [&str; 12] = [
    "alpha", "bravo", "carbon", "delta", "ember", "falcon", "grid", "hydro", "island", "joule",
    "kelvin", "lumen",
];

pub(crate) fn word(seed: u64) -> &'static str {
    WORDS[below(seed, WORDS.len() as u64) as usize]
}

/// Bytes no text has, as a PNG starts.
fn picture(seed: u64, len: usize) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    out.extend((0..len as u64).map(|k| splitmix(seed * 1_000_000 + k) as u8));
    out
}

fn pointer(seed: u64, size: u64) -> String {
    let hash: String = (0..4)
        .map(|k| format!("{:016x}", splitmix(seed + k)))
        .collect();
    format!("version https://git-lfs.github.com/spec/v1\noid sha256:{hash}\nsize {size}\n")
}

/// `src/settings.ts`: changes in its first lines, close together, and far down, past a long gap.
fn settings(new: bool) -> String {
    let mut out = String::from("// Settings, one a line.\nexport const settings = {\n");
    let value = |k: usize| match new && [10, 14, 24, 2_600].contains(&k) {
        true => format!("  setting{k}: \"{} now\",\n", word(k as u64)),
        false => format!("  setting{k}: {},\n", below(k as u64, 900)),
    };
    for k in 0..LONG_GAP + 200 {
        out += &value(k);
        if new && k == 40 {
            out += "  // Added in the middle.\n  extra: true,\n";
        }
    }
    out + "};\n"
}

pub(crate) fn source(name: &str, functions: u64) -> String {
    let mut out = format!("// {name}\n");
    for k in 0..functions {
        let (a, b) = (word(k * 7 + functions), word(k * 11 + 3));
        let _ = write!(
            out,
            "\nexport function {a}{k}(rows: {b}[]) {{\n  const {b} = rows.filter((r) => r.{a} > {});\n  return {b}.length;\n}}\n",
            below(k, 90)
        );
    }
    out
}

/// One of each kind of file. `submodule` is two commits of any repo, for the submodule.
pub fn kinds(submodule: [&str; 2]) -> Change {
    let prices = |new: bool| -> String {
        let line = |k: usize| {
            let seed = k as u64 + if new && k < REPLACED { 1 << 32 } else { 0 };
            format!("{k},{},{}\n", word(seed), below(seed, 100_000))
        };
        (0..REPLACED + 500).map(line).collect()
    };
    // It compresses to more than 100 KB.
    let noise = |new: bool| -> String {
        let line = |k: u64| {
            let seed = k + if new && k % 211 == 5 { 1 << 40 } else { 0 };
            format!(
                "{:016x}{:016x}\n",
                splitmix(seed),
                splitmix(seed + (1 << 20))
            )
        };
        (0..9_000).map(line).collect()
    };
    let latin = |new: bool| -> Vec<u8> {
        let mut out = Vec::new();
        for k in 0..300 {
            let town: &[u8] = match k {
                120 if new => b"Z\xfcrich",
                k if k % 2 == 0 => b"M\xfcnchen",
                _ => b"K\xf8benhavn",
            };
            out.extend_from_slice(format!("{k};").as_bytes());
            out.extend_from_slice(town);
            out.push(b'\n');
        }
        out
    };
    let words = |new: bool| {
        let mut line = String::from("  \"all\": \"");
        for k in 0.. {
            line += word(k);
            line.push(' ');
            if line.len() >= LONG_LINE - 10 {
                break;
            }
        }
        line.truncate(LONG_LINE - 10);
        let last = if new { "new" } else { "old" };
        format!("{{\n  \"first\": 1,\n{line} {last}\",\n  \"last\": 2\n}}\n")
    };
    let format = source("format", 12);
    let script = "#!/bin/sh\nset -eu\nnpm run build\n";
    let module = |sha: &str| Edit::Blob {
        path: "vendor/theme".into(),
        mode: "160000".into(),
        sha: sha.into(),
    };
    Change {
        before: vec![
            file("data/prices/prices.csv", prices(false)),
            file("data/exports/noise.txt", noise(false)),
            file("data/exports/towns-latin-1.csv", latin(false)),
            file("img/logo.png", picture(1, 24_000)),
            file("img/old.png", picture(2, 900)),
            file("assets/film.mp4", pointer(1, 48_120_331)),
            module(submodule[0]),
            file("docs/guide.md", source("Guide", 4)),
            file("src/util/format.ts", format.clone()),
            file("scripts/build.sh", script),
            file("src/lib/words.json", words(false)),
            file("src/settings.ts", settings(false)),
            file("src/removed.ts", source("removed", 3)),
            file("src/bare.txt", "one\ntwo\nthree\n"),
        ],
        after: vec![
            file("data/prices/prices.csv", prices(true)),
            file("data/exports/noise.txt", noise(true)),
            file("data/exports/towns-latin-1.csv", latin(true)),
            file("img/logo.png", picture(3, 31_500)),
            file("img/new.png", picture(4, 1_200)),
            Edit::Remove {
                path: "img/old.png".into(),
            },
            file("assets/film.mp4", pointer(9, 51_002_114)),
            module(submodule[1]),
            Edit::Move {
                from: "docs/guide.md".into(),
                to: "docs/moved/guide.md".into(),
            },
            Edit::Remove {
                path: "src/util/format.ts".into(),
            },
            file(
                "src/lib/format.ts",
                format.replacen("rows.filter", "rows.toSorted().filter", 1),
            ),
            Edit::Bytes {
                path: "scripts/build.sh".into(),
                mode: "100755",
                bytes: script.into(),
            },
            file("src/lib/words.json", words(true)),
            file("src/settings.ts", settings(true)),
            file("src/added.ts", source("added", 5)),
            Edit::Remove {
                path: "src/removed.ts".into(),
            },
            file("src/bare.txt", "one\ntwo\nthree"),
        ],
    }
}

/// A JSON file of 1,012,002 lines with 100 changed, all through it, behind a small file with more
/// changes than it: the first screen is without it.
pub fn huge() -> Change {
    let readings = |new: bool| -> String {
        let mut out = String::with_capacity(18 << 20);
        out += "[\n";
        for id in 0..92_000u64 {
            let s = |k: u64| id * 16 + k;
            let reading = match new && id % 920 == 460 {
                true => splitmix(s(9)),
                false => splitmix(s(4)),
            };
            let _ = write!(
                out,
                "  {{\n    \"id\": {id},\n    \"name\": \"{}-{}-{}\",\n    \"active\": {},\n    \"reading\": {}.{:04},\n    \"tags\": [\n      \"{}\",\n      \"{}\"\n    ],\n    \"updated\": \"2026-{:02}-{:02}T{:02}:{:02}:00Z\"\n  }},\n",
                word(s(1)),
                word(s(2)),
                below(s(3), 9_999),
                id % 3 == 0,
                reading % 1_000,
                (reading >> 20) % 10_000,
                word(s(5)),
                word(s(6)),
                1 + below(s(7), 12),
                1 + below(s(8), 28),
                below(s(10), 24),
                below(s(11), 60),
            );
        }
        out + "]\n"
    };
    Change {
        before: vec![file("data/readings/readings.json", readings(false))],
        after: vec![
            file("src/reader/reader.ts", source("reader", 60)),
            file("data/readings/readings.json", readings(true)),
        ],
    }
}
