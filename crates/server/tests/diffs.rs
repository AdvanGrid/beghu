//! One changed file at a time (`repo_store/diffs.rs`, `repo_store/file.rs`), seen from the server's
//! HTTP answers with Fake GitHub behind it: what each kind of file answers, that a diff's lines are
//! the files', its gaps and its cut lines, a file GitHub hasn't sent yet, and who gets none of it.

mod common;

use common::pulls::*;
use common::*;
use fixture::git::Repo;
use fixture::kinds::{LONG_GAP, LONG_LINE};
use fixture::recorded::{OWNER, REPO_ID};
use fixture::state::{HUGE, KINDS, TYPICAL};
use repo_db::{Caller, RepoStores, q};
use serde_json::{Value, json};
use std::collections::HashMap;

fn github(s: &Stack) -> Repo {
    let pushed = s.data.with_file_name("fake").join("truth.git");
    let pushed = pushed.join(format!("{REPO}.git"));
    match pushed.join("packed-refs").exists() {
        true => Repo::at(&pushed),
        false => fixture::code::repo(&fixture::code::dir(&fixture()), OWNER, "beghu"),
    }
}

/// The PR's files by path, with what's needed to ask for their diffs.
struct Listed {
    pr: Pr,
    version: i64,
    files: HashMap<String, Value>,
}

/// The file list, once it has the files' blobs.
async fn listed(s: &Stack, b: &Browser, pr: &Pr) -> Listed {
    until(WAIT, "the files' blobs", || async {
        let p = section(s, b, pr).await;
        let path = pr.api(&format!("files/{}", p["digest"].as_str()?));
        let (_, list) = s.api(&mut b.clone(), &path).await;
        let folders = list["folders"].as_array()?.iter();
        let files = folders.flat_map(|f| f["files"].as_array().unwrap());
        Some(Listed {
            pr: pr.clone(),
            version: list["diffs"].as_i64()?,
            files: files
                .map(|f| (f["path"].as_str().unwrap().to_owned(), f.clone()))
                .collect(),
        })
    })
    .await
}

impl Listed {
    /// The two blobs of the file at `path`; `none` for a side that isn't there.
    fn pair(&self, path: &str) -> (&str, &str) {
        let f = &self.files[path];
        let new = match f["status"].as_str() {
            Some("removed") => "none",
            _ => f["sha"].as_str().unwrap(),
        };
        (f["old"].as_str().unwrap_or("none"), new)
    }

    fn at(&self, path: &str) -> String {
        let (old, new) = self.pair(path);
        let version = self.version;
        self.pr.api(&format!("diffs/{old}/{new}/{version}?lang=x"))
    }

    async fn diff(&self, s: &Stack, b: &Browser, path: &str) -> Value {
        let (status, d) = s.api(&mut b.clone(), &self.at(path)).await;
        assert_eq!(status, 200, "{path}: {d}");
        d
    }
}

fn texts(v: &Value) -> Vec<String> {
    let lines = v.as_array().unwrap().iter();
    lines.map(|l| l.as_str().unwrap().to_owned()).collect()
}

/// A file's lines as an answer has them: without their ends, and with `�` for what isn't UTF-8.
fn lines_of(bytes: Option<Vec<u8>>) -> Vec<String> {
    let bytes = bytes.unwrap_or_default();
    let text = String::from_utf8_lossy(&bytes);
    text.split_terminator('\n').map(str::to_owned).collect()
}

/// Checks an answer against the two files: each line it shows is the one with its number, on the side
/// it says, and what it leaves out is unchanged. How many lines it removes and adds.
fn checked(d: &Value, old: &[String], new: &[String]) -> (usize, usize) {
    assert_eq!(d["kind"], "lines");
    assert_eq!(d["old_lines"], old.len());
    assert_eq!(d["new_lines"], new.len());
    let (mut o, mut n, mut removed, mut added) = (0, 0, 0, 0);
    let cut = |of: &[String]| -> Vec<String> {
        let cut = |l: &String| l.chars().take(2_000).collect();
        of.iter().map(cut).collect()
    };
    for p in d["parts"].as_array().unwrap() {
        assert_eq!(
            (&p["old"], &p["new"]),
            (&json!(o + 1), &json!(n + 1)),
            "{p}"
        );
        if let Some(gap) = p["gap"].as_u64() {
            assert!(gap > 3, "{p}");
            let gap = gap as usize;
            assert_eq!(old[o..o + gap], new[n..n + gap]);
            (o, n) = (o + gap, n + gap);
        } else if p["same"].is_array() {
            let same = texts(&p["same"]);
            assert_eq!(same, cut(&old[o..o + same.len()]));
            assert_eq!(same, cut(&new[n..n + same.len()]));
            (o, n) = (o + same.len(), n + same.len());
        } else {
            let (gone, came) = (texts(&p["removed"]), texts(&p["added"]));
            assert_eq!(gone, cut(&old[o..o + gone.len()]));
            assert_eq!(came, cut(&new[n..n + came.len()]));
            (o, n) = (o + gone.len(), n + came.len());
            (removed, added) = (removed + gone.len(), added + came.len());
        }
    }
    assert_eq!((o, n), (old.len(), new.len()));
    (removed, added)
}

