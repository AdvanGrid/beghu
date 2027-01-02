//! The repo store: what beghu reads of a repo's PRs from GitHub ahead of anyone opening them,
//! with the installation's token, in `repos/<repo id>.db` (`crates/repo-db`), shared by every
//! account that syncs the repo.
//!
//! - **What's in it** (`read.rs`): every open PR's file list, GitHub's own totals and the head they
//!   were read at, read when a PR opens, when its head or base branch moves, when it closes, and
//!   when someone selects it and GitHub's head isn't the one read.
//! - **And its code** (`code.rs`, `history.rs`, `lane.rs`), over git, where the installation grants
//!   Contents (`permissions.rs`): the repo's history, and so each PR's commits; both sides' blobs
//!   of every file it changes; the files of its first screen, or all of them once it's selected.
//! - **And the diffs of its files** (`diffs.rs`): worked out as soon as a file is here, and stored
//!   with it. A file nobody fetched yet is brought when someone opens it, who waits for it.
//! - **And what each piece of a file is** (`kinds.rs`), which colours it: worked out as soon as it's
//!   here too, in the background, and stored with it.
//!   When Contents is withdrawn, or a repo leaves its installation, all of that goes at once and
//!   for good ([`contents_changed`], [`taken`]).
//! - **How it's read** (`queue.rs`): a line per installation, a selected PR's reads first; the
//!   rest, newest-updated PR first, only while more than a fifth of the installation's hour is
//!   left, and no faster than GitHub's own limits allow (`pace.rs`). Each PR gets five attempts,
//!   and the accounts with it selected see the waits (`fetch`).
//! - **And its checks** (`checks/`): each check run and commit status of its head, which webhooks
//!   change as they run, and how each older commit's went.
//! - **Finding what's missing** ([`catch_up`]): a repo's open PRs in a mirror compared with the
//!   store, at startup, after an import, for a store made empty, once a sweep brought a PR's change
//!   whose webhook didn't come, and hourly. A push whose webhook came is read at once
//!   ([`changed`]), after the PR's own read-back (`pulls.rs`).
//! - **Who sees it** ([`RepoStore::read`], the only way out of a store): an account that syncs the
//!   repo and has at least Read on it, as its mirror says. A PR's detail carries its totals
//!   ([`section`]); the file list and the commits have addresses of their own (`serve.rs`), and so
//!   does each file's diff (`file.rs`).
//! - **How long it lives**: a store goes once no active account syncs its repo ([`delete_unused`],
//!   as an account lets go of one, at startup and daily). A closed PR goes a day after it closed, or
//!   after it was last selected ([`tend`], hourly and after a close). A file no PR here needs any
//!   more goes after an hour, a PR nobody selected for a week goes back to its first screen, and all
//!   stores together stay under a ceiling ([`keep_under`]).

mod checks;
mod code;
mod diffs;
mod file;
mod folders;
mod generated;
mod graph;
mod history;
mod keep;
mod kinds;
mod lane;
mod pace;
mod queue;
mod read;
mod serve;

pub use checks::checks;
pub(crate) use checks::{
    QUERY as CHECKS_QUERY, SWEEP as CHECKS_SWEEP, about_checks, heard as checks_heard,
    parse as checks_parse,
};
pub(crate) use code::{LINES_QUERY, SIZES_QUERY};
pub use file::{diff, line, lines, opening};
pub use serve::{PullSection, commits, files, section, select};

use crate::App;
use crate::config::{Config, RepoStoreConfig};
use crate::github::Role;
use crate::live::StreamFetch;
use code::Failed;
use keep::{keep_under, prune, tidy_later};
use mirror_db::Caller;
pub(crate) use read::{Facts, Target};
use repo_db::{Connection, QueryResult, RepoStores};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// How many PRs an account's tabs are taken to have open at once: the last it selected.
const SELECTED: usize = 8;

