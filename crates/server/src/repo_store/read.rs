//! Reading one PR from GitHub into its repo's store.
//!
//! The PR's own totals say how much there is, and at which head. The file list comes 30 a page and
//! the commits 100 a page, all at once. Nothing is written unless every page is of that head: a
//! file's `contents_url` names it, and the last commit is it.
//!
//! GitHub answers a page of files with 0 and 0 for each file past what one answer may hold
//! (docs/research/github-pr-reads.md), so when the sums don't reach the PR's totals, the pages
//! that end so are read again in smaller ones. It lists 3,000 files at most, and the newest 250
//! commits.

use super::Failing;
use crate::App;
use crate::github::{CallError, Fetched};
use crate::installations::Scope;
use crate::live::{Push, StreamFetch, StreamPull};
use crate::reconcile::SECONDARY_WAIT;
use crate::webhook::parse_time;
use futures_util::stream::{self, StreamExt as _, TryStreamExt as _};
use mirror_db::Caller;
use repo_db::q;
use serde::Deserialize;
use sha2::Digest as _;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How many files a page has: few enough that most pages hold all of their patches' counts.
const FILES_PAGE: usize = 30;
/// The pages a page that didn't is read again as.
const SMALLER: [usize; 3] = [10, 5, 1];
/// The most files GitHub lists for a PR.
const MOST_FILES: usize = 3_000;
const COMMITS_PAGE: usize = 100;
/// The most commits GitHub lists for a PR: its newest.
const MOST_COMMITS: usize = 250;
/// How many pages of one PR are read at once.
const PAGES_AT_ONCE: usize = 8;
/// The shortest wait between two `pull` events of a PR.
const TELL_EVERY: Duration = Duration::from_secs(1);

/// The PR to read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Target {
    pub repo: i64,
    pub owner: String,
    pub name: String,
    pub number: i64,
    pub installation: i64,
}

/// What GitHub says of a PR as a whole.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Facts {
    pub head_sha: String,
    pub base_ref: String,
    pub files: i64,
    pub additions: i64,
    pub deletions: i64,
    pub commits: i64,
    /// Unix seconds; `None` while it's open.
    pub closed_at: Option<i64>,
}

/// What a read is asked for.
#[derive(Clone, Debug, Default)]
pub(super) struct Want {
    /// What GitHub just said of the PR, when the asker knows: nothing asks it again.
    pub facts: Option<Facts>,
    /// Someone selected it: a head the store didn't have is a push whose webhook never came.
    pub selected: bool,
}

/// Why an attempt at a read failed.
enum Failed {
    /// GitHub shows the installation no such PR.
    Gone,
    /// Worth another attempt, after this long at the least.
    Again { why: String, wait: Option<Duration> },
    /// A store or the drain: not GitHub's.
    Db(dbrt::Error),
}

impl From<dbrt::Error> for Failed {
    fn from(e: dbrt::Error) -> Failed {
        Failed::Db(e)
    }
}

fn again(why: impl Into<String>) -> Failed {
    Failed::Again {
        why: why.into(),
        wait: None,
    }
}

/// Reads PR `t` into its store, in as many attempts as [`crate::config::RepoStoreConfig::retry_waits`]
/// leaves it. Each wait is told to the accounts with the PR selected, and so is giving up.
pub(super) async fn run(app: &App, t: &Target, want: Want) {
    let waits = &app.repo_store().cfg.retry_waits;
    let of = waits.len() as u32 + 1;
    let mut facts = want.facts;
    let pr = (t.repo, t.number);
    // A read that gave up before is over: this is another.
    app.repo_store().set_failing(pr, None);
    for attempt in 1.. {
        let failed = match attempt_read(app, t, facts.take(), want.selected).await {
            Ok(wrote) => {
                app.repo_store().set_failing(pr, None);
                // Whoever heard of the attempts before hears that they're over.
                if attempt > 1 && !wrote {
                    tell(app, t, &["head"]);
                }
                return;
            }
            Err(f) => f,
        };
        let (why, least) = match failed {
            Failed::Db(dbrt::Error::Sealed | dbrt::Error::Deleted) => return,
            Failed::Gone => {
                tell_failed(app, t, of, of, None);
                return;
            }
            Failed::Db(e) => {
                eprintln!("repo store: {}/{}#{}: {e}", t.owner, t.name, t.number);
                tell_failed(app, t, of, of, None);
                return;
            }
            Failed::Again { why, wait } => (why, wait),
        };
        let wait = waits
            .get(attempt as usize - 1)
            .map(|w| least.map_or(*w, |least| least.max(*w)));
        eprintln!(
            "repo store: reading {}/{}#{} failed ({attempt} of {of}): {why}",
            t.owner, t.name, t.number
        );
        tell_failed(app, t, (attempt + 1).min(of), of, wait);
        let Some(wait) = wait else { return };
        tokio::time::sleep(wait).await;
    }
}

