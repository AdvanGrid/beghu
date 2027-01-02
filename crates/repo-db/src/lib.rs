//! The repo store: what beghu reads of a repo's PRs with the installation's token, in
//! `repos/<repo id>.db`, one file for every account that syncs the repo. The mirror holds what's
//! an account's own. `q` is generated at build time from `queries/` by `sqlcheck`, against the
//! schema `migrations/` builds; `MIGRATIONS` and `SCHEMA_VERSION` too. App code reads and writes
//! the files only through `RepoStores` and those functions, and only the server's `repo_store`
//! module holds one: it checks an account's access before every read made for it.
//!
//! The files are managed as the mirrors are (`dbrt::Mirrors`: opened and migrated on first use
//! behind a gate each, one writer and two readers), under a connection budget of their own. It
//! all comes from GitHub again, so a file is never backed up, and a `.rebuild.sql` migration may
//! replace it with an empty one.
#![allow(clippy::disallowed_methods)] // a database crate: raw rusqlite calls are allowed here

include!(concat!(env!("OUT_DIR"), "/db.rs"));

mod code;

pub use code::{File, Packed, Placed, Sha, Side, keep_less, pack, put_sides, squeeze, unsqueeze};
pub use dbrt::mirrors::{CatchUp, Config, Decision, Notice};
pub use dbrt::{Caller, Error};
/// The connection and result types `q`'s functions take and return.
pub use rusqlite::{Connection, Result as QueryResult, Transaction};

use rusqlite::TransactionBehavior;
use std::path::{Path, PathBuf};

/// A repo's GitHub id: the name of its file.
pub type RepoId = i64;

/// Every repo's store, under one directory (`<dir>/<repo id>.db`).
#[derive(Clone)]
pub struct RepoStores {
    files: dbrt::Mirrors,
    dir: PathBuf,
}

impl RepoStores {
    /// Must be called inside a tokio runtime.
    pub fn new(dir: impl Into<PathBuf>, cfg: Config) -> RepoStores {
        let dir = dir.into();
        // Pruning gives the space back: only a file made so can.
        let cfg = Config {
            incremental_vacuum: true,
            ..cfg
        };
        RepoStores {
            files: dbrt::Mirrors::new(&dir, MIGRATIONS, cfg),
            dir,
        }
    }

    pub fn path(&self, repo: RepoId) -> PathBuf {
        self.files.path(repo)
    }

    /// The repos that have a file.
    pub fn held(&self) -> std::io::Result<Vec<RepoId>> {
        held(&self.dir)
    }

    /// A store made empty (`Notice::NeedsImport`): its PRs are to be read again.
    pub fn notices(&self) -> tokio::sync::broadcast::Receiver<Notice> {
        self.files.notices()
    }

    /// The migration walker's step (`dbrt::Mirrors::catch_up`).
    pub async fn catch_up(&self, repo: RepoId) -> Result<CatchUp, Error> {
        self.files.catch_up(repo).await
    }

    /// The repos that have anything here: a file, or what a delete that was cut short left of one.
    pub fn found(&self) -> std::io::Result<Vec<RepoId>> {
        ids_in(&self.dir, |name| {
            let id = name.split_once('.').map_or(name, |(id, _)| id);
            id.parse().ok()
        })
    }