pub struct RepoStore {
    /// Private to this module: every read made for an account goes through [`RepoStore::read`].
    stores: RepoStores,
    cfg: RepoStoreConfig,
    queue: queue::Queue,
    checks: checks::Lines,
    pace: pace::Pace,
    code: code::Code,
    diffs: diffs::Diffs,
    kinds: kinds::Pool,
    /// The PRs each account last selected, newest last: who hears of a PR's `fetch`.
    selected: Mutex<Selected>,
    /// The reads GitHub is failing, by PR, as `fetch` last told of them: for a tab that opens, or
    /// selects the PR, after that.
    failing: Mutex<HashMap<(i64, i64, Source), Failing>>,
    /// The `pull` events held back so a PR has at most one a second (`read.rs`).
    told: read::Told,
    /// The repos with files that go once their hour is over ([`tidy_later`]).
    tidying: Mutex<HashSet<i64>>,
    /// When the stores were last held against their ceiling; held while they are.
    measured: tokio::sync::Mutex<Option<Instant>>,
    /// Whether something was put in one since.
    grew: AtomicBool,
}

#[derive(Default)]
struct Selected {
    by_account: HashMap<i64, VecDeque<Selection>>,
    /// Counts every selection.
    count: u64,
}

struct Selection {
    pr: (i64, i64),
    at: u64,
}

/// Which of a PR's reads: from GitHub's API, over git, or its checks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Source {
    Api,
    Git,
    Checks,
}

/// A read GitHub is failing: what `fetch` said, and when the next attempt comes.
struct Failing {
    told: StreamFetch,
    next: Option<Instant>,
}

impl Failing {
    /// The event as of now.
    fn event(&self) -> StreamFetch {
        let left = |at: Instant| at.saturating_duration_since(Instant::now());
        StreamFetch {
            wait: self.next.map(|at| left(at).as_secs_f64().ceil() as u64),
            ..self.told.clone()
        }
    }
}

/// A repo whose store an account may read.
pub(crate) struct Readable {
    pub id: i64,
    /// As GitHub spells them.
    pub owner: String,
    pub name: String,
}

/// The one rule on who may read a repo's store: an account that syncs the repo and has at least
/// Read on it, as its mirror says. A role not read yet is no role.
fn may_read(synced: bool, role: Option<&str>) -> bool {
    synced && role.and_then(Role::parse).is_some()
}

impl RepoStore {
    pub fn new(config: &Config) -> Result<RepoStore, String> {
        let cfg = config.repo_store.clone();
        Ok(RepoStore {
            stores: RepoStores::new(config.repos_dir(), cfg.files.clone()),
            code: code::Code::new(config)?,
            diffs: diffs::Diffs::default(),
            kinds: kinds::Pool::default(),
            pace: pace::Pace::new(cfg.ahead_per_minute),
            cfg,
            queue: queue::Queue::default(),
            checks: checks::Lines::default(),
            selected: Mutex::default(),
            failing: Mutex::default(),
            told: read::Told::default(),
            tidying: Mutex::default(),
            measured: tokio::sync::Mutex::default(),
            grew: AtomicBool::default(),
        })
    }

    /// `owner/name`, if `account` may read its store ([`may_read`]): what a request that names a
    /// repo starts with, whether it reads the store or has something read into it.
    pub(crate) async fn readable(
        app: &App,
        account: i64,
        owner: &str,
        name: &str,
    ) -> Result<Option<Readable>, dbrt::Error> {
        let (o, n) = (owner.to_owned(), name.to_owned());
        let access = app
            .mirrors()
            .read(account, Caller::Request, move |c| {
                mirror_db::q::repo_access_named(c, &o, &n)
            })
            .await?;
        Ok(access
            .filter(|r| may_read(r.synced, r.role.as_deref()))
            .map(|r| Readable {
                id: r.id,
                owner: r.owner,
                name: r.name,
            }))
    }

    /// The one way anything read for an account comes out of a store: `f` runs only if it may
    /// read it ([`may_read`]). `None` otherwise. `f` hears whether the installation grants
    /// Contents now: if not, nothing that came with it may go out.
    pub async fn read<T, F>(
        &self,
        app: &App,
        account: i64,
        repo: i64,
        f: F,
    ) -> Result<Option<T>, dbrt::Error>
    where
        T: Send + 'static,
        F: FnOnce(&Connection, bool) -> QueryResult<T> + Send + 'static,
    {
        let access = app
            .mirrors()
            .read(account, Caller::Request, move |c| {
                mirror_db::q::repo_access(c, repo)
            })
            .await?;
        let Some(r) = access.filter(|r| may_read(r.synced, r.role.as_deref())) else {
            return Ok(None);
        };
        let app = app.clone();
        let read = self.stores.read(repo, Caller::Request, move |c| {
            let code = r
                .installation_id
                .is_some_and(|i| app.permissions().reads_code(i));
            f(c, code)
        });
        read.await.map(Some)
    }

