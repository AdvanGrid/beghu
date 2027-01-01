//! Parses a text, runs its language's query, and paints each byte with what it is.

use crate::languages::Use;
use crate::{Kind, Lang, Meter, definitions, meter};
use std::cell::RefCell;
use std::ops::Range;
use tree_sitter::{
    Node, ParseOptions, ParseState, Parser, QueryCursor, QueryCursorOptions, QueryCursorState,
};

/// How deep languages are followed into each other: HTML in PHP, a script in that.
const DEEPEST: usize = 3;

/// The matches a query may have open at once. A broken file of nested brackets opens one a bracket,
/// and each step goes through them all. None of the queries needs more than a few.
const MOST_OPEN: u32 = 512;

/// How much of the text the parser gets at once.
const PIECE: usize = 64 << 10;

/// A byte's kind by its letter, or 0 for none.
type Painted = Vec<u8>;

/// Each byte's kind in `text`, and its definitions as the query found them. None if its time ran out.
pub(crate) fn file(
    lang: Lang,
    text: &str,
    meter: &mut Meter,
) -> Option<(Painted, Vec<definitions::Found>)> {
    let mut painter = Painter {
        text: text.as_bytes(),
        painted: vec![0; text.len()],
        parser: Parser::new(),
        meter,
    };
    let found = painter.paint(lang, &[], DEEPEST)?;
    Some((painter.painted, found))
}

struct Painter<'a> {
    text: &'a [u8],
    painted: Painted,
    parser: Parser,
    meter: &'a mut Meter,
}

/// A node with a kind, or with none by name.
struct Mark {
    at: Range<usize>,
    pattern: usize,
    kind: Option<Kind>,
}

/// Code in another language, in one or more pieces.
struct Injected {
    lang: Lang,
    pieces: Vec<tree_sitter::Range>,
}

