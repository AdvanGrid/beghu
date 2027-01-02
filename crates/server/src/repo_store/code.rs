//! Reading a PR's code over git (`crates/git-fetch`), once its totals and its file list are in the
//! store (`read.rs`), for an installation that grants Contents:
//!
//! 1. the repo's history reaches its head and its base branch (`history.rs`), so its commits, its
//!    merge base and how far behind it is are known;
//! 2. the trees of its head and its merge base name both sides' blobs of every file it changes;
//! 3. one request brings its first screen: the files whose rows fill about the first
//!    [`FIRST_ROWS`], by folder, and by purpose for each analysis an account has of it. The diff of
//!    each file is worked out as soon as it's here (`diffs.rs`), and what its pieces are beside that
//!    (`kinds.rs`);
//! 4. what isn't on that screen follows: the rest of its files while someone has it selected, or
//!    if it's kept whole, in batches; its commits' lines; its binaries' sizes.
//!
//! Each step is stored as it's done, so another attempt goes on where the last one stopped, and a
//! read that finds everything there asks nothing. Four PRs of a repo are read at once, the
//! newest-updated first, beside the selected ones; `lane.rs` says whose request goes next. What git's
//! answers hold in memory comes out of one budget for all of them ([`ask`]).
//!
//! A repo's base branches are looked at again on a push to one, and hourly ([`BASES`]).

use super::diffs::{self, Pair};
use super::graph::Base;
use super::history::{self, Histories};
use super::kinds::{self, Langs};
use super::lane::{self, Lanes, Who};
use super::read::{self, Target, tell, tell_failed};
use super::{Source, folders};
use crate::App;
use crate::config::Config;
use crate::github::CallError;
use crate::installations::Scope;
use crate::reconcile::SECONDARY_WAIT;
use axum::body::Bytes;
use futures_util::stream::{self, StreamExt as _, TryStreamExt as _};
use git_fetch::{Error, Fetch, Git, Kind, Limits, Oid, Token, Trees, parse_commit};
use mirror_db::Caller;
use repo_db::{Packed, Placed, QueryResult, Sha, Side, Transaction, q};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// The job that isn't a PR's: where the repo's base branches are.
const BASES: i64 = 0;
/// How many of a repo's PRs are read ahead at once, and of all repos'.
const AHEAD_AT_ONCE: usize = 4;
const AHEAD_IN_ALL: usize = 8;
/// How many selected ones of a repo are, beside those.
const SELECTED_AT_ONCE: usize = 8;

/// The rows a first screen shows, about.
const FIRST_ROWS: i64 = 100;
/// The rows a file has beside its changed lines: its name, and the lines around them.
const ROWS_AROUND: i64 = 7;
/// A file with more changed lines than this isn't drawn, so it isn't fetched.
pub(super) const MOST_LINES: i64 = 50_000;
/// How many files a batch brings after the first screen, and how many batches at once.
const BATCH: usize = 50;
const BATCHES_AT_ONCE: usize = 4;
/// The largest file that's fetched.
const LARGEST_FILE: u64 = 64 << 20;
/// How often in a row a refused stream is sent again without counting as an attempt.
const REFUSALS: u32 = 20;

/// How many of a PR's commits have their lines asked for, its newest, and how many a query asks.
pub(super) const LINES_OF: usize = 1_000;
const LINES_A_QUERY: usize = 10;
const SIZES_A_QUERY: usize = 100;
const QUERIES_AT_ONCE: usize = 4;

/// `CommitLines`, for one commit; [`many`] makes it ask for more.
pub(crate) const LINES_QUERY: &str =
    "query CommitLines($owner: String!, $name: String!, $o0: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    o0: object(oid: $o0) { ... on Commit { additions deletions author { user { login } } } }
  }
}";
/// `BlobSizes`, for one blob.
pub(crate) const SIZES_QUERY: &str =
    "query BlobSizes($owner: String!, $name: String!, $o0: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    o0: object(oid: $o0) { ... on Blob { byteSize } }
  }
}";

/// `query`, which asks for one object, asking for `n`.
fn many(query: &str, n: usize) -> String {
    let each = |part: &str| -> String {
        (0..n)
            .map(|k| part.replace("o0", &format!("o{k}")))
            .collect()
    };
    let variable = ", $o0: GitObjectID!";
    let line = query
        .split_inclusive('\n')
        .find(|l| l.contains("o0: object("))
        .expect("the query asks for an object");
    query
        .replace(line, &each(line))
        .replace(variable, &each(variable))
}

pub(super) fn hex(id: &Oid) -> String {
    id.to_string()
}

pub(super) fn oid(hex: &str) -> Option<Oid> {
    hex.parse().ok()
}

/// What the store's code comes through.
pub(super) struct Code {
    git: Git,
    /// What git's answers may still hold, in KB of
    /// [`crate::config::RepoStoreConfig::git_memory`].
    memory: Arc<Semaphore>,
    pub lanes: Lanes,
    pub histories: Histories,
    queue: Mutex<HashMap<i64, Line>>,
    /// How often each repo left its installation: a [`Job`] from before the last time writes
    /// nothing more.
    left: Mutex<HashMap<i64, u64>>,
}

impl Code {
    pub fn new(cfg: &Config) -> Result<Code, String> {
        let git = Git::new(&cfg.github.git_url, Limits::default())
            .map_err(|e| format!("can't make the git client: {e}"))?;
        let all = kb(cfg.repo_store.git_memory) as usize;
        Ok(Code {
            git,
            memory: Arc::new(Semaphore::new(all)),
            lanes: Lanes::default(),
            histories: Histories::default(),
            queue: Mutex::default(),
            left: Mutex::default(),
        })
    }

    /// The repo left its installation: what's under way for it ends, and stores nothing.
    pub fn leave(&self, repo: i64) {
        let mut left = self.left.lock().unwrap_or_else(|e| e.into_inner());
        *left.entry(repo).or_default() += 1;
    }

    fn left(&self, repo: i64) -> u64 {
        let left = self.left.lock().unwrap_or_else(|e| e.into_inner());
        left.get(&repo).copied().unwrap_or(0)
    }

