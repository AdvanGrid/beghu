//! Each language's sample, `samples/sample.*`, against what was made of it when its query was
//! written: nothing else shows that a query file is right. After changing one, write the results
//! again with `UPDATE_SAMPLES=1 cargo test -p code-kinds`, read what changed in `samples/*.txt`, and
//! raise `VERSION`.

use code_kinds::{Definition, Lang, Limits, mark, shown};
use std::fs;
use std::path::Path;

#[test]
fn each_sample_is_marked_as_it_was() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("samples");
    let update = std::env::var_os("UPDATE_SAMPLES").is_some();
    let mut langs = Vec::new();
    let mut wrong = Vec::new();
    for entry in fs::read_dir(&folder).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|e| e == "txt") {
            continue;
        }
        let name = path.file_name().unwrap().to_str().unwrap();
        let lang = Lang::of_path(name).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        let marks = mark(lang, text.as_bytes(), Limits::of(text.len())).unwrap();
        assert_eq!(
            Definition::read(&Definition::write(&marks.definitions)).as_ref(),
            Some(&marks.definitions),
            "{name}: the definitions' stored form"
        );
        let now = shown(&text, &marks);
        let kept = folder.join(format!("{name}.txt"));
        if update {
            fs::write(&kept, &now).unwrap();
        } else if fs::read_to_string(&kept).ok().as_ref() != Some(&now) {
            wrong.push(format!("{name}, now:\n{now}"));
        }
        langs.push(lang);
    }
    // The text in Markdown's blocks is in Markdown's sample.
    langs.push(Lang::MarkdownInline);
    langs.sort();
    assert_eq!(langs, Lang::ALL, "a sample per language");
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
