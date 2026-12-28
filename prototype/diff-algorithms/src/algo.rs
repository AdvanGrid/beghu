//! The candidates. Each takes two files as bytes and gives the changed line ranges.
use std::collections::HashMap;
use std::ops::Range;

/// Lines `old` replaced by lines `new`, 0-based.
pub type Hunk = (Range<u32>, Range<u32>);

pub fn lines(b: &[u8]) -> Vec<&[u8]> {
    b.split_inclusive(|&c| c == b'\n').collect()
}

pub const ALL: &[&str] = &[
    "imara-myers", "imara-histogram", "gix-myers", "gix-minimal", "gix-histogram",
    "similar-myers", "similar-patience", "similar-histogram", "gix-hashed", "joined", "blocks",
];

pub fn run(name: &str, old: &[u8], new: &[u8]) -> Vec<Hunk> {
    match name {
        "imara-myers" => imara(imara_diff::Algorithm::Myers, old, new),
        "imara-histogram" => imara(imara_diff::Algorithm::Histogram, old, new),
        "gix-myers" => gix(gix_imara_diff::Algorithm::Myers, old, new),
        "gix-minimal" => gix(gix_imara_diff::Algorithm::MyersMinimal, old, new),
        "gix-histogram" => gix(gix_imara_diff::Algorithm::Histogram, old, new),
        "similar-myers" => sim(similar::Algorithm::Myers, old, new),
        "similar-patience" => sim(similar::Algorithm::Patience, old, new),
        "similar-histogram" => sim(similar::Algorithm::Histogram, old, new),
        "gix-hashed" => {
            let mut l = crate::hashed::Lines::new();
            let (o, n) = (l.read(old).unwrap(), l.read(new).unwrap());
            l.diff(&o, &n)
        }
        "joined" => join_short(run("gix-myers", old, new), &lines(old)),
        "blocks" => crate::blocks::pair_blocks(run("joined", old, new), &lines(old), &lines(new)),
        _ => panic!("no algorithm {name}"),
    }
}

fn imara(a: imara_diff::Algorithm, old: &[u8], new: &[u8]) -> Vec<Hunk> {
    use imara_diff::{Diff, InternedInput, sources::byte_lines};
    let input = InternedInput::new(byte_lines(old), byte_lines(new));
    let mut d = Diff::compute(a, &input);
    d.postprocess_lines(&input);
    d.hunks().map(|h| (h.before, h.after)).collect()
}

fn gix(a: gix_imara_diff::Algorithm, old: &[u8], new: &[u8]) -> Vec<Hunk> {
    use gix_imara_diff::{Diff, InternedInput, sources::byte_lines};
    let input = InternedInput::new(byte_lines(old), byte_lines(new));
    let mut d = Diff::compute(a, &input);
    d.postprocess_lines(&input);
    d.hunks().map(|h| (h.before, h.after)).collect()
}

fn sim(a: similar::Algorithm, old: &[u8], new: &[u8]) -> Vec<Hunk> {
    let (o, n) = (lines(old), lines(new));
    let mut ids: HashMap<&[u8], u32> = HashMap::new();
    let mut id = |l| { let k = ids.len() as u32; *ids.entry(l).or_insert(k) };
    let (o, n): (Vec<u32>, Vec<u32>) = (o.into_iter().map(&mut id).collect(), n.into_iter().map(&mut id).collect());
    merge(similar::capture_diff_slices(a, &o, &n).iter()
        .filter(|op| op.tag() != similar::DiffTag::Equal)
        .map(|op| { let (a, b) = (op.old_range(), op.new_range()); (a.start as u32..a.end as u32, b.start as u32..b.end as u32) }))
}

/// Touching changes are one hunk, as git prints them.
pub fn merge(it: impl Iterator<Item = Hunk>) -> Vec<Hunk> {
    let mut out: Vec<Hunk> = vec![];
    for h in it {
        match out.last_mut() {
            Some(l) if l.0.end == h.0.start && l.1.end == h.1.start => { l.0.end = h.0.end; l.1.end = h.1.end }
            _ => out.push(h),
        }
    }
    out
}

/// The hunks of a unified diff with any context.
pub fn parse_patch(p: &str) -> Vec<Hunk> {
    let mut out = vec![];
    let (mut o, mut n) = (0u32, 0u32);
    for l in p.split('\n') {
        match l.as_bytes().first() {
            Some(b'@') => {
                let mut f = l.split(' ').skip(1);
                let mut at = || { let s = &f.next().unwrap()[1..]; let mut x = s.split(','); let a: u32 = x.next().unwrap().parse().unwrap(); let c: u32 = x.next().map_or(1, |c| c.parse().unwrap()); if c == 0 { a } else { a - 1 } };
                o = at(); n = at();
            }
            Some(b'-') => { out.push((o..o + 1, n..n)); o += 1 }
            Some(b'+') => { out.push((o..o, n..n + 1)); n += 1 }
            Some(b' ') | Some(b'\r') => { o += 1; n += 1 }
            Some(b'\\') | None => {}
            _ => { o += 1; n += 1 }
        }
    }
    merge(out.into_iter())
}

/// VS Code's `removeVeryShortMatchingLinesBetweenDiffs`: unchanged lines with at most 4 characters
/// that aren't spaces join the changes around them when either change is over 5 lines, so a
/// rewritten function doesn't break up at every `}` and blank line.
pub fn join_short(mut h: Vec<Hunk>, old: &[&[u8]]) -> Vec<Hunk> {
    for _ in 0..10 {
        let before = h.len();
        let mut out: Vec<Hunk> = vec![];
        for x in h {
            if let Some(l) = out.last_mut() {
                let gap = &old[l.0.end as usize..x.0.start as usize];
                let ink = gap.iter().flat_map(|l| l.iter()).filter(|c| !c.is_ascii_whitespace()).take(5).count();
                let size = |h: &Hunk| h.0.len() + h.1.len();
                if ink <= 4 && (size(l) > 5 || size(&x) > 5) { l.0.end = x.0.end; l.1.end = x.1.end; continue }
            }
            out.push(x);
        }
        h = out;
        if h.len() == before { break }
    }
    h
}
