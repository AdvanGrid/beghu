//! Each change cut at its top-level blocks, so a removed block sits right above the added one it
//! became. Lines are never reordered: old and new line numbers only go up.
//!
//! A change is a run of removed lines and a run of added ones. Each run is cut where its brackets
//! (`{}`, `[]`, `()`) are all closed, back at the run's lowest indentation: whole functions,
//! statements over several lines, paragraphs of short ones; comments stay with what follows them.
//! Blocks pair up in order by the words they share. Every pair is a change of its own, and what has
//! no partner is drawn between them. A pair is cut again at the blocks inside it.

use crate::lines::pieces;
use crate::{Change, Error};
use gix_imara_diff::Token;
use std::collections::HashMap;
use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};
use std::io::{self, BufRead};
use std::ops::Range;

/// The share of their words two blocks must have in common to pair.
const ALIKE: f32 = 0.4;
/// The same for blocks inside a pair. Only blocks in brackets of their own pair there (a class's
/// methods, a list's entries): cutting between statements would break up a rewritten function.
const ALIKE_INSIDE: f32 = 0.6;
/// Past this many words to compare in one change (every block's with every other's), it isn't cut.
const MAX_WORK: usize = 10_000_000;
/// Only a line's first bytes are read for brackets and words.
const MAX_LINE: usize = 1000;
/// How many times a pair is cut again inside.
const DEEPEST: u32 = 4;
/// A tab is this wide beside spaces.
const TAB: u32 = 4;
/// A block with fewer lines is short: short ones in a paragraph are one block.
const SHORT: usize = 3;

/// A line of a change: its start, for its words, and its id, which is the whole line's.
#[derive(Clone, Copy)]
struct Line<'a> {
    text: &'a [u8],
    id: Token,
}

impl PartialEq for Line<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}

/// The starts of some of a file's lines, one after the other.
struct Starts {
    bytes: Vec<u8>,
    ends: Vec<usize>,
}

impl Starts {
    /// Reads the lines in `ranges`, which go up and don't overlap.
    fn read(r: impl BufRead, ranges: impl Iterator<Item = Range<u32>>) -> io::Result<Starts> {
        let mut out = Starts {
            bytes: Vec::new(),
            ends: Vec::new(),
        };
        let mut ranges = ranges.filter(|r| !r.is_empty());
        let mut wanted = ranges.next();
        let (mut at, mut from) = (0u32, 0);
        pieces(r, |piece, last| {
            let Some(range) = &wanted else { return false };
            if range.contains(&at) {
                let room = MAX_LINE - (out.bytes.len() - from);
                out.bytes.extend_from_slice(&piece[..piece.len().min(room)]);
                if last {
                    from = out.bytes.len();
                    out.ends.push(from);
                }
            }
            if last {
                at += 1;
                if at >= range.end {
                    wanted = ranges.next();
                }
            }
            true
        })?;
        Ok(out)
    }

    /// Lines `range` of those read, whose ids are `ids`.
    fn lines<'a>(&'a self, range: Range<usize>, ids: &[Token]) -> Vec<Line<'a>> {
        range
            .zip(ids)
            .map(|(k, id)| {
                let from = k.checked_sub(1).map_or(0, |k| self.ends[k]);
                Line {
                    text: &self.bytes[from..self.ends[k]],
                    id: *id,
                }
            })
            .collect()
    }
}

