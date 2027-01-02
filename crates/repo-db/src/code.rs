//! The files of PRs a store holds: one copy a blob, compressed, whatever uses it. A small one is in
//! its row. A large one is a file of its own beside the store (`<repo id>/blobs/<sha>.zst`), so the
//! database and its log stay small.
//!
//! - **What needs a blob** is a changed file whose row says so (`pull_sides.kept`): [`put_sides`],
//!   [`keep_less`] and `drop_pull` say since when nothing does, in the transaction that changes it.
//! - **A large file and its row** are never apart for a reader: it's written under a temporary name,
//!   and renamed by the store's one writer just before the row. What a crash leaves between the two
//!   is a file with no row, which [`RepoStores::tidy`] deletes. A row whose file is gone holds nothing
//!   ([`RepoStores::file`], [`RepoStores::held_files`]).
//! - **The diff between two** (`diffs`) goes with either ([`drop_blob`]), and what each piece of a file
//!   is (`kinds`) with the file.
//! - **What deleting leaves.** [`RepoStores::forget_code`] (Contents was withdrawn) leaves no byte of
//!   it: it writes the store's file anew from what stays and empties its log, and goes on with that
//!   after a crash. [`RepoStores::tidy`] and [`RepoStores::prune`] delete all the time, so they do
//!   the cheap part ([`let_go`]): pages go back to the disk and the log is emptied, but a piece of a
//!   row can stay in the unused end of a page that has others, until that's written over.

use crate::{Caller, Connection, Error, QueryResult, RepoId, RepoStores, Transaction, q};
use rusqlite::TransactionBehavior;
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Cursor, Write as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

/// A git object's name.
pub type Sha = [u8; 20];

/// A file that compresses to this many bytes or more has a file of its own.
const OUTSIDE: usize = 100 << 10;
/// Zstandard's own default: its next levels save little, for several times the work.
const LEVEL: i32 = 3;
/// A temporary file older than this is a crash's.
const LEFTOVER: Duration = Duration::from_secs(3_600);

/// A file ready to be stored.
pub struct Packed {
    sha: Sha,
    size: i64,
    data: Vec<u8>,
}

/// Compresses blobs, letting go of each as it goes: work for a blocking thread.
pub fn pack<B: AsRef<[u8]>>(
    blobs: impl IntoIterator<Item = (Sha, B)>,
) -> std::io::Result<Vec<Packed>> {
    // What it works in is larger than most blobs: one for all of them.
    let mut zstd = zstd::bulk::Compressor::new(LEVEL)?;
    let pack = |(sha, bytes): (Sha, B)| {
        let bytes = bytes.as_ref();
        // It comes with room for the worst case.
        let mut data = zstd.compress(bytes)?;
        data.shrink_to_fit();
        let size = bytes.len() as i64;
        Ok(Packed { sha, size, data })
    };
    blobs.into_iter().map(pack).collect()
}

/// Compresses a text that was made from a file, for a row beside it.
pub fn squeeze(text: &str) -> std::io::Result<Vec<u8>> {
    zstd::bulk::compress(text.as_bytes(), LEVEL)
}

/// The text [`squeeze`] compressed.
pub fn unsqueeze(data: &[u8]) -> std::io::Result<String> {
    String::from_utf8(zstd::decode_all(data)?).map_err(std::io::Error::other)
}

/// A file larger than this is unpacked as it's read.
const AS_READ: i64 = 1 << 20;
/// How much of it at a time.
const PART: usize = 64 << 10;

/// A file the store holds, packed still.
#[derive(Clone)]
pub struct File {
    /// Its bytes, unpacked.
    pub size: i64,
    at: At,
}

#[derive(Clone)]
enum At {
    Row(Arc<Vec<u8>>),
    Beside(PathBuf),
}

