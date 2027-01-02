//! What each piece of a changed file is (`repo_store/kinds.rs`, `crates/code-kinds`), as the server
//! sends it with the file's lines: that it's of the whole file, what a file past the limits gets, and
//! that files which take the parser all of its time hold nobody else up. What the kinds of a language
//! are is the crate's own test.

mod common;

use common::pulls::*;
use common::*;
use fixture::colours::tags;
use fixture::recorded::REPO_ID;
use fixture::state::{LANGUAGES, MANY_SLOW, SIZES, SLOW, TYPICAL};
use repo_db::{Caller, RepoStores, Sha, q};
use serde_json::{Value, json};

/// How many files of each of two PRs are asked for at once that the parser gives up on.
const ASKED: usize = 12;

const IMMUTABLE: &str = "private, max-age=31536000, immutable";

/// Checks that each of an answer's lines has a word of kinds and none of them is longer than the line.
/// How many lines have any.
fn fits(lines: &Value, kinds: &Value) -> usize {
    let Some(kinds) = kinds.as_str() else {
        return 0;
    };
    let lines = texts(lines);
    let words: Vec<&str> = kinds.split(' ').collect();
    assert_eq!(words.len(), lines.len(), "{kinds}");
    for (line, word) in lines.iter().zip(&words) {
        let runs = word.split_inclusive(|c: char| !c.is_ascii_digit());
        let long: usize = runs
            .map(|r| {
                assert!("acknsty_".contains(&r[r.len() - 1..]), "{word}");
                r[..r.len() - 1].parse::<usize>().unwrap()
            })
            .sum();
        assert!(long <= line.encode_utf16().count(), "{line}: {word}");
    }
    words.iter().filter(|w| !w.is_empty()).count()
}

/// How many lines of a diff have kinds.
fn coloured(d: &Value) -> usize {
    let parts = d["parts"].as_array().unwrap().iter();
    parts
        .map(|p| {
            fits(&p["same"], &p["kinds"])
                + fits(&p["removed"], &p["removed_kinds"])
                + fits(&p["added"], &p["added_kinds"])
        })
        .sum()
}

/// An answer as it is without its colours.
fn plain(mut d: Value) -> Value {
    let whole = d.as_object_mut().unwrap();
    whole.remove("pending");
    whole.remove("plain");
    for p in whole["parts"].as_array_mut().unwrap() {
        let p = p.as_object_mut().unwrap();
        for key in ["kinds", "removed_kinds", "added_kinds", "name"] {
            p.remove(key);
        }
    }
    d
}

fn parts<'a>(d: &'a Value, which: &str) -> Vec<&'a Value> {
    let parts = d["parts"].as_array().unwrap().iter();
    parts.filter(|p| !p[which].is_null()).collect()
}

fn names(d: &Value) -> Vec<Option<&str>> {
    let gaps = parts(d, "gap");
    gaps.into_iter().map(|g| g["name"].as_str()).collect()
}

/// A file's diff, and what the browser may keep of it.
async fn answer(s: &Stack, b: &Browser, at: &str) -> (Value, String) {
    let res = s.get(&mut b.clone(), at).await;
    assert_eq!(res.status(), 200, "{at}");
    let kept = res.headers()["cache-control"].to_str().unwrap().to_owned();
    (res.json().await.unwrap(), kept)
}

async fn opened(number: i64) -> (Stack, Browser, Listed) {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, number).await;
    let l = listed(&s, &b, &pr).await;
    (s, b, l)
}

fn stores(s: &Stack) -> RepoStores {
    RepoStores::new(s.data.join("repos"), repo_db::Config::default())
}