/// Cuts each of `changes` between files whose lines are `a` and `b`, read again by `old` and `new`.
pub(crate) fn pair<R: BufRead>(
    changes: Vec<Change>,
    a: &[Token],
    b: &[Token],
    old: impl Fn() -> io::Result<R>,
    new: impl Fn() -> io::Result<R>,
) -> Result<Vec<Change>, Error> {
    let both = |c: &Change| !c.old.is_empty() && !c.new.is_empty();
    if !changes.iter().any(both) {
        return Ok(changes);
    }
    // The line right after a change is read with it.
    let after = |k: usize| {
        let c = &changes[k];
        let next = changes.get(k + 1).map_or(a.len() as u32, |c| c.old.start);
        u32::from(both(c) && c.old.end < next)
    };
    let more: Vec<u32> = (0..changes.len()).map(after).collect();
    let with = |k: usize, r: &Range<u32>| match both(&changes[k]) {
        true => r.start..r.end + more[k],
        false => 0..0,
    };
    let olds = (0..changes.len()).map(|k| with(k, &changes[k].old));
    let olds = Starts::read(old()?, olds)?;
    let news = (0..changes.len()).map(|k| with(k, &changes[k].new));
    let news = Starts::read(new()?, news)?;
    let mut out = Vec::with_capacity(changes.len());
    let (mut i, mut j) = (0, 0);
    for (k, c) in changes.iter().enumerate() {
        let (mut o, mut n) = (span(&c.old), span(&c.new));
        if !both(c) {
            put(o, n, &mut out);
            continue;
        }
        let more = more[k] as usize;
        let ol = olds.lines(i..i + o.len() + more, &a[o.start..o.end + more]);
        let nl = news.lines(j..j + n.len() + more, &b[n.start..n.end + more]);
        (i, j) = (i + ol.len(), j + nl.len());
        // A closing bracket right after the change may be the last block's own: it's cut along with
        // it, and is unchanged again where both sides' last blocks end with it.
        if more > 0 && closes(ol[o.len()].text) {
            (o.end, n.end) = (o.end + 1, n.end + 1);
        }
        let two = Two {
            old: Side {
                from: o.start,
                lines: &ol,
            },
            new: Side {
                from: n.start,
                lines: &nl,
            },
        };
        two.split(o, n, 0, &mut out);
    }
    Ok(out)
}

fn span(r: &Range<u32>) -> Range<usize> {
    r.start as usize..r.end as usize
}

/// Adds a change, unless it's none. One that touches the last and draws the same rows as one with it
/// joins it: a cut is an added line right above a removed one, nothing else.
fn put(o: Range<usize>, n: Range<usize>, out: &mut Vec<Change>) {
    if o.is_empty() && n.is_empty() {
        return;
    }
    let c = Change {
        old: o.start as u32..o.end as u32,
        new: n.start as u32..n.end as u32,
    };
    match out.last_mut() {
        Some(l)
            if (l.old.end, l.new.end) == (c.old.start, c.new.start)
                && (l.new.is_empty() || c.old.is_empty()) =>
        {
            (l.old.end, l.new.end) = (c.old.end, c.new.end);
        }
        _ => out.push(c),
    }
}

/// One side of a change: its lines, the first of which is line `from` of the file.
#[derive(Clone, Copy)]
struct Side<'a> {
    from: usize,
    lines: &'a [Line<'a>],
}

impl<'a> Side<'a> {
    fn at(&self, r: &Range<usize>) -> &'a [Line<'a>] {
        &self.lines[r.start - self.from..r.end - self.from]
    }

    fn last(&self, r: &Range<usize>) -> Line<'a> {
        self.lines[r.end - 1 - self.from]
    }

    /// Where the blank lines at the end of `r` start.
    fn ink(&self, r: &Range<usize>) -> usize {
        let last = self
            .at(r)
            .iter()
            .rposition(|l| !l.text.trim_ascii().is_empty());
        r.start + last.map_or(0, |i| i + 1)
    }

    /// The lines inside the brackets that open in `r`, if there's more than one.
    fn body(&self, r: &Range<usize>) -> Option<Range<usize>> {
        let ls = read(self.at(r));
        let first = ls.iter().position(|l| l.after > 0)?;
        let last = ls.iter().rposition(|l| l.kind != Kind::Blank)?;
        let end = match ls[last].after <= 0 {
            true => last,
            false => ls.len(),
        };
        (end > first + 1).then(|| r.start + first + 1..r.start + end)
    }
}

/// A change's two sides. Its lines are named as the files number them.
struct Two<'a> {
    old: Side<'a>,
    new: Side<'a>,
}

