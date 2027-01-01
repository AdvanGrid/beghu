//! What a diff must be, checked here since no HTTP answer shows that one is right: it turns the old
//! file into the new one, its first step is what GitHub shows (`tests/github.json`, recorded by
//! `tests/record-github.mjs`), and the changes the design was judged by (`tests/cuts.json`: #248's
//! page) keep their cuts. The files are read from this clone by their blobs' names.

use super::*;
use serde::Deserialize;
use std::io::Write as _;
use std::process::{Command, Stdio};

/// The files whose blobs are `shas`, from this clone.
fn blobs(shas: &[&str]) -> Vec<Vec<u8>> {
    let mut git = Command::new("git")
        .args(["cat-file", "--batch"])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = git.stdin.take().unwrap();
    let asked = shas.join("\n") + "\n";
    let asking = std::thread::spawn(move || stdin.write_all(asked.as_bytes()).unwrap());
    let out = git.wait_with_output().unwrap().stdout;
    asking.join().unwrap();
    let mut rest = &out[..];
    let each = shas.iter().map(|sha| {
        let end = rest.iter().position(|c| *c == b'\n').unwrap();
        let head = std::str::from_utf8(&rest[..end]).unwrap();
        let size: usize = match head.rsplit_once(' ') {
            Some((h, size)) if h == format!("{sha} blob") => size.parse().unwrap(),
            _ => panic!("this clone has no {sha}: {head}"),
        };
        let file = rest[end + 1..][..size].to_vec();
        rest = &rest[end + size + 2..];
        file
    });
    each.collect()
}

fn lines(file: &[u8]) -> Vec<&[u8]> {
    file.split_inclusive(|c| *c == b'\n').collect()
}

fn changes(flat: &[u32]) -> Vec<Change> {
    let each = flat.chunks(4).map(|c| Change {
        old: c[0]..c[1],
        new: c[2]..c[3],
    });
    each.collect()
}

/// The diff of two files, once it's checked to be one: put on the old file it makes the new one, its
/// stored form is the same diff, and what's drawn of it is every line of both, in order.
fn checked(old: &[u8], new: &[u8]) -> Diff {
    let d = diff(|| Ok(old), || Ok(new)).unwrap();
    let (a, b) = (lines(old), lines(new));
    let mut made: Vec<&[u8]> = Vec::new();
    let (mut at, mut last) = (0, None);
    for c in &d.changes {
        made.extend(&a[at..c.old.start as usize]);
        assert_eq!(made.len(), c.new.start as usize);
        made.extend(&b[c.new.start as usize..c.new.end as usize]);
        assert!(!c.old.is_empty() || !c.new.is_empty());
        // Two may touch only where an added line is right above a removed one.
        let cut = |l: &Change| l.old.end < c.old.start || !l.new.is_empty() && !c.old.is_empty();
        assert!(last.is_none_or(cut), "{c:?}");
        (at, last) = (c.old.end as usize, Some(c));
    }
    made.extend(&a[at..]);
    assert!(made == b);
    assert_eq!(
        d.bare,
        [old, new].map(|f| !f.is_empty() && !f.ends_with(b"\n"))
    );
    assert_eq!(Diff::decode(&d.encode()).as_ref(), Some(&d));
    let (mut o, mut n) = (0, 0);
    for p in d.parts() {
        match p {
            Part::Gap { old, new, lines } | Part::Same { old, new, lines } => {
                assert_eq!((o, n), (old, new));
                (o, n) = (o + lines, n + lines);
            }
            Part::Change(c) => {
                assert_eq!((o, n), (c.old.start, c.new.start));
                (o, n) = (c.old.end, c.new.end);
            }
        }
    }
    assert_eq!((o as usize, n as usize), (a.len(), b.len()));
    d
}

/// A small generator, so a failure can be run again.
struct Random(u64);

