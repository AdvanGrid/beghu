//! Reading one PR from GitHub's API into its repo's store: its totals and its file list. Its commits
//! come with the repo's history (`code.rs`), or from here for an installation that doesn't grant
//! Contents, or while git fails.
//!
//! The PR's own totals say how much there is, and at which head. The file list comes 30 a page and
//! the commits 100 a page, all at once. Nothing is written unless every page is of that head: a
//! file's `contents_url` names it, and the last commit is it.
//!
//! When the lists don't agree with the PR's totals, one of the two is of another moment, and another
//! attempt settles it. If it doesn't, GitHub means it, and the last attempt takes the lists as they
//! are, once the PR is seen not to have moved: its totals are worth having all the same.
//!
//! GitHub answers a page of files with 0 and 0 for each file past what one answer may hold
//! (docs/research/github-pr-reads.md), so when the sums don't reach the PR's totals, the pages
//! that end so are read again in smaller ones. It lists 3,000 files at most, and the newest 250
//! commits.

use super::{Failing, Source, checks, code, folders};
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
pub(super) const MOST_COMMITS: usize = 250;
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
    /// Where its base branch was when it last changed.
    pub base_sha: Option<String>,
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
    /// When it was last updated, for what comes after in its turn.
    pub updated_at: i64,
    /// Someone selected it: a head the store didn't have is a push whose webhook never came.
    pub selected: bool,
    /// Its commits are asked of GitHub's API too: git didn't bring them.
    pub commits: bool,
    /// Its code is read after that (`code.rs`).
    pub code: bool,
}

