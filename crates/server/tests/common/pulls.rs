//! PRs' files and commits as the server serves them, and pushes to them through Fake GitHub: what
//! the repo store's tests (`repo_store.rs`, `code.rs`) share.

use super::*;
use fixture::git::Repo;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long a change may take to land on a loaded machine.
pub const WAIT: f64 = 60.0;

/// `AdvanGrid/beghu`, whose state PRs (`fixture::state`) these tests push to.
pub const REPO: &str = fixture::recorded::REPO;

/// PRs are read ahead at once, with waits between attempts short enough to sit through.
pub fn ahead(c: &mut beghu_server::Config) {
    c.repo_store.read_ahead = true;
    c.repo_store.ahead_per_minute = None;
    c.repo_store.retry_waits = [50, 100, 200, 400].map(Duration::from_millis).to_vec();
    c.repo_store.quota_check_every = Duration::from_millis(200);
}

/// A PR of a list.
#[derive(Clone, Debug)]
pub struct Pr {
    pub id: i64,
    pub repo: String,
    pub number: i64,
}

impl Pr {
    pub fn api(&self, rest: &str) -> String {
        format!("/api/{}/pulls/{}/{rest}", self.repo, self.number)
    }

    /// The endpoint of GitHub's that `rest` of it is at, for faults.
    pub fn github(&self, rest: &str) -> String {
        format!("GET /repos/{}/pulls/{}{rest}", self.repo, self.number)
    }
}

