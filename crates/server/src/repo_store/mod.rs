//! The repo store: what beghu reads of a repo's PRs from GitHub ahead of anyone opening them,
//! with the installation's token, in `repos/<repo id>.db` (`crates/repo-db`), shared by every
//! account that syncs the repo.
//!
//! - **What's in it** (`read.rs`): every open PR's file list, its commits, GitHub's own totals and
//!   the head they were read at, read when a PR opens, when its head or base branch moves, when
//!   it closes, and when someone selects it and GitHub's head isn't the one read.
//! - **How it's read** (`queue.rs`): a line per installation, a selected PR's reads first; the
//!   rest, newest-updated PR first, only while more than a fifth of the installation's hour is
//!   left. Each PR gets five attempts, and the accounts with it selected see the waits (`fetch`).
//! - **Finding what's missing** ([`catch_up`]): a repo's open PRs in a mirror compared with the
//!   store, at startup, after an import, for a store made empty, and hourly. A push whose webhook
//!   came is read at once ([`changed`]), after the PR's own read-back (`pulls.rs`).
//! - **Who sees it** ([`RepoStore::read`], the only way out of a store): an account that syncs the
//!   repo and has at least Read on it, as its mirror says. A PR's detail carries its totals
//!   ([`section`]); the file list and the commits have addresses of their own (`serve.rs`).
//! - **How long it lives**: a store goes once no active account syncs its repo ([`delete_unused`],
//!   at startup and daily). A closed PR goes a day after it closed, or after it was last selected
//!   ([`tend`], hourly and after a close).

mod folders;
mod generated;
mod queue;
mod read;
mod serve;

pub use serve::{PullSection, commits, files, section, select};

use crate::App;
use crate::config::RepoStoreConfig;
use crate::github::Role;
use crate::live::StreamFetch;
use mirror_db::Caller;
pub(crate) use read::{Facts, Target};
use repo_db::{Connection, QueryResult, RepoStores};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

/// How many PRs an account's tabs are taken to have open at once: the last it selected.
const SELECTED: usize = 8;

pub struct RepoStore {
    /// Private to this module: every read made for an account goes through [`RepoStore::read`].
    stores: RepoStores,
    cfg: RepoStoreConfig,
    queue: queue::Queue,
    /// The PRs each account last selected, newest last: who hears of a PR's `fetch`.
    selected: Mutex<HashMap<i64, VecDeque<(i64, i64)>>>,
    /// The reads GitHub is failing, by PR, as `fetch` last told of them: for a tab that opens, or
    /// selects the PR, after that.
    failing: Mutex<HashMap<(i64, i64), Failing>>,
    /// The `pull` events held back so a PR has at most one a second (`read.rs`).
    told: read::Told,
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

impl RepoStore {
    pub fn new(dir: &Path, cfg: RepoStoreConfig) -> RepoStore {
        RepoStore {
            stores: RepoStores::new(dir, cfg.files.clone()),
            cfg,
            queue: queue::Queue::default(),
            selected: Mutex::default(),
            failing: Mutex::default(),
            told: read::Told::default(),
        }
    }

    /// The one way anything read for an account comes out of a store: `f` runs only if the
    /// account syncs the repo and has at least Read on it, as its mirror says. `None` otherwise.
    pub async fn read<T, F>(
        &self,
        app: &App,
        account: i64,
        repo: i64,
        f: F,
    ) -> Result<Option<T>, dbrt::Error>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> QueryResult<T> + Send + 'static,
    {
        let access = app
            .mirrors()
            .read(account, Caller::Request, move |c| {
                mirror_db::q::repo_access(c, repo)
            })
            .await?;
        // A role not read yet is no role.
        let allowed =
            access.is_some_and(|r| r.synced && r.role.as_deref().and_then(Role::parse).is_some());
        if !allowed {
            return Ok(None);
        }
        self.stores.read(repo, Caller::Request, f).await.map(Some)
    }

    /// The accounts with PR `number` of `repo` selected.
    fn selecting(&self, repo: i64, number: i64) -> Vec<i64> {
        self.selected
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|(_, prs)| prs.contains(&(repo, number)))
            .map(|(account, _)| *account)
            .collect()
    }

    fn note_selected(&self, account: i64, pr: (i64, i64)) {
        let mut all = self.selected.lock().unwrap_or_else(|e| e.into_inner());
        let prs = all.entry(account).or_default();
        prs.retain(|p| *p != pr);
        prs.push_back(pr);
        if prs.len() > SELECTED {
            prs.pop_front();
        }
    }