impl Two<'_> {
    /// Cuts old lines `o`, which became new ones `n`, at their blocks.
    fn split(&self, o: Range<usize>, n: Range<usize>, deep: u32, out: &mut Vec<Change>) {
        let (ol, nl) = (self.old.at(&o), self.new.at(&n));
        if ol.is_empty() || nl.is_empty() {
            return put(o, n, out);
        }
        let (or, nr) = (read(ol), read(nl));
        let (ob, nb) = (blocks(&or), blocks(&nr));
        // Both runs may start inside the same block: what's left of it pairs, whatever its words.
        let rest = |ls: &[Read], b: &[Range<usize>]| {
            ls[0].kind == Kind::Follows || ls[0].after < 0 || ls[b[0].end - 1].after < 0
        };
        let tail = deep == 0 && rest(&or, &ob) && rest(&nr, &nb);
        let own = |ls: &[Read], b: &Range<usize>| {
            let opens = |l: &Read| l.after > ls[b.end - 1].after;
            deep == 0 || b.len() > SHORT && ls[b.clone()].iter().any(opens)
        };
        // Inside a pair, code that moved in or out a level was rewritten: only blocks at one level
        // pair.
        let level = deep == 0 || flat(&or) == flat(&nr);
        let oo: Vec<bool> = ob.iter().map(|b| own(&or, b)).collect();
        let no: Vec<bool> = nb.iter().map(|b| own(&nr, b)).collect();
        let pairs = if deep == 0 && ob.len() == 1 && nb.len() == 1 {
            vec![(0, 0)]
        } else if tail {
            let after = partners(&ob[1..], &nb[1..], ol, nl, |_, _| true, ALIKE);
            let after = after.into_iter().map(|(a, b)| (a + 1, b + 1));
            std::iter::once((0, 0)).chain(after).collect()
        } else {
            let least = if deep == 0 { ALIKE } else { ALIKE_INSIDE };
            partners(&ob, &nb, ol, nl, |i, j| oo[i] && no[j] && level, least)
        };
        // Where block `k` starts; past the last, the end.
        let at = |b: &[Range<usize>], k: usize, of: &Range<usize>| {
            b.get(k).map_or(of.end, |b| of.start + b.start)
        };
        // The blocks drawn so far.
        let (mut i, mut j) = (0, 0);
        for (a, b) in pairs {
            let (oa, na) = (at(&ob, a, &o), at(&nb, b, &n));
            put(at(&ob, i, &o)..oa, at(&nb, j, &n)..na, out);
            let (oe, ne) = (o.start + ob[a].end, n.start + nb[b].end);
            self.inside(oa..oe, na..ne, deep, out);
            (i, j) = (a + 1, b + 1);
        }
        let (o, n) = self.trim(at(&ob, i, &o)..o.end, at(&nb, j, &n)..n.end);
        put(o, n, out);
    }

    /// A pair, cut again at the blocks inside its brackets when some of those pair up too. The lines
    /// both end with (a `}` and a blank line, mostly) are unchanged.
    fn inside(&self, o: Range<usize>, n: Range<usize>, deep: u32, out: &mut Vec<Change>) {
        // Blank lines after a shared `}` don't hide it: they're a change of their own.
        let (oe, ne) = (self.old.ink(&o), self.new.ink(&n));
        if (oe < o.end) != (ne < n.end) && oe > o.start && ne > n.start {
            let (a, b) = (self.old.last(&(o.start..oe)), self.new.last(&(n.start..ne)));
            if a == b && closes(a.text) {
                self.inside(o.start..oe, n.start..ne, deep, out);
                return put(oe..o.end, ne..n.end, out);
            }
        }
        let (o, n) = self.trim(o, n);
        if deep < DEEPEST
            && let (Some(ob), Some(nb)) = (self.old.body(&o), self.new.body(&n))
        {
            let mut within = Vec::new();
            self.split(ob.clone(), nb.clone(), deep + 1, &mut within);
            if within.len() > 1 {
                put(o.start..ob.start, n.start..nb.start, out);
                out.extend(within);
                return put(ob.end..o.end, nb.end..n.end, out);
            }
        }
        put(o, n, out);
    }

    /// `o` and `n` without the lines both end with.
    fn trim(&self, mut o: Range<usize>, mut n: Range<usize>) -> (Range<usize>, Range<usize>) {
        while !o.is_empty() && !n.is_empty() && self.old.last(&o) == self.new.last(&n) {
            (o.end, n.end) = (o.end - 1, n.end - 1);
        }
        (o, n)
    }
}

#[derive(PartialEq, Clone, Copy)]
enum Kind {
    Blank,
    Comment,
    /// It goes on with the block above it: a `}`, an `else`.
    Follows,
    Code,
}

struct Read {
    kind: Kind,
    indent: u32,
    /// How many brackets are open after it, counted from the start of what's read.
    after: i32,
}