    /// The accounts with PR `number` of `repo` selected.
    fn selecting(&self, repo: i64, number: i64) -> Vec<i64> {
        self.selected
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .by_account
            .iter()
            .filter(|(_, prs)| prs.iter().any(|s| s.pr == (repo, number)))
            .map(|(account, _)| *account)
            .collect()
    }

    /// Whether PR `number` of `repo` is the one an account selected last: a number that's greater
    /// the later it did.
    fn looked_at(&self, repo: i64, number: i64) -> Option<u64> {
        let selected = self.selected.lock().unwrap_or_else(|e| e.into_inner());
        let last = selected.by_account.values().filter_map(|prs| prs.back());
        last.filter(|s| s.pr == (repo, number)).map(|s| s.at).max()
    }

    /// The PRs that `accounts` selected last, each once.
    fn looking_at(&self, accounts: &[i64]) -> HashSet<(i64, i64)> {
        let selected = self.selected.lock().unwrap_or_else(|e| e.into_inner());
        let last = |a| selected.by_account.get(a)?.back();
        accounts.iter().filter_map(last).map(|s| s.pr).collect()
    }

    fn note_selected(&self, account: i64, pr: (i64, i64)) {
        let mut all = self.selected.lock().unwrap_or_else(|e| e.into_inner());
        all.count += 1;
        let at = all.count;
        let prs = all.by_account.entry(account).or_default();
        prs.retain(|s| s.pr != pr);
        prs.push_back(Selection { pr, at });
        if prs.len() > SELECTED {
            prs.pop_front();
        }
    }

    /// The failing reads of the PRs `account` has selected, for a tab whose stream just opened.
    pub fn failing_for(&self, account: i64) -> Vec<StreamFetch> {
        let selected = self.selected.lock().unwrap_or_else(|e| e.into_inner());
        let failing = self.failing.lock().unwrap_or_else(|e| e.into_inner());
        let prs = selected.by_account.get(&account).into_iter().flatten();
        prs.flat_map(|s| failing_of(&failing, s.pr)).collect()
    }

    /// The PR's failing reads: of what it changes, and of its checks.
    fn failing(&self, repo: i64, number: i64) -> Vec<StreamFetch> {
        let failing = self.failing.lock().unwrap_or_else(|e| e.into_inner());
        failing_of(&failing, (repo, number))
    }

    /// The one that what its totals, files, commits and code come from waits for.
    fn failing_lists(&self, repo: i64, number: i64) -> Option<StreamFetch> {
        let failing = self.failing.lock().unwrap_or_else(|e| e.into_inner());
        let of = |from| failing.get(&(repo, number, from));
        of(Source::Api).or(of(Source::Git)).map(Failing::event)
    }

    fn set_failing(&self, pr: (i64, i64, Source), now: Option<Failing>) {
        let mut failing = self.failing.lock().unwrap_or_else(|e| e.into_inner());
        match now {
            Some(f) => failing.insert(pr, f),
            None => failing.remove(&pr),
        };
    }

    /// The migration walker's step (`walker.rs`).
    pub async fn migrate(&self, repo: i64) -> Result<repo_db::CatchUp, dbrt::Error> {
        self.stores.catch_up(repo).await
    }

    /// The repos that have a store.
    pub async fn held(&self) -> std::io::Result<Vec<i64>> {
        let stores = self.stores.clone();
        tokio::task::spawn_blocking(move || stores.held())
            .await
            .map_err(std::io::Error::other)?
    }

    pub async fn checkpoint(&self) -> Vec<(i64, dbrt::Error)> {
        self.stores.checkpoint().await
    }
}

/// What GitHub is failing of `pr`: its own read, or the code's, which waits for it; and its checks.
fn failing_of(
    failing: &HashMap<(i64, i64, Source), Failing>,
    (repo, number): (i64, i64),
) -> Vec<StreamFetch> {
    let of = |from| failing.get(&(repo, number, from));
    let code = of(Source::Api).or(of(Source::Git));
    let both = code.into_iter().chain(of(Source::Checks));
    both.map(Failing::event).collect()
}