impl Random {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

#[test]
fn the_first_step_is_what_github_shows_and_every_diff_makes_the_new_file() {
    let recorded: Vec<(String, String, Vec<u32>)> =
        serde_json::from_str(include_str!("../tests/github.json")).unwrap();
    let shas: Vec<&str> = recorded.iter().flat_map(|f| [&*f.0, &*f.1]).collect();
    for (files, (a, b, theirs)) in blobs(&shas).chunks(2).zip(&recorded) {
        let mut table = lines::Table::default();
        let old = table.read(&files[0][..], &[], MOST_LINES).unwrap().0;
        let new = table.read(&files[1][..], &old, MOST_LINES).unwrap().0;
        assert_eq!(table.changes(&old, &new), changes(theirs), "{a} {b}");
        checked(&files[0], &files[1]);
    }
}

#[test]
fn the_page_the_design_was_judged_by_keeps_its_cuts() {
    #[derive(Deserialize)]
    struct Case {
        title: String,
        #[serde(default)]
        shas: Vec<String>,
        #[serde(default)]
        texts: Vec<String>,
        changes: Vec<u32>,
    }
    let cases: Vec<Case> = serde_json::from_str(include_str!("../tests/cuts.json")).unwrap();
    assert_eq!(cases.len(), 13);
    for c in cases {
        let files = match c.shas.is_empty() {
            true => c.texts.into_iter().map(String::into_bytes).collect(),
            false => blobs(&c.shas.iter().map(|s| &**s).collect::<Vec<_>>()),
        };
        let d = checked(&files[0], &files[1]);
        assert_eq!(d.changes, changes(&c.changes), "{}", c.title);
    }
}

#[test]
fn files_of_any_bytes_have_a_diff_that_makes_the_new_one() {
    let mut r = Random(263);
    let words: [&[u8]; 14] = [
        b"fn a() {",
        b"}",
        b"",
        b"  let x = 1;",
        b"\tif (y) {",
        b"  }",
        b"// why",
        b"\"{\\",
        b"[1, 2,",
        b"]",
        b"\xff\xfe\x00",
        b"'",
        b"\r",
        b"  let x = 2;",
    ];
    for _ in 0..3_000 {
        let mut file = |like: &[u8]| {
            let mut out: Vec<&[u8]> = lines(like);
            for _ in 0..r.below(12) {
                let at = r.below(out.len() + 1);
                match r.below(3) {
                    0 if at < out.len() => drop(out.remove(at)),
                    _ => out.insert(at, words[r.below(words.len())]),
                }
            }
            let mut out: Vec<u8> = out
                .iter()
                .flat_map(|l| [l.strip_suffix(b"\n").unwrap_or(l), b"\n"].concat())
                .collect();
            if r.below(4) == 0 {
                out.pop();
            }
            out
        };
        let old = file(&b"  let x = 1;\n}\n\n  let x = 2;\n".repeat(3));
        let new = file(&old);
        checked(&old, &new);
    }
}

#[test]
fn a_run_of_three_lines_is_shown_and_one_of_four_is_a_gap() {
    let hidden = |lines: usize| {
        let file = |last: &str| format!("a\n{}{last}\n", "same\n".repeat(lines));
        let (old, new) = (file("z").replacen('a', "b", 1), file("y"));
        let parts = checked(old.as_bytes(), new.as_bytes()).parts();
        parts.iter().find_map(|p| match p {
            Part::Gap { old, lines, .. } => Some((*old, *lines)),
            _ => None,
        })
    };
    assert_eq!(hidden(9), None);
    assert_eq!(hidden(10), Some((4, 4)));
}

/// 92,000 records of a JSON file, 17 MB: the largest the design was measured on.
#[test]
fn a_million_lines_with_a_hundred_changed_have_a_hundred_changes() {
    let mut r = Random(248);
    let mut file = Vec::new();
    let mut at = Vec::new();
    for id in 0..92_000 {
        at.push(file.len() + 4);
        let of = [
            "  {\n".to_owned(),
            format!("    \"id\": {id},\n"),
            format!("    \"name\": \"sensor-{}\",\n", r.below(9_999)),
            "    \"active\": true,\n".to_owned(),
            format!("    \"reading\": {},\n", r.below(1_000_000)),
            "    \"tags\": [\n".to_owned(),
            "      \"grid\",\n".to_owned(),
            "      \"relay\"\n".to_owned(),
            "    ],\n".to_owned(),
            format!("    \"updated\": \"2026-01-01T00:{:02}:00Z\"\n", id % 60),
            "  },\n".to_owned(),
        ];
        file.extend(of);
    }
    let old = file.concat();
    let changed: Vec<usize> = (0..100).map(|k| at[k * 919 + 7]).collect();
    for line in &changed {
        file[*line] = "    \"reading\": \"none\",\n".to_owned();
    }
    let new = file.concat();
    let d = checked(old.as_bytes(), new.as_bytes());
    let lines: Vec<usize> = d.changes.iter().map(|c| c.old.start as usize).collect();
    assert_eq!(lines, changed);
    assert!(
        d.changes
            .iter()
            .all(|c| c.old.len() == 1 && c.new.len() == 1)
    );
}

#[test]
fn what_a_diff_costs_is_bounded() {
    // Too many lines to hold.
    let lines = "\n".repeat(MOST_LINES / 2 + 1);
    let read = || Ok(lines.as_bytes());
    assert!(matches!(diff(read, read), Err(Error::TooLong)));
    // Blank lines between two changes: a few join them, thousands don't.
    let far = |blank: usize| {
        let file = |x: &str| format!("{x}\n{}{x}\n", "\n".repeat(blank)).into_bytes();
        let six = |x: &str| [x, x, x, x, x].join("\n");
        checked(&file("a"), &file(&six("b"))).changes.len()
    };
    assert_eq!((far(3), far(3_000)), (1, 2));
    // A change with more blocks than are compared stays as it is.
    let blocks = |x: &str| {
        let each = |k: usize| format!("fn {x}{k}() {{\n  a{k};\n  b{k};\n}}\n\n");
        (0..5_000).map(each).collect::<String>().into_bytes()
    };
    checked(&blocks("a"), &blocks("b"));
    // One line of 20 MB, and one with nothing but quotes.
    let long = |x: &str| format!("{{{}{x}}}", "\"k\":1,".repeat(3_500_000)).into_bytes();
    assert_eq!(checked(&long("1"), &long("2")).changes.len(), 1);
    checked(
        "\"`".repeat(100_000).as_bytes(),
        "`\"".repeat(100_000).as_bytes(),
    );
}

// One range of lines is meant, not a list of numbers.
#[allow(clippy::single_range_in_vec_init)]
#[test]
fn a_lines_text_is_cut_and_what_is_not_utf_8_is_replaced() {
    let file = "one\r\nR\u{12b}ga r\nb\u{fc}cher\n\nlast"
        .as_bytes()
        .to_vec();
    let file = [&file[..], b"\nM\xfcnchen"].concat();
    let read = |ranges: &[Range<u32>], skip, most| {
        let lines = read_lines(&file[..], ranges, skip, (most, usize::MAX, 0)).unwrap();
        lines
            .into_iter()
            .map(|l| (l.text, l.more))
            .collect::<Vec<_>>()
    };
    let of = |t: &str, more| (t.to_owned(), more);
    let all = read(&[0..2, 3..6], 0, 100);
    let whole = ["one", "R\u{12b}ga r", "", "last", "M\u{fffd}nchen"];
    assert_eq!(all, whole.map(|t| of(t, 0)));
    assert_eq!(read(&[1..2], 0, 2), [of("R\u{12b}", 4)]);
    assert_eq!(read(&[1..2], 2, 3), [of("ga ", 1)]);
    assert_eq!(read(&[1..2], 9, 3), [of("", 0)]);
    // Once an answer holds enough, its lines are cut shorter.
    let little = read_lines(&file[..], &[0..6], 0, (100, 4, 1)).unwrap();
    let little: Vec<&str> = little.iter().map(|l| &*l.text).collect();
    assert_eq!(little, ["one", "R\u{12b}ga r", "b", "", "l", "M"]);
}

/// A line comes in pieces where a reader's buffer ends, in the middle of a character or between a
/// carriage return and its newline too: the text is the same however small they are.
#[test]
fn a_lines_text_is_the_same_in_whatever_pieces_it_comes() {
    let file = [
        "R\u{12b}ga \u{1f600}\u{1f600} \r\r\nn\u{101}k\ro\u{161}\u{101}\n\r\n".as_bytes(),
        b"a\xf0\x9f\x98b\xe0\x80c\xf0\x9f\n\xff\xfe\xc4\r\xc4\n\xf0\x9f\x98\x80\xf0\x9f\x98\r",
    ]
    .concat();
    let read = |size: usize, skip, most| {
        let r = io::BufReader::with_capacity(size, &file[..]);
        read_lines(r, &[0..3, 3..6], skip, (most, usize::MAX, 0)).unwrap()
    };
    let text = |line: &[u8]| String::from_utf8_lossy(line).into_owned();
    let mut lines: Vec<String> = file.split(|b| *b == b'\n').map(text).collect();
    for line in &mut lines {
        if line.ends_with('\r') {
            line.pop();
        }
    }
    for (skip, most) in [(0, 100), (0, 3), (2, 1), (4, 0), (5, 2)] {
        let cut = |line: &String| Line {
            text: line.chars().skip(skip).take(most).collect(),
            more: line.chars().count().saturating_sub(skip + most),
        };
        let want: Vec<Line> = lines.iter().map(cut).collect();
        for size in [1, 2, 3, 5, 1_000] {
            assert_eq!(read(size, skip, most), want, "{size}: {skip}, {most}");
        }
    }
}