    fn with<T>(&self, f: impl FnOnce(&mut HashMap<i64, Line>) -> T) -> T {
        f(&mut self.queue.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// A PR to read the code of, or a repo's base branches.
#[derive(Clone, Debug)]
pub(super) struct Job {
    pub target: Target,
    pub updated_at: i64,
    /// Someone looks at it: all of its files are wanted.
    pub selected: bool,
    /// The repo's count in [`Code::left`] when this was queued.
    left: u64,
}

impl Job {
    pub fn of(app: &App, target: Target, updated_at: i64, selected: bool) -> Job {
        Job {
            left: app.repo_store().code.left(target.repo),
            target,
            updated_at,
            selected,
        }
    }

    /// Whether what the job reads may be stored: Contents is granted, and the repo hasn't left the
    /// installation since the job was queued.
    pub(super) fn allowed(&self, app: &App) -> bool {
        let t = &self.target;
        app.permissions().reads_code(t.installation)
            && app.repo_store().code.left(t.repo) == self.left
    }
}

/// A repo's jobs: the waiting by PR, and the ones under way with whether each is a selected PR's.
#[derive(Default)]
struct Line {
    waiting: HashMap<i64, Job>,
    running: HashMap<i64, bool>,
}

/// Reads PR `t`'s code in its turn, if there's anything to read; all of it if it's `selected`.
pub(super) fn queue(app: &App, t: &Target, updated_at: i64, selected: bool) {
    let s = app.repo_store();
    if !app.permissions().reads_code(t.installation) || !(selected || s.cfg.read_ahead) {
        return;
    }
    let asked = Job::of(app, t.clone(), updated_at, selected);
    s.code.with(|lines| {
        let job = lines
            .entry(t.repo)
            .or_default()
            .waiting
            .entry(t.number)
            .or_insert_with(|| asked.clone());
        *job = Job {
            updated_at: job.updated_at.max(updated_at),
            selected: job.selected || selected,
            ..asked
        };
    });
    go_on(app);
}

/// Looks where the base branches of `t`'s repo are now.
pub(super) fn queue_bases(app: &App, t: &Target) {
    let t = Target {
        number: BASES,
        ..t.clone()
    };
    queue(app, &t, 0, false);
}

/// Starts what there's room for.
fn go_on(app: &App) {
    let s = app.repo_store();
    let start = s.code.with(|lines| {
        let mut start = Vec::new();
        let ahead = |l: &Line| {
            l.running
                .iter()
                .filter(|(n, s)| **n != BASES && !**s)
                .count()
        };
        let mut in_all: usize = lines.values().map(ahead).sum();
        for (repo, line) in lines.iter_mut() {
            loop {
                let selected = line.running.values().filter(|s| **s).count();
                let room = |j: &Job| match (j.target.number, j.selected) {
                    (BASES, _) => true,
                    (_, true) => selected < SELECTED_AT_ONCE,
                    (_, false) => ahead(line) < AHEAD_AT_ONCE && in_all < AHEAD_IN_ALL,
                };
                let free = line
                    .waiting
                    .values()
                    .filter(|j| !line.running.contains_key(&j.target.number) && room(j));
                let first = free.max_by_key(|j| {
                    let n = j.target.number;
                    let looked_at = j.selected.then(|| s.looked_at(*repo, n));
                    (n == BASES, looked_at, j.updated_at)
                });
                let Some(number) = first.map(|j| j.target.number) else {
                    break;
                };
                let job = line.waiting.remove(&number).expect("just found");
                line.running.insert(number, job.selected);
                in_all += usize::from(number != BASES && !job.selected);
                start.push(job);
            }
        }
        lines.retain(|_, l| !l.waiting.is_empty() || !l.running.is_empty());
        start
    });
    for job in start {
        app.spawn(move |app| async move {
            // The place is given back however it ends.
            let _done = Done {
                app: app.clone(),
                repo: job.target.repo,
                number: job.target.number,
            };
            run(&app, &job).await;
        });
    }
}

struct Done {
    app: App,
    repo: i64,
    number: i64,
}

impl Drop for Done {
    fn drop(&mut self) {
        self.app.repo_store().code.with(|lines| {
            if let Some(l) = lines.get_mut(&self.repo) {
                l.running.remove(&self.number);
            }
        });
        go_on(&self.app);
    }
}

/// Why an attempt ended.
#[derive(Debug)]
pub(super) enum Failed {
    /// Nobody looks at the PR any more, and what was left was for them.
    Left,
    /// The installation doesn't grant Contents.
    Withheld,
    /// The repo's history is longer than beghu keeps, so there's nothing to compare its PRs by.
    TooLong,
    /// Git's answer about what was asked for, for the asker to know better.
    Git(Error),
    /// Worth another attempt, after this long at the least.
    Again { why: String, wait: Option<Duration> },
    /// A store or the drain: not GitHub's.
    Db(dbrt::Error),
}

impl Failed {
    pub fn again(why: impl Into<String>) -> Failed {
        Failed::Again {
            why: why.into(),
            wait: None,
        }
    }
}

impl From<dbrt::Error> for Failed {
    fn from(e: dbrt::Error) -> Failed {
        Failed::Db(e)
    }
}

/// A PR's code that git didn't bring in as many attempts as it gets, or can't.
struct CodeFetchFailed<'a> {
    target: &'a Target,
    why: String,
}

impl std::fmt::Display for CodeFetchFailed<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let CodeFetchFailed { target: t, why } = self;
        write!(f, "{}/{}", t.owner, t.name)?;
        if t.number != BASES {
            write!(f, "#{}", t.number)?;
        }
        write!(f, ": beghu gave up on its code: {why}")
    }
}

