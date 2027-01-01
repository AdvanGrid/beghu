//! What beghu makes of a file, for whoever writes a query: each line over its kinds, then the
//! definitions and how long it took. With `--tree`, the parser's tree too.
//! `cargo run -p code-kinds --example show -- [--tree] <file> [<name to take the language from>]`

use code_kinds::{Lang, Limits, STACK, mark, tree};
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (flags, names): (Vec<_>, Vec<_>) = args.into_iter().partition(|a| a.starts_with("--"));
    let path = names.first().expect("a file");
    let lang =
        Lang::of_path(names.last().unwrap_or(path)).expect("a file beghu knows the kinds of");
    let file = std::fs::read(path).expect("the file");
    let work = move || {
        let text = String::from_utf8_lossy(&file);
        if flags.iter().any(|f| f == "--tree") {
            println!("{}", tree(lang, &text));
        }
        let from = Instant::now();
        let marks = mark(lang, &file, Limits::of(file.len()));
        let took = from.elapsed();
        match marks {
            Ok(marks) => {
                if !flags.iter().any(|f| f == "--quiet") {
                    print!("{}", code_kinds::shown(&text, &marks));
                }
                println!("{lang:?}, {} bytes, {took:?}", file.len());
            }
            Err(plain) => println!("{lang:?}, {} bytes, {took:?}: {plain:?}", file.len()),
        }
    };
    let thread = std::thread::Builder::new().stack_size(STACK).spawn(work);
    thread.expect("a thread").join().expect("it doesn't panic");
}
