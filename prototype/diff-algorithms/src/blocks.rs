//! Candidate D: C's changes, each cut at its top-level blocks, so a removed block sits right above
//! the added one it became. Lines are never reordered: old and new line numbers only go up.
//!
//! A change is a run of removed lines and a run of added ones. Each run is cut where its brackets
//! ({} [] ()) are all closed, back at the run's lowest indentation: whole functions, statements
//! over several lines, paragraphs of short ones; comments stay with what follows them. Blocks pair
//! up in order by the words they share. Every pair is its own change, and what has no partner is
//! drawn between them.
use crate::algo::Hunk;
use std::collections::HashMap;
use std::ops::Range;

/// The share of their words two blocks must have in common to pair.
const ALIKE: f32 = 0.4;
/// The same for blocks inside a pair. Only blocks in brackets of their own pair there (a class's
/// methods, a list's entries): cutting between statements would break up a rewritten function.
const ALIKE_INSIDE: f32 = 0.6;
/// Past this many words to compare in one change (every block's with every other's), it stays as C
/// draws it.
const MAX_WORK: usize = 10_000_000;
/// Only a line's first bytes are read for brackets and words.
const MAX_LINE: usize = 1000;
const DEEPEST: u32 = 4;
/// How often MAX_WORK was reached, for the measurements.
pub static TOO_MUCH: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[derive(PartialEq, Clone, Copy)]
enum Kind { Blank, Comment, Follows, Code }

struct Line { kind: Kind, indent: u32, after: i32 }

fn cut_line(l: &[u8]) -> &[u8] { &l[..l.len().min(MAX_LINE)] }

/// Each line's kind, indentation, and bracket depth after it, counted from the range's start.
fn read(ls: &[&[u8]]) -> Vec<Line> {
    let mut depth = 0i32;
    ls.iter().map(|l| {
        let l = cut_line(l);
        let t = l.trim_ascii();
        let indent = l.iter().take_while(|c| matches!(c, b' ' | b'\t')).map(|c| if *c == b'\t' { 4 } else { 1 }).sum();
        let starts = |p: &[&str]| p.iter().any(|p| t.starts_with(p.as_bytes()));
        let kind = if t.is_empty() { Kind::Blank }
            else if starts(&["//", "/*", "* ", "*/", "# ", "#[", "@", "--", "<!--", "\"\"\""]) || t == b"*" || t == b"#" { Kind::Comment }
            else if starts(&["{", "}", ")", "]", "else", "elif", "except", "finally", "catch"]) { Kind::Follows }
            else { Kind::Code };
        if kind != Kind::Comment { depth += brackets(t) }
        Line { kind, indent, after: depth }
    }).collect()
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
                while j < t.len() && t[j] != q { j += 1 + (t[j] == b'\\') as usize }
                if j < t.len() { i = j }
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

/// The lowest indentation in a run.
fn flat(ls: &[Line]) -> u32 { ls.iter().filter(|l| l.kind != Kind::Blank).map(|l| l.indent).min().unwrap_or(0) }

/// A run's top-level blocks, as ranges of its lines, covering all of them.
fn blocks(ls: &[Line]) -> Vec<Range<usize>> {
    if ls.is_empty() { return vec![] }
    let low = ls.iter().map(|l| l.after).min().unwrap().min(0);
    let flat = flat(ls);
    // Units: from one line where every bracket is closed to the next.
    let mut units: Vec<Range<usize>> = vec![];
    for (i, l) in ls.iter().enumerate() {
        let closed = if i == 0 { true } else { ls[i - 1].after == low };
        let top = closed && l.indent == flat && matches!(l.kind, Kind::Code | Kind::Comment);
        match units.last_mut() { Some(u) if !top => u.end = i + 1, _ => units.push(i..i + 1) }
    }
    // Comments go with what follows, and short units in one paragraph are one block.
    let blank_end = |u: &Range<usize>| ls[u.end - 1].kind == Kind::Blank;
    let ink = |u: &Range<usize>| u.clone().filter(|&i| ls[i].kind != Kind::Blank).count();
    let mut out: Vec<(Range<usize>, bool, bool)> = vec![]; // range, only comments so far, short
    for u in units {
        let comment = u.clone().all(|i| matches!(ls[i].kind, Kind::Comment | Kind::Blank));
        let short = ink(&u) < 3;
        if let Some((l, c, s)) = out.last_mut() {
            if !blank_end(l) && (*c || (*s && short && !comment)) {
                l.end = u.end;
                (*c, *s) = (*c && comment, short);
                continue;
            }
        }
        out.push((u, comment, short));
    }
    out.into_iter().map(|x| x.0).collect()
}

/// Each word once, sorted, with its weight times how often it's there.
type Bag = Vec<(u64, f32)>;

/// A block's words, each weighed by how rare it is in the change: `const` says little.
fn bag(ls: &[&[u8]], weight: &HashMap<u64, f32>) -> (Bag, f32) {
    let (mut b, mut sum) = (Bag::new(), 0.0);
    words(ls, |w| { let x = weight[&w]; b.push((w, x)); sum += x });
    b.sort_unstable_by_key(|x| x.0);
    b.dedup_by(|x, l| { let same = x.0 == l.0; if same { l.1 += x.1 } same });
    (b, sum)
}

fn words(ls: &[&[u8]], mut f: impl FnMut(u64)) {
    use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};
    let h = BuildHasherDefault::<DefaultHasher>::default();
    for l in ls { for w in cut_line(l).split(|c| !(c.is_ascii_alphanumeric() || *c == b'_' || *c >= 128)) { if !w.is_empty() { f(h.hash_one(w)) } } }
}