impl File {
    /// The file from its start; [`std::io::ErrorKind::NotFound`] if it was deleted since. A large one is never
    /// in memory whole.
    pub fn open(&self) -> std::io::Result<Box<dyn BufRead + Send>> {
        use zstd::stream::read::Decoder;
        if self.size <= AS_READ {
            let read;
            let data = match &self.at {
                At::Row(data) => data,
                At::Beside(path) => {
                    read = std::fs::read(path)?;
                    &read
                }
            };
            // It never makes more than the size the row gives.
            let size = usize::try_from(self.size).unwrap_or(0);
            let bytes = zstd::bulk::decompress(data, size)?;
            return Ok(Box::new(Cursor::new(bytes)));
        }
        Ok(match &self.at {
            At::Row(data) => {
                let data = Cursor::new(Shared(data.clone()));
                Box::new(BufReader::with_capacity(PART, Decoder::with_buffer(data)?))
            }
            At::Beside(path) => {
                let file = std::fs::File::open(path)?;
                Box::new(BufReader::with_capacity(PART, Decoder::new(file)?))
            }
        })
    }
}

/// Bytes whoever reads them holds a part in.
struct Shared(Arc<Vec<u8>>);

impl AsRef<[u8]> for Shared {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}

/// A changed file's two sides, and why the store holds them (`pull_sides`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Side {
    pub old: Option<(Sha, i64)>,
    pub new: Option<(Sha, i64)>,
    pub old_size: Option<i64>,
    pub new_size: Option<i64>,
    pub kept: i64,
}

/// The blobs PR `number` needs.
fn needs(c: &Connection, number: i64) -> QueryResult<HashSet<Sha>> {
    let sides = q::sides(c, number)?.into_iter().filter(|s| s.kept > 0);
    Ok(sides
        .flat_map(|s| [s.old_sha, s.new_sha])
        .flatten()
        .filter_map(|sha| sha.try_into().ok())
        .collect())
}

/// Says of each blob whether anything needs it, as of `now`.
fn mark(c: &Connection, blobs: &HashSet<Sha>, now: i64) -> QueryResult<()> {
    for sha in blobs {
        let since = (!q::blob_needed(c, sha)?).then_some(now);
        q::set_blob_unused(c, sha, since)?;
    }
    Ok(())
}

/// Puts `sides`, one for each of PR `number`'s files in order, in the place of the ones it had.
pub fn put_sides(tx: &Transaction, number: i64, sides: &[Side], now: i64) -> QueryResult<()> {
    let mut blobs = needs(tx, number)?;
    q::clear_sides(tx, number)?;
    for (k, s) in sides.iter().enumerate() {
        let (old, new) = (s.old.as_ref(), s.new.as_ref());
        q::add_side(
            tx,
            number,
            k as i64,
            old.map(|o| &o.0[..]),
            new.map(|n| &n.0[..]),
            old.map(|o| o.1),
            new.map(|n| n.1),
            s.old_size,
            s.new_size,
            s.kept,
        )?;
        if s.kept > 0 {
            blobs.extend([old, new].into_iter().flatten().map(|s| s.0));
        }
    }
    mark(tx, &blobs, now)
}

/// PR `number` needs no more than its first screen (`level` 1) or nothing (0) from now on.
pub fn keep_less(tx: &Transaction, number: i64, level: i64, now: i64) -> QueryResult<()> {
    let blobs = needs(tx, number)?;
    q::keep_less(tx, number, level)?;
    q::set_level(tx, number, level)?;
    mark(tx, &blobs, now)
}

/// Deletes PR `number`, and says of the blobs it needed whether anything else does.
pub(crate) fn drop_pull(c: &Connection, number: i64, now: i64) -> QueryResult<()> {
    let blobs = needs(c, number)?;
    q::drop_pull(c, number)?;
    mark(c, &blobs, now)
}

/// Deletes a blob's row, and the diffs and kinds made from it.
pub(crate) fn drop_blob(c: &Connection, sha: &[u8]) -> QueryResult<()> {
    q::drop_diffs_of(c, sha)?;
    q::drop_kinds_of(c, sha)?;
    q::drop_blob(c, sha)?;
    Ok(())
}