/// Runs `job`, in as many attempts as [`crate::config::RepoStoreConfig::retry_waits`] leaves it
/// since it last got further. Each wait is told to the accounts with the PR selected. Once git has
/// failed them all, the PR's commits at least are asked of GitHub's API.
async fn run(app: &App, job: &Job) {
    let s = app.repo_store();
    let waits = &s.cfg.retry_waits;
    let of = waits.len() as u32 + 1;
    let t = &job.target;
    let from = (t.repo, t.number, Source::Git);
    s.set_failing(from, None);
    let mut told = false;
    let mut attempt = 0;
    loop {
        attempt += 1;
        let further = AtomicBool::new(false);
        let done = match t.number {
            BASES => bases(app, job).await,
            _ => pull(app, job, &further).await,
        };
        let (why, least) = match done {
            Ok(()) | Err(Failed::Left | Failed::Withheld) => {
                s.set_failing(from, None);
                if told {
                    tell(app, t, &["code"]);
                }
                return;
            }
            Err(Failed::TooLong) => {
                s.set_failing(from, None);
                return githubs_commits(app, job).await;
            }
            Err(Failed::Db(dbrt::Error::Sealed | dbrt::Error::Deleted)) => return,
            Err(Failed::Again { why, wait }) => (why, wait),
            Err(Failed::Git(e)) => {
                if matches!(e, Error::TooMuch(_)) {
                    // Another time it would be as much.
                    attempt = of;
                }
                (e.to_string(), None)
            }
            Err(Failed::Db(e)) => (e.to_string(), None),
        };
        if further.load(Ordering::Relaxed) && attempt < of {
            attempt = 1;
        }
        let wait = waits
            .get(attempt as usize - 1)
            .map(|w| least.map_or(*w, |least| least.max(*w)));
        let Some(wait) = wait else {
            let failed = CodeFetchFailed { target: t, why };
            eprintln!("repo store: {failed}");
            if t.number != BASES {
                tell_failed(app, t, Source::Git, of, of, None);
            }
            return githubs_commits(app, job).await;
        };
        eprintln!(
            "repo store: {}/{}#{}: reading its code failed ({attempt} of {of}): {why}",
            t.owner, t.name, t.number
        );
        if t.number != BASES {
            tell_failed(app, t, Source::Git, attempt + 1, of, Some(wait));
            told = true;
        }
        tokio::time::sleep(wait).await;
    }
}

/// The PR's commits are GitHub's own list of them, since git doesn't bring them: it's asked for
/// unless it's there.
async fn githubs_commits(app: &App, job: &Job) {
    let s = app.repo_store();
    let t = &job.target;
    if t.number == BASES {
        return;
    }
    let number = t.number;
    let held = s
        .stores
        .read(t.repo, Caller::Sweep, move |c| q::pull(c, number));
    let listed = |p: &q::PullRow| p.commits_head.as_ref() == Some(&p.head_sha);
    match held.await {
        Ok(Some(p)) if listed(&p) => tell(app, t, &["code"]),
        _ => s
            .queue
            .commits(app, t.clone(), job.updated_at, job.selected),
    }
}

/// What a request is for, which says when it goes.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Priority {
    /// The repo's history: everything waits for it.
    History,
    /// What the PR's own rank gives it.
    Pull,
    /// Only while someone looks at the PR.
    Selection,
    /// Someone opened the file and waits for it: before everything.
    Reader,
}

/// Where a request goes, as whom, and within which limits.
pub(super) struct Asked {
    git: Git,
    repo: String,
    token: Token,
}

impl Asked {
    pub async fn fetch(
        &self,
        fetch: &Fetch,
        sink: impl FnMut(git_fetch::Object) + Send,
    ) -> Result<(), Error> {
        self.git.fetch(&self.repo, &self.token, fetch, sink).await
    }

    pub async fn refs(&self, prefixes: &[String]) -> Result<Vec<git_fetch::Ref>, Error> {
        self.git.refs(&self.repo, &self.token, prefixes).await
    }
}

/// The room an answer has in memory, out of what all of them share. Whoever has the answer keeps it
/// until what it held is stored.
pub(super) type Room = OwnedSemaphorePermit;

fn kb(bytes: u64) -> u32 {
    (bytes >> 10).try_into().unwrap_or(u32::MAX >> 4)
}

/// Asks git something for `job` in its turn, with the installation's token, once there's room for
/// what the answer may hold. That's little at first (8 MB of 256), which nearly every answer fits in;
/// one that doesn't is asked for again with more, and more again, up to half of it all. A file
/// someone waits for gets 64 MB at once, since asking again takes as long again. A refused stream is
/// sent again at once.
pub(super) async fn ask<T, F, Fut>(
    app: &App,
    job: &Job,
    priority: Priority,
    f: F,
) -> Result<(T, Room), Failed>
where
    F: Fn(Asked) -> Fut,
    Fut: Future<Output = Result<T, Error>> + Send,
{
    let t = &job.target;
    let repo = format!("{}/{}", t.owner, t.name);
    let installations = app.installations();
    let who = Who {
        repo: t.repo,
        number: match priority {
            Priority::History => BASES,
            _ => t.number,
        },
        updated_at: job.updated_at,
        for_selection: priority == Priority::Selection,
        reader: priority == Priority::Reader,
    };
    let (mut refused, mut renewed) = (0, false);
    let code = &app.repo_store().code;
    let all = app.repo_store().cfg.git_memory;
    let (mut most, much) = match priority {
        Priority::Reader => (all / 4, all / 2),
        _ => (all / 32, all / 2),
    };
    loop {
        if !job.allowed(app) {
            return Err(Failed::Withheld);
        }
        let token = token(app, t).await?;
        let _turn = lane::turn(app, who).await.ok_or(Failed::Left)?;
        let room = code.memory.clone().acquire_many_owned(kb(most));
        let room = room.await.expect("never closed");
        let asked = Asked {
            git: code.git.within(Limits {
                object: LARGEST_FILE.min(most),
                inflated: most,
                ..Limits::default()
            }),
            repo: repo.clone(),
            token: Token::installation(&token),
        };
        return match f(asked).await {
            Ok(v) => Ok((v, room)),
            Err(Error::TooMuch(_)) if most < much => {
                most = much.min(4 * most);
                continue;
            }
            Err(Error::Refused) if refused < REFUSALS => {
                refused += 1;
                continue;
            }
            // Git can't say which it is: the token's time is up, or it may not read the code.
            Err(Error::NoAccess) => {
                installations.drop_token(t.installation, Scope::Code, &token);
                if !std::mem::replace(&mut renewed, true) {
                    continue;
                }
                Err(withheld(app, t, "git says there's no such repo").await)
            }
            Err(Error::Limited(wait)) => Err(Failed::Again {
                why: "GitHub's git asked to wait".into(),
                wait: Some(wait.unwrap_or(SECONDARY_WAIT)),
            }),
            Err(e @ (Error::Missing(_) | Error::TooMuch(_))) => Err(Failed::Git(e)),
            Err(e) => Err(Failed::again(e.to_string())),
        };
    }
}