/// The jobs: what a repo's store is missing is found at startup, for a store made empty, and
/// hourly, with the prune.
pub fn start(app: &App) {
    let mut empty = app.repo_store().stores.notices();
    app.spawn(|app| async move {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            match empty.recv().await {
                Ok(repo_db::Notice::NeedsImport { account: repo, .. }) => {
                    app.spawn(move |app| async move { catch_up(&app, repo).await });
                }
                Ok(_) | Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => return,
            }
        }
    });
    app.spawn(|app| async move {
        // What may be read of a repo is known first.
        crate::permissions::start(&app).await;
        loop {
            app.repo_store().code.histories.rest();
            for repo in synced(&app).await {
                prune(&app, repo).await;
                catch_up(&app, repo).await;
            }
            keep_under(&app).await;
            tokio::time::sleep(app.repo_store().cfg.tend_every).await;
        }
    });
    app.spawn(keep_warm);
    app.spawn(checks::watch);
}

/// The repos an active account syncs.
async fn synced(app: &App) -> Vec<i64> {
    match app.control().read(control_db::q::swept_repos).await {
        Ok(rows) => {
            let mut repos: Vec<i64> = rows.into_iter().map(|r| r.repo_id).collect();
            repos.dedup();
            repos
        }
        Err(e) => {
            eprintln!("repo store: reading the synced repos failed: {e}");
            Vec::new()
        }
    }
}

/// Deletes the stores of repos no active account syncs, with whatever an earlier delete left behind:
/// at startup, before anything opens one, when an account stops syncing one, and daily.
pub async fn delete_unused(app: &App) {
    // Before the first sign-in, a store belongs to a mirror made before its account was (the dev
    // stack's pristine ones), as `repos::adopt_mirror_pick` has it.
    match app.control().read(control_db::q::account_count).await {
        Ok(0) => return,
        Ok(_) => {}
        Err(e) => {
            eprintln!("repo store: counting the accounts failed: {e}");
            return;
        }
    }
    let stores = app.repo_store().stores.clone();
    let found = match tokio::task::spawn_blocking(move || stores.found()).await {
        Ok(Ok(found)) => found,
        Ok(Err(e)) => {
            eprintln!("repo store: listing the stores failed: {e}");
            return;
        }
        Err(_) => return,
    };
    for repo in found {
        let unused = |control: Arc<control_db::Control>| async move {
            let who = control.read(move |c| control_db::q::fan_out_targets(c, repo));
            matches!(who.await, Ok(who) if who.is_empty())
        };
        // A store is refused to everyone while its delete is decided: one in use is left alone.
        if !unused(app.0.control.clone()).await {
            continue;
        }
        // Asked again once the work in flight on it is done: an account may have picked the repo
        // meanwhile.
        let unused = unused(app.0.control.clone());
        match app.repo_store().stores.delete_if(repo, unused).await {
            Ok(repo_db::Decision::Deleted) => {
                eprintln!("repo store: repo {repo}: no active account syncs it; deleted");
            }
            Ok(_) | Err(dbrt::Error::Sealed) => {}
            Err(e) => eprintln!("repo store: deleting repo {repo}'s: {e}"),
        }
    }
}

