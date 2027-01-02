//! A file's functions, and what holds them.

use crate::Kind;
use std::ops::Range;

/// The most characters a name is kept with.
const LONGEST: usize = 100;

/// A function, method or test, or something that holds them: a class, an `impl`, a module, a test
/// suite. Lines are counted from 0.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Definition {
    /// Its name as the file writes it (`Display for Point`), or a test's title. On one line.
    pub name: String,
    /// Whether it's a holder, not a function.
    pub holds: bool,
    /// Its first line.
    pub start: u32,
    /// The last line before its body's text: its signature is `start..=signature`.
    pub signature: u32,
    /// Its last line.
    pub end: u32,
}

impl Definition {
    /// Their stored form, a line each.
    pub fn write(all: &[Definition]) -> String {
        let line = |d: &Definition| {
            let what = if d.holds { 'h' } else { 'f' };
            format!("{} {} {} {what} {}\n", d.start, d.signature, d.end, d.name)
        };
        all.iter().map(line).collect()
    }

    /// Reads [`Definition::write`]'s form. None if it isn't.
    pub fn read(text: &str) -> Option<Vec<Definition>> {
        let line = |line: &str| {
            let mut parts = line.splitn(5, ' ');
            Some(Definition {
                start: parts.next()?.parse().ok()?,
                signature: parts.next()?.parse().ok()?,
                end: parts.next()?.parse().ok()?,
                holds: parts.next()? == "h",
                name: parts.next()?.to_owned(),
            })
        };
        text.lines().map(line).collect()
    }
}

/// A definition as a query found it, in bytes.
pub(crate) struct Found {
    pub at: Range<usize>,
    pub name: Range<usize>,
    /// Where its body starts.
    pub body: Option<usize>,
    pub holds: bool,
}

/// `found` in `text`, whose bytes are `painted` with their kinds.
pub(crate) fn in_order(text: &str, painted: &[u8], mut found: Vec<Found>) -> Vec<Definition> {
    // Two patterns can find one node (`impl Point`, `impl Display for Point`): the longer name is it.
    found.sort_unstable_by_key(|f| (f.at.start, usize::MAX - f.at.end, usize::MAX - f.name.len()));
    found.dedup_by(|a, b| a.at == b.at);

    // Every line's start, to find a byte's line by.
    let starts: Vec<usize> = std::iter::once(0)
        .chain(text.match_indices('\n').map(|(at, _)| at + 1))
        .collect();
    let line = |byte: usize| (starts.partition_point(|&start| start <= byte) - 1) as u32;
    let (bytes, comment) = (text.as_bytes(), Kind::Comment.letter());
    found
        .into_iter()
        .filter_map(|f| {
            let start = line(f.at.start);
            // A body on the lines below its signature starts after the line that ends that. So does
            // a comment between the two, which some grammars leave out of the body.
            let before = f.body.map(|body| {
                let blank = |&at: &usize| bytes[at].is_ascii_whitespace() || painted[at] == comment;
                body - (0..body).rev().take_while(blank).count()
            });
            let end = line(f.at.end.saturating_sub(1).max(f.at.start));
            let name = name(&text[f.name]);
            (!name.is_empty()).then(|| Definition {
                name,
                holds: f.holds,
                start,
                signature: before.map_or(start, |b| line(b.saturating_sub(1)).clamp(start, end)),
                end,
            })
        })
        .collect()
}

/// A name on one line, without a title's quotes.
fn name(text: &str) -> String {
    let quote = |c: char| matches!(c, '"' | '\'' | '`');
    let bare = match text.chars().next() {
        Some(c) if quote(c) => text[1..].strip_suffix(c).unwrap_or(&text[1..]),
        _ => text,
    };
    let mut out = String::new();
    let mut long = 0;
    for word in bare.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
            long += 1;
        }
        for c in word.chars() {
            if long >= LONGEST {
                out.push('…');
                return out;
            }
            out.push(c);
            long += 1;
        }
    }
    out
}