    /// Deletes everything the repo has here, its file, its log and the files beside it, if `check`
    /// says so once the work in flight on it is done (`dbrt::Mirrors::delete_if`). Its next use after
    /// a [`RepoStores::revive`] makes an empty one. If its large files can't be deleted, the store
    /// stays too ([`Decision::Kept`]), so the next try finds them.
    pub fn delete_if(
        &self,
        repo: RepoId,
        check: impl Future<Output = bool> + Send + 'static,
    ) -> impl Future<Output = Result<Decision, Error>> + Send + 'static {
        let beside = self.dir.join(repo.to_string());
        self.files.delete_if(repo, async move {
            let gone = check.await;
            if gone {
                // Its large files go first, while nothing uses the store. If that's as far as it
                // gets, the rows that name them are deleted at the next try.
                let at = beside.clone();
                let removed =
                    tokio::task::spawn_blocking(move || std::fs::remove_dir_all(at)).await;
                return match removed {
                    Ok(Err(e)) if e.kind() != std::io::ErrorKind::NotFound => {
                        eprintln!("repo store: deleting {}: {e}", beside.display());
                        false
                    }
                    Ok(_) => true,
                    Err(_) => false,
                };
            }
            false
        })
    }

    /// The repo may have a store again: someone syncs it.
    pub fn revive(&self, repo: RepoId) {
        self.files.revive(repo)
    }

    /// The drain's last step, as for the mirrors. The files that failed, and why.
    pub async fn checkpoint(&self) -> Vec<(RepoId, Error)> {
        self.files.checkpoint().await
    }

    /// Runs `f` on a `query_only` connection.
    pub async fn read<T, F>(&self, repo: RepoId, caller: Caller, f: F) -> Result<T, Error>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> rusqlite::Result<T> + Send + 'static,
    {
        self.files.read(repo, caller, f).await
    }

    /// Runs `f` in one `BEGIN IMMEDIATE` transaction on the repo's writer, after the writes
    /// queued before it. `f`'s error rolls everything back.
    pub async fn write<T, F>(&self, repo: RepoId, caller: Caller, f: F) -> Result<T, Error>
    where
        T: Send + 'static,
        F: FnOnce(&Transaction) -> rusqlite::Result<T> + Send + 'static,
    {
        self.files
            .write(repo, caller, move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let out = f(&tx)?;
                tx.commit()?;
                Ok(out)
            })
            .await
    }

    /// Deletes the PRs that closed before `before` and that nobody has selected since, and gives
    /// their pages back to the disk. What of their code nothing else needs is unused from `now`.
    /// The PRs it deleted.
    pub async fn prune(&self, repo: RepoId, before: i64, now: i64) -> Result<Vec<i64>, Error> {
        self.files
            .write(repo, Caller::Sweep, move |conn| {
                code::zero_deleted(conn)?;
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let gone = q::prunable(&tx, before)?;
                for number in &gone {
                    code::drop_pull(&tx, *number, now)?;
                }
                q::drop_stale_selections(&tx, before)?;
                tx.commit()?;
                if !gone.is_empty() {
                    code::let_go(conn)?;
                }
                Ok(gone)
            })
            .await
    }
}

/// How many bytes PR `number` takes in the store at `path`: what's used less of a copy's pages
/// without it and what of its code no other PR needs, with the files beside it (the perf gates on
/// disk per PR), and whether the PR is kept whole. The repo's history isn't the PR's. `scratch` is
/// where the copy goes, which is removed.
pub fn pull_disk(path: &Path, number: i64, scratch: &Path) -> rusqlite::Result<(u64, bool)> {
    let used = |c: &Connection| -> rusqlite::Result<i64> {
        c.query_row("SELECT sum(pgsize - unused) FROM dbstat", [], |r| r.get(0))
    };
    let _ = std::fs::remove_file(scratch);
    Connection::open(path)?.execute("VACUUM INTO ?1", [scratch.to_string_lossy()])?;
    let measured = (|| {
        let c = Connection::open(scratch)?;
        c.pragma_update(None, "foreign_keys", true)?;
        let with = used(&c)?;
        let whole = q::pull_code(&c, number)?.is_some_and(|p| p.level == 2);
        code::drop_pull(&c, number, 0)?;
        let mut outside = 0;
        for b in q::blobs_unused(&c, 0)? {
            outside += if b.outside { b.packed } else { 0 };
            code::drop_blob(&c, &b.sha)?;
        }
        c.execute_batch("VACUUM")?;
        Ok(((with - used(&c)?).max(0) as u64 + outside as u64, whole))
    })();
    let _ = std::fs::remove_file(scratch);
    measured
}

/// The repos that have a file in `dir`; none when there's no such directory yet.
pub fn held(dir: &Path) -> std::io::Result<Vec<RepoId>> {
    ids_in(dir, |name| name.strip_suffix(".db")?.parse().ok())
}

/// The ids that `id` finds in the names of what's in `dir`, each once.
fn ids_in(dir: &Path, id: impl Fn(&str) -> Option<RepoId>) -> std::io::Result<Vec<RepoId>> {
    let entries = match std::fs::read_dir(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        r => r?,
    };
    let mut ids = Vec::new();
    for e in entries {
        ids.extend(id(&e?.file_name().to_string_lossy()));
    }
    ids.sort_unstable();
    ids.dedup();
    Ok(ids)
}