/// Keeps the connection to git open, through `t`'s repo. A refusal says that Contents was withdrawn
/// (GitHub sends no webhook for it), so an open page hears of it with nothing being read.
pub(super) async fn warm(app: &App, t: &Target) -> Result<(), Failed> {
    let token = token(app, t).await?;
    let repo = format!("{}/{}", t.owner, t.name);
    let git = &app.repo_store().code.git;
    match git.warm(&repo, &Token::installation(&token)).await {
        Ok(()) => Ok(()),
        Err(Error::NoAccess) => {
            app.installations()
                .drop_token(t.installation, Scope::Code, &token);
            Err(withheld(app, t, "git says there's no such repo").await)
        }
        Err(e) => Err(Failed::again(e.to_string())),
    }
}

/// GitHub refused something that needs Contents: whether it's still granted is read again.
async fn withheld(app: &App, t: &Target, why: &str) -> Failed {
    crate::permissions::refused(app, t.installation).await;
    match app.permissions().reads_code(t.installation) {
        true => Failed::again(why),
        false => Failed::Withheld,
    }
}

async fn token(app: &App, t: &Target) -> Result<String, Failed> {
    use crate::github::Error;
    let minted = app.installations().token(t.installation, Scope::Code).await;
    match minted {
        Ok(token) => Ok(token),
        Err(e @ (Error::Status(403 | 404 | 422) | Error::Unprocessable(_))) => {
            Err(withheld(app, t, &e.to_string()).await)
        }
        Err(Error::RateLimited(wait)) => Err(Failed::Again {
            why: "GitHub's rate limit".into(),
            wait: Some(wait),
        }),
        Err(e) => Err(Failed::again(e.to_string())),
    }
}

/// Writes what `job` read with Contents, if it may still ([`Job::allowed`]): once Contents is
/// withdrawn or the repo leaves its installation, what's written before goes
/// (`repo_store::contents_changed`, `taken`), and nothing may come after.
pub(super) async fn write<T, F>(app: &App, job: &Job, f: F) -> Result<T, Failed>
where
    T: Send + 'static,
    F: FnOnce(&Transaction) -> QueryResult<T> + Send + 'static,
{
    let (asked, of) = (app.clone(), job.clone());
    let stores = &app.repo_store().stores;
    let wrote = stores.write(job.target.repo, Caller::Sweep, {
        move |tx| match of.allowed(&asked) {
            true => f(tx).map(Some),
            false => Ok(None),
        }
    });
    wrote.await?.ok_or(Failed::Withheld)
}

/// Puts `files` on the disk, for [`put_files`]: what takes long of storing them.
pub(super) async fn place(app: &App, job: &Job, files: Vec<Packed>) -> Result<Placed, Failed> {
    let stores = &app.repo_store().stores;
    Ok(stores.place(job.target.repo, files).await?)
}

/// As [`write`], for files and then what `f` writes: nothing needs them until a PR's sides say so.
pub(super) async fn put_files<F>(app: &App, job: &Job, files: Placed, f: F) -> Result<(), Failed>
where
    F: FnOnce(&Transaction) -> QueryResult<()> + Send + 'static,
{
    let (asked, of) = (app.clone(), job.clone());
    let stores = &app.repo_store().stores;
    let wrote = stores.put_files(job.target.repo, files, crate::now(), {
        move |tx| match of.allowed(&asked) {
            true => f(tx).map(Some),
            false => Ok(None),
        }
    });
    wrote.await?.ok_or(Failed::Withheld)
}

/// Runs what takes the processor a while on a thread that nobody else waits for.
pub(super) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, Failed> {
    let done = tokio::task::spawn_blocking(f).await;
    done.map_err(|_| Failed::Db(dbrt::Error::Panicked))
}

/// A PR as the store has it.
struct Held {
    pull: q::PullRow,
    files: Vec<q::FilesRow>,
    code: Option<q::PullCodeRow>,
    sides: Vec<Side>,
}

fn held(c: &repo_db::Connection, number: i64) -> QueryResult<Option<Held>> {
    let Some(pull) = q::pull(c, number)? else {
        return Ok(None);
    };
    let at = |sha: Option<Vec<u8>>, mode: Option<i64>| Some((Sha::try_from(sha?).ok()?, mode?));
    let sides = q::sides(c, number)?.into_iter().map(|s| Side {
        old: at(s.old_sha, s.old_mode),
        new: at(s.new_sha, s.new_mode),
        old_size: s.old_size,
        new_size: s.new_size,
        kept: s.kept,
    });
    Ok(Some(Held {
        pull,
        files: q::files(c, number)?,
        code: q::pull_code(c, number)?,
        sides: sides.collect(),
    }))
}

/// A side with this mode is a submodule: its name is a commit's, of another repo.
pub(super) const SUBMODULE: i64 = 0o160_000;

fn blobs(s: &Side) -> impl Iterator<Item = Sha> {
    [s.old, s.new].into_iter().flatten().map(|b| b.0)
}

fn submodule(s: &Side) -> bool {
    [s.old, s.new].iter().flatten().any(|b| b.1 == SUBMODULE)
}

/// Whether the file has a diff to draw: not a binary (GitHub counts no lines of it), a submodule or
/// a pure rename, and not too large.
fn drawn(f: &q::FilesRow, s: &Side) -> bool {
    (1..=MOST_LINES).contains(&(f.additions + f.deletions)) && !submodule(s) && s.kept >= 0
}