/// Tells the accounts with PR `t` selected that its read failed: attempt `attempt` of `of` comes
/// after `wait`, or none does.
fn tell_failed(app: &App, t: &Target, attempt: u32, of: u32, wait: Option<Duration>) {
    let told = StreamFetch {
        repo: format!("{}/{}", t.owner, t.name),
        number: t.number,
        path: None,
        attempt,
        of,
        wait: wait.map(|w| w.as_secs_f64().ceil() as u64),
    };
    let failing = Failing {
        told: told.clone(),
        next: wait.map(|w| Instant::now() + w),
    };
    app.repo_store()
        .set_failing((t.repo, t.number), Some(failing));
    for account in app.repo_store().selecting(t.repo, t.number) {
        app.hub().publish(account, Push::Fetch(told.clone()));
    }
}

/// One attempt; whether it wrote anything.
async fn attempt_read(
    app: &App,
    t: &Target,
    facts: Option<Facts>,
    selected: bool,
) -> Result<bool, Failed> {
    let s = app.repo_store();
    let known = facts.is_some();
    let facts = match facts {
        Some(f) => f,
        None => pull(app, t).await?,
    };
    let (repo, number) = (t.repo, t.number);
    let held = s
        .stores
        .read(repo, Caller::Sweep, move |c| q::pull(c, number))
        .await?;
    if let Some(h) = &held
        && (&h.head_sha, &h.base_ref) == (&facts.head_sha, &facts.base_ref)
        && (h.file_count, h.additions, h.deletions, h.commit_count)
            == (facts.files, facts.additions, facts.deletions, facts.commits)
    {
        if h.closed_at != facts.closed_at {
            let at = facts.closed_at;
            s.stores
                .write(repo, Caller::Sweep, move |tx| q::set_closed(tx, number, at))
                .await?;
        }
        return Ok(false);
    }
    if selected && !known {
        missed(app, t, &facts).await;
    }
    let (files, commits) = tokio::try_join!(files(app, t, &facts), commits(app, t, &facts))?;
    let digest = digest(&files);
    let write = {
        let facts = facts.clone();
        move |tx: &repo_db::Transaction| {
            q::put_pull(
                tx,
                number,
                &facts.head_sha,
                &facts.base_ref,
                facts.files,
                facts.additions,
                facts.deletions,
                facts.commits,
                &digest,
                facts.closed_at,
                crate::now(),
            )?;
            q::clear_files(tx, number)?;
            for (k, f) in files.iter().enumerate() {
                q::add_file(
                    tx,
                    number,
                    k as i64,
                    &f.filename,
                    f.previous_filename.as_deref(),
                    &f.status,
                    f.additions,
                    f.deletions,
                    &f.sha,
                )?;
            }
            q::clear_commits(tx, number)?;
            for (k, c) in commits.iter().enumerate() {
                q::add_commit(
                    tx,
                    number,
                    k as i64,
                    &c.sha,
                    &c.commit.message,
                    c.commit.who().map_or("", |a| a.name.as_str()),
                    c.author.as_ref().map(|a| a.login.as_str()),
                    c.commit
                        .who()
                        .and_then(|a| parse_time(&a.date))
                        .unwrap_or(0),
                )?;
            }
            Ok(())
        }
    };
    s.stores.write(repo, Caller::Sweep, write).await?;
    tell(app, t, &["head", "commits"]);
    Ok(true)
}

