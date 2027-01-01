//! The diff of a file's two sides, as the PR view's Files shows it: which lines went and which came.
//! Three steps, each on raw bytes, whatever they encode:
//!
//! 1. **The lines that changed** (`lines.rs`): Myers' algorithm and git's indent heuristic, both
//!    from `gix-imara-diff`, so the changes are the ones GitHub shows. A line is hashed as it's
//!    read and not held.
//! 2. **Short gaps join** (`lines.rs`): unchanged lines with at most four characters between them
//!    join the changes around them if either is over five lines, so a rewritten function doesn't
//!    break up at every `}` (VS Code's rule).
//! 3. **Blocks pair** (`blocks.rs`): a change is cut where a removed block became an added one, so
//!    the two are drawn next to each other. The changed lines are read a second time for it.
//!
//! What comes out is a list of [`Change`]s, by line numbers only: small enough to store, and all it
//! takes to draw the diff again from the two files ([`Diff::parts`], [`read_lines`]). Two changes may
//! touch, with no unchanged line between them: that's a cut, and nothing may merge them.
//!
//! The files are anyone's: the time and the memory a diff takes are bounded by [`MOST_LINES`], by
//! how much of a line is read (`blocks.rs`) and by how many words a change's blocks are compared by.
//! Whoever calls bounds the changed lines and the bytes.

mod blocks;
mod lines;
#[cfg(test)]
mod tests;
mod text;

use std::io::{self, BufRead};
use std::ops::Range;

pub use text::{Line, read_lines};

/// The version of the three steps. A stored list with another one is worked out again.
pub const VERSION: i64 = 1;

/// The most lines two files may have together to be compared.
pub const MOST_LINES: usize = 3_500_000;
/// The most memory a line takes, in bytes.
pub const LINE_BYTES: usize = 40;

/// The unchanged lines shown on each side of a change.
const AROUND: u32 = 3;
/// A run of this many hidden lines or fewer is shown.
const NO_GAP: u32 = 3;

/// The old file's lines `old` became the new file's lines `new`, counted from 0. One may be empty.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change {
    pub old: Range<u32>,
    pub new: Range<u32>,
}

/// Every change between two files, in order, and how many lines each file has.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Diff {
    pub old_lines: u32,
    pub new_lines: u32,
    /// Whether the old file's last line has no newline, and the new one's.
    pub bare: [bool; 2],
    pub changes: Vec<Change>,
}

/// A stretch of a diff as it's drawn, top to bottom. Lines are counted from 0.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Part {
    /// Unchanged lines that are hidden: `lines` of them from `old` in the old file, `new` in the new.
    Gap {
        old: u32,
        new: u32,
        lines: u32,
    },
    /// Unchanged lines that are shown.
    Same {
        old: u32,
        new: u32,
        lines: u32,
    },
    Change(Change),
}

/// Why two files have no diff.
#[derive(Debug)]
pub enum Error {
    Io(io::Error),
    /// They have more than [`MOST_LINES`] lines.
    TooLong,
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Error {
        Error::Io(e)
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Io(e) => write!(f, "reading the files: {e}"),
            Error::TooLong => write!(f, "more than {MOST_LINES} lines"),
        }
    }
}

impl std::error::Error for Error {}

/// The diff between two files. Each is opened twice, and reads as empty if there's no such side.
pub fn diff<R: BufRead>(
    old: impl Fn() -> io::Result<R>,
    new: impl Fn() -> io::Result<R>,
) -> Result<Diff, Error> {
    let mut table = lines::Table::default();
    let (a, bare_a) = table.read(old()?, &[], MOST_LINES)?;
    let (b, bare_b) = table.read(new()?, &a, MOST_LINES - a.len())?;
    let changes = lines::join_short(table.changes(&a, &b), |k| table.ink(a[k as usize]));
    let changes = blocks::pair(changes, &a, &b, old, new)?;
    Ok(Diff {
        old_lines: a.len() as u32,
        new_lines: b.len() as u32,
        bare: [bare_a, bare_b],
        changes,
    })
}

impl Diff {
    /// The diff as it's drawn: each change with [`AROUND`] unchanged lines on either side, and what's
    /// hidden between.
    pub fn parts(&self) -> Vec<Part> {
        let mut out = Vec::with_capacity(4 * self.changes.len() + 3);
        let (mut old, mut new) = (0, 0);
        for c in &self.changes {
            let above = if old > 0 || new > 0 { AROUND } else { 0 };
            unchanged(&mut out, old, new, c.old.start - old, above, AROUND);
            out.push(Part::Change(c.clone()));
            (old, new) = (c.old.end, c.new.end);
        }
        let above = if self.changes.is_empty() { 0 } else { AROUND };
        unchanged(&mut out, old, new, self.old_lines - old, above, 0);
        out
    }

    /// The list to store: a few bytes a change.
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + 4 * self.changes.len());
        let mut put = |mut n: u32| {
            while n >= 0x80 {
                out.push(n as u8 | 0x80);
                n >>= 7;
            }
            out.push(n as u8);
        };
        put(self.old_lines);
        put(self.new_lines);
        put(u32::from(self.bare[0]) | u32::from(self.bare[1]) << 1);
        let mut old = 0;
        for c in &self.changes {
            put(c.old.start - old);
            put(c.old.len() as u32);
            put(c.new.len() as u32);
            old = c.old.end;
        }
        out
    }

    /// What [`Diff::encode`] made; `None` if it didn't make this.
    pub fn decode(bytes: &[u8]) -> Option<Diff> {
        let mut rest = bytes.iter();
        let mut get = || {
            let mut n = 0u32;
            for shift in (0..32).step_by(7) {
                let b = *rest.next()?;
                n |= u32::from(b & 0x7f) << shift;
                if b < 0x80 {
                    return Some(n);
                }
            }
            None
        };
        let (old_lines, new_lines, bare) = (get()?, get()?, get()?);
        let (mut old, mut new) = (0u32, 0u32);
        let mut changes = Vec::new();
        while let Some(same) = get() {
            let (gone, came) = (get()?, get()?);
            (old, new) = (old.checked_add(same)?, new.checked_add(same)?);
            let c = Change {
                old: old..old.checked_add(gone)?,
                new: new..new.checked_add(came)?,
            };
            (old, new) = (c.old.end, c.new.end);
            changes.push(c);
        }
        let left = (old_lines.checked_sub(old)?, new_lines.checked_sub(new)?);
        (left.0 == left.1).then_some(Diff {
            old_lines,
            new_lines,
            bare: [bare & 1 == 1, bare & 2 == 2],
            changes,
        })
    }
}

/// `lines` unchanged ones, of which the first `above` and the last `below` are shown: all of them if
/// that hides too few.
fn unchanged(out: &mut Vec<Part>, old: u32, new: u32, lines: u32, above: u32, below: u32) {
    let mut same = |from: u32, lines: u32| {
        if lines > 0 {
            let (old, new) = (old + from, new + from);
            out.push(Part::Same { old, new, lines });
        }
    };
    if lines <= above + below + NO_GAP {
        return same(0, lines);
    }
    same(0, above);
    let hidden = lines - above - below;
    out.push(Part::Gap {
        old: old + above,
        new: new + above,
        lines: hidden,
    });
    if below > 0 {
        out.push(Part::Same {
            old: old + above + hidden,
            new: new + above + hidden,
            lines: below,
        });
    }
}