fn hex(sha: &[u8]) -> String {
    sha.iter().map(|b| format!("{b:02x}")).collect()
}

fn file_name(sha: &[u8]) -> String {
    format!("{}.zst", hex(sha))
}

/// A large file under its temporary name, which goes with this unless it was renamed: whatever stops
/// the write, none of it stays behind.
struct Beside(PathBuf);

/// Files whose large ones are on the disk ([`RepoStores::place`]).
pub struct Placed(Vec<(Packed, Option<Beside>)>);

impl Drop for Beside {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Writes `data` under a name of its own in `dir`: the file, to be renamed.
fn write_beside(dir: &Path, sha: &Sha, data: &[u8]) -> std::io::Result<Beside> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    std::fs::create_dir_all(dir)?;
    let name = format!("{}.{}.tmp", hex(sha), N.fetch_add(1, Ordering::Relaxed));
    let beside = Beside(dir.join(name));
    let mut f = std::fs::File::create(&beside.0)?;
    f.write_all(data)?;
    // On the disk before the row that names it.
    f.sync_all()?;
    Ok(beside)
}

fn io(e: std::io::Error) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(e))
}

impl RepoStores {
    /// Where repo `repo`'s large files are.
    pub fn blobs_dir(&self, repo: RepoId) -> PathBuf {
        self.dir.join(repo.to_string()).join("blobs")
    }

    /// Puts the large ones of `files` on the disk, for [`RepoStores::put_files`], which is all that's
    /// left to do then. They go again with the answer.
    pub async fn place(&self, repo: RepoId, files: Vec<Packed>) -> Result<Placed, Error> {
        let dir = self.blobs_dir(repo);
        let files = tokio::task::spawn_blocking(move || {
            let place = |f: Packed| {
                let beside = match f.data.len() >= OUTSIDE {
                    true => Some(write_beside(&dir, &f.sha, &f.data)?),
                    false => None,
                };
                Ok((f, beside))
            };
            files.into_iter().map(place).collect::<std::io::Result<_>>()
        });
        let files = files.await.map_err(|_| Error::Panicked)?;
        Ok(Placed(files.map_err(Error::Io)?))
    }

