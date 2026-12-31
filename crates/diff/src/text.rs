//! The text of a file's lines, for whoever draws a diff.

use crate::lines::pieces;
use std::io::{self, BufRead};
use std::ops::Range;

/// A line without its newline. Bytes that aren't UTF-8 are `�`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Line {
    pub text: String,
    /// How many characters it has after `text`, if it's cut.
    pub more: usize,
}

/// The lines of `r` in `ranges`, which go up and don't overlap, one after the other; each without its
/// first `skip` characters and cut at `most`. Once they hold `enough` bytes, the rest are cut at
/// `then`. What's past the last range isn't read.
pub fn read_lines(
    r: impl BufRead,
    ranges: &[Range<u32>],
    skip: usize,
    (most, enough, then): (usize, usize, usize),
) -> io::Result<Vec<Line>> {
    let mut out = Vec::new();
    let mut ranges = ranges.iter().filter(|r| !r.is_empty());
    let mut wanted = ranges.next();
    let (mut at, mut held) = (0u32, 0usize);
    let mut line: Vec<u8> = Vec::new();
    pieces(r, |piece, last| {
        let Some(range) = wanted else { return false };
        let shown = range.contains(&at);
        if shown {
            line.extend_from_slice(piece);
        }
        if !last {
            return true;
        }
        if shown {
            let read = cut(&line, skip, if held < enough { most } else { then });
            held += read.text.len();
            out.push(read);
            line.clear();
        }
        at += 1;
        if at >= range.end {
            wanted = ranges.next();
        }
        true
    })?;
    Ok(out)
}

/// The line `bytes` hold, from character `skip` on, `most` of them.
fn cut(bytes: &[u8], skip: usize, most: usize) -> Line {
    let bytes = bytes.strip_suffix(b"\n").unwrap_or(bytes);
    let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
    let all = String::from_utf8_lossy(bytes);
    let mut ends = all.char_indices().map(|(at, _)| at).skip(skip);
    let Some(from) = ends.next() else {
        return Line::default();
    };
    let to = match most {
        0 => Some(from),
        _ => ends.nth(most - 1),
    };
    match to {
        None => Line {
            text: all[from..].to_owned(),
            more: 0,
        },
        Some(to) => Line {
            text: all[from..to].to_owned(),
            more: all[to..].chars().count(),
        },
    }
}
