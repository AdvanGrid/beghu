//! The lines that changed, and the short gaps between them. Lines are hashed, not held: a file's
//! size costs time, and its number of lines memory.

use crate::{Change, Error};
use gix_imara_diff::{Algorithm, Diff, IndentHeuristic, IndentLevel, Token};
use memchr::memchr;
use std::collections::HashMap;
use std::hash::{BuildHasher, BuildHasherDefault, Hasher, RandomState};
use std::io::{self, BufRead, ErrorKind};
use std::ops::Range;

/// How much of a line its indentation is looked for in.
const HEAD: usize = 256;
/// A tab goes to the next column this divides, as git counts.
const TAB: u8 = 8;
/// A gap with at most this many characters, spaces aside, joins the changes around it…
const LITTLE: usize = 4;
/// …if either has more lines than this, old and new.
const LONG: usize = 5;
/// A gap of more lines than this stays, however empty: what's drawn is bounded by what changed.
const SHORT: usize = 8;
/// Joining makes changes longer, so more may join: this often at the most.
const ROUNDS: usize = 10;

/// Hands `f` the lines of `r` in pieces: a line that isn't all in the reader's buffer comes in more
/// than one. The last piece of each, which has its newline if it has one, comes with `true`. Stops
/// once `f` says `false`.
pub(crate) fn pieces(
    mut r: impl BufRead,
    mut f: impl FnMut(&[u8], bool) -> bool,
) -> io::Result<()> {
    let mut open = false;
    loop {
        let buf = match r.fill_buf() {
            Ok(buf) => buf,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if buf.is_empty() {
            break;
        }
        let mut rest = buf;
        while let Some(at) = memchr(b'\n', rest) {
            let (line, after) = rest.split_at(at + 1);
            if !f(line, true) {
                return Ok(());
            }
            (rest, open) = (after, false);
        }
        if !rest.is_empty() {
            if !f(rest, false) {
                return Ok(());
            }
            open = true;
        }
        let n = buf.len();
        r.consume(n);
    }
    if open {
        f(&[], true);
    }
    Ok(())
}

/// The lines of both files, each different one once, by a hash of 128 bits under a key of its own:
/// nobody can make two lines that hash alike.
#[derive(Default)]
pub(crate) struct Table {
    ids: HashMap<u128, u32, BuildHasherDefault<Hashed>>,
    known: Vec<Known>,
    keys: (RandomState, RandomState),
}

/// What's kept of a line beside its hash.
struct Known {
    indent: IndentLevel,
    /// How many of its bytes aren't spaces, up to one more than [`LITTLE`].
    ink: u8,
}

/// A key that's a hash already.
#[derive(Default)]
struct Hashed(u64);

impl Hasher for Hashed {
    fn write(&mut self, _: &[u8]) {
        unreachable!("the keys are u128");
    }
    fn write_u128(&mut self, key: u128) {
        self.0 = key as u64;
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

impl Table {
    /// Every line of `r`, by its id: `most` at the most. And whether the last has no newline.
    pub fn read(&mut self, r: impl BufRead, most: usize) -> Result<(Vec<Token>, bool), Error> {
        let mut out = Vec::new();
        let hashers =
            |keys: &(RandomState, RandomState)| (keys.0.build_hasher(), keys.1.build_hasher());
        let (mut a, mut b) = hashers(&self.keys);
        let mut head = Vec::with_capacity(HEAD);
        let mut ink = 0;
        let (mut too_long, mut bare) = (false, false);
        pieces(r, |piece, last| {
            a.write(piece);
            b.write(piece);
            let room = HEAD - head.len();
            head.extend_from_slice(&piece[..piece.len().min(room)]);
            if ink <= LITTLE {
                let inked = piece.iter().filter(|c| !c.is_ascii_whitespace());
                ink += inked.take(LITTLE + 1 - ink).count();
            }
            if !last {
                return true;
            }
            if out.len() == most {
                too_long = true;
                return false;
            }
            let key = u128::from(a.finish()) << 64 | u128::from(b.finish());
            let next = self.known.len() as u32;
            let id = *self.ids.entry(key).or_insert(next);
            if id == next {
                self.known.push(Known {
                    indent: IndentLevel::for_ascii_line(head.iter().copied(), TAB),
                    ink: ink as u8,
                });
            }
            out.push(Token(id));
            // Only a line that ends with the file comes to its end with nothing.
            bare = piece.is_empty();
            (a, b) = hashers(&self.keys);
            head.clear();
            ink = 0;
            true
        })?;
        if too_long {
            return Err(Error::TooLong);
        }
        Ok((out, bare))
    }

    /// How many of the line's bytes aren't spaces, up to one more than [`LITTLE`].
    pub fn ink(&self, line: Token) -> usize {
        self.known[line.0 as usize].ink.into()
    }

    /// The changes from `old` to `new`, as git has them.
    pub fn changes(&self, old: &[Token], new: &[Token]) -> Vec<Change> {
        let mut d = Diff::default();
        d.compute_with(Algorithm::Myers, old, new, self.known.len() as u32);
        let indent = |line: Token| self.known[line.0 as usize].indent;
        d.postprocess_with(old, new, IndentHeuristic::new(indent));
        let changes = d.hunks().map(|h| Change {
            old: h.before,
            new: h.after,
        });
        changes.collect()
    }
}

/// Joins two changes with little between them, if either is long. `ink` says how much an old line
/// has.
pub(crate) fn join_short(mut changes: Vec<Change>, ink: impl Fn(u32) -> usize) -> Vec<Change> {
    let little = |gap: Range<u32>| gap.len() <= SHORT && gap.map(&ink).sum::<usize>() <= LITTLE;
    let long = |c: &Change| c.old.len() + c.new.len() > LONG;
    for _ in 0..ROUNDS {
        let before = changes.len();
        let mut out: Vec<Change> = Vec::with_capacity(before);
        for c in changes {
            match out.last_mut() {
                Some(l) if (long(l) || long(&c)) && little(l.old.end..c.old.start) => {
                    (l.old.end, l.new.end) = (c.old.end, c.new.end);
                }
                _ => out.push(c),
            }
        }
        changes = out;
        if changes.len() == before {
            break;
        }
    }
    changes
}
