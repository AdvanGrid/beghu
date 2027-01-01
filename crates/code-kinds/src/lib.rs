//! What each piece of a source file is, and where its functions are, from one parse of the whole
//! file: a change that starts inside a multi-line string or comment is still marked right. Mesquite
//! (tree-sitter in safe Rust) parses; the queries in `queries/`, one per language, say which nodes
//! are which [`Kind`] and which are definitions. What a kind looks like is the browser's choice.
//!
//! The files are anyone's. [`mark`] doesn't start on one over [`MOST_BYTES`], and stops parsing and
//! querying once its time is up, wherever it is: the file is then [`Plain`]. Nesting is followed in
//! loops, except in one place in the parser (it merges the ways a broken file can be read), so call
//! [`mark`] on a thread with a stack of [`STACK`] bytes.

mod definitions;
mod languages;
mod paint;
mod runs;

pub use definitions::Definition;
pub use languages::Lang;
pub use runs::Words;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::{Duration, Instant};

/// The version of the parsers, the queries and the two stored forms. Raise it when any of them
/// changes what comes out: kinds stored under another version are worked out again.
pub const VERSION: i64 = 1;

/// The largest file that's parsed. At this size SQL, the hungriest, takes about 430 MB.
pub const MOST_BYTES: usize = 4 << 20;

/// How long a file may take, parsing and querying together.
pub const TIME: Duration = Duration::from_secs(2);

/// The stack [`mark`]'s thread needs. Only the part that's used takes memory.
pub const STACK: usize = 256 << 20;

/// A line with more characters than this has no kinds.
pub const LONG_LINE: usize = 2_000;

/// What a piece of code is. The browser has a colour for each (`web/src/md/tokens.stylex.ts`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Names of fields, properties, columns, parameters and attributes.
    Attr,
    Comment,
    Keyword,
    /// Numbers, and constants such as `true`.
    Number,
    String,
    /// Names of functions, where they're defined and where they're called.
    Title,
    Type,
}

impl Kind {
    /// The letter that stands for it in [`Marks::kinds`].
    pub fn letter(self) -> u8 {
        match self {
            Kind::Attr => b'a',
            Kind::Comment => b'c',
            Kind::Keyword => b'k',
            Kind::Number => b'n',
            Kind::String => b's',
            Kind::Title => b't',
            Kind::Type => b'y',
        }
    }
}

/// What [`mark`] found in a file.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Marks {
    /// A word per line, with a space between two: the line's runs, each its length in UTF-16 units
    /// and then the kind's letter, or `_` for none (`3k1_9t`). What follows a line's last run has no
    /// kind, so a plain line's word is empty.
    pub kinds: String,
    /// The functions and what holds them, by where they start, each after the one it's in.
    pub definitions: Vec<Definition>,
}

/// Why a file has no kinds though its language is known. It would end the same way again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plain {
    /// It's over [`MOST_BYTES`].
    TooLarge,
    /// Its time ran out.
    TooSlow,
    /// The parser panicked on it.
    Failed,
}

/// Sets every language up, which takes a second in all, and about 15 MB: the first file of each
/// would wait up to 0.3 s for it otherwise.
pub fn set_up() {
    for lang in Lang::ALL {
        lang.set_up();
    }
}

/// The kinds and definitions of `file`, whatever its bytes are, within `time`. Setting up a language
/// the process hasn't met yet isn't counted ([`set_up`]).
pub fn mark(lang: Lang, file: &[u8], time: Duration) -> Result<Marks, Plain> {
    if file.len() > MOST_BYTES {
        return Err(Plain::TooLarge);
    }
    // The lines are shown with `�` for what isn't UTF-8, and the lengths must fit that.
    let text = String::from_utf8_lossy(file);
    let found = catch_unwind(AssertUnwindSafe(|| {
        lang.set_up();
        let mut clock = Clock {
            until: Instant::now() + time,
            over: false,
        };
        let (kinds, found) = paint::file(lang, &text, &mut clock)?;
        let marks = Marks {
            kinds: runs::words(&text, &kinds),
            definitions: definitions::in_order(&text, found),
        };
        clock.check().then_some(marks)
    }));
    match found {
        Ok(Some(marks)) => Ok(marks),
        Ok(None) => Err(Plain::TooSlow),
        Err(_) => Err(Plain::Failed),
    }
}

/// `marks` to read next to `text`, its own: each line with its kinds' letters under it, then the
/// definitions. The samples' committed results are in this form.
pub fn shown(text: &str, marks: &Marks) -> String {
    let mut out = String::new();
    for (line, word) in text.lines().zip(marks.kinds.split(' ')) {
        let mut under = String::new();
        for (long, kind) in runs::runs(word) {
            under.extend(std::iter::repeat_n(
                if kind == '_' { ' ' } else { kind },
                long,
            ));
        }
        out += &format!("  {line}\n");
        if !under.is_empty() {
            out += &format!("| {under}\n");
        }
    }
    out.push('\n');
    for d in &marks.definitions {
        let what = if d.holds { "holder" } else { "function" };
        let (start, signature, end) = (d.start + 1, d.signature + 1, d.end + 1);
        out += &format!("{what} {} : {start}-{signature}-{end}\n", d.name);
    }
    out
}

/// The tree the parser makes of `file`, to write queries against.
pub fn tree(lang: Lang, file: &str) -> String {
    let mut parser = tree_sitter::Parser::new();
    parser
        .set_language(&lang.set_up().language)
        .expect("the grammar fits the parser");
    let tree = parser.parse(file, None).expect("nothing stops it");
    format!("{:#}", tree.root_node())
}

/// A file's time.
struct Clock {
    until: Instant,
    over: bool,
}

impl Clock {
    /// Whether there's time left.
    fn check(&mut self) -> bool {
        self.over = self.over || Instant::now() >= self.until;
        !self.over
    }

    /// Runs `f` without counting its time.
    fn stopped<T>(&mut self, f: impl FnOnce() -> T) -> T {
        let from = Instant::now();
        let out = f();
        self.until += from.elapsed();
        out
    }
}
