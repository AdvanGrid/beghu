//! Files made to hurt the parser: each ends in its time, none takes the process down, and what comes
//! back fits the text the browser is sent. No HTTP answer shows which of these a file ran into.

use code_kinds::{LONG_LINE, Lang, MOST_BYTES, Marks, Plain, STACK, TIME, Words, mark};
use std::time::{Duration, Instant};

/// Marks `file` on a thread like the server's.
fn on_a_thread(lang: Lang, file: Vec<u8>, time: Duration) -> (Result<Marks, Plain>, Duration) {
    let work = move || {
        // Its query is compiled apart, which isn't counted.
        let _ = mark(lang, b"", TIME);
        let from = Instant::now();
        let marks = mark(lang, &file, time);
        (marks, from.elapsed())
    };
    let thread = std::thread::Builder::new().stack_size(STACK).spawn(work);
    thread.unwrap().join().unwrap()
}

#[test]
fn a_file_ends_in_its_time_whatever_is_in_it() {
    let time = Duration::from_millis(150);
    // Freeing what was made so far isn't counted, and the machine may be busy.
    let late = time + Duration::from_secs(5);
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
                    let (marks, took) = on_a_thread(lang, file.clone(), time);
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
        let (marks, _) = on_a_thread(lang, file.into(), Duration::from_secs(60));
        let marks = marks.unwrap();
        assert!(!marks.kinds.contains(' '), "{lang:?}: one line");
    }
}

#[test]
fn a_file_is_parsed_up_to_the_largest_size_and_no_larger() {
    let file = |bytes: usize| {
        let mut file = b"-- one comment\n".repeat(bytes / 15 + 1);
        file.truncate(bytes);
        file
    };
    let (marks, took) = on_a_thread(Lang::Sql, file(MOST_BYTES + 1), TIME);
    assert_eq!(marks, Err(Plain::TooLarge));
    assert!(took < Duration::from_secs(1), "{took:?}");
    let (marks, _) = on_a_thread(Lang::Sql, file(MOST_BYTES), TIME * 30);
    assert!(marks.unwrap().kinds.starts_with("14c 14c"));
}

#[test]
fn lengths_are_those_of_the_text_the_browser_has() {
    let words = |file: &[u8]| mark(Lang::Rust, file, TIME * 10).unwrap().kinds;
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