/// Whether it's a binary that changed.
fn binary(f: &q::FilesRow, s: &Side) -> bool {
    let changed = s.old.map(|o| o.0) != s.new.map(|n| n.0);
    f.additions + f.deletions == 0 && changed && !submodule(s)
}

/// What a changed file's diff is drawn from: its blobs, and their languages.
fn to_show((f, s): (&q::FilesRow, &Side)) -> (Pair, Langs) {
    (Pair::of(s), Langs::of(&f.path, f.previous_path.as_deref()))
}

/// What `job` is about while it runs: the PR, between which commits, and its files.
struct Pull<'a> {
    app: &'a App,
    job: &'a Job,
    head: Oid,
    files: Vec<q::FilesRow>,
}

impl Pull<'_> {
    fn number(&self) -> i64 {
        self.job.target.number
    }

    /// Whether the store still has the PR at this head: a push meanwhile has a read of its own.
    fn still(&self) -> impl Fn(&Transaction) -> QueryResult<bool> + Send + 'static {
        let (number, head) = (self.number(), hex(&self.head));
        move |tx| Ok(q::pull(tx, number)?.is_some_and(|p| p.head_sha == head))
    }
}

/// Reads what's missing of the PR's code. `further` once any of it is stored.
async fn pull(app: &App, job: &Job, further: &AtomicBool) -> Result<(), Failed> {
    let s = app.repo_store();
    let t = &job.target;
    let (repo, number) = (t.repo, t.number);
    let found = s
        .stores
        .read(repo, Caller::Sweep, move |c| held(c, number))
        .await?;
    // Its file list comes first.
    let Some(Held {
        pull: row,
        files,
        code: was,
        sides,
    }) = found
    else {
        return Ok(());
    };
    let head = oid(&row.head_sha).ok_or(Failed::again("its head isn't a commit"))?;
    // A closed PR's base branch may be gone, or have its commits by now.
    let then = row.base_sha.as_deref().and_then(oid);
    let then = then.filter(|_| row.closed_at.is_some());
    let compared = {
        let (heads, base) = match then {
            Some(then) => (vec![head, then], None),
            None => (vec![head], Some(&*row.base_ref)),
        };
        let h = history::reach(app, job, &heads, base, false).await?;
        let base = then.or_else(|| h.branches.get(&row.base_ref).copied());
        blocking(move || {
            let base = h.graph.base(&base?)?;
            h.graph.compare(&base, &head)
        })
        .await?
    };
    let compared = compared.ok_or(Failed::again("git doesn't have its head and its base"))?;
    let p = Pull {
        app,
        job,
        head,
        files,
    };
    if list_commits(&p, &compared.commits).await? {
        further.store(true, Ordering::Relaxed);
    }

    let same = was.as_ref().filter(|w| {
        (&w.head[..], &w.merge_base[..]) == (&head.0, &compared.merge_base.0)
            && sides.len() == p.files.len()
    });
    let level = match (was.as_ref().map(|w| w.level), same) {
        (Some(2), _) => 2,
        // The ceiling took it.
        (Some(0), Some(_)) if !job.selected => 0,
        _ => 1,
    };
    let mut now = match same {
        Some(_) => sides.clone(),
        None => read_sides(&p, compared.merge_base, &sides).await?,
    };
    let first = first_screen(app, repo, number, &p.files).await;
    for (k, (f, side)) in p.files.iter().zip(&mut now).enumerate() {
        side.kept = match (drawn(f, side), first.contains(&k)) {
            (false, _) => side.kept.min(0),
            (true, true) => level.min(1),
            (true, false) if level == 2 => 2,
            (true, false) => 0,
        };
    }
    let at = |level| At {
        merge_base: compared.merge_base,
        behind: compared.behind,
        level,
    };
    let wants: Vec<Sha> = now.iter().filter(|s| s.kept == 1).flat_map(blobs).collect();
    let missing = missing(app, repo, wants).await?;
    let stored = same.is_some_and(|w| w.behind == compared.behind) && now == sides;
    if !stored || !missing.is_empty() {
        let too_large = bring(app, job, missing, Priority::Pull).await?;
        give_up(&too_large, &mut now);
        if !put(&p, now.clone(), at(level)).await? {
            return Ok(());
        }
        further.store(true, Ordering::Relaxed);
        tell(app, t, &["code"]);
    }
    let screen = || {
        let all = p.files.iter().zip(&now);
        all.filter(|(_, s)| s.kept > 0).map(to_show)
    };
    kinds::ahead(app, job, screen()).await?;
    let pairs = screen().map(|(pair, _)| pair);
    diffs::ahead(app, job, pairs.collect()).await?;

    let rest = async {
        // As it is now: whoever selected it may be gone.
        let selected = job.selected && s.looked_at(repo, number).is_some();
        if level == 2 || selected {
            rest(&p, now.clone(), at(2), level == 2, further).await?;
        }
        Ok(())
    };
    let (a, b, c) = tokio::join!(
        rest,
        lines(&p, &compared.commits, further),
        sizes(&p, &now, further)
    );
    if further.load(Ordering::Relaxed) {
        super::tidy_later(app, repo);
        super::keep_under(app).await;
    }
    a.and(b).and(c)
}

/// Lists the PR's commits as the history has them; whether they changed.
async fn list_commits(p: &Pull<'_>, own: &[Oid]) -> Result<bool, Failed> {
    let (number, head, total) = (p.number(), hex(&p.head), own.len() as i64);
    let own = own.to_vec();
    let still = p.still();
    let changed = write(p.app, p.job, move |tx| {
        if !still(tx)? {
            return Ok(Some(false));
        }
        let Some(list) = history::list(tx, &own)? else {
            return Ok(None);
        };
        let held = q::pull(tx, number)?;
        let digest = read::commits_digest(&list);
        if held.is_some_and(|h| {
            (h.commits_head.as_ref(), h.from_history, &h.commits_digest)
                == (Some(&head), Some(total), &digest)
        }) {
            return Ok(Some(false));
        }
        read::put_commits(tx, number, &head, &list, Some(total))?;
        Ok(Some(true))
    })
    .await?;
    let Some(changed) = changed else {
        // The history was deleted since it was read, and beghu may read it again already.
        p.app.repo_store().code.histories.forget(p.job.target.repo);
        return Err(Failed::again("its commits left the store meanwhile"));
    };
    if changed {
        tell(p.app, &p.job.target, &["commits"]);
        super::checks::listed(p.app, p.job.target.clone()).await;
    }
    Ok(changed)
}