/// Each line's kind, indentation, and the brackets open after it.
fn read(ls: &[Line]) -> Vec<Read> {
    let mut depth = 0i32;
    let each = ls.iter().map(|l| {
        let t = l.text.trim_ascii();
        let spaces = l.text.iter().take_while(|c| matches!(c, b' ' | b'\t'));
        let indent = spaces.map(|c| if *c == b'\t' { TAB } else { 1 }).sum();
        let kind = kind(t);
        if kind != Kind::Comment {
            depth += brackets(t);
        }
        Read {
            kind,
            indent,
            after: depth,
        }
    });
    each.collect()
}

fn kind(t: &[u8]) -> Kind {
    const COMMENTS: [&str; 10] = [
        "//", "/*", "* ", "*/", "# ", "#[", "@", "--", "<!--", "\"\"\"",
    ];
    const FOLLOWS: [&str; 9] = [
        "{", "}", ")", "]", "else", "elif", "except", "finally", "catch",
    ];
    let starts = |any: &[&str]| any.iter().any(|p| t.starts_with(p.as_bytes()));
    if t.is_empty() {
        Kind::Blank
    } else if starts(&COMMENTS) || t == b"*" || t == b"#" {
        Kind::Comment
    } else if starts(&FOLLOWS) {
        Kind::Follows
    } else {
        Kind::Code
    }
}

/// Opening brackets less closing ones, skipping strings closed on the line and an ending comment.
fn brackets(t: &[u8]) -> i32 {
    let (mut d, mut i) = (0, 0);
    while i < t.len() {
        match t[i] {
            b'{' | b'(' | b'[' => d += 1,
            b'}' | b')' | b']' => d -= 1,
            b'\\' => i += 1,
            q @ (b'"' | b'`') => {
                let mut j = i + 1;
                while j < t.len() && t[j] != q {
                    j += 1 + usize::from(t[j] == b'\\');
                }
                if j < t.len() {
                    i = j;
                }
            }
            // '{' is a character; a longer '…' may be a lifetime or an apostrophe.
            b'\'' if t.get(i + 2) == Some(&b'\'') => i += 2,
            b'/' if i > 0 && t[i - 1] == b' ' && t.get(i + 1) == Some(&b'/') => break,
            _ => {}
        }
        i += 1;
    }
    d
}

/// Whether the line closes something, and that's all it does.
fn closes(l: &[u8]) -> bool {
    let t = l.trim_ascii();
    t.len() <= 4 && matches!(t.first(), Some(b'}' | b')' | b']'))
}

/// The lowest indentation in a run.
fn flat(ls: &[Read]) -> u32 {
    let inked = ls.iter().filter(|l| l.kind != Kind::Blank);
    inked.map(|l| l.indent).min().unwrap_or(0)
}

/// A run's top-level blocks, as ranges of its lines, covering all of them.
fn blocks(ls: &[Read]) -> Vec<Range<usize>> {
    let low = ls.iter().map(|l| l.after).min().unwrap_or(0).min(0);
    let flat = flat(ls);
    // From one line where every bracket is closed to the next.
    let mut units: Vec<Range<usize>> = Vec::new();
    for (i, l) in ls.iter().enumerate() {
        let closed = i == 0 || ls[i - 1].after == low;
        let top = closed && l.indent == flat && matches!(l.kind, Kind::Code | Kind::Comment);
        match units.last_mut() {
            Some(u) if !top => u.end = i + 1,
            _ => units.push(i..i + 1),
        }
    }
    // Comments go with what follows, and short units in one paragraph are one block.
    struct Block {
        lines: Range<usize>,
        /// Only comments so far.
        comment: bool,
        short: bool,
    }
    let mut out: Vec<Block> = Vec::new();
    for lines in units {
        let of = &ls[lines.clone()];
        let comment = of
            .iter()
            .all(|l| matches!(l.kind, Kind::Comment | Kind::Blank));
        let short = of.iter().filter(|l| l.kind != Kind::Blank).count() < SHORT;
        match out.last_mut() {
            Some(l)
                if ls[l.lines.end - 1].kind != Kind::Blank
                    && (l.comment || (l.short && short && !comment)) =>
            {
                l.lines.end = lines.end;
                (l.comment, l.short) = (l.comment && comment, short);
            }
            _ => out.push(Block {
                lines,
                comment,
                short,
            }),
        }
    }
    out.into_iter().map(|b| b.lines).collect()
}

