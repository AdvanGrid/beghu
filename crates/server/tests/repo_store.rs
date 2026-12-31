//! The repo store through the server's HTTP surface, with Fake GitHub behind it: every open PR's
//! files and commits read ahead of anyone opening it, kept in step with pushes, new base branches
//! and closes, shared by the accounts that sync the repo and shown to nobody else.

mod common;

use common::*;
use fixture::state::{LARGE, ONE_COMMIT, TOO_MANY_FILES, TYPICAL};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::time::Duration;

/// How long a change may take to land on a loaded machine.
const WAIT: f64 = 60.0;

/// `AdvanGrid/beghu`, whose state PRs (`fixture::state`) these tests push to.
const REPO: &str = fixture::recorded::REPO;

/// PRs are read ahead at once, with waits between attempts short enough to sit through.
fn ahead(c: &mut beghu_server::Config) {
    c.repo_store.read_ahead = true;
    c.repo_store.ahead_per_minute = None;
    c.repo_store.retry_waits = [50, 100, 200, 400].map(Duration::from_millis).to_vec();
    c.repo_store.quota_check_every = Duration::from_millis(200);
}

/// A PR of a list.
#[derive(Clone, Debug)]
struct Pr {
    id: i64,
    repo: String,
    number: i64,
}

impl Pr {
    fn api(&self, rest: &str) -> String {
        format!("/api/{}/pulls/{}/{rest}", self.repo, self.number)
    }

    /// The endpoint of GitHub's that `rest` of it is at, for faults.
    fn github(&self, rest: &str) -> String {
        format!("GET /repos/{}/pulls/{}{rest}", self.repo, self.number)
    }
}

/// The open PRs `q` finds, all pages.
async fn open_prs(s: &Stack, b: &Browser, q: &str) -> Vec<Pr> {
    let mut b = b.clone();
    let q = serde_urlencoded::to_string([("q", format!("is:pr is:open {q}"))]).unwrap();
    let (mut out, mut after) = (Vec::new(), String::new());
    loop {
        let (status, page) = s.api(&mut b, &format!("/api/issues?{q}{after}")).await;
        assert_eq!(status, 200, "{page}");
        out.extend(page["rows"].as_array().unwrap().iter().map(|r| Pr {
            id: r["id"].as_i64().unwrap(),
            repo: format!(
                "{}/{}",
                r["owner"].as_str().unwrap(),
                r["repo"].as_str().unwrap()
            ),
            number: r["number"].as_i64().unwrap(),
        }));
        match page["next"].as_str() {
            Some(c) => {
                let c = serde_urlencoded::to_string([("after", c)]).unwrap();
                after = format!("&{c}");
            }
            None => return out,
        }
    }
}

/// State PR `number`.
async fn state_pr(s: &Stack, b: &Browser, number: i64) -> Pr {
    open_prs(s, b, &format!("repo:{REPO}"))
        .await
        .into_iter()
        .find(|p| p.number == number)
        .expect("the state PR")
}

/// The `pull` section of the PR's detail.
async fn section(s: &Stack, b: &Browser, pr: &Pr) -> Value {
    let (status, d) = s
        .api(&mut b.clone(), &format!("/api/issues/{}", pr.id))
        .await;
    assert_eq!(status, 200, "{d}");
    d["pull"].clone()
}

/// Waits for the PR's section to be what `f` asks for.
async fn until_section(
    s: &Stack,
    b: &Browser,
    pr: &Pr,
    what: &str,
    f: impl Fn(&Value) -> bool,
) -> Value {
    until(WAIT, what, || async {
        let p = section(s, b, pr).await;
        f(&p).then_some(p)
    })
    .await
}

/// Waits for the PR's files, and its commits from its repo's history.
async fn until_read(s: &Stack, b: &Browser, pr: &Pr) -> Value {
    until_section(s, b, pr, "the PR read", |p| {
        p["commits_digest"].is_string() && p["reading"].is_null()
    })
    .await
}

/// The PR's file list, at the address its section gives: its folders.
async fn folders(s: &Stack, b: &Browser, pr: &Pr, section: &Value) -> Vec<Value> {
    let path = pr.api(&format!("files/{}", section["digest"].as_str().unwrap()));
    let (status, list) = s.api(&mut b.clone(), &path).await;
    assert_eq!(status, 200, "{path}: {list}");
    list["folders"].as_array().unwrap().clone()
}

async fn files(s: &Stack, b: &Browser, pr: &Pr, section: &Value) -> Vec<Value> {
    folders(s, b, pr, section)
        .await
        .iter()
        .flat_map(|f| f["files"].as_array().unwrap().clone())
        .collect()
}

/// Where the PR's commits are, by its section.
fn commits_at(pr: &Pr, section: &Value) -> String {
    let digest = section["commits_digest"].as_str().unwrap();
    pr.api(&format!("commits/{digest}"))
}