/// Both sides of every file, by the trees of the merge base and the head. What was known of the
/// same two blobs before (`held`) stays.
async fn read_sides(p: &Pull<'_>, merge_base: Oid, held: &[Side]) -> Result<Vec<Side>, Failed> {
    let fetch = &Fetch::trees(vec![merge_base, p.head]);
    let ((trees, roots), _room) = ask(p.app, p.job, Priority::History, |git| async move {
        let mut trees = Trees::default();
        let mut roots = HashMap::new();
        let mut bad = None;
        git.fetch(fetch, |o| match o.kind {
            Kind::Tree => trees.insert(o.id, o.data),
            Kind::Commit => match parse_commit(&o.data) {
                Ok(c) => drop(roots.insert(o.id, c.tree)),
                Err(e) => bad = Some(e),
            },
            _ => {}
        })
        .await?;
        bad.map_or(Ok((trees, roots)), Err)
    })
    .await?;
    let root = |id: Oid| roots.get(&id).copied().ok_or(Error::Missing(id));
    let known: HashMap<_, _> = held
        .iter()
        .map(|s| ((s.old, s.new), (s.old_size, s.new_size, s.kept.min(0))))
        .collect();
    let side = |f: &q::FilesRow| -> Result<Side, Error> {
        let find = |root: Oid, path: &str| {
            let e = trees.find(root, path)?;
            Ok::<_, Error>(e.map(|e| (e.id.0, i64::from(e.mode))))
        };
        let old = f.previous_path.as_ref().unwrap_or(&f.path);
        let mut s = Side {
            old: match &*f.status {
                "added" => None,
                _ => find(root(merge_base)?, old)?,
            },
            new: match &*f.status {
                "removed" => None,
                _ => find(root(p.head)?, &f.path)?,
            },
            ..Side::default()
        };
        if let Some(k) = known.get(&(s.old, s.new)) {
            (s.old_size, s.new_size, s.kept) = *k;
        }
        Ok(s)
    };
    p.files
        .iter()
        .map(side)
        .collect::<Result<_, _>>()
        .map_err(|e| Failed::again(e.to_string()))
}

/// The places of the files whose rows are the first anyone sees: by folder, as the file list has
/// them, and by purpose, for each account with an analysis of the PR.
async fn first_screen(app: &App, repo: i64, number: i64, files: &[q::FilesRow]) -> HashSet<usize> {
    let at: HashMap<&str, usize> = files
        .iter()
        .enumerate()
        .map(|(k, f)| (&*f.path, k))
        .collect();
    let mut first = HashSet::new();
    let mut fill = |order: &mut dyn Iterator<Item = String>| {
        let mut rows = 0;
        while rows < FIRST_ROWS
            && let Some(path) = order.next()
        {
            if let Some(&k) = at.get(&*path) {
                first.insert(k);
                let lines = files[k].additions + files[k].deletions;
                // One that isn't drawn takes a row to say so.
                rows += if lines > MOST_LINES { 0 } else { lines } + ROWS_AROUND;
            }
        }
    };
    let by_folder = folders::group(files.to_vec(), &[]);
    fill(&mut by_folder.into_iter().flat_map(|f| f.files).map(|f| f.path));
    for order in crate::analyses::stored::by_purpose(app, repo, number).await {
        fill(&mut order.into_iter());
    }
    first
}

/// Which of `blobs` the store doesn't hold.
pub(super) async fn missing(app: &App, repo: i64, mut blobs: Vec<Sha>) -> Result<Vec<Sha>, Failed> {
    blobs.sort_unstable();
    blobs.dedup();
    if blobs.is_empty() {
        return Ok(blobs);
    }
    let held = app.repo_store().stores.held_files(repo, blobs.clone());
    let held = held.await?;
    blobs.retain(|b| !held.contains(b));
    Ok(blobs)
}

/// Says of the sides that need one of `too_large` that nothing fetches them.
fn give_up(too_large: &HashSet<Sha>, sides: &mut [Side]) {
    for s in sides {
        if blobs(s).any(|b| too_large.contains(&b)) {
            s.kept = -1;
        }
    }
}

/// Asks for `wants` in one request: each file, and the room they take until they're let go of.
pub(super) async fn files_of(
    app: &App,
    job: &Job,
    wants: &[Sha],
    priority: Priority,
) -> Result<(Vec<(Sha, Bytes)>, Room), Failed> {
    let fetch = &Fetch::blobs(wants.iter().map(|b| Oid(*b)).collect());
    let (mut came, room) = ask(app, job, priority, |git| async move {
        let mut came = Vec::new();
        git.fetch(fetch, |o| {
            if o.kind == Kind::Blob {
                came.push((o.id.0, o.data));
            }
        })
        .await?;
        Ok(came)
    })
    .await?;
    let mut left: HashSet<&Sha> = wants.iter().collect();
    came.retain(|(id, _)| left.remove(id));
    match left.is_empty() {
        true => Ok((came, room)),
        false => Err(Failed::again("git left out files it was asked for")),
    }
}

/// Fetches `wants` in one request, or in halves when an answer would hold too much, and stores each
/// answer as it comes. The ones too large to be fetched.
pub(super) async fn bring(
    app: &App,
    job: &Job,
    wants: Vec<Sha>,
    priority: Priority,
) -> Result<HashSet<Sha>, Failed> {
    let mut too_large = HashSet::new();
    let mut next = vec![wants];
    while let Some(wants) = next.pop() {
        if wants.is_empty() {
            continue;
        }
        let (came, _room) = match files_of(app, job, &wants, priority).await {
            Ok(got) => got,
            Err(Failed::Git(Error::TooMuch(_))) => {
                match &wants[..] {
                    [one] => drop(too_large.insert(*one)),
                    _ => {
                        let (a, b) = wants.split_at(wants.len() / 2);
                        next.extend([b.to_vec(), a.to_vec()]);
                    }
                }
                continue;
            }
            Err(e) => return Err(e),
        };
        let packed = blocking(move || repo_db::pack(came)).await?;
        let packed = packed.map_err(|e| Failed::Db(dbrt::Error::Io(e)))?;
        let placed = place(app, job, packed).await?;
        put_files(app, job, placed, |_| Ok(())).await?;
    }
    Ok(too_large)
}

