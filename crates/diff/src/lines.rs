//! The lines that changed, and the short gaps between them. Lines are hashed, not held: a file's
//! size costs time, and its number of lines memory.

use crate::{Change, Error};
use gix_imara_diff::{Algorithm, Diff, IndentHeuristic, IndentLevel, Token};
use memchr::memchr;
use std::hash::{BuildHasher, Hasher, RandomState};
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

/// A line's 128 bits.
type Hash = [u64; 2];

/// The lines of both files, each different one once, by a hash of 128 bits under a key of its own:
/// nobody can make two lines that hash alike.
#[derive(Default)]
pub(crate) struct Table {
    /// Which line is where its hash says, or the first free place after: its id and one, or 0. At
    /// most half of them are taken.
    places: Vec<u32>,
    known: Vec<Known>,
    keys: (RandomState, RandomState),
}

/// What's kept of a line beside its hash.
struct Known {
    hash: Hash,
    /// The first line that's it, in the file it was first in.
    at: u32,
    indent: IndentLevel,
    /// How many of its bytes aren't spaces, up to one more than [`LITTLE`].
    ink: u8,
}

/// A line's start, and its bytes that aren't spaces: up to one more than [`LITTLE`].
#[derive(Default)]
struct Start {
    head: Vec<u8>,
    ink: usize,
}

impl Start {
    fn add(&mut self, piece: &[u8]) {
        let room = HEAD - self.head.len();
        self.head.extend_from_slice(&piece[..piece.len().min(room)]);
        if self.ink <= LITTLE {
            let inked = piece.iter().filter(|c| !c.is_ascii_whitespace());
            self.ink += inked.take(LITTLE + 1 - self.ink).count();
        }
    }
}

impl Table {
    /// The line with `hash`, or else the place it goes to.
    fn find(&self, hash: Hash) -> Result<u32, usize> {
        let most = self.places.len() - 1;
        let mut at = hash[0] as usize & most;
        loop {
            match self.places[at] {
                0 => return Err(at),
                id if self.known[id as usize - 1].hash == hash => return Ok(id - 1),
                _ => at = (at + 1) & most,
            }
        }
    }

    /// Makes room for one more line.
    fn grow(&mut self) {
        if self.places.len() > 2 * self.known.len() {
            return;
        }
        self.places = vec![0; (2 * self.places.len()).max(64)];
        for id in 0..self.known.len() {
            if let Err(at) = self.find(self.known[id].hash) {
                self.places[at] = id as u32 + 1;
            }
        }
    }

    /// Every line of `r`, by its id: `most` at the most. And whether the last has no newline. `like`
    /// is the file before it: most lines are the next of its own, and found without a search.
    pub fn read(
        &mut self,
        r: impl BufRead,
        like: &[Token],
        most: usize,
    ) -> Result<(Vec<Token>, bool), Error> {
        let mut out = Vec::new();
        let hashers =
            |keys: &(RandomState, RandomState)| (keys.0.build_hasher(), keys.1.build_hasher());
        let (mut a, mut b) = hashers(&self.keys);
        let mut start = Start::default();
        // Whether the line came in pieces, and the line of `like` this one may be.
        let (mut parts, mut next) = (false, 0);
        let (mut too_long, mut bare) = (false, false);
        pieces(r, |piece, last| {
            a.write(piece);
            b.write(piece);
            if !last || parts {
                start.add(piece);
                parts = true;
            }
            if !last {
                return true;
            }
            if out.len() == most {
                too_long = true;
                return false;
            }
            let hash = [a.finish(), b.finish()];
            let same = like.get(next).copied();
            let same = same.filter(|t| self.known[t.0 as usize].hash == hash);
            let id = same.map_or_else(
                || {
                    self.grow();
                    let place = match self.find(hash) {
                        // A line of `like` that's further on, or back.
                        Ok(id) => {
                            next = self.known[id as usize].at as usize;
                            return id;
                        }
                        Err(place) => place,
                    };
                    if !parts {
                        start.add(piece);
                    }
                    self.known.push(Known {
                        hash,
                        at: out.len() as u32,
                        indent: IndentLevel::for_ascii_line(start.head.iter().copied(), TAB),
                        ink: start.ink as u8,
                    });
                    let id = self.known.len() as u32;
                    self.places[place] = id;
                    id - 1
                },
                |t| t.0,
            );
            next += 1;
            out.push(Token(id));
            // Only a line that ends with the file comes to its end with nothing.
            bare = piece.is_empty();
            (a, b) = hashers(&self.keys);
            start.head.clear();
            (start.ink, parts) = (0, false);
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