/// Queues the reads repo `repo`'s store is missing: every open PR whose head or base branch isn't
/// the one the store was read at, newest-updated first. A PR that closed meanwhile is marked so.
/// It goes by the first active mirror that has the whole repo: one still importing it has only
/// some of its PRs, and says nothing of the rest.
pub async fn catch_up(app: &App, repo: i64) {
    let s = app.repo_store();
    follow_contents(app, repo).await;
    if !s.cfg.read_ahead {
        return;
    }
    let gaps = async {
        let who = app
            .control()
            .read(move |c| control_db::q::fan_out_targets(c, repo))
            .await?;
        if who.is_empty() {
            return Ok(None);
        }
        // Someone syncs it (again).
        s.stores.revive(repo);
        let held = s
            .stores
            .read(repo, Caller::Sweep, repo_db::q::pull_heads)
            .await?;
        let held: HashMap<i64, _> = held.into_iter().map(|p| (p.number, p)).collect();
        let held = Arc::new(held);
        let gaps_in = move |c: &mirror_db::Connection,
                            held: &HashMap<i64, repo_db::q::PullHeadsRow>| {
            use mirror_db::q;
            let whole = |r: &q::RepoInstallationRow| r.synced && !r.importing;
            let Some(r) = q::repo_installation(c, repo)?.filter(whole) else {
                return Ok(None);
            };
            let Some(installation) = r.installation_id else {
                return Ok(None);
            };
            let open = q::open_pulls(c, repo)?;
            let numbers: HashSet<i64> = open.iter().map(|p| p.number).collect();
            let updated: HashMap<i64, i64> =
                open.iter().map(|p| (p.number, p.updated_at)).collect();
            // Newest-updated first, as the query orders them.
            let missing: Vec<(i64, i64)> = open
                .into_iter()
                .filter(|p| {
                    held.get(&p.number).is_none_or(|h| {
                        h.closed_at.is_some()
                            || p.head_sha.as_ref().is_some_and(|s| *s != h.head_sha)
                            || p.base_ref.as_ref().is_some_and(|b| *b != h.base_ref)
                    })
                })
                .map(|p| (p.number, p.updated_at))
                .collect();
            let mut closed = Vec::new();
            for h in held.values() {
                // A PR the mirror doesn't have at all isn't known to have closed.
                if h.closed_at.is_none()
                    && !numbers.contains(&h.number)
                    && let Some(p) = q::pull_head(c, repo, h.number)?
                {
                    closed.push((h.number, p.closed_at));
                }
            }
            Ok(Some((
                r.owner,
                r.name,
                installation,
                missing,
                closed,
                updated,
            )))
        };
        for account in who {
            let held = held.clone();
            let found = app
                .mirrors()
                .read(account, Caller::Sweep, move |c| gaps_in(c, &held))
                .await?;
            if found.is_some() {
                return Ok(found);
            }
        }
        Ok(None)
    };
    let (owner, name, installation, missing, closed, updated) = match gaps.await {
        Ok(Some(found)) => found,
        Ok(None) | Err(dbrt::Error::Sealed | dbrt::Error::Deleted) => return,
        Err(e) => {
            eprintln!("repo store: looking for what repo {repo} is missing: {e}");
            return;
        }
    };
    if !closed.is_empty() {
        let now = crate::now();
        let marked = s.stores.write(repo, Caller::Sweep, move |tx| {
            for (number, at) in closed {
                repo_db::q::set_closed(tx, number, Some(at.unwrap_or(now)), None)?;
            }
            Ok(())
        });
        if let Err(e) = marked.await {
            eprintln!("repo store: marking repo {repo}'s closed PRs: {e}");
        }
    }
    let repo_itself = Target {
        repo,
        owner: owner.clone(),
        name: name.clone(),
        number: 0,
        installation,
    };
    checks::catch_up(app, &repo_itself).await;
    for (number, updated_at) in missing {
        let target = Target {
            repo,
            owner: owner.clone(),
            name: name.clone(),
            number,
            installation,
        };
        s.queue.ahead(app, target, updated_at, None);
    }
    if !app.permissions().reads_code(installation) {
        return;
    }
    let longest = s.cfg.longest_history as i64;
    let read = s
        .stores
        .read(repo, Caller::Sweep, move |c| {
            let mut open = repo_db::q::open_code(c, code::LINES_OF as i64)?;
            // Without a history nothing comes but GitHub's own list of each PR's commits.
            let too_long = repo_db::q::too_long(c, longest)?;
            open.retain(|p| if too_long { p.unlisted } else { p.missing });
            Ok(open)
        })
        .await;
    for p in read.unwrap_or_default() {
        let target = Target {
            number: p.number,
            ..repo_itself.clone()
        };
        code::queue(
            app,
            &target,
            updated.get(&p.number).copied().unwrap_or(0),
            // Someone looks at it now: it goes first.
            s.looked_at(repo, p.number).is_some(),
        );
    }
    code::queue_bases(app, &repo_itself);
}

