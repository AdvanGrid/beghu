//! Honest files have their colours, however dense their code: the limits that stop files made to hurt
//! the server (`memory.rs`, `limits.rs`) leave room for them. Their time isn't looked at, which is the
//! machine's affair. No HTTP answer shows it: a busy server may run out of time first.

use code_kinds::{LARGE, Lang, Limits, MOST_BYTES, STACK, mark};
use std::sync::Mutex;
use std::time::Duration;

const MB: usize = 1 << 20;

/// A file of up to `bytes` bytes: `head`, and then as many pieces as fit, each made with its number.
struct Shape {
    name: &'static str,
    lang: Lang,
    head: &'static str,
    piece: fn(usize) -> String,
    /// How large it may be and still fit.
    most: usize,
}

const fn shape(name: &'static str, lang: Lang, piece: fn(usize) -> String, most: usize) -> Shape {
    Shape {
        name,
        lang,
        head: "",
        piece,
        most,
    }
}

const SHAPES: &[Shape] = &[
    shape(
        "Python, an assignment a line",
        Lang::Python,
        |k| format!("x{} = {k}\n", k % 97),
        MOST_BYTES,
    ),
    shape(
        "Python, a call a line",
        Lang::Python,
        |k| format!("add({k}, a[{}], b.c)\n", k % 7),
        3 * MB,
    ),
    shape(
        "JavaScript, minified",
        Lang::JavaScript,
        |k| {
            format!(
                "function a{k}(t,e){{var n=t[{}];return n&&e(n,{k})||t.b}}",
                k % 9
            )
        },
        MOST_BYTES,
    ),
    shape(
        "SQL, an INSERT a line",
        Lang::Sql,
        |k| format!("INSERT INTO t (a, b, c) VALUES ({k}, 'row {k}', NULL);\n"),
        MOST_BYTES,
    ),
    shape(
        "Markdown, a changelog",
        Lang::Markdown,
        |k| {
            let at = "https://example.com";
            format!(
                "## [1.{k}.0]({at}/compare/v{k}) (2024-01-02)\n\n### Bug Fixes\n\n* **core:** fix what \
                 broke in {k} ([#{k}]({at}/issues/{k}))\n* add `x{k}` to the list\n\n"
            )
        },
        MOST_BYTES,
    ),
    shape(
        "Markdown, a changelog of a word or two",
        Lang::Markdown,
        |k| format!("## 1.{k}.0\n\n- Fix #{k}\n- Add `x{k}`\n- Bump y\n\n"),
        2 * MB,
    ),
    shape(
        "Markdown, some of everything",
        Lang::Markdown,
        |k| {
            format!(
                "# Part {k}\n\nSome *prose* with a [link](https://a.b/{k}) and `code`.\n\n- one\n- \
                 two\n  - three\n\n```rust\nfn f{k}(a: u8) -> u8 {{ a + 1 }}\n```\n\n| a | b \
                 |\n|---|---|\n| {k} | **x** |\n\n"
            )
        },
        3 * MB,
    ),
    shape(
        "YAML, a key an item",
        Lang::Yaml,
        |k| format!("- a: {}\n", k % 10),
        MB,
    ),
    Shape {
        name: "JSON, numbers of a digit",
        lang: Lang::Json,
        head: "[",
        piece: |k| format!("{},", k % 10),
        most: 2 * MB,
    },
    Shape {
        name: "PHP, an assignment a line",
        lang: Lang::Php,
        head: "<?php\n",
        piece: |k| format!("$a[{k}] = 'x{k}';\n"),
        most: 3 * MB,
    },
    shape(
        "Rust, a comment a line",
        Lang::Rust,
        |k| format!("// {k} is what this line says, as comments do.\n"),
        MB,
    ),
];

impl Shape {
    fn of(&self, bytes: usize) -> String {
        let mut file = self.head.to_owned();
        for k in 0.. {
            let piece = (self.piece)(k);
            if file.len() + piece.len() > bytes {
                break;
            }
            file += &piece;
        }
        file
    }
}

#[test]
fn honest_files_have_their_colours_however_dense() {
    // Around where a file becomes a large one, where it's the most for its memory, and as large as one
    // of its kind may be.
    let sizes = [LARGE, LARGE + 64, MB];
    let of = |s: &'static Shape| {
        let sizes = sizes.into_iter().chain([s.most]);
        sizes.map(move |bytes| (bytes, s))
    };
    let mut files: Vec<_> = SHAPES.iter().flat_map(of).collect();
    files.sort_unstable_by_key(|f| f.0);
    let left = Mutex::new(files);
    let plain = Mutex::new(Vec::new());
    let work = || {
        loop {
            let Some((bytes, shape)) = left.lock().unwrap().pop() else {
                return;
            };
            let limits = Limits {
                time: Duration::from_secs(600),
                wait: Duration::from_secs(3_600),
                ..Limits::of(bytes)
            };
            if let Err(why) = mark(shape.lang, shape.of(bytes).as_bytes(), limits) {
                let at = format!("{}, {bytes} bytes: {why:?}", shape.name);
                plain.lock().unwrap().push(at);
            }
        }
    };
    std::thread::scope(|s| {
        // Two: each may take half a GB.
        for _ in 0..2 {
            let thread = std::thread::Builder::new().stack_size(STACK);
            thread.spawn_scoped(s, work).unwrap();
        }
    });
    assert_eq!(plain.into_inner().unwrap(), Vec::<String>::new());
}
