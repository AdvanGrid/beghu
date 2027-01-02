//! What each piece of a source file is, and where its functions are, from one parse of the whole
//! file: a change that starts inside a multi-line string or comment is still marked right. Mesquite
//! (tree-sitter in safe Rust) parses; the queries in `queries/`, one per language, say which nodes
//! are which [`Kind`] and which are definitions. What a kind looks like is the browser's choice.
//!
//! The files are anyone's. [`mark`] doesn't start on one over [`MOST_BYTES`], and stops parsing and
//! querying once it's over one of its [`Limits`], wherever it is: the file is then [`Plain`]. Nesting
//! is followed in loops, except in one place in the parser (it merges the ways a broken file can be
//! read), so call [`mark`] on a thread with a stack of [`STACK`] bytes.

mod definitions;
mod languages;
mod meter;
mod paint;
mod runs;

pub use definitions::Definition;
pub use languages::Lang;
pub use runs::Words;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::{Duration, Instant};

/// The version of the parsers, the queries and the two stored forms. Raise it when any of them
/// changes what comes out: kinds stored under another version are worked out again.
pub const VERSION: i64 = 3;

/// The largest file that's parsed.
pub const MOST_BYTES: usize = 4 << 20;

/// A file over this is a large one: mark one at a time, beside smaller ones.
pub const LARGE: usize = 128 << 10;

/// A file over this gets nearly all the memory there is.
const HUGE: usize = 1 << 20;

/// The [`Limits::memory`] of the files marked at once may come to this much: one of any size and a
/// small one, or a large one of up to 1 MB and three small ones. Then they all stay under 512 MB, which
/// is what a server is asked to have (`docs/deploy.md`), whatever is in them (`tests/memory.rs`).
pub const ROOM: usize = 488 << 20;

/// What a file may take, parsing and querying together.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Of a processor: what else the machine does isn't counted.
    pub time: Duration,
    /// By the clock. A file over this and not over `time` may fare better another time.
    pub wait: Duration,
    /// Of memory, in bytes, beside the file itself.
    pub memory: usize,
}

impl Limits {
    /// Those of a file of `bytes`. Most code takes 40 to 110 times its size, and fits at any. Dense
    /// code takes more, and has its colours up to 1 MB (`tests/honest.rs`): 150 times for calls, XML
    /// elements or PHP assignments that are a few characters each, which so fit up to about 3 MB, as
    /// does Markdown of short paragraphs, lists and tables, and
    /// 200 for a list of one-digit numbers or a changelog of two-word entries, up to 2 MB. Tens of
    /// thousands of comments with nothing between them may not fit: see [`LAST_STEP`].
    pub fn of(bytes: usize) -> Limits {
        Limits {
            time: Duration::from_secs(2),
            wait: Duration::from_secs(6),
            memory: if bytes <= LARGE {
                40 << 20
            } else if bytes <= HUGE {
                320 << 20
            } else {
                448 << 20
            },
        }
    }
}

/// What the parser's last step may take, as a multiple of its own stack, which it keeps in one piece:
/// at the end of a broken file it goes through the stack by up to 64 ways at once and copies what's on
/// each, and nothing stops it there. So that much is left for it. The stack is small, 512 KB for 4 MB
/// of code, unless tens of thousands of brackets are open, or as many comments follow each other.
const LAST_STEP: usize = 14;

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

/// Why a file has no kinds though its language is known. It would end the same way again, but for
/// [`Plain::Starved`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plain {
    /// It's over [`MOST_BYTES`].
    TooLarge,
    /// It's over [`Limits::time`].
    TooSlow,
    /// It's over [`Limits::memory`].
    TooMuch,
    /// It's over [`Limits::wait`].
    Starved,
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

/// The kinds and definitions of `file`, whatever its bytes are, within `limits`. Setting up a language
/// the process hasn't met yet isn't counted ([`set_up`]).
pub fn mark(lang: Lang, file: &[u8], limits: Limits) -> Result<Marks, Plain> {
    if file.len() > MOST_BYTES {
        return Err(Plain::TooLarge);
    }
    let mut meter = Meter::new(limits);
    // The lines are shown with `�` for what isn't UTF-8, and the lengths must fit that.
    let text = String::from_utf8_lossy(file);
    let found = catch_unwind(AssertUnwindSafe(|| {
        let (kinds, found) = paint::file(lang, &text, &mut meter)?;
        let marks = Marks {
            kinds: runs::words(&text, &kinds),
            definitions: definitions::in_order(&text, &kinds, found),
        };
        meter.check().then_some(marks)
    }));
    match found {
        Ok(Some(marks)) => Ok(marks),
        Ok(None) => Err(meter.over.unwrap_or(Plain::Failed)),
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

/// What a file has taken so far.
struct Meter {
    limits: Limits,
    from: Instant,
    /// The processor's time at the start, and the memory held.
    worked: Duration,
    held: isize,
    /// Whether it's the parser that takes now, whose [`LAST_STEP`] is still to come.
    parsing: bool,
    /// Which limit it's over.
    over: Option<Plain>,
}

impl Meter {
    fn new(limits: Limits) -> Meter {
        Meter {
            limits,
            from: Instant::now(),
            worked: worked(),
            held: meter::held(),
            parsing: false,
            over: None,
        }
    }

    /// Whether there's some left of everything.
    fn check(&mut self) -> bool {
        if self.over.is_some() {
            return false;
        }
        let waited = self.from.elapsed();
        let held = meter::held().wrapping_sub(self.held);
        let last = match self.parsing {
            true => LAST_STEP * meter::largest(),
            false => 0,
        };
        self.over = if held + last as isize > self.limits.memory as isize {
            Some(Plain::TooMuch)
        } else if waited < self.limits.time.min(self.limits.wait) {
            // It can't have worked for longer, and to ask is a call to the system.
            None
        } else if worked().saturating_sub(self.worked) >= self.limits.time {
            Some(Plain::TooSlow)
        } else {
            (waited >= self.limits.wait).then_some(Plain::Starved)
        };
        self.over.is_none()
    }

    /// Whether its time is up.
    fn late(&mut self) -> bool {
        !self.check() && self.over != Some(Plain::TooMuch)
    }

    /// Runs `f` without counting what it takes.
    fn stopped<T>(&mut self, f: impl FnOnce() -> T) -> T {
        let (from, was, held) = (Instant::now(), worked(), meter::held());
        let out = f();
        self.from += from.elapsed();
        self.worked += worked().saturating_sub(was);
        self.held += meter::held().wrapping_sub(held);
        out
    }
}

/// How long this thread has had a processor.
fn worked() -> Duration {
    let t = rustix::time::clock_gettime(rustix::time::ClockId::ThreadCPUTime);
    Duration::new(t.tv_sec as u64, t.tv_nsec as u32)
}