/// How a PR's code stands, all told.
#[derive(Clone, Copy)]
struct At {
    merge_base: Oid,
    behind: i64,
    level: i64,
}

/// Stores the PR's sides, whose files are stored; whether it was still at this head.
async fn put(p: &Pull<'_>, mut sides: Vec<Side>, at: At) -> Result<bool, Failed> {
    let (number, head, updated_at) = (p.number(), p.head, p.job.updated_at);
    let still = p.still();
    write(p.app, p.job, move |tx| {
        if !still(tx)? {
            return Ok(false);
        }
        // Sizes that came meanwhile stay.
        for (s, was) in sides
            .iter_mut()
            .zip(held(tx, number)?.map_or(Vec::new(), |h| h.sides))
        {
            if (s.old, s.new) == (was.old, was.new) {
                s.old_size = s.old_size.or(was.old_size);
                s.new_size = s.new_size.or(was.new_size);
            }
        }
        repo_db::put_sides(tx, number, &sides, crate::now())?;
        let (base, behind, level) = (&at.merge_base.0, at.behind, at.level);
        q::put_pull_code(tx, number, &head.0, base, behind, level, updated_at)?;
        Ok(true)
    })
    .await
}

/// Fetches the files past the first screen, some at a time; once they're all here the PR is kept
/// whole. One that's kept so already (`whole`) has them whoever looks.
async fn rest(
    p: &Pull<'_>,
    mut sides: Vec<Side>,
    at: At,
    whole: bool,
    further: &AtomicBool,
) -> Result<(), Failed> {
    let (app, job) = (p.app, p.job);
    let (mut later, mut shown) = (Vec::new(), Vec::new());
    for (f, s) in p.files.iter().zip(&mut sides) {
        if drawn(f, s) && s.kept != 1 {
            s.kept = 2;
            later.extend(blobs(s));
            shown.push(to_show((f, s)));
        }
    }
    let missing = missing(app, job.target.repo, later).await?;
    let priority = match whole {
        true => Priority::Pull,
        false => Priority::Selection,
    };
    let batches: Vec<Vec<Sha>> = missing.chunks(2 * BATCH).map(<[Sha]>::to_vec).collect();
    // One at a time: the next finds what the last left.
    let pairs: Vec<Pair> = shown.iter().map(|(pair, _)| *pair).collect();
    let (shown, pairs, turn) = (&shown, &pairs, &tokio::sync::Mutex::new(()));
    let too_large: Vec<HashSet<Sha>> = stream::iter(batches)
        .map(|wants| async move {
            let too_large = bring(app, job, wants, priority).await?;
            further.store(true, Ordering::Relaxed);
            let _turn = turn.lock().await;
            kinds::ahead(app, job, shown.iter().copied()).await?;
            diffs::ahead(app, job, pairs.clone()).await?;
            Ok::<_, Failed>(too_large)
        })
        .buffer_unordered(BATCHES_AT_ONCE)
        .try_collect()
        .await?;
    // Those whose files were all here.
    kinds::ahead(app, job, shown.iter().copied()).await?;
    diffs::ahead(app, job, pairs.clone()).await?;
    let mut changed = !whole;
    for too_large in too_large {
        changed |= !too_large.is_empty();
        give_up(&too_large, &mut sides);
    }
    if changed {
        put(p, sides, at).await?;
    }
    Ok(())
}

/// A GraphQL question about `ids`, objects of the repo: each one's answer, `null` for one GitHub
/// doesn't have. Read ahead only while more than a fifth of the installation's hour is left.
async fn objects(
    p: &Pull<'_>,
    query: &str,
    ids: &[String],
) -> Result<Option<Vec<serde_json::Value>>, Failed> {
    let (app, t) = (p.app, &p.job.target);
    let budget = app.reconcile().budget(t.installation);
    if let Some(wait) = budget.paused() {
        return Err(Failed::Again {
            why: "GitHub asked the installation to wait".into(),
            wait: Some(wait),
        });
    }
    let low = budget
        .graphql
        .is_some_and(|q| q.low() && q.reset > crate::now());
    if low && !p.job.selected {
        return Ok(None);
    }
    let operation = query
        .split([' ', '('])
        .nth(1)
        .expect("the query has a name");
    let mut vars = serde_json::json!({ "owner": t.owner, "name": t.name });
    for (k, id) in ids.iter().enumerate() {
        vars[format!("o{k}")] = serde_json::json!(id);
    }
    let query = many(query, ids.len());
    let mut renewed = false;
    let (mut data, quota) = loop {
        let token = token(app, t).await?;
        let _turn = app
            .repo_store()
            .pace
            .turn(t.installation, !p.job.selected)
            .await;
        let asked = app
            .github()
            .graphql_quota(&token, operation, &query, vars.clone());
        match asked.await {
            Ok(got) => break got,
            Err(CallError::Unauthorized) if !renewed => {
                app.installations()
                    .drop_token(t.installation, Scope::Code, &token);
                renewed = true;
            }
            Err(e) => {
                let wait = match &e {
                    CallError::RateLimited(w) => Some(*w),
                    CallError::SecondaryLimit => Some(SECONDARY_WAIT),
                    _ => None,
                };
                if let Some(w) = wait {
                    app.reconcile().pause(t.installation, w);
                }
                return Err(Failed::Again {
                    why: format!("{operation}: {e}"),
                    wait,
                });
            }
        }
    };
    if let Some(q) = quota {
        app.reconcile()
            .set_budget(t.installation, |b| b.graphql = Some(q));
    }
    let repo = data["repository"].take();
    if repo.is_null() {
        return Err(withheld(app, t, "GraphQL shows no such repo").await);
    }
    let answers = (0..ids.len()).map(|k| repo[format!("o{k}")].clone());
    Ok(Some(answers.collect()))
}