fn shared(a: &Bag, b: &Bag) -> f32 {
    let (mut i, mut j, mut s) = (0, 0, 0.0);
    while i < a.len() && j < b.len() {
        match a[i].0.cmp(&b[j].0) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            _ => { s += a[i].1.min(b[j].1); i += 1; j += 1 }
        }
    }
    s
}

pub fn pair_blocks(h: Vec<Hunk>, old: &[&[u8]], new: &[&[u8]]) -> Vec<Hunk> {
    let mut out = vec![];
    for (k, (o, n)) in h.iter().enumerate() {
        let (mut o, mut n) = (o.start as usize..o.end as usize, n.start as usize..n.end as usize);
        // A closing bracket right after the change may be the last block's own: it's cut along with
        // it, and is unchanged again where both sides' last blocks end with it.
        let next = h.get(k + 1).map_or(old.len(), |x| x.0.start as usize);
        if !o.is_empty() && !n.is_empty() && o.end < next && closes(old[o.end]) { o.end += 1; n.end += 1 }
        split(o, n, old, new, 0, &mut out)
    }
    out
}

fn closes(l: &[u8]) -> bool {
    let t = l.trim_ascii();
    t.len() <= 4 && matches!(t.first(), Some(b'}' | b')' | b']'))
}

/// `o` and `n` without the lines both end with.
fn trim(mut o: Range<usize>, mut n: Range<usize>, old: &[&[u8]], new: &[&[u8]]) -> (Range<usize>, Range<usize>) {
    while !o.is_empty() && !n.is_empty() && old[o.end - 1] == new[n.end - 1] { o.end -= 1; n.end -= 1 }
    (o, n)
}

fn put(o: Range<usize>, n: Range<usize>, out: &mut Vec<Hunk>) {
    if o.is_empty() && n.is_empty() { return }
    // Touching changes that draw the same rows as one are one: a cut is an added line right above a
    // removed one, nothing else.
    if let Some(l) = out.last_mut() && (l.0.end, l.1.end) == (o.start as u32, n.start as u32) && (l.1.is_empty() || o.is_empty()) {
        (l.0.end, l.1.end) = (o.end as u32, n.end as u32);
        return;
    }
    out.push((o.start as u32..o.end as u32, n.start as u32..n.end as u32))
}

fn split(o: Range<usize>, n: Range<usize>, old: &[&[u8]], new: &[&[u8]], deep: u32, out: &mut Vec<Hunk>) {
    let (ol, nl) = (&old[o.clone()], &new[n.clone()]);
    if ol.is_empty() || nl.is_empty() { return put(o, n, out) }
    let (or, nr) = (read(ol), read(nl));
    let (ob, nb) = (blocks(&or), blocks(&nr));
    // Both runs may start inside the same block: what's left of it pairs, whatever its words.
    let rest = |ls: &[Line], b: &[Range<usize>]| (ls[0].kind == Kind::Follows || ls[0].after < 0 || ls[b[0].end - 1].after < 0) as usize;
    let tail = deep == 0 && rest(&or, &ob) == 1 && rest(&nr, &nb) == 1;
    let own = |ls: &[Line], b: &Range<usize>| deep == 0 || b.len() > 3 && ls[b.clone()].iter().any(|l| l.after > ls[b.end - 1].after);
    // Inside a pair, code that moved in or out a level was rewritten: only blocks at one level pair.
    let level = deep == 0 || flat(&or) == flat(&nr);
    let (oo, no): (Vec<bool>, Vec<bool>) = (ob.iter().map(|b| own(&or, b)).collect(), nb.iter().map(|b| own(&nr, b)).collect());
    let pairs = if deep == 0 && ob.len() == 1 && nb.len() == 1 { vec![(0, 0)] }
        else if tail { let mut p = vec![(0, 0)]; p.extend(pair(&ob[1..], &nb[1..], ol, nl, |_, _| true, ALIKE).into_iter().map(|(a, b)| (a + 1, b + 1))); p }
        else { pair(&ob, &nb, ol, nl, |i, j| oo[i] && no[j] && level, if deep == 0 { ALIKE } else { ALIKE_INSIDE }) };
    if pairs.is_empty() { let (o, n) = trim(o, n, old, new); return put(o, n, out) }
    let (mut i, mut j) = (0, 0); // blocks drawn so far
    let at = |b: &[Range<usize>], k: usize, end: usize| b.get(k).map_or(end, |b| b.start);
    for (a, b) in pairs {
        let gap = (o.start + at(&ob, i, ol.len())..o.start + ob[a].start, n.start + at(&nb, j, nl.len())..n.start + nb[b].start);
        put(gap.0, gap.1, out);
        inside(o.start + ob[a].start..o.start + ob[a].end, n.start + nb[b].start..n.start + nb[b].end, old, new, deep, out);
        (i, j) = (a + 1, b + 1);
    }
    let (o, n) = trim(o.start + at(&ob, i, ol.len())..o.end, n.start + at(&nb, j, nl.len())..n.end, old, new);
    put(o, n, out);
}