/// Names a file list: the same files, the same name.
fn digest(files: &[Listed]) -> String {
    let mut digest = sha2::Sha256::new();
    for f in files {
        digest.update(format!(
            "{}\0{:?}\0{}\0{}\0{}\0{}\n",
            f.filename, f.previous_filename, f.status, f.additions, f.deletions, f.sha
        ));
    }
    let hash = digest.finalize();
    hash.iter().take(12).map(|b| format!("{b:02x}")).collect()
}

/// A selection found a head the store didn't have: unless the mirror has it already, its webhook
/// never came, and the PR is read back for every account.
async fn missed(app: &App, t: &Target, facts: &Facts) {
    let repo = t.repo;
    let Ok(who) = app
        .control()
        .read(move |c| control_db::q::fan_out_targets(c, repo))
        .await
    else {
        return;
    };
    let Some(&account) = who.first() else { return };
    let number = t.number;
    let held = app
        .mirrors()
        .read(account, Caller::Sweep, move |c| {
            mirror_db::q::pull_head(c, repo, number)
        })
        .await;
    if matches!(&held, Ok(Some(p)) if p.head_sha.as_ref() != Some(&facts.head_sha)) {
        let pull = crate::pulls::Pull {
            repo,
            owner: t.owner.clone(),
            name: t.name.clone(),
            number,
            installation: t.installation,
        };
        drop(app.edges().schedule_pull(pull, true));
    }
}

/// A read with the installation's token, its quota noted for whoever holds off on it.
async fn get(app: &App, t: &Target, path: &str) -> Result<serde_json::Value, Failed> {
    let installations = app.installations();
    let mut tried = false;
    loop {
        let token = match installations.token(t.installation, Scope::Import).await {
            Ok(token) => token,
            // The installation is gone.
            Err(crate::github::Error::Status(404)) => return Err(Failed::Gone),
            Err(e) => return Err(failed(app, t, e.into())),
        };
        match app.github().rest_if_changed(&token, path, None).await {
            Ok((fetched, quota)) => {
                if let Some(q) = quota {
                    app.reconcile()
                        .set_budget(t.installation, |b| b.core = Some(q));
                }
                return match fetched {
                    Fetched::Fresh { body, .. } => Ok(body),
                    Fetched::NotModified => Err(again("a 304 nobody asked for")),
                };
            }
            Err(CallError::Unauthorized) if !tried => {
                installations.drop_token(t.installation, Scope::Import, &token);
                tried = true;
            }
            Err(e) => return Err(failed(app, t, e)),
        }
    }
}

fn failed(app: &App, t: &Target, e: CallError) -> Failed {
    let wait = match &e {
        CallError::NotFound => return Failed::Gone,
        CallError::RateLimited(w) => Some(*w),
        CallError::SecondaryLimit => Some(SECONDARY_WAIT),
        _ => None,
    };
    if let Some(w) = wait {
        app.reconcile().pause(t.installation, w);
    }
    Failed::Again {
        why: e.to_string(),
        wait,
    }
}

fn parse<T: serde::de::DeserializeOwned>(v: serde_json::Value) -> Result<T, Failed> {
    serde_json::from_value(v).map_err(|e| again(format!("an answer beghu can't read: {e}")))
}

/// `GET /repos/{owner}/{repo}/pulls/{number}`.
async fn pull(app: &App, t: &Target) -> Result<Facts, Failed> {
    #[derive(Deserialize)]
    struct Ref {
        sha: String,
        #[serde(rename = "ref")]
        name: String,
    }
    #[derive(Deserialize)]
    struct Pull {
        head: Ref,
        base: Ref,
        changed_files: i64,
        additions: i64,
        deletions: i64,
        commits: i64,
        closed_at: Option<String>,
    }
    let path = format!("/repos/{}/{}/pulls/{}", t.owner, t.name, t.number);
    let p: Pull = parse(get(app, t, &path).await?)?;
    Ok(Facts {
        head_sha: p.head.sha,
        base_ref: p.base.name,
        files: p.changed_files,
        additions: p.additions,
        deletions: p.deletions,
        commits: p.commits,
        closed_at: p.closed_at.as_deref().and_then(parse_time),
    })
}

