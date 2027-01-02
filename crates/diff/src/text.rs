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
/// `then`. What's past the last range isn't read, and no more of a line is held than is given back.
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
    let mut line: Option<Cut> = None;
    pieces(r, |piece, last| {
        let Some(range) = wanted else { return false };
        if range.contains(&at) {
            let most = if held < enough { most } else { then };
            let whole = (last && skip == 0 && line.is_none()).then(|| whole(piece, most));
            if let Some(text) = whole.flatten() {
                held += text.len();
                out.push(Line { text, more: 0 });
            } else {
                let cut = line.get_or_insert_with(|| Cut::new(skip, most));
                cut.add(piece, last);
            }
        }
        if !last {
            return true;
        }
        if let Some(Cut { line, .. }) = line.take() {
            held += line.text.len();
            out.push(line);
        }
        at += 1;
        if at >= range.end {
            wanted = ranges.next();
        }
        true
    })?;
    Ok(out)
}

/// The text of a line that came in one piece, if there's surely nothing to cut or to replace in it: it
/// has no more characters than bytes. Most lines are like that, and a file may have a million.
fn whole(piece: &[u8], most: usize) -> Option<String> {
    let line = without_end(piece);
    let text = std::str::from_utf8(line).ok();
    text.filter(|t| t.len() <= most).map(str::to_owned)
}

/// A line without its newline.
fn without_end(line: &[u8]) -> &[u8] {
    let line = line.strip_suffix(b"\n").unwrap_or(line);
    line.strip_suffix(b"\r").unwrap_or(line)
}

/// A line being cut as it's read, in pieces: what's past the cut is counted, not held.
struct Cut {
    /// How many more characters go by before the first that's kept.
    skip: usize,
    /// How many more are kept.
    room: usize,
    line: Line,
    /// The end of the last piece, if it may be half a character or a part of the line's end.
    held: Vec<u8>,
}

impl Cut {
    fn new(skip: usize, most: usize) -> Cut {
        Cut {
            skip,
            room: most,
            line: Line::default(),
            held: Vec::new(),
        }
    }

    /// The next piece; the line's `last` one has its newline, if it has one.
    fn add(&mut self, piece: &[u8], last: bool) {
        let joined;
        let mut bytes = piece;
        if !self.held.is_empty() {
            joined = [&std::mem::take(&mut self.held), piece].concat();
            bytes = &joined;
        }
        if last {
            bytes = without_end(bytes);
        } else {
            let (now, later) = bytes.split_at(bytes.len() - unfinished(bytes));
            bytes = now;
            self.held = later.to_vec();
        }
        for part in bytes.utf8_chunks() {
            self.text(part.valid());
            if !part.invalid().is_empty() {
                self.text("\u{fffd}");
            }
        }
    }

    fn text(&mut self, text: &str) {
        let after = |text: &str, n: usize| {
            let at = text.char_indices().nth(n).map(|(at, _)| at);
            at.unwrap_or(text.len())
        };
        let (skipped, text) = text.split_at(after(text, self.skip));
        self.skip -= match text {
            "" => skipped.chars().count(),
            _ => self.skip,
        };
        let (kept, rest) = text.split_at(after(text, self.room));
        self.room -= match rest {
            "" => kept.chars().count(),
            _ => self.room,
        };
        self.line.text.push_str(kept);
        self.line.more += rest.chars().count();
    }
}

/// How many bytes at the end of `bytes`, which more of the line follow, can't be told yet: a carriage
/// return, which is dropped at the line's end, or the start of a character.
fn unfinished(bytes: &[u8]) -> usize {
    if bytes.ends_with(b"\r") {
        return 1;
    }
    let start = bytes.iter().rev().take(3).position(|b| b & 0xc0 != 0x80);
    let Some(n) = start.map(|at| at + 1) else {
        return 0;
    };
    match std::str::from_utf8(&bytes[bytes.len() - n..]) {
        Err(e) if e.error_len().is_none() => n,
        _ => 0,
    }
}