    /// Stores `files` and then whatever else `with` writes, all at once: nothing needs a file until
    /// `with` says what does. Nothing is written if it answers `None`.
    pub async fn put_files<T, F>(
        &self,
        repo: RepoId,
        files: Placed,
        now: i64,
        with: F,
    ) -> Result<Option<T>, Error>
    where
        T: Send + 'static,
        F: FnOnce(&Transaction) -> QueryResult<Option<T>> + Send + 'static,
    {
        let dir = self.blobs_dir(repo);
        self.files
            .write(repo, Caller::Sweep, move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let mut blobs = HashSet::new();
                for (f, beside) in &files.0 {
                    let data = beside.is_none().then_some(&f.data[..]);
                    q::put_blob(&tx, &f.sha, f.size, f.data.len() as i64, Some(now), data)?;
                    blobs.insert(f.sha);
                }
                let Some(out) = with(&tx)? else {
                    return Ok(None);
                };
                for (f, beside) in &files.0 {
                    if let Some(Beside(path)) = beside {
                        std::fs::rename(path, dir.join(file_name(&f.sha))).map_err(io)?;
                    }
                }
                mark(&tx, &blobs, now)?;
                tx.commit()?;
                Ok(Some(out))
            })
            .await
    }

    /// The file whose blob is `sha`, by the store's connection `c`; `None` if it doesn't hold it.
    /// Whoever reads it for an account has checked first that it may.
    pub fn file(&self, c: &Connection, repo: RepoId, sha: &Sha) -> QueryResult<Option<File>> {
        let Some(b) = q::blob(c, sha)? else {
            return Ok(None);
        };
        let at = match b.data {
            Some(data) => At::Row(Arc::new(data)),
            None => {
                let path = self.blobs_dir(repo).join(file_name(sha));
                if !path.exists() {
                    return Ok(None);
                }
                At::Beside(path)
            }
        };
        Ok(Some(File { size: b.size, at }))
    }

    /// Which of `blobs` the store holds, whole.
    pub async fn held_files(&self, repo: RepoId, blobs: Vec<Sha>) -> Result<HashSet<Sha>, Error> {
        let dir = self.blobs_dir(repo);
        self.read(repo, Caller::Sweep, move |c| {
            let mut held = HashSet::new();
            for sha in blobs {
                let there = match q::blob_outside(c, &sha)? {
                    None => false,
                    Some(false) => true,
                    Some(true) => dir.join(file_name(&sha)).exists(),
                };
                if there {
                    held.insert(sha);
                }
            }
            Ok(held)
        })
        .await
    }

    /// Deletes the blobs nothing has needed since `before`, and the files no row names. How many
    /// blobs went.
    pub async fn tidy(&self, repo: RepoId, before: i64) -> Result<usize, Error> {
        let dir = self.blobs_dir(repo);
        self.files
            .write(repo, Caller::Sweep, move |conn| {
                zero_deleted(conn)?;
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let gone = q::blobs_unused(&tx, before)?;
                for b in &gone {
                    drop_blob(&tx, &b.sha)?;
                }
                tx.commit()?;
                if !gone.is_empty() {
                    let_go(conn)?;
                }
                let named = q::blobs_outside(conn)?;
                let named: HashSet<String> = named.iter().map(|sha| file_name(sha)).collect();
                // Still the store's one writer: no file is on its way to its row meanwhile, but
                // under a temporary name.
                drop_files(&dir, |name, old| {
                    !named.contains(name) && (old || !name.ends_with(".tmp"))
                })
                .map_err(io)?;
                Ok(gone.len())
            })
            .await
    }

    /// Deletes everything read with Contents, for good: the installation doesn't grant it any more.
    /// The commits' lists stay as GitHub's own would have them, its newest `most` with no lines;
    /// `digest` names each. Whether there was anything. After `Ok`, no byte of it is in the store's
    /// file, its log or the folder beside it. After an error some may be ([`Error::CheckpointBusy`]:
    /// a reader held the log), though no row says so: the next call goes on with it.
    pub async fn forget_code<D>(&self, repo: RepoId, most: usize, digest: D) -> Result<bool, Error>
    where
        D: Fn(&[q::CommitsRow]) -> String + Send + 'static,
    {
        let dir = self.blobs_dir(repo);
        let erased = self
            .files
            .write(repo, Caller::Sweep, move |conn| {
                if !q::holds_code(conn)? && !any_file(&dir) {
                    return Ok(Some(false));
                }
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                for p in q::pulls_from_history(&tx)? {
                    let mut list = q::commits(&tx, p.number)?;
                    list.drain(..list.len().saturating_sub(most));
                    q::clear_commits(&tx, p.number)?;
                    for (k, c) in list.iter_mut().enumerate() {
                        (c.additions, c.deletions) = (None, None);
                        let (name, login) = (&c.author_name, c.author_login.as_deref());
                        let at = c.authored_at;
                        q::add_commit(
                            &tx, p.number, k as i64, &c.sha, &c.message, name, login, at, None,
                            None,
                        )?;
                    }
                    let head = p.commits_head.as_deref().unwrap_or_default();
                    q::set_commits_list(&tx, p.number, head, &digest(&list), None)?;
                }
                q::forget_blobs(&tx)?;
                q::forget_diffs(&tx)?;
                q::forget_kinds(&tx)?;
                q::forget_sides(&tx)?;
                q::forget_code(&tx)?;
                q::forget_commit_checks(&tx)?;
                q::forget_commits(&tx)?;
                q::forget_branches(&tx)?;
                q::set_erasing(&tx, true)?;
                tx.commit()?;
                drop_files(&dir, |_, _| true).map_err(io)?;
                // Little is left to write. Its copy is in memory meanwhile: a server's image may have
                // nowhere for temporary files.
                conn.pragma_update(None, "temp_store", "MEMORY")?;
                let anew = conn.execute_batch("VACUUM");
                conn.pragma_update(None, "temp_store", "DEFAULT")?;
                anew?;
                if !dbrt::pool::empty_log(conn)? {
                    return Ok(None);
                }
                q::set_erasing(conn, false)?;
                Ok(Some(true))
            })
            .await?;
        erased.ok_or(Error::CheckpointBusy)
    }

    /// The repo's history has more than `most` commits: what came of it goes.
    pub async fn history_too_long(&self, repo: RepoId, most: i64) -> Result<(), Error> {
        self.files
            .write(repo, Caller::Sweep, move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                q::forget_commits(&tx)?;
                q::forget_branches(&tx)?;
                q::set_too_long(&tx, most)?;
                tx.commit()?;
                let_go(conn)
            })
            .await
    }

    /// The bytes repo `repo`'s store holds: what's used of its pages, and its files.
    pub async fn used(&self, repo: RepoId) -> Result<u64, Error> {
        self.read(repo, Caller::Sweep, |c| {
            let pragma = |name| c.pragma_query_value(None, name, |r| r.get::<_, i64>(0));
            let pages = pragma("page_count")? - pragma("freelist_count")?;
            let outside: i64 = q::outside_bytes(c)?;
            Ok((pages * pragma("page_size")? + outside).max(0) as u64)
        })
        .await
    }

    /// The bytes every store takes on the disk, with its log and its files.
    pub async fn disk(&self) -> std::io::Result<u64> {
        let dir = self.dir.clone();
        tokio::task::spawn_blocking(move || disk(&dir))
            .await
            .map_err(std::io::Error::other)?
    }
}