#[derive(Deserialize, Clone)]
struct File {
    filename: String,
    previous_filename: Option<String>,
    status: String,
    additions: i64,
    deletions: i64,
    sha: Option<String>,
    contents_url: Option<String>,
}

/// A file as the store keeps it.
struct Listed {
    filename: String,
    previous_filename: Option<String>,
    status: String,
    additions: i64,
    deletions: i64,
    sha: String,
}

/// The files `at..at + size`, in one answer: `at` is a multiple of `size`.
async fn files_page(
    app: &App,
    t: &Target,
    facts: &Facts,
    at: usize,
    size: usize,
) -> Result<Vec<File>, Failed> {
    let path = format!(
        "/repos/{}/{}/pulls/{}/files?per_page={size}&page={}",
        t.owner,
        t.name,
        t.number,
        at / size + 1
    );
    let page: Vec<File> = parse(get(app, t, &path).await?)?;
    let elsewhere = page
        .iter()
        .filter(|f| f.status != "removed")
        .filter_map(|f| f.contents_url.as_deref()?.split_once("?ref="))
        .any(|(_, head)| head != facts.head_sha);
    match elsewhere {
        true => Err(again("the PR moved while its files were read")),
        false => Ok(page),
    }
}

/// Whether the page's counts stop short: its last file has none.
fn cut_short(page: &[File]) -> bool {
    page.last()
        .is_some_and(|f| f.additions + f.deletions == 0 && f.status != "renamed")
}

async fn files(app: &App, t: &Target, facts: &Facts) -> Result<Vec<Listed>, Failed> {
    let n = usize::try_from(facts.files).unwrap_or(0).min(MOST_FILES);
    let pages = |starts: Vec<usize>, size: usize| {
        stream::iter(starts)
            .map(move |at| async move {
                let page = files_page(app, t, facts, at, size).await?;
                Ok::<_, Failed>((at, page))
            })
            .buffered(PAGES_AT_ONCE)
            .try_collect::<Vec<_>>()
    };
    let mut held = pages((0..n).step_by(FILES_PAGE).collect(), FILES_PAGE).await?;
    if held.iter().map(|(_, p)| p.len()).sum::<usize>() != n {
        return Err(again(
            "GitHub listed another number of files than it counts",
        ));
    }
    // Past 3,000 files the listed ones never add up to the totals, so every page that ends
    // without counts is asked again.
    let add_up = |held: &[(usize, Vec<File>)]| {
        let all = || held.iter().flat_map(|(_, p)| p);
        all().map(|f| f.additions).sum::<i64>() == facts.additions
            && all().map(|f| f.deletions).sum::<i64>() == facts.deletions
    };
    for size in SMALLER {
        if add_up(&held) {
            break;
        }
        let (short, whole): (Vec<_>, Vec<_>) = held
            .into_iter()
            .partition(|(_, p)| p.len() > 1 && cut_short(p));
        held = whole;
        let starts = short
            .iter()
            .flat_map(|(at, p)| (*at..at + p.len()).step_by(size))
            .collect::<Vec<_>>();
        if !starts.is_empty() {
            held.extend(pages(starts, size).await?);
        }
        held.sort_by_key(|(at, _)| *at);
    }
    if n < MOST_FILES && !add_up(&held) {
        eprintln!(
            "repo store: {}/{}#{}: its files' lines don't add up to GitHub's own totals",
            t.owner, t.name, t.number
        );
    }
    let files: Vec<Listed> = held
        .into_iter()
        .flat_map(|(_, p)| p)
        .map(|f| Listed {
            filename: f.filename,
            previous_filename: f.previous_filename,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            // `null` for a submodule.
            sha: f.sha.unwrap_or_default(),
        })
        .collect();
    match files.len() == n {
        true => Ok(files),
        false => Err(again("the PR's files changed while they were read")),
    }
}