/// The repo's `owner/name` and installation, as the first active account that syncs it has it.
async fn repo_target(app: &App, repo: i64) -> Option<Target> {
    let who = app
        .control()
        .read(move |c| control_db::q::fan_out_targets(c, repo))
        .await;
    for account in who.ok()? {
        let found = app
            .mirrors()
            .read(account, Caller::Sweep, move |c| {
                mirror_db::q::repo_installation(c, repo)
            })
            .await;
        if let Ok(Some(r)) = found
            && let Some(installation) = r.installation_id
        {
            return Some(Target {
                repo,
                owner: r.owner,
                name: r.name,
                number: 0,
                installation,
            });
        }
    }
    None
}

/// Deletes what was read with Contents, if beghu may not read the repo's code any more; whether there
/// was any.
async fn follow_contents(app: &App, repo: i64) -> bool {
    let Some(t) = repo_target(app, repo).await else {
        return false;
    };
    let withdrawn = || app.permissions().code_withdrawn(t.installation);
    withdrawn() && erase_code(app, repo, "beghu may not read its code any more", withdrawn).await
}

/// Deletes what was read with Contents of the repo for good ([`RepoStores::forget_code`]); whether
/// there was any. What keeps some of its bytes there (a reader, a full disk) is waited out as a read
/// that fails is, for as long as it's `still` to go, and after that the next [`catch_up`] goes on with
/// it.
async fn erase_code(app: &App, repo: i64, why: &str, still: impl Fn() -> bool) -> bool {
    let s = app.repo_store();
    let mut waits = s.cfg.retry_waits.iter();
    loop {
        let gone = s
            .stores
            .forget_code(repo, read::MOST_COMMITS, read::commits_digest)
            .await;
        // After its rows, so whoever needs the history next finds what the store has of it.
        s.code.histories.forget(repo);
        let e = match gone {
            Ok(true) => {
                eprintln!("repo store: repo {repo}: {why}; what was kept of it is deleted");
                return true;
            }
            Ok(false) | Err(dbrt::Error::Sealed | dbrt::Error::Deleted) => return false,
            Err(e) => e,
        };
        eprintln!("repo store: deleting repo {repo}'s code: {e}");
        let any = matches!(e, dbrt::Error::CheckpointBusy);
        match waits.next() {
            Some(wait) => tokio::time::sleep(*wait).await,
            None => return any,
        }
        if !still() {
            return any;
        }
    }
}

/// An installation doesn't reach `repos` any more, says GitHub: it was uninstalled or suspended, or
/// its owner took them out of it. Their code goes now. The rest of each store follows once the
/// accounts have stopped syncing the repo ([`delete_unused`]).
pub(crate) fn taken(app: &App, repos: Vec<i64>) {
    for repo in &repos {
        app.repo_store().code.leave(*repo);
    }
    app.spawn(move |app| async move {
        let held = app.repo_store().held().await.unwrap_or_default();
        for repo in repos.into_iter().filter(|r| held.contains(r)) {
            erase_code(&app, repo, "it left beghu's installation", || true).await;
        }
    });
}

/// What `installation` grants of Contents changed: its repos' code is read, or deleted.
pub(crate) fn contents_changed(app: &App, installation: i64) {
    app.spawn(move |app| async move {
        for repo in synced(&app).await {
            let t = repo_target(&app, repo).await;
            if t.is_none_or(|t| t.installation != installation) {
                continue;
            }
            if follow_contents(&app, repo).await {
                // Its PRs have GitHub's own list of their commits from here on.
                crate::permissions::tell(&app, installation).await;
            }
            catch_up(&app, repo).await;
        }
    });
}

/// What `installation` grants of checks changed.
pub(crate) fn checks_changed(app: &App, installation: i64) {
    app.spawn(move |app| async move {
        let held = app.repo_store().held().await.unwrap_or_default();
        for repo in held {
            let Some(t) = repo_target(&app, repo).await else {
                continue;
            };
            if t.installation != installation {
                continue;
            }
            match checks::granted_anew(&app, &t).await {
                Ok(()) => {}
                Err(dbrt::Error::Sealed | dbrt::Error::Deleted) => continue,
                Err(e) => eprintln!("repo store: forgetting repo {repo}'s checks: {e}"),
            }
            checks::catch_up(&app, &t).await;
        }
    });
}

/// The nightly sweep was through a repo: its PRs' checks are compared with GitHub's.
pub(crate) async fn swept(app: &App, repo: i64) {
    if app.repo_store().cfg.read_ahead
        && let Some(t) = repo_target(app, repo).await
    {
        checks::swept(app, &t).await;
    }
}