/// A pair, cut again at the blocks inside its brackets when some of those pair up too. The lines
/// both end with (a `}` and a blank line, mostly) are unchanged.
fn inside(o: Range<usize>, n: Range<usize>, old: &[&[u8]], new: &[&[u8]], deep: u32, out: &mut Vec<Hunk>) {
    // Blank lines after a shared `}` don't hide it: they're a change of their own.
    let ink = |r: &Range<usize>, all: &[&[u8]]| r.start + all[r.clone()].iter().rposition(|l| !l.trim_ascii().is_empty()).map_or(0, |i| i + 1);
    let (oe, ne) = (ink(&o, old), ink(&n, new));
    if (oe < o.end) != (ne < n.end) && oe > o.start && ne > n.start && old[oe - 1] == new[ne - 1] && closes(old[oe - 1]) {
        inside(o.start..oe, n.start..ne, old, new, deep, out);
        return put(oe..o.end, ne..n.end, out);
    }
    let (o, n) = trim(o, n, old, new);
    let body = |r: &Range<usize>, all: &[&[u8]]| -> Option<Range<usize>> {
        let ls = read(&all[r.clone()]);
        let first = ls.iter().position(|l| l.after > 0)?;
        let last = ls.iter().rposition(|l| l.kind != Kind::Blank)?;
        let end = if ls[last].after <= 0 { last } else { ls.len() };
        (end > first + 1).then(|| r.start + first + 1..r.start + end)
    };
    if deep < DEEPEST && let (Some(ob), Some(nb)) = (body(&o, old), body(&n, new)) {
        let mut within = vec![];
        split(ob.clone(), nb.clone(), old, new, deep + 1, &mut within);
        if within.len() > 1 {
            put(o.start..ob.start, n.start..nb.start, out);
            out.extend(within);
            return put(ob.end..o.end, nb.end..n.end, out);
        }
    }
    put(o, n, out)
}

/// Which blocks pair, in order: the most shared words over all pairs alike enough.
fn pair(ob: &[Range<usize>], nb: &[Range<usize>], ol: &[&[u8]], nl: &[&[u8]], may: impl Fn(usize, usize) -> bool, least: f32) -> Vec<(usize, usize)> {
    let mut count: HashMap<u64, f32> = HashMap::new();
    for ls in [ol, nl] { words(ls, |w| *count.entry(w).or_default() += 1.0) }
    count.values_mut().for_each(|c| *c = 1.0 / c.sqrt());
    let bags = |b: &[Range<usize>], l: &[&[u8]]| b.iter().map(|r| bag(&l[r.clone()], &count)).collect::<Vec<_>>();
    let (a, b) = (bags(ob, ol), bags(nb, nl));
    let size = |x: &[(Bag, f32)]| x.iter().map(|b| b.0.len()).sum::<usize>();
    if a.len() * size(&b) + b.len() * size(&a) + a.len() * b.len() > MAX_WORK { TOO_MUCH.fetch_add(1, std::sync::atomic::Ordering::Relaxed); return vec![] }
    let w = b.len() + 1;
    let mut gain = vec![0f32; a.len() * b.len()];
    let mut t = vec![0f32; (a.len() + 1) * w];
    for i in (0..a.len()).rev() { for j in (0..b.len()).rev() {
        let s = shared(&a[i].0, &b[j].0);
        // The smaller block's share counts too: a function that lost its end is still that function.
        let (small, both) = (a[i].1.min(b[j].1), a[i].1 + b[j].1);
        let alike = 0.5 * (2.0 * s / both) + 0.5 * (s / small);
        let g = if s > 0.0 && alike >= least && may(i, j) { s * alike } else { 0.0 };
        gain[i * b.len() + j] = g;
        t[i * w + j] = t[(i + 1) * w + j].max(t[i * w + j + 1]).max(if g > 0.0 { t[(i + 1) * w + j + 1] + g } else { 0.0 });
    } }
    let (mut i, mut j, mut out) = (0, 0, vec![]);
    while i < a.len() && j < b.len() {
        let g = gain[i * b.len() + j];
        if g > 0.0 && t[i * w + j] == t[(i + 1) * w + j + 1] + g { out.push((i, j)); i += 1; j += 1 }
        else if t[i * w + j] == t[(i + 1) * w + j] { i += 1 } else { j += 1 }
    }
    out
}