/// The open PRs `q` finds, all pages.
pub async fn open_prs(s: &Stack, b: &Browser, q: &str) -> Vec<Pr> {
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
pub async fn state_pr(s: &Stack, b: &Browser, number: i64) -> Pr {
    open_prs(s, b, &format!("repo:{REPO}"))
        .await
        .into_iter()
        .find(|p| p.number == number)
        .expect("the state PR")
}

/// The `pull` section of the PR's detail.
pub async fn section(s: &Stack, b: &Browser, pr: &Pr) -> Value {
    let (status, d) = s
        .api(&mut b.clone(), &format!("/api/issues/{}", pr.id))
        .await;
    assert_eq!(status, 200, "{d}");
    d["pull"].clone()
}

/// Waits for the PR's section to be what `f` asks for.
pub async fn until_section(
    s: &Stack,
    b: &Browser,
    pr: &Pr,
    what: &str,
    f: impl Fn(&Value) -> bool,
) -> Value {
    let deadline = Instant::now() + Duration::from_secs_f64(WAIT);
    loop {
        let p = section(s, b, pr).await;
        if f(&p) {
            return p;
        }
        assert!(Instant::now() < deadline, "{what}: not in time: {p}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Waits for the PR's files, and its commits from its repo's history, every one with its lines: its
/// lists' addresses change no more until something happens to it.
pub async fn until_read(s: &Stack, b: &Browser, pr: &Pr) -> Value {
    until(WAIT, "the PR read", || async {
        let p = section(s, b, pr).await;
        if !p["commits_digest"].is_string() || !p["reading"].is_null() || !p["updating"].is_null() {
            return None;
        }
        let (status, list) = s.api(&mut b.clone(), &commits_at(pr, &p)).await;
        let whole = |l: &Vec<Value>| l.iter().all(|c| c["additions"].is_i64());
        (status == 200 && list["commits"].as_array().is_some_and(whole)).then_some(p)
    })
    .await
}

/// The PR's file list, at the address its section gives: its folders. The address is another once the
/// PR's code is read, so a test takes the section from [`until_read`].
pub async fn folders(s: &Stack, b: &Browser, pr: &Pr, section: &Value) -> Vec<Value> {
    let path = pr.api(&format!("files/{}", section["digest"].as_str().unwrap()));
    let (status, list) = s.api(&mut b.clone(), &path).await;
    assert_eq!(status, 200, "{path}: {list}");
    list["folders"].as_array().unwrap().clone()
}

pub async fn files(s: &Stack, b: &Browser, pr: &Pr, section: &Value) -> Vec<Value> {
    folders(s, b, pr, section)
        .await
        .iter()
        .flat_map(|f| f["files"].as_array().unwrap().clone())
        .collect()
}

/// Where the PR's commits are, by its section.
pub fn commits_at(pr: &Pr, section: &Value) -> String {
    let digest = section["commits_digest"].as_str().unwrap();
    pr.api(&format!("commits/{digest}"))
}

/// The PR's commits' SHAs, oldest first.
pub async fn commits(s: &Stack, b: &Browser, pr: &Pr, section: &Value) -> Vec<String> {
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

pub async fn select(s: &Stack, b: &Browser, pr: &Pr) -> u16 {
    let res = s.api_write(b, reqwest::Method::POST, &pr.api("select"));
    res.send().await.unwrap().status().as_u16()
}

/// The tab whose stream is named `tab` shows `pr` now, or none.
pub async fn open(s: &Stack, b: &Browser, tab: &str, pr: Option<&Pr>) -> u16 {
    let pull = pr.map(|pr| {
        let (owner, repo) = pr.repo.split_once('/').unwrap();
        json!({ "owner": owner, "repo": repo, "number": pr.number })
    });
    let res = s.api_write(b, reqwest::Method::PUT, "/api/open");
    let res = res.json(&json!({ "tab": tab, "pull": pull })).send().await;
    res.unwrap().status().as_u16()
}

pub async fn push(s: &Stack, pr: &Pr, more: Value) -> Value {
    let mut p = json!({ "repo": pr.repo, "number": pr.number });
    for (k, v) in more.as_object().unwrap() {
        p[k] = v.clone();
    }
    s.fake("POST", "/push", p).await
}

pub async fn fail(s: &Stack, rule: Value) {
    s.fake("POST", "/faults/fail", rule).await;
}

/// How many requests for PRs' code (`/pulls/…`) the fake has had with installations' tokens.
pub async fn pull_reads(s: &Stack) -> u64 {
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
pub async fn quiet(s: &Stack) -> u64 {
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
pub async fn told(tab: &mut Stream, event: &str, pr: &Pr) -> Value {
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

/// `b`'s account syncs `repos`, and nothing else, or every repo it sees.
pub async fn pick(s: &Stack, b: &Browser, repos: Option<&[&str]>) {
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
pub async fn imported(s: &Stack, b: &Browser) {
    until(3.0 * WAIT, "the import", || async {
        let (_, me) = s.api(&mut b.clone(), "/api/me").await;
        (me["import"].is_null() && !me["repos"].as_array()?.is_empty()).then_some(())
    })
    .await;
}

/// Signed in as the account that syncs every repo.
pub async fn tomsj(s: &Stack) -> Browser {
    s.sign_in("tomsj").await
}

/// Where the code of `AdvanGrid/beghu` is: the fake's copy once it was pushed to, or the fixture's.
pub fn github(s: &Stack) -> Repo {
    let pushed = s.data.with_file_name("fake").join("truth.git");
    let pushed = pushed.join(format!("{REPO}.git"));
    match pushed.join("packed-refs").exists() {
        true => Repo::at(&pushed),
        false => fixture::code::repo(
            &fixture::code::dir(&fixture()),
            fixture::recorded::OWNER,
            "beghu",
        ),
    }
}

/// The PR's files by path, with what's needed to ask for their diffs.
pub struct Listed {
    pub pr: Pr,
    pub version: String,
    pub files: HashMap<String, Value>,
}

/// The file list, once it has the files' blobs.
pub async fn listed(s: &Stack, b: &Browser, pr: &Pr) -> Listed {
    until(WAIT, "the files' blobs", || async {
        let p = section(s, b, pr).await;
        let path = pr.api(&format!("files/{}", p["digest"].as_str()?));
        let (_, list) = s.api(&mut b.clone(), &path).await;
        let folders = list["folders"].as_array()?.iter();
        let files = folders.flat_map(|f| f["files"].as_array().unwrap());
        Some(Listed {
            pr: pr.clone(),
            version: list["diffs"].as_str()?.to_owned(),
            files: files
                .map(|f| (f["path"].as_str().unwrap().to_owned(), f.clone()))
                .collect(),
        })
    })
    .await
}

impl Listed {
    /// The two blobs of the file at `path`; `none` for a side that isn't there.
    pub fn pair(&self, path: &str) -> (&str, &str) {
        let f = &self.files[path];
        let new = match f["status"].as_str() {
            Some("removed") => "none",
            _ => f["sha"].as_str().unwrap(),
        };
        (f["old"].as_str().unwrap_or("none"), new)
    }

    pub fn at(&self, path: &str) -> String {
        let (old, new) = self.pair(path);
        let lang = match self.files[path]["lang"].as_str() {
            Some(lang) => format!("?lang={lang}"),
            None => String::new(),
        };
        let version = &self.version;
        self.pr.api(&format!("diffs/{old}/{new}/{version}{lang}"))
    }

    pub async fn diff(&self, s: &Stack, b: &Browser, path: &str) -> Value {
        let (status, d) = s.api(&mut b.clone(), &self.at(path)).await;
        assert_eq!(status, 200, "{path}: {d}");
        d
    }
}

pub fn texts(v: &Value) -> Vec<String> {
    let lines = v.as_array().unwrap().iter();
    lines.map(|l| l.as_str().unwrap().to_owned()).collect()
}

/// A file's lines as an answer has them: without their ends, and with `�` for what isn't UTF-8.
pub fn lines_of(bytes: Option<Vec<u8>>) -> Vec<String> {
    let bytes = bytes.unwrap_or_default();
    let text = String::from_utf8_lossy(&bytes);
    text.split_terminator('\n').map(str::to_owned).collect()
}