/// A push to a branch of `t`'s repo: if a PR goes to it, how far behind it is may have changed.
pub(crate) async fn pushed(app: &App, t: Target, branch: &str) {
    let s = app.repo_store();
    if !s.cfg.read_ahead {
        return;
    }
    // GitHub sends a push to every repo the App is on: one nobody syncs has no store, and gets none.
    let repo = t.repo;
    let who = app
        .control()
        .read(move |c| control_db::q::fan_out_targets(c, repo));
    if !matches!(who.await, Ok(who) if !who.is_empty()) {
        return;
    }
    let read = s
        .stores
        .read(repo, Caller::Webhook, |c| repo_db::q::open_code(c, 0))
        .await;
    if read.is_ok_and(|open| open.iter().any(|p| p.base_ref == branch)) {
        code::queue_bases(app, &t);
    }
}

/// An account has a new analysis of the PR: its first screen by purpose is read ahead too.
pub(crate) async fn analysed(app: &App, repo: i64, number: i64) {
    if let Some(t) = repo_target(app, repo).await {
        code::queue(app, &Target { number, ..t }, 0, false);
    }
}

/// While anyone who syncs a repo of an installation has beghu open, its git answers at once: one
/// small question every [`RepoStoreConfig::warm_every`] keeps the connection GitHub would close
/// after 30 seconds, and finds out that Contents was withdrawn ([`code::warm`]).
async fn keep_warm(app: App) {
    let s = app.repo_store();
    if !s.cfg.read_ahead {
        return;
    }
    // The repos that didn't answer: one that GitHub renamed or deleted a moment ago, say. Another of
    // the installation's is asked next time, and the log hears of each once until it answers.
    let (mut silent, mut said) = (HashSet::new(), HashSet::new());
    loop {
        tokio::time::sleep(s.cfg.warm_every).await;
        for repos in watched(&app).await.into_values() {
            if repos.iter().all(|t| silent.contains(&t.repo)) {
                silent.retain(|r| repos.iter().all(|t| t.repo != *r));
            }
            let Some(t) = repos.iter().find(|t| !silent.contains(&t.repo)) else {
                continue;
            };
            match code::warm(&app, t).await {
                Ok(()) => drop(said.remove(&t.repo)),
                Err(Failed::Again { why, .. }) => {
                    silent.insert(t.repo);
                    if said.insert(t.repo) {
                        eprintln!(
                            "repo store: {}/{}: keeping git's connection: {why}",
                            t.owner, t.name
                        );
                    }
                }
                Err(_) => {}
            }
        }
    }
}

/// The repos that someone with beghu open syncs, by their installation, for each with Contents.
async fn watched(app: &App) -> HashMap<i64, Vec<Target>> {
    let mut found: HashMap<i64, Vec<Target>> = HashMap::new();
    for account in app.hub().live_accounts() {
        let repos = app
            .mirrors()
            .read(account, Caller::Sweep, |c| mirror_db::q::synced_repos(c))
            .await;
        for repo in repos.unwrap_or_default() {
            if let Some(t) = repo_target(app, repo.id).await
                && app.permissions().reads_code(t.installation)
            {
                let of = found.entry(t.installation).or_default();
                if of.iter().all(|f| f.repo != t.repo) {
                    of.push(t);
                }
            }
        }
    }
    found
}

/// A PR read back from GitHub (`pulls.rs`), as every webhook about it has it: its store follows. One
/// that closed gets a last read; a closed one the store doesn't hold is left out of it.
pub(crate) async fn changed(app: &App, target: Target, updated_at: i64, facts: Facts) {
    let s = app.repo_store();
    if !s.cfg.read_ahead {
        return;
    }
    let (repo, number) = (target.repo, target.number);
    let closed = facts.closed_at.is_some();
    if closed {
        let held = s
            .stores
            .read(repo, Caller::Webhook, move |c| repo_db::q::pull(c, number))
            .await;
        if matches!(held, Ok(None)) {
            return;
        }
    }
    s.queue.ahead(app, target, updated_at, Some(facts));
    if closed {
        app.spawn(move |app| async move { prune(&app, repo).await });
    }
}