impl Painter<'_> {
    /// Paints the `pieces` of the text, or all of it if there are none, as one text in `lang`.
    fn paint(
        &mut self,
        lang: Lang,
        pieces: &[tree_sitter::Range],
        deeper: usize,
    ) -> Option<Vec<definitions::Found>> {
        let compiled = self.meter.stopped(|| lang.set_up());
        self.parser
            .set_language(&compiled.language)
            .expect("the grammar fits the parser");
        self.parser
            .set_included_ranges(pieces)
            .expect("the pieces are in order");

        let (text, meter) = (self.text, &mut *self.meter);
        meter.parsing = true;
        meter::forget_largest();
        let tree = {
            let reading = RefCell::new(&mut *meter);
            let mut late = |_: &ParseState| !reading.borrow_mut().check();
            let options = ParseOptions::new().progress_callback(&mut late);
            // In pieces: a step may read on to the file's end, and nothing else is asked meanwhile. So
            // the file ends here once its time is up. Not for its memory: the end is where the
            // parser takes the most, and it's asked again before it gets there.
            let mut read = |at: usize, _| match reading.borrow_mut().late() {
                true => &[],
                false => piece(text, at),
            };
            let tree = self
                .parser
                .parse_with_options(&mut read, None, Some(options));
            meter.parsing = false;
            tree?
        };

        let mut marks = Vec::new();
        let mut injected: Vec<Injected> = Vec::new();
        let mut found = Vec::new();
        {
            let mut cursor = QueryCursor::new();
            cursor.set_match_limit(MOST_OPEN);
            // A query that's stopped ends as one that's done does. The meter knows which it was.
            let mut late = |_: &QueryCursorState| !meter.check();
            let options = QueryCursorOptions::new().progress_callback(&mut late);
            let mut matches =
                cursor.matches_with_options(&compiled.query, tree.root_node(), text, options);
            while let Some(one) = matches.next() {
                let mut label = None;
                let mut definition = None;
                let (mut names, mut body) = (None::<Range<usize>>, None);
                for capture in one.captures {
                    let node = capture.node;
                    match compiled.uses[capture.index as usize] {
                        Use::Kind(kind) => marks.push(Mark {
                            at: node.byte_range(),
                            pattern: one.pattern_index,
                            kind,
                        }),
                        Use::Definition { holds } => definition = Some((holds, node.byte_range())),
                        Use::Name => {
                            let from = names.map_or(node.start_byte(), |n| n.start);
                            names = Some(from..node.end_byte());
                        }
                        Use::Body => body = Some(node.start_byte()),
                        Use::Label => label = of_label(&text[node.byte_range()]),
                        _ if deeper == 0 => {}
                        Use::Inject(lang) => injected.push(Injected {
                            lang,
                            pieces: pieces_of(node),
                        }),
                        Use::InjectLabelled => injected.extend(label.map(|lang| Injected {
                            lang,
                            pieces: pieces_of(node),
                        })),
                        Use::Together(lang) => {
                            let same = injected.iter_mut().find(|other| other.lang == lang);
                            match same {
                                Some(other) => other.pieces.extend(pieces_of(node)),
                                None => injected.push(Injected {
                                    lang,
                                    pieces: pieces_of(node),
                                }),
                            }
                        }
                        Use::Nothing => {}
                    }
                }
                if let (Some((holds, at)), Some(name)) = (definition, names) {
                    found.push(definitions::Found {
                        at,
                        name,
                        body,
                        holds,
                    });
                }
            }
        }
        if !self.meter.check() {
            return None;
        }
        self.fill(marks, pieces);
        // Gives the tree's memory back before the next one is made.
        drop(tree);
        for Injected { lang, pieces } in injected {
            if !pieces.is_empty() {
                self.paint(lang, &pieces, deeper - 1)?;
            }
        }
        Some(found)
    }

    /// Paints `marks`, which nest as nodes of one tree do, inner ones over outer ones, and only in
    /// `pieces` if there are any. It goes over the text once, however deep they nest.
    fn fill(&mut self, mut marks: Vec<Mark>, pieces: &[tree_sitter::Range]) {
        marks.sort_unstable_by_key(|m| (m.at.start, usize::MAX - m.at.end, m.pattern));
        let mut open: Vec<Mark> = Vec::new();
        let mut at = 0;
        let mut piece = 0;
        let mut fill = |painted: &mut Painted, run: Range<usize>, kind: Option<Kind>| {
            let letter = kind.map_or(0, Kind::letter);
            if pieces.is_empty() {
                painted[run].fill(letter);
                return;
            }
            while let Some(p) = pieces.get(piece) {
                let (from, to) = (run.start.max(p.start_byte), run.end.min(p.end_byte));
                if from < to {
                    painted[from..to].fill(letter);
                }
                if p.end_byte > run.end {
                    break;
                }
                piece += 1;
            }
        };
        for next in marks.into_iter().map(Some).chain([None]) {
            let start = next.as_ref().map_or(usize::MAX, |m| m.at.start);
            while let Some(last) = open.last() {
                let end = last.at.end.min(start);
                if at < end {
                    fill(&mut self.painted, at..end, last.kind);
                    at = end;
                }
                if last.at.end > start {
                    break;
                }
                open.pop();
            }
            if let Some(next) = next {
                at = at.max(next.at.start);
                open.push(next);
            }
        }
    }
}

/// Some of `text` from `at` on, without cutting a character.
fn piece(text: &[u8], at: usize) -> &[u8] {
    let left = text.get(at..).unwrap_or_default();
    let mut long = left.len().min(PIECE);
    while long < left.len() && (0x80..0xc0).contains(&left[long]) {
        long += 1;
    }
    &left[..long]
}

/// The language a fence's label names: its first word, without what some tools put after it.
fn of_label(label: &[u8]) -> Option<Lang> {
    let label = std::str::from_utf8(label).ok()?;
    let word = label.split([' ', ',', '{', ':']).next()?;
    Lang::of_label(&word.to_ascii_lowercase())
}

/// Where `node`'s own text is: a code block in a quote has the quote's marks between its lines.
fn pieces_of(node: Node<'_>) -> Vec<tree_sitter::Range> {
    let whole = node.range();
    let mut out = Vec::new();
    let mut from = (whole.start_byte, whole.start_point);
    let mut push = |from: (usize, tree_sitter::Point), to: (usize, tree_sitter::Point)| {
        if from.0 < to.0 {
            out.push(tree_sitter::Range {
                start_byte: from.0,
                end_byte: to.0,
                start_point: from.1,
                end_point: to.1,
            });
        }
    };
    let mut walk = node.walk();
    for child in node.named_children(&mut walk) {
        if child.kind() == "block_continuation" {
            let child = child.range();
            push(from, (child.start_byte, child.start_point));
            from = (child.end_byte, child.end_point);
        }
    }
    push(from, (whole.end_byte, whole.end_point));
    out
}