/// The PR's commits' SHAs, oldest first.
async fn commits(s: &Stack, b: &Browser, pr: &Pr, section: &Value) -> Vec<String> {
    let path = commits_at(pr, section);
    let (status, list) = s.api(&mut b.clone(), &path).await;
    assert_eq!(status, 200, "{path}: {list}");
    list["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["sha"].as_str().unwrap().to_owned())
        .collect()
}

fn sum(files: &[Value], of: &str) -> i64 {
    files.iter().map(|f| f[of].as_i64().unwrap()).sum()
}

async fn select(s: &Stack, b: &Browser, pr: &Pr) -> u16 {
    let res = s.api_write(b, reqwest::Method::POST, &pr.api("select"));
    res.send().await.unwrap().status().as_u16()
}

async fn push(s: &Stack, pr: &Pr, more: Value) -> Value {
    let mut p = json!({ "repo": pr.repo, "number": pr.number });
    for (k, v) in more.as_object().unwrap() {
        p[k] = v.clone();
    }
    s.fake("POST", "/push", p).await
}

async fn fail(s: &Stack, rule: Value) {
    s.fake("POST", "/faults/fail", rule).await;
}

/// How many requests for PRs' code (`/pulls/…`) the fake has had with installations' tokens.
async fn pull_reads(s: &Stack) -> u64 {
    let state = s.fake("GET", "/state", Value::Null).await;
    state["calls"]["installation"]
        .as_object()
        .map_or(0, |calls| {
            calls
                .iter()
                .filter(|(k, _)| k.contains("/pulls/"))
                .map(|(_, n)| n.as_u64().unwrap())
                .sum()
        })
}

/// Waits until the fake has had no more requests with installations' tokens for 3 s: whatever ran
/// has ended. Answers how many were for PRs ([`pull_reads`]).
async fn quiet(s: &Stack) -> u64 {
    let calls = || async {
        let state = s.fake("GET", "/state", Value::Null).await;
        state["calls"]["installation"].clone()
    };
    let (mut last, mut since) = (calls().await, std::time::Instant::now());
    while since.elapsed() < Duration::from_secs(3) {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let now = calls().await;
        if now != last {
            (last, since) = (now, std::time::Instant::now());
        }
    }
    pull_reads(s).await
}

/// The next `event` on the tab's stream that names the PR.
async fn told(tab: &mut Stream, event: &str, pr: &Pr) -> Value {
    let deadline = tokio::time::Instant::now() + Duration::from_secs_f64(WAIT);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let ev = tab
            .event_within(left)
            .await
            .unwrap_or_else(|| panic!("no {event} event for {pr:?}"));
        if ev.event == event {
            let v: Value = serde_json::from_str(&ev.data).unwrap();
            if v["repo"] == pr.repo.as_str() && v["number"] == pr.number {
                return v;
            }
        }
    }
}

/// The repos a store is on disk for.
fn stores(s: &Stack) -> HashSet<String> {
    std::fs::read_dir(s.data.join("repos"))
        .map(|d| {
            d.map(|e| e.unwrap().file_name().into_string().unwrap())
                .filter(|n| n.ends_with(".db"))
                .collect()
        })
        .unwrap_or_default()
}