/// What's deleted on this connection from here on is written over with zeros in the pages that are
/// written anyway.
pub(crate) fn zero_deleted(conn: &Connection) -> QueryResult<()> {
    conn.pragma_update(None, "secure_delete", "FAST")
}

/// Gives the pages that a delete freed back to the disk, and empties the log, which had them too. A
/// reader that holds the log leaves it for the next time.
pub(crate) fn let_go(conn: &Connection) -> QueryResult<()> {
    // It answers a row per page freed.
    let mut freed = conn.prepare("PRAGMA incremental_vacuum")?;
    let mut rows = freed.query([])?;
    while rows.next()?.is_some() {}
    drop(rows);
    dbrt::pool::empty_log(conn)?;
    Ok(())
}

fn entries(dir: &Path) -> std::io::Result<Vec<std::fs::DirEntry>> {
    match std::fs::read_dir(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        r => r?.collect(),
    }
}

fn any_file(dir: &Path) -> bool {
    entries(dir).is_ok_and(|e| !e.is_empty())
}

/// Deletes the files in `dir` that `which` picks by their name, and whether they're old.
fn drop_files(dir: &Path, which: impl Fn(&str, bool) -> bool) -> std::io::Result<()> {
    for e in entries(dir)? {
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|at| SystemTime::now().duration_since(at).unwrap_or_default() > LEFTOVER);
        if which(&e.file_name().to_string_lossy(), old) {
            match std::fs::remove_file(e.path()) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
    }
    Ok(())
}

fn disk(dir: &Path) -> std::io::Result<u64> {
    let mut bytes = 0;
    for e in entries(dir)? {
        // One deleted meanwhile takes nothing.
        let Ok(meta) = e.metadata() else { continue };
        bytes += match meta.is_dir() {
            true => disk(&e.path())?,
            false => meta.len(),
        };
    }
    Ok(bytes)
}