#[derive(Deserialize)]
struct Commit {
    sha: String,
    commit: CommitBody,
    /// The GitHub account its author's email belongs to, if any.
    author: Option<Login>,
}

#[derive(Deserialize)]
struct CommitBody {
    message: String,
    /// `null` for a commit GitHub can't read one from; the committer stands in then.
    author: Option<CommitAuthor>,
    committer: Option<CommitAuthor>,
}

impl CommitBody {
    fn who(&self) -> Option<&CommitAuthor> {
        self.author.as_ref().or(self.committer.as_ref())
    }
}

#[derive(Deserialize)]
struct CommitAuthor {
    name: String,
    date: String,
}

#[derive(Deserialize)]
struct Login {
    login: String,
}

async fn commits(app: &App, t: &Target, facts: &Facts) -> Result<Vec<Commit>, Failed> {
    let n = usize::try_from(facts.commits)
        .unwrap_or(0)
        .min(MOST_COMMITS);
    let pages: Vec<Vec<Commit>> = stream::iter(1..=n.div_ceil(COMMITS_PAGE))
        .map(|page| async move {
            let path = format!(
                "/repos/{}/{}/pulls/{}/commits?per_page={COMMITS_PAGE}&page={page}",
                t.owner, t.name, t.number
            );
            parse(get(app, t, &path).await?)
        })
        .buffered(PAGES_AT_ONCE)
        .try_collect()
        .await?;
    let all: Vec<Commit> = pages.into_iter().flatten().collect();
    if all.len() != n || all.last().is_some_and(|c| c.sha != facts.head_sha) {
        return Err(again("the PR moved while its commits were read"));
    }
    Ok(all)
}

/// When each PR's last `pull` event went, and the parts held back since.
#[derive(Default)]
pub(super) struct Told(Mutex<HashMap<(i64, i64), Held>>);

struct Held {
    at: Instant,
    parts: Vec<&'static str>,
}

/// Tells the accounts syncing the PR's repo that `parts` of it changed: at once, or, within a
/// second of the last time, together with whatever else changes until that second is over.
pub(super) fn tell(app: &App, t: &Target, parts: &[&'static str]) {
    let key = (t.repo, t.number);
    let wait = {
        let mut told = app
            .repo_store()
            .told
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        // Every PR told of longer ago has nothing held back.
        told.retain(|_, h| h.at.elapsed() < TELL_EVERY || !h.parts.is_empty());
        match told.get_mut(&key) {
            Some(h) => {
                let waiting = !h.parts.is_empty();
                for p in parts {
                    if !h.parts.contains(p) {
                        h.parts.push(p);
                    }
                }
                if waiting {
                    return;
                }
                Some(TELL_EVERY.saturating_sub(h.at.elapsed()))
            }
            None => {
                told.insert(
                    key,
                    Held {
                        at: Instant::now(),
                        parts: Vec::new(),
                    },
                );
                None
            }
        }
    };
    let (t, now) = (t.clone(), parts.to_vec());
    app.spawn(move |app| async move {
        let parts = match wait {
            None => now,
            Some(wait) => {
                tokio::time::sleep(wait).await;
                let mut told = app
                    .repo_store()
                    .told
                    .0
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                match told.get_mut(&key) {
                    Some(h) => {
                        h.at = Instant::now();
                        std::mem::take(&mut h.parts)
                    }
                    None => return,
                }
            }
        };
        let repo = t.repo;
        let who = app
            .control()
            .read(move |c| control_db::q::fan_out_targets(c, repo))
            .await;
        let told = StreamPull {
            repo: format!("{}/{}", t.owner, t.name),
            number: t.number,
            parts: parts.into_iter().map(str::to_owned).collect(),
        };
        for account in who.unwrap_or_default() {
            app.hub().publish(account, Push::Pull(told.clone()));
        }
    });
}
