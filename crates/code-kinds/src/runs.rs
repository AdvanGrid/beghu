//! Writes painted bytes as runs, a word per line (see [`Marks::kinds`](crate::Marks::kinds)).

use crate::LONG_LINE;
use std::fmt::Write;
use std::ops::Range;

pub(crate) fn words(text: &str, painted: &[u8]) -> String {
    let mut out = String::new();
    let mut from = 0;
    for (i, line) in text.split_inclusive('\n').enumerate() {
        if i > 0 {
            out.push(' ');
        }
        let shown = line.strip_suffix('\n').unwrap_or(line);
        let shown = shown.strip_suffix('\r').unwrap_or(shown);
        if shown.len() <= LONG_LINE || shown.chars().count() <= LONG_LINE {
            word(shown.as_bytes(), &painted[from..], &mut out);
        }
        from += line.len();
    }
    out
}

fn word(line: &[u8], painted: &[u8], out: &mut String) {
    // The run being read, and the white space after it, which is its own if the next run is of the
    // same kind: what can't be seen needs no run of its own.
    let (mut kind, mut long, mut blank) = (0u8, 0usize, 0usize);
    let mut write = |kind: u8, long: usize| {
        if long > 0 {
            let letter = if kind == 0 { '_' } else { kind as char };
            write!(out, "{long}{letter}").expect("a string takes it");
        }
    };
    for (&byte, &paint) in line.iter().zip(painted) {
        // The first byte of a character stands for it: two UTF-16 units from four bytes up.
        let units = match byte {
            0x80..=0xbf => continue,
            0xf0.. => 2,
            _ => 1,
        };
        if paint == 0 && kind != 0 && (byte == b' ' || byte == b'\t') {
            blank += units;
        } else if paint == kind {
            long += std::mem::take(&mut blank) + units;
        } else {
            write(kind, long);
            let before = std::mem::take(&mut blank);
            if paint == 0 {
                long = before + units;
            } else {
                write(0, before);
                long = units;
            }
            kind = paint;
        }
    }
    if kind != 0 {
        write(kind, long);
    }
}

/// The words of [`Marks::kinds`](crate::Marks::kinds), read from the first line to the last.
pub struct Words<'a> {
    left: std::str::Split<'a, char>,
    /// The line of the next one, from 0.
    at: u32,
}

impl<'a> Words<'a> {
    pub fn new(kinds: &'a str) -> Words<'a> {
        Words {
            left: kinds.split(' '),
            at: 0,
        }
    }

    /// Those of `lines`, counted from 0, which come after the ones taken before, with a space
    /// between two. Empty if none of these lines has a kind.
    pub fn take(&mut self, lines: Range<u32>) -> String {
        for _ in self.at..lines.start {
            self.left.next();
        }
        self.at = self.at.max(lines.end);
        let mut out = String::new();
        for i in lines.clone() {
            if i > lines.start {
                out.push(' ');
            }
            out.push_str(self.left.next().unwrap_or_default());
        }
        match out.bytes().all(|b| b == b' ') {
            true => String::new(),
            false => out,
        }
    }
}

/// A word's runs: how long each is, and its kind's letter.
pub(crate) fn runs(word: &str) -> impl Iterator<Item = (usize, char)> {
    word.split_inclusive(|c: char| !c.is_ascii_digit())
        .filter_map(|run| {
            let (long, kind) = run.split_at_checked(run.len().checked_sub(1)?)?;
            Some((long.parse().ok()?, kind.chars().next()?))
        })
}