#[tokio::test(flavor = "multi_thread")]
async fn each_kind_of_file_says_what_it_is() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, KINDS).await;
    let l = listed(&s, &b, &pr).await;
    let git = github(&s);
    let (base, head) = (
        "refs/heads/state/kinds-base",
        format!("refs/pull/{KINDS}/head"),
    );

    let mut shown = 0;
    for (path, f) in &l.files {
        let counts = (&f["deletions"], &f["additions"]);
        let too_many = counts.0.as_u64().unwrap() + counts.1.as_u64().unwrap() > 50_000;
        let submodule = f["modes"][0] == "160000";
        if too_many || submodule || counts == (&json!(0), &json!(0)) {
            continue;
        }
        let d = l.diff(&s, &b, path).await;
        if d["kind"] == "lfs" {
            continue;
        }
        let before = f["previous"].as_str().unwrap_or(path);
        let old = lines_of(git.read(base, before).unwrap());
        let new = lines_of(git.read(&head, path).unwrap());
        let (removed, added) = checked(&d, &old, &new);
        assert_eq!(counts, (&json!(removed), &json!(added)), "{path}");
        shown += 1;
    }
    assert_eq!(shown, 8);

    let binary = l.diff(&s, &b, "img/logo.png").await;
    assert_eq!(binary["kind"], "binary");
    assert_eq!(binary["old_size"], 24_016);
    assert_eq!(binary["new_size"], 31_516);
    let gone = l.diff(&s, &b, "img/old.png").await;
    assert_eq!(
        (&gone["old_size"], &gone["new_size"]),
        (&json!(916), &Value::Null)
    );
    let film = l.diff(&s, &b, "assets/film.mp4").await;
    let lfs = json!({ "kind": "lfs", "old_size": 48_120_331, "new_size": 51_002_114 });
    assert_eq!(film, lfs);

    // What the list says all of. Nothing of it is fetched.
    let theme = &l.files["vendor/theme"];
    assert_eq!(theme["modes"], json!(["160000", "160000"]));
    assert_ne!(theme["old"], theme["sha"]);
    let script = &l.files["scripts/build.sh"];
    assert_eq!(script["modes"], json!(["100644", "100755"]));
    assert_eq!(script["old"], script["sha"]);
    for path in ["vendor/theme", "data/prices/prices.csv"] {
        let (status, _) = s.api(&mut b.clone(), &l.at(path)).await;
        assert_eq!(status, 404, "{path}");
    }

    // A file that only moved is brought when it's asked for: all of it is one gap.
    let moved = &l.files["docs/moved/guide.md"];
    assert_eq!(
        (&moved["previous"], &moved["old"]),
        (&json!("docs/guide.md"), &moved["sha"])
    );
    let d = l.diff(&s, &b, "docs/moved/guide.md").await;
    let all = lines_of(git.read(&head, "docs/moved/guide.md").unwrap());
    assert_eq!(
        d["parts"],
        json!([{ "old": 1, "new": 1, "gap": all.len() }])
    );

    // A last line without its end is another line.
    let bare = l.diff(&s, &b, "src/bare.txt").await;
    assert_eq!(
        (&bare["old_bare"], &bare["new_bare"]),
        (&Value::Null, &json!(true))
    );
    let towns = l.diff(&s, &b, "data/exports/towns-latin-1.csv").await;
    let change = towns["parts"].as_array().unwrap();
    let change = change.iter().find(|p| p["added"].is_array()).unwrap();
    assert_eq!(change["added"], json!(["120;Z\u{fffd}rich"]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_gaps_lines_and_the_rest_of_a_cut_line_are_asked_for_apart() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, KINDS).await;
    let l = listed(&s, &b, &pr).await;
    let git = github(&s);
    let head = format!("refs/pull/{KINDS}/head");
    let get = async |rest: String| s.api(&mut b.clone(), &pr.api(&rest)).await;

    let d = l.diff(&s, &b, "src/settings.ts").await;
    let gaps = d["parts"].as_array().unwrap().iter();
    let gap = gaps.max_by_key(|p| p["gap"].as_u64()).unwrap();
    let (from, lines) = (gap["new"].as_u64().unwrap(), gap["gap"].as_u64().unwrap());
    assert!(lines as usize > LONG_GAP, "{gap}");
    let new = l.pair("src/settings.ts").1;
    let mut came = Vec::new();
    for start in (from..from + lines).step_by(1_000) {
        let end = (start + 999).min(from + lines - 1);
        let (status, some) = get(format!("blobs/{new}/lines/{start}-{end}")).await;
        assert_eq!(status, 200, "{some}");
        came.extend(texts(&some["lines"]));
    }
    let all = lines_of(git.read(&head, "src/settings.ts").unwrap());
    assert_eq!(came, all[from as usize - 1..][..lines as usize]);
    // Never more at once, and nothing past the end.
    for range in ["1-1001", "0-5", "9-3", "x"] {
        assert_eq!(get(format!("blobs/{new}/lines/{range}")).await.0, 400);
    }
    let past = get(format!("blobs/{new}/lines/900000-900010")).await.1;
    assert_eq!(past["lines"], json!([]));

    let d = l.diff(&s, &b, "src/lib/words.json").await;
    let (old, new) = l.pair("src/lib/words.json");
    let cut = d["cut"].as_array().unwrap();
    assert_eq!(cut.len(), 2, "{cut:?}");
    let more = LONG_LINE - 10 + 6 - 2_000;
    assert_eq!(cut[0], json!({ "old": true, "line": 3, "more": more }));
    assert_eq!(cut[1], json!({ "line": 3, "more": more }));
    let whole = lines_of(git.read(&head, "src/lib/words.json").unwrap());
    let (_, rest) = get(format!("blobs/{new}/line/3/2000")).await;
    assert_eq!(rest, json!({ "text": &whole[2][2_000..], "more": 0 }));
    let (_, rest) = get(format!("blobs/{old}/line/3/{}", LONG_LINE - 8)).await;
    assert_eq!(rest["text"], "ld\",");
    // The gap of a file shorter than a gap isn't one.
    assert!(
        d["parts"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["gap"].is_null())
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn diffs_are_worked_out_before_anyone_asks_and_go_with_the_code() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let stores = RepoStores::new(s.data.join("repos"), repo_db::Config::default());
    // How many of the PR's changed files have one, by the versions they were worked out with.
    let held = async || {
        let read = stores.read(REPO_ID, Caller::Request, |c| {
            let sides = q::sides(c, TYPICAL)?;
            let mut held = 0;
            for f in &sides {
                let side = |s: &Option<Vec<u8>>| s.clone().unwrap_or_default();
                let d = q::diff(c, &side(&f.old_sha), &side(&f.new_sha))?;
                held += usize::from(d.is_some());
            }
            Ok((held, sides.len()))
        });
        read.await.unwrap()
    };
    let l = listed(&s, &b, &pr).await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    until(WAIT, "every file's diff", || async {
        let (held, files) = held().await;
        (files == l.files.len() && held == files).then_some(())
    })
    .await;
    // Asking for one asks GitHub nothing.
    quiet(&s).await;
    let calls = async || s.fake("GET", "/state", Value::Null).await["calls"].clone();
    let before = calls().await;
    for path in l.files.keys() {
        assert_eq!(l.diff(&s, &b, path).await["kind"], "lines");
    }
    assert_eq!(calls().await, before);
    let res = s
        .get(&mut b.clone(), &l.at(l.files.keys().next().unwrap()))
        .await;
    let cached = "private, max-age=31536000, immutable";
    assert_eq!(res.headers()["cache-control"], cached);

    // A push changes one file: the page that's open goes on with the blobs it has.
    let path = "crates/server/src/new.rs";
    let one = json!({ "changes": [{ "path": path, "text": "fn new() {}\n" }] });
    push(&s, &pr, one).await;
    until(WAIT, "the pushed file", || async {
        listed(&s, &b, &pr)
            .await
            .files
            .contains_key(path)
            .then_some(())
    })
    .await;
    for path in l.files.keys() {
        l.diff(&s, &b, path).await;
    }

    // Contents is withdrawn: nothing of it goes out, and none is left.
    let gone = json!({ "login": OWNER, "withhold": ["contents"] });
    s.fake("PUT", "/grants", gone).await;
    push(&s, &pr, json!({})).await;
    until(WAIT, "the diffs gone", || async {
        (held().await.0 == 0).then_some(())
    })
    .await;
    let path = l.files.keys().next().unwrap();
    assert_eq!(s.api(&mut b.clone(), &l.at(path)).await.0, 404);
    let blob = l.pair(path).1;
    let line = pr.api(&format!("blobs/{blob}/lines/1-5"));
    assert_eq!(s.api(&mut b.clone(), &line).await.0, 404);
    let p = section(&s, &b, &pr).await;
    let list = pr.api(&format!("files/{}", p["digest"].as_str().unwrap()));
    let (_, list) = s.api(&mut b.clone(), &list).await;
    assert_eq!(list["diffs"], Value::Null);
    assert!(
        list["folders"][0]["files"][0]["sha"].is_string(),
        "the list stays"
    );
}

/// What a link to Files needs, in one answer that asks GitHub nothing: the list, and the diff of the
/// file it opens at if it's here.
#[tokio::test(flavor = "multi_thread")]
async fn a_link_to_files_is_answered_with_the_list_and_the_file_it_opens() {
    let (s, b, l) = with_first_screens(TYPICAL).await;
    let opening = async |file: &str| {
        let at = l.pr.api(&format!("opening{file}"));
        let res = s.get(&mut b.clone(), &at).await;
        assert_eq!(res.status(), 200);
        assert_eq!(res.headers()["cache-control"], "no-store");
        res.json::<Value>().await.unwrap()
    };
    let digest = section(&s, &b, &l.pr).await["digest"].clone();
    let list = l.pr.api(&format!("files/{}", digest.as_str().unwrap()));
    let (_, list) = s.api(&mut b.clone(), &list).await;
    let o = opening("").await;
    assert_eq!((&o["digest"], &o["files"]), (&digest, &list));
    let first = list["folders"][0]["files"][0]["path"].as_str().unwrap();
    assert_eq!(o["open"]["path"], first);
    assert_eq!(o["open"]["diff"], l.diff(&s, &b, first).await);
    let last = list["folders"].as_array().unwrap().last().unwrap()["files"][0]["path"]
        .as_str()
        .unwrap();
    let diff = l.diff(&s, &b, last).await;
    let o = opening(&format!("?file={last}")).await;
    assert_eq!(o["open"], json!({ "path": last, "diff": diff }));
    // One the PR doesn't change: the first.
    assert_eq!(opening("?file=no/such").await["open"]["path"], first);

    // A file with a name that needs escaping.
    let named = "docs/read me+first.md";
    let one = json!({ "changes": [{ "path": named, "text": "Read me\n" }] });
    push(&s, &l.pr, one).await;
    let l = until(WAIT, "the pushed file", || async {
        let l = listed(&s, &b, &l.pr).await;
        l.files.contains_key(named).then_some(l)
    })
    .await;
    let diff = l.diff(&s, &b, named).await;
    for escaped in ["docs/read+me%2Bfirst.md", "docs%2Fread%20me%2Bfirst.md"] {
        let o = opening(&format!("?file={escaped}")).await;
        assert_eq!(o["open"], json!({ "path": named, "diff": diff }));
    }

    // Without Contents the list goes out as the detail names it, and nothing of a file.
    let gone = json!({ "login": OWNER, "withhold": ["contents"] });
    s.fake("PUT", "/grants", gone).await;
    push(&s, &l.pr, json!({})).await;
    let o = until(WAIT, "no diffs", || async {
        let o = opening("").await;
        o["files"]["diffs"].is_null().then_some(o)
    })
    .await;
    assert_eq!(o["open"], Value::Null);
    assert!(o["files"]["folders"][0]["files"][0]["sha"].is_string());
}

/// A stack whose store has what's read ahead, and no more of `number`'s files.
async fn with_first_screens(number: i64) -> (Stack, Browser, Listed) {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, number).await;
    let l = listed(&s, &b, &pr).await;
    quiet(&s).await;
    (s, b, l)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_github_has_not_sent_is_waited_for() {
    let (s, b, l) = with_first_screens(HUGE).await;
    let path = "data/readings/readings.json";
    let slow = json!({ "endpoint": "/*/*/git-upload-pack", "ms": 700, "count": 1_000 });
    s.fake("POST", "/faults/latency", slow).await;
    let fetched = async || {
        let state = s.fake("GET", "/state", Value::Null).await;
        state["calls"]["installation"]["GIT fetch"]
            .as_u64()
            .unwrap()
    };
    let before = fetched().await;
    // Two open it at once: GitHub is asked once.
    let (one, two) = tokio::join!(l.diff(&s, &b, path), l.diff(&s, &b, path));
    assert_eq!(one, two);
    assert_eq!(fetched().await, before + 1);
    assert_eq!(one["new_lines"], 1_012_002);
    let changes = one["parts"].as_array().unwrap().iter();
    let changes: Vec<&Value> = changes.filter(|p| p["added"].is_array()).collect();
    assert_eq!(changes.len(), 100);
    assert_eq!(changes[0]["old"], 1 + 460 * 11 + 5);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_github_fails_is_tried_again_and_after_five_says_so() {
    let (s, b, l) = with_first_screens(KINDS).await;
    assert_eq!(select(&s, &b, &l.pr).await, 204);
    quiet(&s).await;
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    // It only moved, so not even a selection brings it.
    let path = "docs/moved/guide.md";
    let failing = |n: u32| json!({ "endpoint": "/*/*/git-upload-pack", "status": 502, "count": n });
    fail(&s, failing(1_000)).await;
    let (status, body) = s.api(&mut b.clone(), &l.at(path)).await;
    assert_eq!(
        (status, &body["error"]),
        (503, &json!("github_down")),
        "{body}"
    );
    for attempt in 2..=5 {
        let e = told(&mut tab, "fetch", &l.pr).await;
        assert_eq!((&e["path"], &e["attempt"]), (&json!(path), &json!(attempt)));
        assert!(e["wait"].is_u64(), "{e}");
    }
    let last = told(&mut tab, "fetch", &l.pr).await;
    assert_eq!((&last["attempt"], &last["wait"]), (&json!(5), &Value::Null));
    // A link to it has the list, and asks for it by its blobs.
    let link = l.pr.api(&format!("opening?file={path}"));
    let (_, o) = s.api(&mut b.clone(), &link).await;
    assert_eq!(o["open"], Value::Null);
    assert_eq!(o["files"]["diffs"], l.version);
    // Asked for again, it's tried again, and waited for through the attempts that fail.
    s.fake("DELETE", "/faults", json!({})).await;
    fail(&s, failing(2)).await;
    assert_eq!(l.diff(&s, &b, path).await["kind"], "lines");
    for attempt in 2..=3 {
        assert_eq!(told(&mut tab, "fetch", &l.pr).await["attempt"], attempt);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_without_the_repo_gets_no_file_of_it() {
    let s = start_with(ahead).await;
    let owner = tomsj(&s).await;
    let member = s.sign_in("ilze-k").await;
    let pr = open_prs(&s, &member, "repo:acme/web").await.remove(0);
    let l = listed(&s, &owner, &pr).await;
    let path = l.files.keys().next().unwrap();
    let blob = match l.pair(path) {
        (old, "none") => old,
        (_, new) => new,
    };
    let at = [
        l.at(path),
        pr.api(&format!("blobs/{blob}/lines/1-5")),
        pr.api(&format!("blobs/{blob}/line/1/0")),
        pr.api("opening"),
    ];
    for at in &at {
        assert_eq!(s.api(&mut member.clone(), at).await.0, 200, "{at}");
    }
    let none = json!({ "login": "ilze-k", "repo": pr.repo, "role": null });
    s.fake("PUT", "/permissions", none).await;
    let member = s.sign_in("ilze-k").await;
    until(WAIT, "the repo gone for them", || async {
        (s.api(&mut member.clone(), &at[0]).await.0 == 404).then_some(())
    })
    .await;
    for at in &at {
        assert_eq!(s.api(&mut member.clone(), at).await.0, 404, "{at}");
    }
    // Nor does anyone get blobs a PR of the repo doesn't have, or a diff between any two.
    let other = "1".repeat(40);
    let (old, new) = l.pair(path);
    for rest in [
        format!("blobs/{other}/lines/1-5"),
        format!("diffs/{new}/{old}/{}", l.version),
        format!("diffs/{old}/{new}/{}", l.version + 1),
        "diffs/none/zz/1".to_owned(),
    ] {
        assert_eq!(
            s.api(&mut owner.clone(), &pr.api(&rest)).await.0,
            404,
            "{rest}"
        );
    }
}