/// `b`'s account syncs `repos`, and nothing else, or every repo it sees.
async fn pick(s: &Stack, b: &Browser, repos: Option<&[&str]>) {
    let (_, visible) = s.api(&mut b.clone(), "/api/repos").await;
    let named = |r: &&Value| {
        repos.is_none_or(|all| {
            all.iter()
                .any(|full| full.split_once('/') == r["owner"].as_str().zip(r["name"].as_str()))
        })
    };
    let all = visible["repos"].as_array().unwrap().iter();
    let picked: Vec<&Value> = all.filter(named).map(|r| &r["id"]).collect();
    assert!(!picked.is_empty(), "{visible}");
    let res = s
        .api_write(b, reqwest::Method::PUT, "/api/repos")
        .json(&json!({ "repos": picked }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
}

/// Waits until `b`'s account has everything it picked.
async fn imported(s: &Stack, b: &Browser) {
    until(3.0 * WAIT, "the import", || async {
        let (_, me) = s.api(&mut b.clone(), "/api/me").await;
        (me["import"].is_null() && !me["repos"].as_array()?.is_empty()).then_some(())
    })
    .await;
}

/// Signed in as the account that syncs every repo.
async fn tomsj(s: &Stack) -> Browser {
    s.sign_in("tomsj").await
}

#[tokio::test(flavor = "multi_thread")]
async fn an_import_reads_every_open_prs_files_and_commits() {
    let s = start_fresh_with(ahead).await;
    let b = tomsj(&s).await;
    pick(&s, &b, None).await;
    imported(&s, &b).await;
    let all = open_prs(&s, &b, "").await;
    assert!(all.len() > 20, "{} open PRs", all.len());
    let mut repos = HashSet::new();
    for pr in &all {
        let p = until_read(&s, &b, pr).await;
        repos.insert(pr.repo.clone());
        let files = files(&s, &b, pr, &p).await;
        // The lists and GitHub's own totals agree, up to what GitHub lists.
        if pr.number != TOO_MANY_FILES {
            assert_eq!(p["files"], files.len(), "{pr:?}");
            assert_eq!(p["additions"], sum(&files, "additions"), "{pr:?}");
            assert_eq!(p["deletions"], sum(&files, "deletions"), "{pr:?}");
        }
        assert_eq!(p["updating"], Value::Null, "{pr:?}");
    }
    assert!(repos.len() > 3, "{repos:?}");
    // As beghu's PR 191 and PR 218 have them on GitHub.
    let large = state_pr(&s, &b, LARGE).await;
    let p = section(&s, &b, &large).await;
    assert_eq!((&p["files"], &p["commits"]), (&json!(332), &json!(289)));
    let listed = commits(&s, &b, &large, &p).await;
    assert_eq!(listed.len(), 289, "all of them, where GitHub lists 250");
    assert_eq!(p["head"], listed[288].as_str());
    let typical = state_pr(&s, &b, TYPICAL).await;
    let p = section(&s, &b, &typical).await;
    assert_eq!((&p["files"], &p["commits"]), (&json!(7), &json!(2)));
    assert_eq!(commits(&s, &b, &typical, &p).await.len(), 2);
    // Past 3,000 files GitHub counts them all and lists the first 3,000.
    let many = state_pr(&s, &b, TOO_MANY_FILES).await;
    let p = section(&s, &b, &many).await;
    assert_eq!(p["files"], 3_120);
    assert_eq!(files(&s, &b, &many, &p).await.len(), 3_000);

    // All of it with the installation's token, and none of it again after a restart.
    let reads = quiet(&s).await;
    let mut s = s;
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    assert!(!section(&s, &b, &typical).await.is_null());
    assert_eq!(quiet(&s).await, reads, "a full store asks nothing again");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_list_comes_by_folder_with_what_nobody_wrote_marked() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, ONE_COMMIT).await;
    until_read(&s, &b, &pr).await;
    let file = |path: &str, lines: i64| json!({ "filename": path, "status": "added", "additions": lines, "deletions": 0 });
    // Ten files: a group with four or more of them is split.
    let paths = [
        file("README.md", 1),
        file("Cargo.lock", 900),
        file("web/src/list/a.ts", 5),
        file("web/src/list/b.ts", 5),
        file("web/src/detail/deep/c.ts", 30),
        file("web/src/main.ts", 2),
        file("web/src/bindings/Row.ts", 400),
        file("crates/server/src/a.rs", 20),
        file("crates/server/src/b.rs", 20),
        file("docs/fixtures/x.json", 700),
    ];
    push(&s, &pr, json!({ "files": paths })).await;
    let p = until_section(&s, &b, &pr, "the push", |p| p["files"] == 10).await;
    let got: Vec<(String, Vec<(String, bool)>)> = folders(&s, &b, &pr, &p)
        .await
        .iter()
        .map(|f| {
            let files = f["files"].as_array().unwrap();
            let files = files.iter().map(|f| {
                (
                    f["path"].as_str().unwrap().to_owned(),
                    f["generated"] == true,
                )
            });
            (f["path"].as_str().unwrap().to_owned(), files.collect())
        })
        .collect();
    let want = |path: &str, files: &[(&str, bool)]| {
        let files = files.iter().map(|(p, g)| ((*p).to_owned(), *g)).collect();
        (path.to_owned(), files)
    };
    // `web/src` holds five of the ten, so it's split; its own file stays under its name. The rest
    // stay two folders deep. Most changed lines first, generated files not counted.
    assert_eq!(
        got,
        vec![
            want(
                "crates/server",
                &[
                    ("crates/server/src/a.rs", false),
                    ("crates/server/src/b.rs", false)
                ]
            ),
            want("web/src/detail", &[("web/src/detail/deep/c.ts", false)]),
            want(
                "web/src/list",
                &[("web/src/list/a.ts", false), ("web/src/list/b.ts", false)]
            ),
            want("web/src", &[("web/src/main.ts", false)]),
            want("", &[("Cargo.lock", true), ("README.md", false)]),
            want("docs/fixtures", &[("docs/fixtures/x.json", true)]),
            want("web/src/bindings", &[("web/src/bindings/Row.ts", true)]),
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_detail_has_the_busiest_folders_and_the_last_commits() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, ONE_COMMIT).await;
    let p = until_read(&s, &b, &pr).await;
    assert_eq!(p["last_commits"].as_array().unwrap().len(), 1);

    let file = |path: &str, add: i64, del: i64| json!({ "filename": path, "status": "modified", "additions": add, "deletions": del });
    let mut changed = vec![
        file("a/one/x.rs", 1, 0),
        file("a/two/x.rs", 2, 0),
        file("a/three/x.rs", 3, 0),
        file("b/four/x.rs", 1, 9),
        file("b/five/x.rs", 11, 0),
        file("b/six/x.rs", 5, 7),
        // More lines than any, and nobody wrote them.
        file("b/one/package-lock.json", 900, 40),
        file("b/six/yarn.lock", 300, 0),
        file("README.md", 40, 2),
    ];
    push(&s, &pr, json!({ "files": changed, "commits": 4 })).await;
    let p = until_section(&s, &b, &pr, "the push", |p| {
        p["files"] == 9 && p["updating"].is_null() && p["last_commits"][0]["additions"].is_i64()
    })
    .await;
    let folder = |path: &str, files: i64, additions: i64, deletions: i64, written: i64| json!({ "path": path, "files": files, "additions": additions, "deletions": deletions, "written": written });
    assert_eq!(
        p["busiest"],
        json!([
            folder("", 1, 40, 2, 42),
            folder("b/six", 2, 305, 7, 12),
            folder("b/five", 1, 11, 0, 11),
            folder("b/four", 1, 1, 9, 10),
            folder("a/three", 1, 3, 0, 3),
        ])
    );
    // The same folders the file list has, in its order.
    let listed = folders(&s, &b, &pr, &p).await;
    let paths = |of: &[Value]| -> Vec<Value> { of.iter().map(|f| f["path"].clone()).collect() };
    assert_eq!(
        paths(&listed)[..5],
        paths(p["busiest"].as_array().unwrap())[..]
    );

    // The last three commits, newest first, each with its message's first line only.
    let (_, all) = s.api(&mut b.clone(), &commits_at(&pr, &p)).await;
    let newest: Vec<Value> = (all["commits"].as_array().unwrap().iter().rev().take(3))
        .map(|c| json!({ "sha": c["sha"], "title": c["message"].as_str().unwrap().lines().next().unwrap(), "author": c["author"], "at": c["at"], "additions": c["additions"], "deletions": c["deletions"] }))
        .collect();
    assert_eq!(newest.len(), 3);
    assert_eq!(newest[0]["sha"], p["head"]);
    assert_eq!(p["last_commits"], json!(newest));

    // A PR of many files keeps its folders from when it was read, and they're no different.
    let before = p["busiest"].as_array().unwrap().clone();
    changed.extend((0..60).map(|i| file(&format!("c/many/{i}.rs"), 1, 0)));
    push(&s, &pr, json!({ "files": changed })).await;
    let p = until_section(&s, &b, &pr, "the second push", |p| p["files"] == 69).await;
    let many = folder("c/many", 60, 60, 0, 60);
    assert_eq!(p["busiest"], json!([&[many], &before[..4]].concat()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_push_is_read_at_once_and_told_to_every_tab() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let old = until_read(&s, &b, &pr).await;
    let before = commits(&s, &b, &pr, &old).await;
    quiet(&s).await;
    let mut tab = s.stream(&b).await;
    tab.reset().await;

    let reads = pull_reads(&s).await;
    let head = push(
        &s,
        &pr,
        json!({ "changes": [{ "path": "docs/new.md", "text": "one\ntwo\nthree\n" }] }),
    )
    .await["head"]
        .clone();
    // GitHub's own facts first, then what git says.
    let ev = told(&mut tab, "pull", &pr).await;
    assert_eq!(ev["parts"][0], "head");
    let p = until_section(&s, &b, &pr, "the push's commits", |p| {
        p["head"] == head && p["updating"].is_null()
    })
    .await;
    assert_eq!(p["files"], old["files"].as_i64().unwrap() + 1);
    assert_eq!(p["additions"], old["additions"].as_i64().unwrap() + 3);
    assert_eq!(p["updating"], Value::Null);
    let listed = files(&s, &b, &pr, &p).await;
    let new = listed.iter().find(|f| f["path"] == "docs/new.md").unwrap();
    assert_eq!(
        (&new["status"], &new["additions"]),
        (&json!("added"), &json!(3))
    );
    // One page of files: the PR's own totals came with its read-back, its commits over git.
    assert_eq!(pull_reads(&s).await - reads, 1);
    let now = commits(&s, &b, &pr, &p).await;
    assert_eq!(now[..before.len()], before);
    assert_eq!(now.len(), before.len() + 1);

    // Each list is cached for good at its address, and the old one is gone.
    let at = |p: &Value| pr.api(&format!("files/{}", p["digest"].as_str().unwrap()));
    let res = s.get(&mut b.clone(), &at(&p)).await;
    let cache = res.headers()["cache-control"].to_str().unwrap().to_owned();
    assert!(
        cache.contains("private") && cache.contains("immutable"),
        "{cache}"
    );
    assert_eq!(s.get(&mut b.clone(), &at(&old)).await.status(), 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn until_a_push_is_read_the_old_facts_say_they_are_being_updated() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let old = until_read(&s, &b, &pr).await;
    s.fake(
        "POST",
        "/faults/latency",
        json!({ "endpoint": pr.github("/files"), "ms": 3000 }),
    )
    .await;
    let head = push(&s, &pr, json!({})).await["head"].clone();
    let p = until_section(&s, &b, &pr, "the mirror ahead of the store", |p| {
        p["updating"] == true
    })
    .await;
    assert_eq!(
        (&p["head"], &p["digest"]),
        (&old["head"], &old["digest"]),
        "the old facts"
    );
    let p = until_section(&s, &b, &pr, "the push read", |p| p["updating"].is_null()).await;
    assert_eq!(p["head"], head);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_force_push_replaces_the_commits() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let old = until_read(&s, &b, &pr).await;
    let before = commits(&s, &b, &pr, &old).await;
    let head = push(&s, &pr, json!({ "force": true, "commits": 1 })).await["head"].clone();
    let p = until_section(&s, &b, &pr, "the force-push", |p| {
        p["head"] == head && p["updating"].is_null()
    })
    .await;
    let now = commits(&s, &b, &pr, &p).await;
    assert_eq!(p["commits"], now.len());
    assert_eq!(head, now.last().unwrap().as_str());
    assert!(now.iter().all(|c| !before.contains(c)), "{now:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_base_branch_reads_the_same_head_again() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let old = until_read(&s, &b, &pr).await;
    s.edit(json!({ "repo": pr.repo, "number": pr.number, "base": "main" }))
        .await;
    let p = until_section(&s, &b, &pr, "the new base's files", |p| {
        p["digest"] != old["digest"] && p["updating"].is_null()
    })
    .await;
    // `open` holds PR 191, which `main` lacks: against `main`, all of it is this PR's too.
    assert_eq!(p["head"], old["head"]);
    assert!(p["files"].as_i64().unwrap() > 300, "{p}");
    assert!(p["commits"].as_i64().unwrap() > 200, "{p}");
    let now = commits(&s, &b, &pr, &p).await;
    assert_eq!(p["commits"], now.len());
    // Against the old one the head's commits were others, at another address.
    let before = commits_at(&pr, &old);
    assert_eq!(s.get(&mut b.clone(), &before).await.status(), 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closed_pr_goes_after_its_day_and_selecting_it_reads_it_again() {
    let s = start_with(|c| {
        ahead(c);
        // A day, in seconds.
        c.repo_store.closed_kept_for = Duration::from_secs(5);
        c.repo_store.tend_every = Duration::from_millis(500);
    })
    .await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let other = state_pr(&s, &b, ONE_COMMIT).await;
    let old = until_read(&s, &b, &pr).await;
    until_read(&s, &b, &other).await;
    // The push's own webhooks are lost, so only the close's read can find it.
    s.fake("POST", "/faults/webhooks", json!({ "drop": 2 }))
        .await;
    let head = push(&s, &pr, json!({})).await["head"].clone();
    s.edit(json!({ "repo": pr.repo, "number": pr.number, "state": "closed" }))
        .await;
    let last = until_section(&s, &b, &pr, "the last read", |p| p["head"] == head).await;
    assert_ne!(last["head"], old["head"]);
    until_section(&s, &b, &pr, "the prune", Value::is_null).await;
    assert!(!section(&s, &b, &other).await.is_null(), "an open PR stays");

    assert_eq!(select(&s, &b, &pr).await, 204);
    let again = until_read(&s, &b, &pr).await;
    assert_eq!(again["head"], head);
    assert_eq!(files(&s, &b, &pr, &again).await.len(), 7);
}

#[tokio::test(flavor = "multi_thread")]
async fn reading_ahead_leaves_a_fifth_of_the_quota_and_a_selection_does_not_wait() {
    let mut s = start_with(|_| {}).await;
    // 18% left, as if other work had spent the rest.
    s.fake("PUT", "/quota", json!({ "remaining": 900 })).await;
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    let picked = state_pr(&s, &b, ONE_COMMIT).await;
    let other = state_pr(&s, &b, TYPICAL).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(pull_reads(&s).await, 0, "nothing is read ahead");
    assert_eq!(select(&s, &b, &picked).await, 204);
    until_read(&s, &b, &picked).await;
    // The PR and its files, and nothing beside them.
    assert_eq!(pull_reads(&s).await, 2);
    assert!(section(&s, &b, &other).await.is_null());
    s.fake("PUT", "/quota", json!({ "remaining": null })).await;
    until_read(&s, &b, &other).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn reading_ahead_keeps_to_its_pace_and_a_selection_goes_past_it() {
    let s = start_with(|c| {
        ahead(c);
        // One a second, after eleven at once.
        c.repo_store.ahead_per_minute = Some(60);
    })
    .await;
    let started = std::time::Instant::now();
    let b = tomsj(&s).await;
    until(WAIT, "the burst", || async {
        (pull_reads(&s).await >= 10).then_some(())
    })
    .await;
    tokio::time::sleep(Duration::from_secs(4)).await;
    let reads = pull_reads(&s).await;
    // Each owner's installation has a pace of its own.
    let mut all = open_prs(&s, &b, "").await;
    let owners: HashSet<&str> = all
        .iter()
        .map(|p| p.repo.split('/').next().unwrap())
        .collect();
    let due = owners.len() as u64 * (12 + started.elapsed().as_secs());
    assert!(reads <= due, "{reads} reads, {due} due");
    // The least recently updated comes last: at this pace, minutes from now.
    let last = all.pop().unwrap();
    assert!(section(&s, &b, &last).await.is_null());
    assert_eq!(select(&s, &b, &last).await, 204);
    until_read(&s, &b, &last).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn lists_that_never_agree_with_the_totals_are_kept_after_the_last_attempt() {
    let s = start_with(|c| {
        ahead(c);
        c.repo_store.read_ahead = false;
    })
    .await;
    let b = tomsj(&s).await;
    let pr = open_prs(&s, &b, "repo:acme/web").await.remove(0);
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    // Other files than the totals say: as while GitHub catches up with a push, but for good.
    let odd = json!({ "filename": "odd.txt", "status": "added", "additions": 1, "deletions": 0, "sha": "3333333333333333333333333333333333333333" });
    s.fake(
        "POST",
        "/faults/rewrite",
        json!({ "endpoint": pr.github("/files"), "count": 50, "raw": json!([odd]).to_string() }),
    )
    .await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    for attempt in 2..=5 {
        assert_eq!(told(&mut tab, "fetch", &pr).await["attempt"], attempt);
    }
    let p = until_read(&s, &b, &pr).await;
    let kept = files(&s, &b, &pr, &p).await;
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0]["path"], "odd.txt");
    assert!(!commits(&s, &b, &pr, &p).await.is_empty());
    // And that's settled: another selection asks only whether the PR moved.
    let reads = quiet(&s).await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    assert_eq!(quiet(&s).await - reads, 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn selecting_a_pr_says_nothing_of_another_repos_pr_with_its_number() {
    let s = start_with(|c| {
        c.repo_store.retry_waits = vec![Duration::from_secs(60)];
    })
    .await;
    let b = tomsj(&s).await;
    let (web, docs) = (
        open_prs(&s, &b, "repo:acme/web").await,
        open_prs(&s, &b, "repo:acme/docs").await,
    );
    let (one, other) = web
        .iter()
        .find_map(|w| Some((w, docs.iter().find(|d| d.number == w.number)?)))
        .expect("two open PRs with one number");
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    fail(&s, json!({ "endpoint": one.github(""), "status": 502 })).await;
    assert_eq!(select(&s, &b, one).await, 204);
    told(&mut tab, "fetch", one).await;
    // The other's is read, and the failing one's retry is only its own selection's to tell.
    assert_eq!(select(&s, &b, other).await, 204);
    let events = tab.events_for(Duration::from_secs(3)).await;
    assert!(events.iter().any(|e| e.event == "pull"), "{events:?}");
    assert!(events.iter().all(|e| e.event != "fetch"), "{events:?}");
    assert_eq!(select(&s, &b, one).await, 204);
    told(&mut tab, "fetch", one).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failing_read_is_tried_again_and_whoever_selected_the_pr_sees_it() {
    let s = start_with(|c| {
        c.repo_store.retry_waits = [1, 1, 1, 1].map(Duration::from_secs).to_vec();
    })
    .await;
    let b = tomsj(&s).await;
    let ilze = s.sign_in("ilze-k").await;
    let pr = open_prs(&s, &b, "repo:acme/web").await.remove(0);
    let (mut tab, mut theirs) = (s.stream(&b).await, s.stream(&ilze).await);
    tab.reset().await;
    theirs.reset().await;
    // GitHub fails once, then asks beghu to slow down for 3 s.
    fail(
        &s,
        json!({ "endpoint": pr.github("/files"), "status": 502 }),
    )
    .await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    let ev = told(&mut tab, "fetch", &pr).await;
    assert_eq!(
        (&ev["attempt"], &ev["of"], &ev["wait"]),
        (&json!(2), &json!(5), &json!(1)),
        "{ev}"
    );
    fail(
        &s,
        json!({ "endpoint": pr.github("/files"), "status": 403, "limit": "secondary", "retry_after": 3 }),
    )
    .await;
    let ev = told(&mut tab, "fetch", &pr).await;
    assert_eq!(
        (&ev["attempt"], &ev["wait"]),
        (&json!(3), &json!(3)),
        "{ev}"
    );
    let asked = std::time::Instant::now();
    told(&mut tab, "pull", &pr).await;
    assert!(
        asked.elapsed() > Duration::from_millis(2800),
        "it waited as GitHub asked: {:?}",
        asked.elapsed()
    );
    assert!(!section(&s, &b, &pr).await.is_null());
    // An account that didn't select it hears of the PR's facts, not of the retries.
    let events = theirs.events_for(Duration::from_secs(2)).await;
    assert!(events.iter().all(|e| e.event != "fetch"), "{events:?}");
    assert!(events.iter().any(|e| e.event == "pull"), "{events:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn while_github_asks_beghu_to_wait_a_selection_sends_nothing_and_says_so() {
    let s = start_with(|_| {}).await;
    let b = tomsj(&s).await;
    let prs = open_prs(&s, &b, "repo:acme/web").await;
    let (one, other) = (&prs[0], &prs[1]);
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    fail(
        &s,
        json!({ "endpoint": one.github(""), "status": 403, "limit": "secondary", "retry_after": 4 }),
    )
    .await;
    assert_eq!(select(&s, &b, one).await, 204);
    told(&mut tab, "fetch", one).await;
    let before = pull_reads(&s).await;
    assert_eq!(select(&s, &b, other).await, 204);
    let ev = told(&mut tab, "fetch", other).await;
    assert_eq!(ev["attempt"], 1, "none was spent: {ev}");
    assert!((1..=4).contains(&ev["wait"].as_i64().unwrap()), "{ev}");
    assert_eq!(pull_reads(&s).await, before, "no request during the wait");
    told(&mut tab, "pull", other).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn after_five_attempts_a_read_gives_up_until_the_pr_is_selected_again() {
    let s = start_with(|c| {
        ahead(c);
        c.repo_store.read_ahead = false;
    })
    .await;
    let b = tomsj(&s).await;
    let pr = open_prs(&s, &b, "repo:acme/web").await.remove(0);
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    // An answer that isn't what GitHub sends is a failure too.
    fail(
        &s,
        json!({ "endpoint": pr.github("/files"), "status": 500, "count": 5 }),
    )
    .await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    for attempt in 2..=5 {
        let ev = told(&mut tab, "fetch", &pr).await;
        assert_eq!(ev["attempt"], attempt, "{ev}");
        assert!(ev["wait"].is_number(), "{ev}");
    }
    let ev = told(&mut tab, "fetch", &pr).await;
    assert_eq!(
        (&ev["attempt"], &ev["wait"]),
        (&json!(5), &Value::Null),
        "{ev}"
    );
    assert!(section(&s, &b, &pr).await.is_null());
    // A tab that opens now hears so too.
    let mut late = s.stream(&b).await;
    late.reset().await;
    let ev = told(&mut late, "fetch", &pr).await;
    assert_eq!(ev["wait"], Value::Null, "{ev}");
    assert_eq!(select(&s, &b, &pr).await, 204);
    until_read(&s, &b, &pr).await;
    // And one that opens once it's read, nothing.
    let mut later = s.stream(&b).await;
    later.reset().await;
    let events = later.events_for(Duration::from_secs(2)).await;
    assert!(events.iter().all(|e| e.event != "fetch"), "{events:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_github_cut_short_is_read_again_in_smaller_ones() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, ONE_COMMIT).await;
    until_read(&s, &b, &pr).await;
    quiet(&s).await;
    // Past 20,000 lines in one answer, GitHub counts 0 and 0 for every file left: here from the
    // seventh file on.
    let files_of = |n: usize| {
        (0..n)
            .map(|k| json!({ "filename": format!("big/{k:02}.txt"), "status": "added", "additions": 2900 + k, "deletions": 0 }))
            .collect::<Vec<_>>()
    };
    let reads = pull_reads(&s).await;
    push(&s, &pr, json!({ "files": files_of(12) })).await;
    let p = until_section(&s, &b, &pr, "the push", |p| p["files"] == 12).await;
    let mut listed = files(&s, &b, &pr, &p).await;
    listed.sort_by_key(|f| f["path"].as_str().unwrap().to_owned());
    let lines: Vec<i64> = listed
        .iter()
        .map(|f| f["additions"].as_i64().unwrap())
        .collect();
    assert_eq!(lines, (2900..2912).collect::<Vec<_>>());
    assert_eq!(p["additions"], lines.iter().sum::<i64>());
    // It took more than the one page they'd fit in.
    assert!(
        pull_reads(&s).await - reads > 3,
        "{}",
        pull_reads(&s).await - reads
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn two_accounts_share_one_store_and_losing_access_closes_it() {
    let s = start_with(ahead).await;
    let owner = tomsj(&s).await;
    let member = s.sign_in("ilze-k").await;
    let pr = open_prs(&s, &member, "repo:acme/web").await.remove(0);
    until_read(&s, &owner, &pr).await;
    quiet(&s).await;
    let p = section(&s, &owner, &pr).await;
    let reads = pull_reads(&s).await;
    assert_eq!(
        section(&s, &member, &pr).await,
        p,
        "the same store for both"
    );
    assert!(!files(&s, &member, &pr, &p).await.is_empty());
    assert_eq!(
        pull_reads(&s).await,
        reads,
        "nothing is read for the second"
    );
    let file_list = pr.api(&format!("files/{}", p["digest"].as_str().unwrap()));
    let commit_list = commits_at(&pr, &p);

    // One of them can't see the repo any more.
    s.fake(
        "PUT",
        "/permissions",
        json!({ "login": "ilze-k", "repo": pr.repo, "role": null }),
    )
    .await;
    let mut m = s.sign_in("ilze-k").await;
    until(WAIT, "the repo gone for them", || {
        let mut m = m.clone();
        let (s, id) = (&s, pr.id);
        async move {
            let (status, _) = s.api(&mut m, &format!("/api/issues/{id}")).await;
            (status == 404).then_some(())
        }
    })
    .await;
    assert_eq!(s.api(&mut m, &file_list).await.0, 404);
    assert_eq!(s.api(&mut m, &commit_list).await.0, 404);
    assert_eq!(select(&s, &m, &pr).await, 404);
    assert_eq!(s.api(&mut owner.clone(), &file_list).await.0, 200);
    // Nobody at all sees one without signing in.
    let anyone = s.get(&mut Browser::default(), &file_list).await;
    assert_eq!(anyone.status(), 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_still_importing_a_repo_closes_nobody_elses_prs() {
    let s = start_fresh_with(|c| {
        ahead(c);
        // The store is gone over often, and a PR taken to be closed goes at once.
        c.repo_store.tend_every = Duration::from_millis(200);
        c.repo_store.closed_kept_for = Duration::ZERO;
    })
    .await;
    let member = s.sign_in("ilze-k").await;
    pick(&s, &member, Some(&["acme/web"])).await;
    imported(&s, &member).await;
    let all = open_prs(&s, &member, "repo:acme/web").await;
    for pr in &all {
        until_read(&s, &member, pr).await;
    }
    // The first account by its ID is the one a store is compared with, and its import is slow.
    let first = tomsj(&s).await;
    s.fake(
        "POST",
        "/faults/latency",
        json!({ "endpoint": "POST /graphql", "ms": 1500, "count": 1000 }),
    )
    .await;
    pick(&s, &first, Some(&["acme/web"])).await;
    let importing = || async {
        let (_, me) = s.api(&mut first.clone(), "/api/me").await;
        !me["import"].is_null()
    };
    let mut looked = 0;
    while importing().await && looked < 8 {
        for pr in &all {
            assert!(!section(&s, &member, pr).await.is_null(), "{pr:?}");
        }
        looked += 1;
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    assert!(looked > 3, "the import was over at once");
    s.fake("DELETE", "/faults", json!({})).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_repo_only_a_dormant_account_synced_loses_its_store() {
    let mut s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = open_prs(&s, &b, "repo:acme/web").await.remove(0);
    until_read(&s, &b, &pr).await;
    quiet(&s).await;
    assert!(stores(&s).len() > 3, "{:?}", stores(&s));
    s.restart_with(|c| {
        ahead(c);
        c.accounts_check_every = Duration::from_millis(100);
        c.dormant_after = Duration::from_secs(3);
        c.activity_every = Duration::ZERO;
    })
    .await;
    until(WAIT, "every store deleted", || async {
        stores(&s).is_empty().then_some(())
    })
    .await;
    // Back from away: their PRs are read again.
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    imported(&s, &b).await;
    until_read(&s, &b, &pr).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_selection_finds_the_push_no_webhook_told_of() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let ilze = s.sign_in("ilze-k").await;
    let pr = open_prs(&s, &b, "repo:acme/web").await.remove(0);
    until_read(&s, &b, &pr).await;
    quiet(&s).await;
    // Selecting a PR that hasn't moved asks GitHub one thing: where its head is.
    let reads = pull_reads(&s).await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    assert_eq!(quiet(&s).await - reads, 1);

    s.fake("POST", "/faults/webhooks", json!({ "drop": 2 }))
        .await;
    let head = push(&s, &pr, json!({ "touch": 2 })).await["head"].clone();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_ne!(
        section(&s, &b, &pr).await["head"],
        head,
        "nobody told beghu"
    );
    assert_eq!(select(&s, &b, &pr).await, 204);
    let ready = |p: &Value| p["head"] == head && p["updating"].is_null();
    until_section(&s, &b, &pr, "the push", ready).await;
    // The mirrors follow, everyone's.
    until_section(&s, &ilze, &pr, "the push, for the other account", ready).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sweep_brings_the_push_no_webhook_told_of() {
    let s = start_with(|c| {
        ahead(c);
        c.reconcile.tick = Duration::from_millis(100);
        c.reconcile.probe_every = Duration::from_millis(300);
        c.reconcile.webhook_grace = Duration::ZERO;
    })
    .await;
    let b = tomsj(&s).await;
    let pr = open_prs(&s, &b, "repo:acme/web").await.remove(0);
    until_read(&s, &b, &pr).await;
    s.fake("POST", "/faults/webhooks", json!({ "drop": 2 }))
        .await;
    let head = push(&s, &pr, json!({})).await["head"].clone();
    let ready = |p: &Value| p["head"] == head && p["updating"].is_null();
    until_section(&s, &b, &pr, "the push", ready).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_pr_can_be_selected() {
    let s = start_with(|_| {}).await;
    let b = tomsj(&s).await;
    let mut b2 = b.clone();
    let (_, page) = s
        .api(&mut b2, "/api/issues?q=is%3Aissue+repo%3Aacme%2Fweb")
        .await;
    let issue = Pr {
        id: page["rows"][0]["id"].as_i64().unwrap(),
        repo: "acme/web".into(),
        number: page["rows"][0]["number"].as_i64().unwrap(),
    };
    assert_eq!(select(&s, &b, &issue).await, 404);
    let nobodys = Pr {
        id: 0,
        repo: "acme/nothing".into(),
        number: 1,
    };
    assert_eq!(select(&s, &b, &nobodys).await, 404);
}