/// A read of PR `t` under way.
#[derive(Clone, Copy)]
struct Ask<'a> {
    app: &'a App,
    t: &'a Target,
    /// Nobody selected the PR: its requests keep to the pace (`pace.rs`).
    ahead: bool,
    /// Its commits come from here too, not from the history.
    commits: bool,
    /// The last attempt: lists that don't agree with the PR's totals are taken as they are.
    last: bool,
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
    let updated_at = want.updated_at;
    let pr = (t.repo, t.number, Source::Api);
    // A read that gave up before is over: this is another.
    app.repo_store().set_failing(pr, None);
    let mut told = false;
    for attempt in 1.. {
        // GitHub asked the installation to wait, maybe over another PR: a request sent before then
        // only makes it wait longer.
        while let Some(wait) = app.reconcile().budget(t.installation).paused() {
            tell_failed(app, t, Source::Api, attempt, of, Some(wait));
            told = true;
            tokio::time::sleep(wait).await;
        }
        let ask = Ask {
            app,
            t,
            ahead: !want.selected,
            commits: want.commits || !app.permissions().reads_code(t.installation),
            last: attempt == of,
        };
        let failed = match attempt_read(ask, facts.take()).await {
            Ok(wrote) => {
                app.repo_store().set_failing(pr, None);
                // Whoever heard of the attempts before hears that they're over.
                if told && !wrote {
                    tell(app, t, &["head"]);
                }
                checks::follow(app, t.clone(), wrote, want.selected).await;
                if want.code {
                    code::queue(app, t, updated_at, want.selected);
                }
                return;
            }
            Err(f) => f,
        };
        let (why, least) = match failed {
            Failed::Db(dbrt::Error::Sealed | dbrt::Error::Deleted) => return,
            Failed::Gone => {
                tell_failed(app, t, Source::Api, of, of, None);
                return;
            }
            Failed::Db(e) => {
                eprintln!("repo store: {}/{}#{}: {e}", t.owner, t.name, t.number);
                tell_failed(app, t, Source::Api, of, of, None);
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
        tell_failed(app, t, Source::Api, (attempt + 1).min(of), of, wait);
        told = true;
        let Some(wait) = wait else { return };
        tokio::time::sleep(wait).await;
    }
}

/// Tells the accounts with PR `t` selected that its read failed: attempt `attempt` of `of` comes
/// after `wait`, or none does.
pub(super) fn tell_failed(
    app: &App,
    t: &Target,
    from: Source,
    attempt: u32,
    of: u32,
    wait: Option<Duration>,
) {
    let told = StreamFetch {
        repo: format!("{}/{}", t.owner, t.name),
        number: t.number,
        path: None,
        checks: matches!(from, Source::Checks),
        attempt,
        of,
        wait: wait.map(|w| w.as_secs_f64().ceil() as u64),
    };
    let failing = Failing {
        told: told.clone(),
        next: wait.map(|w| Instant::now() + w),
    };
    app.repo_store()
        .set_failing((t.repo, t.number, from), Some(failing));
    for account in app.repo_store().selecting(t.repo, t.number) {
        app.hub().publish(account, Push::Fetch(told.clone()));
    }
}

/// One attempt; whether it wrote anything.
async fn attempt_read(ask: Ask<'_>, facts: Option<Facts>) -> Result<bool, Failed> {
    let Ask { app, t, .. } = ask;
    let s = app.repo_store();
    let known = facts.is_some();
    let facts = match facts {
        Some(f) => f,
        None => pull(ask).await?,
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
        && (!ask.commits || h.commits_head.as_ref() == Some(&facts.head_sha))
    {
        if h.closed_at != facts.closed_at {
            let (at, base) = (facts.closed_at, facts.base_sha);
            s.stores
                .write(repo, Caller::Sweep, move |tx| {
                    q::set_closed(tx, number, at, base.as_deref())
                })
                .await?;
            // How they stood in the end.
            checks::follow(app, t.clone(), true, !ask.ahead).await;
        }
        return Ok(false);
    }
    if !ask.ahead && !known {
        missed(app, t, &facts).await;
    }
    let commits = async {
        match ask.commits {
            true => commits(ask, &facts).await.map(Some),
            false => Ok(None),
        }
    };
    let (files, commits) = tokio::try_join!(files(ask, &facts), commits)?;
    if let Some(why) = files.odd.or(commits.as_ref().and_then(|c| c.odd)) {
        let now = pull(ask).await?;
        // Where its base branch was says nothing of its own lists.
        let base_sha = facts.base_sha.clone();
        if (Facts { base_sha, ..now }) != facts {
            return Err(again(why));
        }
        eprintln!(
            "repo store: {}/{}#{}: kept, though {why}",
            t.owner, t.name, t.number
        );
    }
    let (files, commits) = (files.items, commits.map(|c| c.items));
    let files_digest = files_digest(&files);
    let parts: &[&str] = match commits {
        Some(_) => &["head", "commits"],
        None => &["head"],
    };
    let busiest = folders::kept(files.iter().map(Listed::row).collect());
    let write = {
        let facts = facts.clone();
        move |tx: &repo_db::Transaction| {
            checks::moving(tx, number, &facts.head_sha)?;
            q::put_pull(
                tx,
                number,
                &facts.head_sha,
                &facts.base_ref,
                facts.base_sha.as_deref(),
                facts.files,
                facts.additions,
                facts.deletions,
                facts.commits,
                &files_digest,
                busiest.as_deref(),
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
            match &commits {
                Some(commits) => put_commits(tx, number, &facts.head_sha, commits, None),
                None => Ok(()),
            }
        }
    };
    s.stores.write(repo, Caller::Sweep, write).await?;
    tell(app, t, parts);
    Ok(true)
}

/// Puts PR `number`'s commits, listed at `head`, in the place of the ones it had. `from_history`
/// is how many it has all told, when they're the history's.
pub(super) fn put_commits(
    tx: &repo_db::Transaction,
    number: i64,
    head: &str,
    commits: &[q::CommitsRow],
    from_history: Option<i64>,
) -> repo_db::QueryResult<()> {
    q::clear_commits(tx, number)?;
    for (k, c) in commits.iter().enumerate() {
        q::add_commit(
            tx,
            number,
            k as i64,
            &c.sha,
            &c.message,
            &c.author_name,
            c.author_login.as_deref(),
            c.authored_at,
            c.additions,
            c.deletions,
        )?;
    }
    q::tidy_commit_checks(tx, number)?;
    q::set_commits_list(tx, number, head, &commits_digest(commits), from_history)?;
    Ok(())
}

/// Names a list by what's in it: the same rows, the same name.
fn digest(rows: impl Iterator<Item = String>) -> String {
    let mut digest = sha2::Sha256::new();
    for row in rows {
        digest.update(row.len().to_le_bytes());
        digest.update(row);
    }
    let hash = digest.finalize();
    hash.iter().take(12).map(|b| format!("{b:02x}")).collect()
}

fn files_digest(files: &[Listed]) -> String {
    digest(files.iter().map(|f| {
        format!(
            "{}\0{:?}\0{}\0{}\0{}\0{}",
            f.filename, f.previous_filename, f.status, f.additions, f.deletions, f.sha
        )
    }))
}

pub(super) fn commits_digest(commits: &[q::CommitsRow]) -> String {
    digest(commits.iter().map(|c| {
        format!(
            "{}\0{}\0{}\0{:?}\0{:?}\0{:?}\0{}",
            c.sha,
            c.authored_at,
            c.author_name,
            c.author_login,
            c.additions,
            c.deletions,
            c.message
        )
    }))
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

/// A read with the installation's token, in its turn, its quota noted for whoever holds off on it.
async fn get(ask: Ask<'_>, path: &str) -> Result<serde_json::Value, Failed> {
    let Ask { app, t, ahead, .. } = ask;
    let installations = app.installations();
    let mut tried = false;
    loop {
        let token = match installations.token(t.installation, Scope::Import).await {
            Ok(token) => token,
            // The installation is gone.
            Err(crate::github::Error::Status(404)) => return Err(Failed::Gone),
            Err(e) => return Err(failed(app, t, e.into())),
        };
        let asked = {
            let _turn = app.repo_store().pace.turn(t.installation, ahead).await;
            app.github().rest_if_changed(&token, path, None).await
        };
        match asked {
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
async fn pull(ask: Ask<'_>) -> Result<Facts, Failed> {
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
    let t = ask.t;
    let path = format!("/repos/{}/{}/pulls/{}", t.owner, t.name, t.number);
    let p: Pull = parse(get(ask, &path).await?)?;
    Ok(Facts {
        head_sha: p.head.sha,
        base_ref: p.base.name,
        base_sha: Some(p.base.sha),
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

impl Listed {
    /// As it's read back from the store.
    fn row(&self) -> q::FilesRow {
        q::FilesRow {
            path: self.filename.clone(),
            previous_path: self.previous_filename.clone(),
            status: self.status.clone(),
            additions: self.additions,
            deletions: self.deletions,
            blob_sha: self.sha.clone(),
        }
    }
}

/// A list as GitHub gave it, and how it disagrees with the PR's totals, on the last attempt: on
/// an earlier one that's a failure.
struct List<T> {
    items: Vec<T>,
    odd: Option<&'static str>,
}

impl<T> List<T> {
    fn checked(ask: Ask<'_>, items: Vec<T>, odd: Option<&'static str>) -> Result<List<T>, Failed> {
        match odd {
            Some(why) if !ask.last => Err(again(why)),
            _ => Ok(List { items, odd }),
        }
    }
}

/// The files `at..at + size`, in one answer: `at` is a multiple of `size`.
async fn files_page(
    ask: Ask<'_>,
    facts: &Facts,
    at: usize,
    size: usize,
) -> Result<Vec<File>, Failed> {
    let t = ask.t;
    let path = format!(
        "/repos/{}/{}/pulls/{}/files?per_page={size}&page={}",
        t.owner,
        t.name,
        t.number,
        at / size + 1
    );
    let page: Vec<File> = parse(get(ask, &path).await?)?;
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

async fn files(ask: Ask<'_>, facts: &Facts) -> Result<List<Listed>, Failed> {
    let t = ask.t;
    let n = usize::try_from(facts.files).unwrap_or(0).min(MOST_FILES);
    let pages = |starts: Vec<usize>, size: usize| {
        stream::iter(starts)
            .map(move |at| async move {
                let page = files_page(ask, facts, at, size).await?;
                Ok::<_, Failed>((at, page))
            })
            .buffered(PAGES_AT_ONCE)
            .try_collect::<Vec<_>>()
    };
    let mut held = pages((0..n).step_by(FILES_PAGE).collect(), FILES_PAGE).await?;
    let odd = |held: &[(usize, Vec<File>)]| {
        let listed: usize = held.iter().map(|(_, p)| p.len()).sum();
        (listed != n).then_some("GitHub listed another number of files than it counts")
    };
    if let Some(why) = odd(&held)
        && !ask.last
    {
        return Err(again(why));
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
    let odd = odd(&held);
    let files = held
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
    List::checked(ask, files, odd)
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

async fn commits(ask: Ask<'_>, facts: &Facts) -> Result<List<q::CommitsRow>, Failed> {
    let t = ask.t;
    let n = usize::try_from(facts.commits)
        .unwrap_or(0)
        .min(MOST_COMMITS);
    let pages: Vec<Vec<Commit>> = stream::iter(1..=n.div_ceil(COMMITS_PAGE))
        .map(|page| async move {
            let path = format!(
                "/repos/{}/{}/pulls/{}/commits?per_page={COMMITS_PAGE}&page={page}",
                t.owner, t.name, t.number
            );
            parse(get(ask, &path).await?)
        })
        .buffered(PAGES_AT_ONCE)
        .try_collect()
        .await?;
    let all: Vec<q::CommitsRow> = pages
        .into_iter()
        .flatten()
        .map(|c| {
            let who = c.commit.who();
            q::CommitsRow {
                authored_at: who.and_then(|a| parse_time(&a.date)).unwrap_or(0),
                author_name: who.map(|a| a.name.clone()).unwrap_or_default(),
                sha: c.sha,
                message: c.commit.message,
                author_login: c.author.map(|a| a.login),
                additions: None,
                deletions: None,
            }
        })
        .collect();
    let odd = if all.len() != n {
        Some("GitHub listed another number of commits than it counts")
    } else if all.last().is_some_and(|c| c.sha != facts.head_sha) {
        Some("the last commit GitHub listed isn't the PR's head")
    } else {
        None
    };
    List::checked(ask, all, odd)
}

/// When each PR's last `pull` event went, and the parts held back since.
#[derive(Default)]
pub(super) struct Told(Mutex<HashMap<(i64, i64), Held>>);

struct Held {
    at: Instant,
    parts: Vec<&'static str>,
}

/// Tells the accounts syncing the PR's repo that `parts` of it changed: at once, or, within a
/// second of the last time, together with whatever else changes until that second is over. If beghu
/// gave up on a read of the PR, those with it selected hear that again.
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
        // A tab forgets a failing read as its PR changes. One beghu gave up on is still that: its
        // tabs would wait for what nothing brings.
        let s = app.repo_store();
        let failing = s.failing(key.0, key.1);
        for f in failing.into_iter().filter(|f| f.wait.is_none()) {
            for account in s.selecting(key.0, key.1) {
                app.hub().publish(account, Push::Fetch(f.clone()));
            }
        }
    });
}