    /// The failing reads of the PRs `account` has selected, for a tab whose stream just opened.
    pub fn failing_for(&self, account: i64) -> Vec<StreamFetch> {
        let selected = self.selected.lock().unwrap_or_else(|e| e.into_inner());
        let failing = self.failing.lock().unwrap_or_else(|e| e.into_inner());
        let prs = selected.get(&account).into_iter().flatten();
        prs.filter_map(|pr| failing.get(pr))
            .map(Failing::event)
            .collect()
    }

    fn set_failing(&self, pr: (i64, i64), now: Option<Failing>) {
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
        loop {
            for repo in synced(&app).await {
                prune(&app, repo).await;
                catch_up(&app, repo).await;
            }
            tokio::time::sleep(app.repo_store().cfg.tend_every).await;
        }
    });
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

/// Deletes the stores of repos no active account syncs: at startup, before anything opens one,
/// and daily.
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
    let held = match app.repo_store().held().await {
        Ok(held) => held,
        Err(e) => {
            eprintln!("repo store: listing the stores failed: {e}");
            return;
        }
    };
    for repo in held {
        let control = app.0.control.clone();
        // Asked again once the work in flight on it is done: an account may have picked the repo
        // meanwhile.
        let unused = async move {
            let who = control.read(move |c| control_db::q::fan_out_targets(c, repo));
            matches!(who.await, Ok(who) if who.is_empty())
        };
        match app.repo_store().stores.delete_if(repo, unused).await {
            Ok(repo_db::Decision::Deleted) => {
                eprintln!("repo store: repo {repo}: no active account syncs it; deleted");
            }
            Ok(_) | Err(dbrt::Error::Sealed) => {}
            Err(e) => eprintln!("repo store: deleting repo {repo}'s: {e}"),
        }
    }
}

/// Deletes the repo's PRs that closed, and were last selected, longer ago than they're kept.
async fn prune(app: &App, repo: i64) {
    let s = app.repo_store();
    let before = crate::now() - s.cfg.closed_kept_for.as_secs() as i64;
    match s.stores.prune(repo, before).await {
        Ok(gone) if gone.is_empty() => {}
        Ok(gone) => eprintln!("repo store: repo {repo}: pruned {} closed PRs", gone.len()),
        Err(dbrt::Error::Sealed | dbrt::Error::Deleted) => {}
        Err(e) => eprintln!("repo store: pruning repo {repo}: {e}"),
    }
}

/// Queues the reads repo `repo`'s store is missing: every open PR of the first active mirror that
/// syncs it whose head or base branch isn't the one the store was read at, newest-updated first.
/// A PR that closed meanwhile is marked so.
pub async fn catch_up(app: &App, repo: i64) {
    let s = app.repo_store();
    if !s.cfg.read_ahead {
        return;
    }
    let gaps = async {
        let who = app
            .control()
            .read(move |c| control_db::q::fan_out_targets(c, repo))
            .await?;
        let Some(&account) = who.first() else {
            return Ok(None);
        };
        // Someone syncs it (again).
        s.stores.revive(repo);
        let held = s
            .stores
            .read(repo, Caller::Sweep, repo_db::q::pull_heads)
            .await?;
        let gaps = app.mirrors().read(account, Caller::Sweep, move |c| {
            use mirror_db::q;
            let Some(r) = q::repo_installation(c, repo)?.filter(|r| r.synced) else {
                return Ok(None);
            };
            let Some(installation) = r.installation_id else {
                return Ok(None);
            };
            let held: HashMap<i64, _> = held.into_iter().map(|p| (p.number, p)).collect();
            let open = q::open_pulls(c, repo)?;
            let numbers: HashSet<i64> = open.iter().map(|p| p.number).collect();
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
                if h.closed_at.is_none() && !numbers.contains(&h.number) {
                    closed.push((
                        h.number,
                        q::pull_head(c, repo, h.number)?.and_then(|p| p.closed_at),
                    ));
                }
            }
            Ok(Some((r.owner, r.name, installation, missing, closed)))
        });
        gaps.await
    };
    let (owner, name, installation, missing, closed) = match gaps.await {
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
                repo_db::q::set_closed(tx, number, Some(at.unwrap_or(now)))?;
            }
            Ok(())
        });
        if let Err(e) = marked.await {
            eprintln!("repo store: marking repo {repo}'s closed PRs: {e}");
        }
    }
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
}

/// A PR read back from GitHub (`pulls.rs`), as every webhook about it and every sweep that finds
/// it changed does: its store follows. One that closed gets a last read; a closed one the store
/// doesn't hold is left out of it.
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