/// How many of the blobs the parser has ended with, as Lua.
async fn ended(stores: &RepoStores, shas: &[Sha]) -> usize {
    let shas = shas.to_vec();
    let read = stores.read(REPO_ID, Caller::Request, move |c| {
        let mut ended = 0;
        for sha in &shas {
            ended += usize::from(q::kinds(c, sha, "lua")?.is_some());
        }
        Ok(ended)
    });
    read.await.unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_has_the_kinds_of_its_whole_file_and_a_gap_the_next_functions_name() {
    let (s, b, l) = opened(LANGUAGES).await;
    // A change inside a string that began far above it: both sides say so.
    for path in l.files.keys().filter(|p| p.contains("/strings/")) {
        let d = l.diff(&s, &b, path).await;
        let change = parts(&d, "added")[0];
        for (lines, kinds) in [("removed", "removed_kinds"), ("added", "added_kinds")] {
            let line = change[lines][0].as_str().unwrap();
            assert_eq!(change[kinds], format!("{}s", line.len()), "{path}: {line}");
        }
        assert_eq!(names(&d)[0], Some("report"), "{path}");
        assert_eq!(names(&d).last(), Some(&None), "{path}: nothing after it");
    }
    for path in l.files.keys().filter(|p| p.contains("/samples/")) {
        let d = l.diff(&s, &b, path).await;
        assert!(coloured(&d) > 0, "{path}: {d}");
        assert_eq!((&d["plain"], &d["pending"]), (&Value::Null, &Value::Null));
    }
    let of = async |path: &str| l.diff(&s, &b, path).await;
    let rust = of("src/samples/sample.rs").await;
    assert_eq!(names(&rust)[0], Some("a_point_has_its_label"));
    let test = of("src/samples/sample.lua").await;
    assert_eq!(names(&test)[0], Some("pops what was pushed"));
    let json = of("src/samples/sample.json").await;
    assert!(names(&json).iter().all(Option::is_none), "{json}");

    // Nothing colours a Dockerfile, and nothing says why: it isn't for its size or its time.
    assert_eq!(l.files["Dockerfile"]["lang"], Value::Null);
    let docker = of("Dockerfile").await;
    assert_eq!(docker, plain(docker.clone()));

    // A gap's lines come as the diff's do, and its address says with which kinds.
    let path = "src/samples/sample.rs";
    let gap = parts(&rust, "gap")[0];
    let (from, lines) = (gap["new"].as_u64().unwrap(), gap["gap"].as_u64().unwrap());
    let at = format!("blobs/{}/lines/{from}-{}", l.pair(path).1, from + lines - 1);
    let (some, kept) = answer(
        &s,
        &b,
        &l.pr.api(&format!("{at}?lang=rust&version={}", l.version)),
    )
    .await;
    assert_eq!(kept, IMMUTABLE);
    assert!(fits(&some["lines"], &some["kinds"]) > 20, "{some}");
    assert!(
        some["kinds"].as_str().unwrap().starts_with("20c 20a  3k"),
        "{some}"
    );
    let (bare, _) = answer(&s, &b, &l.pr.api(&at)).await;
    assert_eq!(
        (&bare["lines"], &bare["kinds"]),
        (&some["lines"], &Value::Null)
    );
    // A page of another version is answered, and its address isn't kept as this version's.
    let (other, kept) = answer(&s, &b, &l.pr.api(&format!("{at}?lang=rust&version=1.0"))).await;
    assert_eq!((&other, &*kept), (&some, "no-store"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_over_the_largest_size_says_so_and_one_at_it_is_parsed() {
    let (s, b, l) = opened(SIZES).await;
    let over = l.at("db/seeds/stations.sql");
    let (d, kept) = answer(&s, &b, &over).await;
    assert_eq!((&d["plain"], &*kept), (&json!("size"), IMMUTABLE));
    assert_eq!(coloured(&d), 0);
    assert_eq!(parts(&d, "added").len(), 1);

    // How long it takes is the machine's affair: it has its colours, or ran out of time.
    let at = l.at("db/seeds/readings.sql");
    let d = until(WAIT, "the answer that may be kept", || async {
        let (d, kept) = answer(&s, &b, &at).await;
        (kept == IMMUTABLE).then_some(d)
    })
    .await;
    assert_eq!(d["plain"] == "time", coloured(&d) == 0, "{}", d["plain"]);
    assert_ne!(d["plain"], "size");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_large_file_from_github_is_sent_plain_until_its_colours_are_ready() {
    let (s, b, l) = opened(SLOW).await;
    quiet(&s).await;
    // The parser gives up on both its sides, 2 s each: nobody waits that long for a file that's over
    // 1 MB and only just came.
    let nest = l.at("src/generated/nest.lua");
    let (first, kept) = answer(&s, &b, &nest).await;
    assert_eq!((&first["pending"], &*kept), (&json!(true), "no-store"));
    assert_eq!((coloured(&first), &first["plain"]), (0, &Value::Null));
    // Large files go one at a time, so this one's colours wait for that one's second side.
    let rows = l.at("src/generated/rows.json");
    let (bare, kept) = answer(&s, &b, &rows).await;
    assert_eq!((&bare["pending"], &*kept), (&json!(true), "no-store"));

    // Asked for again, each is waited for, and is the same but for what it was sent without.
    let d = until(WAIT, "the answer that may be kept", || async {
        let (d, kept) = answer(&s, &b, &nest).await;
        assert_eq!((&d["plain"], &d["pending"]), (&json!("time"), &Value::Null));
        // The machine may have been too busy to give both sides their 2 s of it.
        (kept == IMMUTABLE).then_some(d)
    })
    .await;
    assert_eq!(plain(d), plain(first));
    let (d, kept) = answer(&s, &b, &rows).await;
    assert_eq!((&d["pending"], &*kept), (&Value::Null, IMMUTABLE));
    assert_eq!(coloured(&d), 8, "{d}");
    assert_eq!(plain(d), plain(bare));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_that_takes_too_much_memory_says_so() {
    let (s, b, l) = opened(SLOW).await;
    let at = l.at("src/generated/deep.ts");
    for _ in 0..2 {
        // Worked out, and then as the store has it.
        let (d, kept) = answer(&s, &b, &at).await;
        assert_eq!((&d["plain"], &*kept), (&json!("memory"), IMMUTABLE));
        assert_eq!(coloured(&d), 0);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_is_coloured_only_as_what_its_names_say_it_is() {
    let (s, b, l) = opened(TYPICAL).await;
    let (path, text) = ("src/one.rs", "fn one() {}\n");
    let one = json!({ "changes": [{ "path": path, "text": text }] });
    push(&s, &l.pr, one).await;
    let l = until(WAIT, "the pushed file", || async {
        let l = listed(&s, &b, &l.pr).await;
        l.files.contains_key(path).then_some(l)
    })
    .await;
    let (_, blob) = l.pair(path);
    let sha: Sha = blob.parse::<git_fetch::Oid>().unwrap().0;
    let asked = l.at(path);
    let (d, kept) = answer(&s, &b, &asked).await;
    assert_eq!((coloured(&d), &*kept), (1, IMMUTABLE));

    // As anything else it's sent without colours, and nothing is parsed or kept for it.
    let other = asked.replace("lang=rust", "lang=sql");
    assert_ne!(other, asked);
    let (d, kept) = answer(&s, &b, &other).await;
    assert_eq!((coloured(&d), &*kept), (0, "no-store"));
    assert_eq!((&d["plain"], &d["pending"]), (&Value::Null, &Value::Null));
    let lines = |lang: &str| {
        let at = format!("blobs/{blob}/lines/1-1?lang={lang}&version={}", l.version);
        l.pr.api(&at)
    };
    let (some, kept) = answer(&s, &b, &lines("sql")).await;
    assert_eq!((&some["kinds"], &*kept), (&Value::Null, "no-store"));
    let (some, kept) = answer(&s, &b, &lines("rust")).await;
    assert_eq!((&some["kinds"], &*kept), (&json!("2k1_3t"), IMMUTABLE));
    let stores = stores(&s);
    let stored = stores.read(REPO_ID, Caller::Request, move |c| {
        Ok((
            q::kinds(c, &sha, "rust")?.is_some(),
            q::kinds(c, &sha, "sql")?.is_some(),
        ))
    });
    assert_eq!(stored.await.unwrap(), (true, false));
}

#[tokio::test(flavor = "multi_thread")]
async fn files_the_parser_gives_up_on_hold_nobody_else_up() {
    let (s, b, l) = opened(MANY_SLOW).await;
    let other = s.sign_in("ilze-k").await;
    let pr = open_prs(&s, &other, "repo:acme/web").await.remove(0);
    listed(&s, &other, &pr).await;
    quiet(&s).await;
    let stores = stores(&s);
    let slow = async || {
        let read = stores.read(REPO_ID, Caller::Request, |c| {
            let mut slow = 0;
            for number in [MANY_SLOW, TYPICAL] {
                let sides = q::sides(c, number)?;
                for sha in sides.iter().filter_map(|f| f.new_sha.as_ref()) {
                    slow += usize::from(q::kinds(c, sha, "lua")?.is_some_and(|k| k.plain == 1));
                }
            }
            Ok(slow)
        });
        read.await.unwrap()
    };
    assert_eq!(slow().await, 0);
    // And as many in a second PR of the repo: one PR never gets all the threads.
    let second = state_pr(&s, &b, TYPICAL).await;
    let change =
        |k: usize| json!({ "path": format!("nest/{k}.lua"), "text": tags(100 + k, 1_500) });
    let changes: Vec<Value> = (0..ASKED).map(change).collect();
    push(&s, &second, json!({ "changes": changes })).await;
    let second = until(WAIT, "the second PR's files", || async {
        let l = listed(&s, &b, &second).await;
        l.files.contains_key("nest/0.lua").then_some(l)
    })
    .await;
    quiet(&s).await;
    // All of them at once: kept for whoever selected the PR, and asked for by pages that scroll.
    assert_eq!(select(&s, &b, &l.pr).await, 204);
    let asked: Vec<_> = (0..ASKED)
        .flat_map(|k| {
            [
                l.at(&format!("src/generated/nest-{k:02}.lua")),
                second.at(&format!("nest/{k}.lua")),
            ]
        })
        .map(|at| {
            let get = s.http.get(format!("{}{at}", s.server));
            tokio::spawn(get.header("cookie", b.header()).send())
        })
        .collect();
    until(WAIT, "the first given up on", || async {
        (slow().await > 0).then_some(())
    })
    .await;

    // Someone else's file, which nobody had coloured yet.
    let path = "src/brand-new.ts";
    let one = json!({ "changes": [{ "path": path, "text": "// New.\nexport const one = 1;\n" }] });
    push(&s, &pr, one).await;
    let l = until(WAIT, "the pushed file", || async {
        let l = listed(&s, &other, &pr).await;
        l.files.contains_key(path).then_some(l)
    })
    .await;
    let before = slow().await;
    let d = l.diff(&s, &other, path).await;
    let after = slow().await;
    assert_eq!(coloured(&d), 2, "{d}");
    // It waited for one of the files being parsed at the most: no more than those ended meanwhile,
    // on however busy a machine. (A reader's two seconds are `code-kinds`'s to keep.)
    assert!(after - before <= 4, "{before}, then {after}");
    assert!(after < ASKED, "they were done: nothing was shown");
    for one in asked {
        let d: Value = one.await.unwrap().unwrap().json().await.unwrap();
        assert_eq!(d["plain"], "time", "{d}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn files_that_may_take_nearly_all_the_memory_leave_small_ones_their_turn() {
    const LARGE: usize = 6;
    const SMALL: usize = 5;
    let (s, b, l) = opened(TYPICAL).await;
    let other = s.sign_in("ilze-k").await;
    let pr = open_prs(&s, &other, "repo:acme/web").await.remove(0);
    let small = |k: usize| format!("src/small-{k}.ts");
    let change =
        |k| json!({ "path": small(k), "text": format!("// {k}.\nexport const a = {k};\n") });
    let changes: Vec<Value> = (0..SMALL).map(change).collect();
    push(&s, &pr, json!({ "changes": changes })).await;
    let theirs = until(WAIT, "the small files", || async {
        let l = listed(&s, &other, &pr).await;
        l.files.contains_key(&small(0)).then_some(l)
    })
    .await;
    // Over 1 MB each, and the parser gives up on them after 2 s.
    let large = |k: usize| format!("nest/{k}.lua");
    let change = |k| json!({ "path": large(k), "text": tags(200 + k, 14_000) });
    let changes: Vec<Value> = (0..LARGE).map(change).collect();
    push(&s, &l.pr, json!({ "changes": changes })).await;
    let l = until(WAIT, "the large files", || async {
        let l = listed(&s, &b, &l.pr).await;
        l.files.contains_key(&large(0)).then_some(l)
    })
    .await;
    quiet(&s).await;
    let shas: Vec<Sha> = (0..LARGE)
        .map(|k| l.pair(&large(k)).1.parse::<git_fetch::Oid>().unwrap().0)
        .collect();
    let stores = stores(&s);
    let ended = || ended(&stores, &shas);
    // All of them at once: each is sent without colours first, and then waited for.
    for _ in 0..2 {
        for k in 0..LARGE {
            let at = l.at(&large(k));
            let get = s.http.get(format!("{}{at}", s.server));
            tokio::spawn(get.header("cookie", b.header()).send());
        }
    }
    until(WAIT, "the first given up on", || async {
        (ended().await > 0).then_some(())
    })
    .await;

    // Someone else reads one small file after the other. None waits for a large one to end.
    let before = ended().await;
    for k in 0..SMALL {
        let d = theirs.diff(&s, &other, &small(k)).await;
        assert_eq!(coloured(&d), 2, "{d}");
    }
    let after = ended().await;
    assert!(after - before < SMALL - 1, "{before}, then {after}");
    assert!(after < LARGE, "they were done: nothing was shown");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_over_1_mb_gets_its_turn_between_the_middling_and_small_ones_of_another_pr() {
    const MID: usize = 24;
    const SMALL: usize = 60;
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let l = listed(&s, &b, &pr).await;
    let other = s.sign_in("ilze-k").await;
    let theirs = open_prs(&s, &other, "repo:acme/web").await.remove(0);
    // One PR's files of 330 KB and of 115 KB, each of which takes all its time.
    let mid = |k: usize| format!("mid/{k}.lua");
    let small = |k: usize| format!("small/{k}.lua");
    let mid_of = |k| json!({ "path": mid(k), "text": tags(300 + k, 4_000) });
    let small_of = |k| json!({ "path": small(k), "text": tags(500 + k, 1_400) });
    let changes: Vec<Value> = (0..MID)
        .map(mid_of)
        .chain((0..SMALL).map(small_of))
        .collect();
    push(&s, &l.pr, json!({ "changes": changes })).await;
    let l = until(WAIT, "the PR's files", || async {
        let l = listed(&s, &b, &l.pr).await;
        l.files.contains_key(&small(0)).then_some(l)
    })
    .await;
    quiet(&s).await;
    let shas: Vec<Sha> = (0..MID)
        .map(|k| l.pair(&mid(k)).1.parse::<git_fetch::Oid>().unwrap().0)
        .collect();
    let stores = stores(&s);
    let ended = || ended(&stores, &shas);
    for k in 0..SMALL {
        for path in [(k < MID).then(|| mid(k)), Some(small(k))]
            .into_iter()
            .flatten()
        {
            let get = s.http.get(format!("{}{}", s.server, l.at(&path)));
            tokio::spawn(get.header("cookie", b.header()).send());
        }
    }
    until(WAIT, "the first middling file's end", || async {
        (ended().await > 0).then_some(())
    })
    .await;

    // Someone else's file of over 1 MB, which needs nearly all the memory.
    let large = "large/one.lua";
    let change = json!({ "path": large, "text": tags(999, 16_000) });
    push(&s, &theirs, json!({ "changes": [change] })).await;
    let theirs = until(WAIT, "the large file", || async {
        let l = listed(&s, &other, &theirs).await;
        l.files.contains_key(large).then_some(l)
    })
    .await;
    let before = ended().await;
    while theirs.diff(&s, &other, large).await["pending"] != Value::Null {}
    let meanwhile = ended().await - before;
    // The one that ran when it was asked for, and one more for a machine with much else to do.
    assert!(
        meanwhile <= 2,
        "{meanwhile} middling files went before it, after {before} of {MID}"
    );
    assert!(before + meanwhile < MID, "there were more to come");
}

#[tokio::test(flavor = "multi_thread")]
async fn kinds_are_ready_before_anyone_asks_and_made_again_for_another_version() {
    let (s, b, l) = opened(TYPICAL).await;
    let of = |f: &&Value| {
        f["lang"]
            .as_str()
            .is_some_and(|lang| ["rust", "tsx"].contains(&lang))
    };
    let (path, lang) = l
        .files
        .iter()
        .find_map(|(p, f)| of(&f).then(|| (p, f["lang"].as_str().unwrap().to_owned())))
        .unwrap();
    let lang = &lang[..];
    let sha: Sha = l.pair(path).1.parse::<git_fetch::Oid>().unwrap().0;
    // Whether it's on the PR's first screen or not.
    assert_eq!(select(&s, &b, &l.pr).await, 204);
    let stores = stores(&s);
    let row = async || {
        let lang = lang.to_owned();
        let read = stores.read(REPO_ID, Caller::Request, move |c| q::kinds(c, &sha, &lang));
        read.await.unwrap()
    };
    until(WAIT, "its kinds", || async { row().await }).await;
    let before = l.diff(&s, &b, path).await;
    assert!(coloured(&before) > 0);

    // As an older beghu left it. No seam shows one, so the store is written to (AGENTS.md's exception).
    let of = lang.to_owned();
    let old = stores.write(REPO_ID, Caller::Request, move |tx| {
        q::put_kinds(tx, &sha, &of, code_kinds::VERSION - 1, 1, b"", b"")
    });
    old.await.unwrap();
    assert_eq!(l.diff(&s, &b, path).await, before);
    until(WAIT, "its new kinds", || async {
        let row = row().await.unwrap();
        (row.version == code_kinds::VERSION && row.plain == 0).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_blob_under_two_names_has_the_kinds_of_each() {
    let (s, b, l) = opened(TYPICAL).await;
    let text = "def one\n# two\n";
    let (python, rust, both) = ("twins/a.py", "twins/a.rs", "twins/b.txt");
    let changes = [python, rust, both].map(|path| json!({ "path": path, "text": text }));
    push(&s, &l.pr, json!({ "changes": changes })).await;
    let l = until(WAIT, "the pushed files", || async {
        let l = listed(&s, &b, &l.pr).await;
        l.files.contains_key(rust).then_some(l)
    })
    .await;
    assert_eq!(l.pair(python), l.pair(rust));
    let kinds = async |path: &str| {
        let d = l.diff(&s, &b, path).await;
        parts(&d, "added")[0]["added_kinds"].clone()
    };
    assert_eq!(kinds(python).await, "3k 5c");
    assert_eq!(kinds(both).await, Value::Null);
    let (of_rust, of_python) = (kinds(rust).await, kinds(python).await);
    assert_ne!(of_rust, of_python);
    assert_eq!(of_python, "3k 5c");
}