/// Asks for the lines of the PR's newest commits that have none yet, and lists the commits again
/// with them.
async fn lines(p: &Pull<'_>, own: &[Oid], further: &AtomicBool) -> Result<(), Failed> {
    #[derive(Deserialize)]
    struct Answer {
        additions: i64,
        deletions: i64,
        author: Option<Author>,
    }
    #[derive(Deserialize)]
    struct Author {
        user: Option<User>,
    }
    #[derive(Deserialize)]
    struct User {
        login: String,
    }
    let newest: Vec<Oid> = own.iter().rev().take(LINES_OF).copied().collect();
    let repo = p.job.target.repo;
    let without = p.app.repo_store().stores.read(repo, Caller::Sweep, |c| {
        let mut without = Vec::new();
        for id in newest {
            if q::commit(c, &id.0)?.is_some_and(|k| k.additions.is_none()) {
                without.push(id);
            }
        }
        Ok(without)
    });
    let without = without.await?;
    if without.is_empty() {
        // Another PR with the same commits may have had them since this one's list was made.
        return list_commits(p, own).await.map(drop);
    }
    let batches: Vec<Vec<Oid>> = without.chunks(LINES_A_QUERY).map(<[Oid]>::to_vec).collect();
    let done = stream::iter(batches)
        .map(|ids| async move {
            let names: Vec<String> = ids.iter().map(hex).collect();
            let Some(answers) = objects(p, LINES_QUERY, &names).await? else {
                return Ok(());
            };
            write(p.app, p.job, move |tx| {
                for (id, a) in ids.iter().zip(answers) {
                    if let Ok(a) = serde_json::from_value::<Answer>(a) {
                        let login = a.author.and_then(|a| a.user).map(|u| u.login);
                        let (additions, deletions) = (a.additions, a.deletions);
                        q::set_commit_lines(tx, &id.0, additions, deletions, login.as_deref())?;
                    }
                }
                Ok(())
            })
            .await?;
            further.store(true, Ordering::Relaxed);
            Ok::<_, Failed>(())
        })
        .buffer_unordered(QUERIES_AT_ONCE)
        .try_collect::<()>()
        .await;
    // What did come shows, whatever happened to the rest.
    list_commits(p, own).await?;
    done
}

/// Asks for the sizes of the PR's binaries.
async fn sizes(p: &Pull<'_>, sides: &[Side], further: &AtomicBool) -> Result<(), Failed> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Answer {
        byte_size: i64,
    }
    let unsized_ = |s: &Side| {
        (s.old.is_some() && s.old_size.is_none()) || (s.new.is_some() && s.new_size.is_none())
    };
    let of: Vec<(usize, Side)> = p
        .files
        .iter()
        .zip(sides)
        .enumerate()
        .filter(|(_, (f, s))| binary(f, s) && unsized_(s))
        .map(|(k, (_, s))| (k, *s))
        .collect();
    let mut ids: Vec<Sha> = of.iter().flat_map(|(_, s)| blobs(s)).collect();
    ids.sort_unstable();
    ids.dedup();
    let mut known: HashMap<Sha, i64> = HashMap::new();
    for ids in ids.chunks(SIZES_A_QUERY) {
        let names: Vec<String> = ids.iter().map(|b| hex(&Oid(*b))).collect();
        let Some(answers) = objects(p, SIZES_QUERY, &names).await? else {
            return Ok(());
        };
        for (id, a) in ids.iter().zip(answers) {
            if let Ok(a) = serde_json::from_value::<Answer>(a) {
                known.insert(*id, a.byte_size);
            }
        }
    }
    if known.is_empty() {
        return Ok(());
    }
    let number = p.number();
    let still = p.still();
    write(p.app, p.job, move |tx| {
        if still(tx)? {
            for (k, s) in of {
                let size = |b: Option<(Sha, i64)>| b.and_then(|b| known.get(&b.0).copied());
                q::set_side_sizes(tx, number, k as i64, size(s.old), size(s.new))?;
            }
        }
        Ok(())
    })
    .await?;
    further.store(true, Ordering::Relaxed);
    Ok(())
}

/// Looks where the repo's base branches are: how far behind each open PR is follows, and one whose
/// merge base moved is read again.
async fn bases(app: &App, job: &Job) -> Result<(), Failed> {
    let s = app.repo_store();
    let t = &job.target;
    let moved = {
        let h = history::reach(app, job, &[], None, true).await?;
        let open = s
            .stores
            .read(t.repo, Caller::Sweep, |c| q::open_code(c, 0))
            .await?;
        blocking(move || {
            let mut bases: HashMap<Oid, Option<Base>> = HashMap::new();
            let mut moved = Vec::new();
            for p in open {
                let (Some(was), Some(head), Some(base)) =
                    (p.merge_base, oid(&p.head_sha), h.branches.get(&p.base_ref))
                else {
                    continue;
                };
                let base = bases.entry(*base).or_insert_with(|| h.graph.base(base));
                if let Some(now) = base.as_ref().and_then(|b| h.graph.compare(b, &head)) {
                    let same = now.merge_base.0[..] == was[..];
                    if !same || p.behind != Some(now.behind) {
                        moved.push((p.number, p.updated_at.unwrap_or(0), now.behind, same));
                    }
                }
            }
            moved
        })
        .await?
    };
    if moved.is_empty() {
        return Ok(());
    }
    let behind: Vec<(i64, i64)> = moved.iter().map(|m| (m.0, m.2)).collect();
    write(app, job, move |tx| {
        for (number, behind) in behind {
            q::set_behind(tx, number, behind)?;
        }
        Ok(())
    })
    .await?;
    for (number, updated_at, _, same) in moved {
        let t = Target {
            number,
            ..t.clone()
        };
        tell(app, &t, &["code"]);
        if !same {
            s.queue.ahead(app, t, updated_at, None);
        }
    }
    Ok(())
}
