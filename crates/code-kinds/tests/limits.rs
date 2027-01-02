//! Files made to hurt the parser: each ends in its time, none takes the process down, and what comes
//! back fits the text the browser is sent. No HTTP answer shows which of these a file ran into. What
//! they take of memory is `memory.rs`'s. No file is known that the parser panics on, so nothing here
//! or there shows [`Plain::Failed`]: that a panic ends its file alone is untested.

use code_kinds::{LONG_LINE, Lang, Limits, MOST_BYTES, Marks, Plain, STACK, Words, mark};
use rustix::time::{ClockId, clock_gettime};
use std::time::{Duration, Instant};

const MINUTE: Duration = Duration::from_secs(60);

/// A file's own limits, but `time` of a processor and as long as it takes by the clock.
fn within(time: Duration, bytes: usize) -> Limits {
    Limits {
        time,
        wait: MINUTE * 10,
        ..Limits::of(bytes)
    }
}

/// Marks `file` on a thread like the server's, and says how long a processor worked on it: the
/// machine may be busy.
fn on_a_thread(lang: Lang, file: Vec<u8>, limits: Limits) -> (Result<Marks, Plain>, Duration) {
    let work = move || {
        let now = || {
            let t = clock_gettime(ClockId::ThreadCPUTime);
            Duration::new(t.tv_sec as u64, t.tv_nsec as u32)
        };
        // Its query is compiled apart, which isn't counted.
        let _ = mark(lang, b"", limits);
        let from = now();
        let marks = mark(lang, &file, limits);
        (marks, now() - from)
    };
    let thread = std::thread::Builder::new().stack_size(STACK).spawn(work);
    thread.unwrap().join().unwrap()
}

#[test]
fn a_file_ends_in_its_time_whatever_is_in_it() {
    let time = Duration::from_millis(150);
    // Freeing what was made so far isn't counted.
    let late = time + Duration::from_millis(350);
    let pieces = [
        "(", "[", "{", "<a>", "\"", "*a_", "[a](", "- ", "`${", "> ", "/*", "fn a(){",
    ];
    let mut hostile: Vec<Vec<u8>> = pieces
        .iter()
        .map(|p| p.repeat(150_000 / p.len()).into_bytes())
        .collect();
    hostile.push(
        (0..1_000)
            .map(|k| " ".repeat(k) + "a:\n")
            .collect::<String>()
            .into(),
    );
    let mut seed = 1u32;
    hostile.push(
        std::iter::repeat_with(|| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 24) as u8
        })
        .take(300_000)
        .collect(),
    );
    let mut slow = 0;
    std::thread::scope(|s| {
        let each = Lang::ALL.chunks(Lang::ALL.len().div_ceil(4)).map(|langs| {
            let hostile = &hostile;
            s.spawn(move || {
                let mut slow = 0;
                for (&lang, file) in langs
                    .iter()
                    .flat_map(|l| hostile.iter().map(move |f| (l, f)))
                {
                    let (marks, took) = on_a_thread(lang, file.clone(), within(time, file.len()));
                    let starts = String::from_utf8_lossy(&file[..20]).into_owned();
                    assert!(took < late, "{lang:?} on {starts:?}: {took:?}");
                    assert_ne!(marks, Err(Plain::Failed), "{lang:?} on {starts:?}");
                    slow += usize::from(marks == Err(Plain::TooSlow));
                }
                slow
            })
        });
        for done in each.collect::<Vec<_>>() {
            slow += done.join().unwrap();
        }
    });
    assert!(slow > 50, "only {slow} ran into the time");
}

#[test]
fn a_step_that_reads_to_the_files_end_is_stopped_too() {
    // Each `a?` could be a pattern's start, so the scanner reads on: the parser says nothing of how
    // far it got until that's over, which took 7 s here.
    let file = b"a?".repeat(MOST_BYTES / 2);
    let limits = Limits::of(file.len());
    let (marks, took) = on_a_thread(Lang::Bash, file, limits);
    assert_eq!(marks, Err(Plain::TooSlow));
    assert!(took < limits.time + Duration::from_millis(350), "{took:?}");
}

#[test]
fn a_file_that_a_busy_machine_had_no_time_for_says_so() {
    let wait = Duration::from_millis(100);
    let limits = Limits {
        time: MINUTE,
        wait,
        ..Limits::of(MOST_BYTES)
    };
    let from = Instant::now();
    let (marks, _) = on_a_thread(Lang::Bash, b"a?".repeat(MOST_BYTES / 2), limits);
    assert_eq!(marks, Err(Plain::Starved));
    assert!(from.elapsed() < MINUTE);
}

#[test]
fn deep_nesting_is_followed_to_its_end() {
    let of = |deep: usize, open: &str, close: &str| open.repeat(deep) + "1" + &close.repeat(deep);
    for (lang, file) in [
        (Lang::Json, of(100_000, "[", "]")),
        (Lang::TypeScript, of(40_000, "(", ")")),
        (
            Lang::Rust,
            format!("const A: u8 = {};", of(40_000, "{", "}")),
        ),
        (Lang::Html, of(2_000, "<b>", "</b>")),
    ] {
        let limits = within(MINUTE, MOST_BYTES);
        let (marks, _) = on_a_thread(lang, file.into(), limits);
        let marks = marks.unwrap();
        assert!(!marks.kinds.contains(' '), "{lang:?}: one line");
    }
}

#[test]
fn a_file_is_parsed_up_to_the_largest_size_and_no_larger() {
    let file = |bytes: usize| {
        let mut file =
            b"-- one comment, as long as a line of a file's may well be\n".repeat(bytes / 58 + 1);
        file.truncate(bytes);
        file
    };
    let (marks, took) = on_a_thread(Lang::Sql, file(MOST_BYTES + 1), Limits::of(MOST_BYTES));
    assert_eq!(marks, Err(Plain::TooLarge));
    assert!(took < Duration::from_secs(1), "{took:?}");
    let (marks, _) = on_a_thread(Lang::Sql, file(MOST_BYTES), within(MINUTE, MOST_BYTES));
    assert!(marks.unwrap().kinds.starts_with("57c 57c"));
}

#[test]
fn lengths_are_those_of_the_text_the_browser_has() {
    let words = |file: &[u8]| {
        mark(Lang::Rust, file, within(MINUTE, file.len()))
            .unwrap()
            .kinds
    };
    // A character of two UTF-16 units, one of one that's four bytes as `�`, and a line's end of two.
    assert_eq!(
        words("\"🦀é\" // x\r\nfn a() {}".as_bytes()),
        "5s1_4c 2k1_1t"
    );
    assert_eq!(words(b"\"\xff\" // \xfe\n"), "3s1_4c");
    // White space between two of a kind is theirs.
    assert_eq!(words(b"pub  fn a() {}"), "7k1_1t");
    let long = |chars: usize| format!("// {}\nfn a() {{}}", "é".repeat(chars - 3));
    assert_eq!(words(long(LONG_LINE).as_bytes()), "2000c 2k1_1t");
    assert_eq!(words(long(LONG_LINE + 1).as_bytes()), " 2k1_1t");
}

#[test]
fn a_stretch_of_lines_has_their_words() {
    let mut words = Words::new("1a  2b 3c  4d");
    assert_eq!(words.take(0..2), "1a ");
    assert_eq!(words.take(1..1), "");
    assert_eq!(words.take(3..6), "3c  4d");
    // Past the last line.
    assert_eq!(words.take(6..9), "");
}