/// A block's words, each once, sorted, with its weight times how often it's there, and all their
/// weight.
struct Bag {
    words: Vec<(u64, f32)>,
    sum: f32,
}

impl Bag {
    /// Each word is weighed by how rare it is in the change: `const` says little.
    fn of(ls: &[Line], weight: &HashMap<u64, f32>) -> Bag {
        let mut words = Vec::new();
        let mut sum = 0.0;
        each_word(ls, |w| {
            words.push((w, weight[&w]));
            sum += weight[&w];
        });
        words.sort_unstable_by_key(|w| w.0);
        words.dedup_by(|w, l| {
            let same = w.0 == l.0;
            if same {
                l.1 += w.1;
            }
            same
        });
        Bag { words, sum }
    }

    /// The weight of what both have.
    fn shared(&self, other: &Bag) -> f32 {
        use std::cmp::Ordering;
        let (a, b) = (&self.words, &other.words);
        let (mut i, mut j, mut sum) = (0, 0, 0.0);
        while i < a.len() && j < b.len() {
            match a[i].0.cmp(&b[j].0) {
                Ordering::Less => i += 1,
                Ordering::Greater => j += 1,
                Ordering::Equal => {
                    sum += a[i].1.min(b[j].1);
                    (i, j) = (i + 1, j + 1);
                }
            }
        }
        sum
    }
}

fn each_word(ls: &[Line], mut f: impl FnMut(u64)) {
    let hash = BuildHasherDefault::<DefaultHasher>::default();
    let word = |c: &u8| c.is_ascii_alphanumeric() || *c == b'_' || *c >= 128;
    for l in ls {
        for w in l.text.split(|c| !word(c)).filter(|w| !w.is_empty()) {
            f(hash.hash_one(w));
        }
    }
}

/// Which blocks pair, in order: the most shared words over all pairs alike enough that `may`.
fn partners(
    ob: &[Range<usize>],
    nb: &[Range<usize>],
    ol: &[Line],
    nl: &[Line],
    may: impl Fn(usize, usize) -> bool,
    least: f32,
) -> Vec<(usize, usize)> {
    let mut weight: HashMap<u64, f32> = HashMap::new();
    for ls in [ol, nl] {
        each_word(ls, |w| *weight.entry(w).or_default() += 1.0);
    }
    weight.values_mut().for_each(|c| *c = 1.0 / c.sqrt());
    let bags = |b: &[Range<usize>], l: &[Line]| -> Vec<Bag> {
        b.iter().map(|r| Bag::of(&l[r.clone()], &weight)).collect()
    };
    let (a, b) = (bags(ob, ol), bags(nb, nl));
    let words = |x: &[Bag]| x.iter().map(|b| b.words.len()).sum::<usize>();
    if a.len() * words(&b) + b.len() * words(&a) + a.len() * b.len() > MAX_WORK {
        return Vec::new();
    }
    // What the best pairs of blocks from (i, j) on share, worked out from the end.
    let wide = b.len() + 1;
    let mut gain = vec![0f32; a.len() * b.len()];
    let mut best = vec![0f32; (a.len() + 1) * wide];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            let shared = a[i].shared(&b[j]);
            // The smaller block's share counts too: a function that lost its end is still that
            // function.
            let (small, both) = (a[i].sum.min(b[j].sum), a[i].sum + b[j].sum);
            let alike = 0.5 * (2.0 * shared / both) + 0.5 * (shared / small);
            let pairs = shared > 0.0 && alike >= least && may(i, j);
            let g = if pairs { shared * alike } else { 0.0 };
            gain[i * b.len() + j] = g;
            let with = match g > 0.0 {
                true => best[(i + 1) * wide + j + 1] + g,
                false => 0.0,
            };
            best[i * wide + j] = best[(i + 1) * wide + j]
                .max(best[i * wide + j + 1])
                .max(with);
        }
    }
    let (mut i, mut j, mut out) = (0, 0, Vec::new());
    while i < a.len() && j < b.len() {
        let g = gain[i * b.len() + j];
        if g > 0.0 && best[i * wide + j] == best[(i + 1) * wide + j + 1] + g {
            out.push((i, j));
            (i, j) = (i + 1, j + 1);
        } else if best[i * wide + j] == best[(i + 1) * wide + j] {
            i += 1;
        } else {
            j += 1;
        }
    }
    out
}
