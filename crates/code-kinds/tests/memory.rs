//! What files made to fill the memory take of it, as many at once as the server marks: together they
//! stay under what `docs/deploy.md` asks a server to have. No HTTP answer shows it. It's measured on
//! the whole process, so nothing else may run beside it: this file has one test.
#![cfg(target_os = "linux")]

use code_kinds::{LARGE, Lang, Limits, MOST_BYTES, Plain, ROOM, STACK, mark, set_up};
use std::sync::Mutex;
use std::time::Duration;

/// What `docs/deploy.md` says colouring may take.
const MOST: u64 = 512 << 20;

/// Files whose parse holds more the longer it goes on: nested ways to read them that stay open, and
/// trees of many small nodes.
const HUNGRY: &[(Lang, &str)] = &[
    (Lang::Markdown, "> "),
    (Lang::Markdown, "- "),
    (Lang::Lua, "{"),
    (Lang::Cpp, "(a,"),
    (Lang::Rust, "{"),
    (Lang::Go, "[a]("),
    (Lang::TypeScript, "<a b="),
    (Lang::Php, "<a>"),
    (Lang::Html, "<a>"),
    (Lang::Sql, "(1, 'a', NULL),\n"),
    (Lang::Xml, "[a]("),
    (Lang::Python, "${"),
];

/// One of the process's numbers in `/proc/self/status`, in bytes.
fn memory(field: &str) -> u64 {
    let all = std::fs::read_to_string("/proc/self/status").unwrap();
    let line = all.lines().find(|l| l.starts_with(field)).unwrap();
    let kb = line.split_whitespace().nth(1).unwrap();
    kb.parse::<u64>().unwrap() << 10
}

/// Files of the same size, and a piece each that's repeated to fill them.
type Files = Mutex<Vec<(Lang, usize, &'static str)>>;

/// Marks the files `left` has on a thread like the server's, one after the other, and counts those
/// that ran into their memory.
fn mark_all(left: &Files) -> usize {
    let mut much = 0;
    loop {
        let Some((lang, bytes, piece)) = left.lock().unwrap().pop() else {
            return much;
        };
        let file = piece.repeat(bytes / piece.len());
        // Their time isn't what stops them here: what they'd take on a faster machine counts.
        let limits = Limits {
            time: Duration::from_secs(8),
            wait: Duration::from_secs(600),
            ..Limits::of(bytes)
        };
        let marks = mark(lang, file.as_bytes(), limits);
        assert_ne!(marks, Err(Plain::Failed), "{lang:?} {piece:?}");
        much += usize::from(marks == Err(Plain::TooMuch));
        give_back();
    }
}

/// What's freed goes back to the system, as the server has it after each such file.
fn give_back() {
    #[cfg(target_env = "gnu")]
    // SAFETY: it only looks through the heaps, each under its lock.
    unsafe {
        libc::malloc_trim(0);
    }
}

#[test]
fn hungry_files_marked_at_once_stay_under_what_a_server_is_asked_for() {
    set_up();
    let of = |bytes| {
        let file = move |&(lang, piece)| (lang, bytes, piece);
        HUNGRY.iter().map(file)
    };
    // The most that `ROOM` lets be marked at once: a file of the largest size and a small one, and one
    // that leaves room for three.
    for (bytes, beside) in [(MOST_BYTES, 1), (1 << 20, 3)] {
        let room = Limits::of(bytes).memory + beside * Limits::of(LARGE).memory;
        assert!(room <= ROOM, "{bytes} and {beside}");
        let large: Files = Mutex::new(of(bytes).collect());
        let small: Files = Mutex::new((0..2 * beside).flat_map(|_| of(LARGE)).collect());
        let idle = memory("VmRSS:");
        std::fs::write("/proc/self/clear_refs", "5").unwrap();
        let much: usize = std::thread::scope(|s| {
            let small = std::iter::repeat_n(&small, beside);
            let start = |files| {
                let thread = std::thread::Builder::new().stack_size(STACK);
                thread.spawn_scoped(s, move || mark_all(files)).unwrap()
            };
            let threads: Vec<_> = small.chain([&large]).map(start).collect();
            threads.into_iter().map(|t| t.join().unwrap()).sum()
        });
        let took = memory("VmHWM:") - idle;
        eprintln!(
            "{} MB, {much} files over their limit, {beside} small ones at once beside {bytes} bytes",
            took >> 20
        );
        assert!(much > 10, "only {much} ran into the memory");
        assert!(took > MOST / 2, "{} MB: nothing was shown", took >> 20);
        assert!(took < MOST, "{} MB", took >> 20);
    }
}
