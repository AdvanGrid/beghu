//! The diffs of PRs' files (`crates/diff`): worked out once per pair of blobs, as soon as both are
//! here, and stored beside them as line numbers, for every account that syncs the repo. One that an
//! older beghu worked out is worked out again when its file is next opened.
//!
//! Someone who opens a file that isn't here yet gets it now ([`want`]): it goes before everything
//! else its repo's git is asked, it's asked for once whoever waits, and its diff is worked out while
//! the file is being stored. It gets five attempts, as every read does, and the accounts with the PR
//! selected see the waits (`fetch`, with the file's path).
//!
//! Working one out takes a processor, so few are at once: [`AHEAD`] of those nobody waits for yet, and
//! [`READERS`] of the others beside them. It takes memory by the file's lines, up to about 150 MB, so
//! the largest wait for each other ([`ROOM`]).

use super::code::{self, Failed, Job, Priority, blocking};
use super::kinds::{self, Langs};
use super::read::Target;
use crate::App;
use crate::live::{Push, StreamFetch};
use axum::body::Bytes;
use mirror_db::Caller;
use repo_db::{Connection, File, QueryResult, RepoStores, Sha, Side, q};
use std::collections::HashMap;
use std::io::{self, BufRead, ErrorKind, Read as _};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{Semaphore, SemaphorePermit, watch};
use tokio::time::Instant;

const AHEAD: usize = 2;
const READERS: usize = 4;
/// The memory one may take, in KB: the largest there is. Those nobody waits for share it once, and the
/// others twice.
const ROOM: u32 = ((diff::MOST_LINES * diff::LINE_BYTES) >> 10) as u32;
/// How many files' diffs are worked out and stored together.
const BATCH: usize = 50;

/// A file with a NUL this early is a binary, as git has it.
const NUL_WITHIN: u64 = 8_000;
/// How a pointer to a file in Git LFS starts, and the longest one.
const LFS: &[u8] = b"version https://git-lfs.github.com/spec/v1\n";
const LFS_MAX: usize = 1_024;

/// The two blobs of a changed file. A side that isn't there is `None`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct Pair {
    pub old: Option<Sha>,
    pub new: Option<Sha>,
}

impl Pair {
    pub fn of(s: &Side) -> Pair {
        Pair {
            old: s.old.map(|o| o.0),
            new: s.new.map(|n| n.0),
        }
    }

    pub fn from_row(old: Option<Vec<u8>>, new: Option<Vec<u8>>) -> Pair {
        let sha = |s: Option<Vec<u8>>| s?.try_into().ok();
        Pair {
            old: sha(old),
            new: sha(new),
        }
    }

    /// The blobs as a row names them: empty for a side that isn't there.
    pub fn names(&self) -> (&[u8], &[u8]) {
        fn name(side: &Option<Sha>) -> &[u8] {
            side.as_ref().map_or(&[], |s| &s[..])
        }
        (name(&self.old), name(&self.new))
    }

    /// Both files, by repo `repo`'s store and a connection to it; `None` if one that's there isn't
    /// held.
    pub fn files(&self, all: &RepoStores, c: &Connection, repo: i64) -> QueryResult<Option<Files>> {
        let file = |side: Option<Sha>| match side {
            Some(sha) => all.file(c, repo, &sha).map(|f| f.map(Some)),
            None => Ok(Some(None)),
        };
        Ok(file(self.old)?.zip(file(self.new)?))
    }

    pub fn blobs(&self) -> impl Iterator<Item = Sha> {
        [self.old, self.new].into_iter().flatten()
    }
}

/// The two files of a pair.
pub(super) type Files = (Option<File>, Option<File>);

/// What a changed file is, for the diff's row (`diffs.kind`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum What {
    Lines = 0,
    /// GitHub counts lines of it, and git calls it a binary all the same.
    Binary = 1,
    /// A pointer to a file in Git LFS.
    Lfs = 2,
    /// It has more lines than are compared.
    TooLong = 3,
}

impl What {
    pub fn of(kind: i64) -> What {
        match kind {
            1 => What::Binary,
            2 => What::Lfs,
            3 => What::TooLong,
            _ => What::Lines,
        }
    }
}

type Reader = Box<dyn BufRead + Send>;

/// A diff that's worked out: its pair, what the file is, and its changes, encoded.
struct Worked(Pair, What, Vec<u8>);

/// Works out the diff between two files, each read by `open`.
fn work_out(
    pair: Pair,
    old: impl Fn() -> io::Result<Reader>,
    new: impl Fn() -> io::Result<Reader>,
) -> io::Result<Worked> {
    let start = |r: Reader| {
        let mut start = Vec::new();
        r.take(NUL_WITHIN).read_to_end(&mut start)?;
        Ok::<_, io::Error>(start)
    };
    let starts = [start(old()?)?, start(new()?)?];
    if starts.iter().any(|s| s.contains(&0)) {
        return Ok(Worked(pair, What::Binary, Vec::new()));
    }
    let sides = [pair.old, pair.new];
    let there = || sides.iter().zip(&starts).filter(|(b, _)| b.is_some());
    if there().all(|(_, s)| lfs_size(s).is_some()) {
        return Ok(Worked(pair, What::Lfs, Vec::new()));
    }
    match diff::diff(old, new) {
        Ok(d) => Ok(Worked(pair, What::Lines, d.encode())),
        Err(diff::Error::TooLong) => Ok(Worked(pair, What::TooLong, Vec::new())),
        Err(diff::Error::Io(e)) => Err(e),
    }
}

/// How large the file is that `pointer` stands for in Git LFS, if it's one of its pointers.
pub(super) fn lfs_size(pointer: &[u8]) -> Option<i64> {
    let rest = pointer.strip_prefix(LFS)?;
    if pointer.len() > LFS_MAX {
        return None;
    }
    let mut lines = rest.split(|c| *c == b'\n');
    let size = lines.find_map(|l| l.strip_prefix(b"size "))?;
    std::str::from_utf8(size).ok()?.parse().ok()
}

fn stored(tx: &Connection, worked: &[Worked]) -> QueryResult<()> {
    for Worked(pair, what, changes) in worked {
        let (old, new) = pair.names();
        q::put_diff(tx, old, new, diff::VERSION, *what as i64, changes)?;
    }
    Ok(())
}

/// Works out the diffs of those of `pairs` whose files are here, and stores them; not again one
/// that's there.
pub(super) async fn ahead(app: &App, job: &Job, pairs: Vec<Pair>) -> Result<(), Failed> {
    make(app, job, pairs, &app.repo_store().diffs.ahead).await
}

async fn make(app: &App, job: &Job, pairs: Vec<Pair>, turns: &Turns) -> Result<(), Failed> {
    let stores = &app.repo_store().stores;
    let repo = job.target.repo;
    for some in pairs.chunks(BATCH) {
        let (some, files) = (some.to_vec(), stores.clone());
        let found = stores.read(repo, Caller::Sweep, move |c| {
            let mut found = Vec::new();
            for pair in some {
                let (old, new) = pair.names();
                let held = q::diff(c, old, new)?;
                if held.is_some_and(|d| d.version == diff::VERSION) {
                    continue;
                }
                if let Some(held) = pair.files(&files, c, repo)? {
                    found.push((pair, held));
                }
            }
            Ok(found)
        });
        let found = found.await?;
        if found.is_empty() {
            continue;
        }
        // One after the other, so as much as the largest of them.
        let bytes = |(old, new): &Files| [old, new].into_iter().flatten().map(|f| f.size).sum();
        let most = found.iter().map(|(_, files)| bytes(files)).max();
        let _turn = turns.take(most.unwrap_or(0)).await;
        let worked = blocking(move || {
            let open = |f: &Option<File>| match f {
                Some(f) => f.open(),
                None => Ok(Box::new(io::empty()) as Reader),
            };
            let each = |(pair, (old, new)): (Pair, Files)| {
                match work_out(pair, || open(&old), || open(&new)) {
                    // Deleted since: it's nobody's any more.
                    Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
                    worked => worked.map(Some),
                }
            };
            let worked = found.into_iter().map(each);
            worked.collect::<io::Result<Vec<_>>>()
        });
        let worked = worked.await?.map_err(|e| Failed::Db(dbrt::Error::Io(e)))?;
        let worked: Vec<Worked> = worked.into_iter().flatten().collect();
        code::write(app, job, move |tx| stored(tx, &worked)).await?;
    }
    Ok(())
}

/// How a file someone opened came out.
#[derive(Clone, Debug)]
pub(super) enum Came {
    /// It's in the store, with its diff. GitHub sent it at this time.
    Here(Instant),
    /// Nothing fetches a file that large.
    TooLarge,
    /// GitHub failed every attempt, or beghu may not ask any more.
    Not(String),
}

/// Whose turn it is to work a diff out.
struct Turns {
    places: Semaphore,
    room: Semaphore,
}

impl Turns {
    fn new(places: usize, rooms: usize) -> Turns {
        Turns {
            places: Semaphore::new(places),
            room: Semaphore::new(rooms * ROOM as usize),
        }
    }

    /// Waits for a place, and for the memory two files of `bytes` bytes may take: no more lines than
    /// those.
    async fn take(&self, bytes: i64) -> [SemaphorePermit<'_>; 2] {
        let most = bytes.max(0) as usize * diff::LINE_BYTES;
        let room = u32::try_from(most >> 10).unwrap_or(ROOM).min(ROOM);
        let room = self.room.acquire_many(room).await;
        let place = self.places.acquire().await;
        [room, place].map(|p| p.expect("never closed"))
    }
}

pub(super) struct Diffs {
    ahead: Turns,
    readers: Turns,
    coming: Mutex<HashMap<(i64, Pair), Coming>>,
}

type Coming = watch::Receiver<Option<Came>>;

impl Default for Diffs {
    fn default() -> Diffs {
        Diffs {
            ahead: Turns::new(AHEAD, 1),
            readers: Turns::new(READERS, 2),
            coming: Mutex::default(),
        }
    }
}

impl Diffs {
    fn coming<T>(&self, f: impl FnOnce(&mut HashMap<(i64, Pair), Coming>) -> T) -> T {
        f(&mut self.coming.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// Brings the file of PR `t` whose blobs are `pair`, at `path`, and waits for it. What its pieces are
/// is being worked out by then.
pub(super) async fn want(app: &App, t: &Target, pair: Pair, langs: Langs, path: &str) -> Came {
    let key = (t.repo, pair);
    let mut came = app.repo_store().diffs.coming(|all| {
        let start = || {
            let (tx, rx) = watch::channel(None);
            let (t, path) = (t.clone(), path.to_owned());
            app.spawn(move |app| async move {
                let under_way = UnderWay {
                    app: app.clone(),
                    key,
                };
                let came = attempts(&app, t, (pair, langs), path).await;
                // Whoever comes from here on finds what's stored, or starts again.
                drop(under_way);
                tx.send_replace(Some(came));
            });
            rx
        };
        all.entry(key).or_insert_with(start).clone()
    });
    let done = came.wait_for(Option::is_some).await;
    done.ok()
        .and_then(|c| c.clone())
        .unwrap_or_else(|| Came::Not("beghu is stopping".into()))
}

/// A file's place in [`Diffs::coming`], given up however its read ends.
struct UnderWay {
    app: App,
    key: (i64, Pair),
}

impl Drop for UnderWay {
    fn drop(&mut self) {
        let diffs = &self.app.repo_store().diffs;
        diffs.coming(|all| all.remove(&self.key));
    }
}

async fn attempts(app: &App, t: Target, file: (Pair, Langs), path: String) -> Came {
    let waits = &app.repo_store().cfg.retry_waits;
    let of = waits.len() as u32 + 1;
    let tell = |attempt: u32, wait: Option<Duration>| {
        let told = StreamFetch {
            repo: format!("{}/{}", t.owner, t.name),
            number: t.number,
            path: Some(path.clone()),
            checks: false,
            attempt,
            of,
            wait: wait.map(|w| w.as_secs_f64().ceil() as u64),
        };
        for account in app.repo_store().selecting(t.repo, t.number) {
            app.hub().publish(account, Push::Fetch(told.clone()));
        }
    };
    let mut attempt = 0;
    loop {
        attempt += 1;
        let job = Job::of(app, t.clone(), 0, true);
        let (why, least) = match one(app, &job, file).await {
            Ok(came) => return came,
            Err(Failed::Again { why, wait }) => (why, wait),
            Err(Failed::Git(e)) => (e.to_string(), None),
            Err(Failed::Withheld) => return Came::Not("beghu may not read its code".into()),
            Err(Failed::Left | Failed::TooLong) => return Came::Not("it isn't read".into()),
            Err(Failed::Db(e)) => {
                eprintln!("repo store: {}/{}: {path}: {e}", t.owner, t.name);
                return Came::Not("beghu couldn't store it".into());
            }
        };
        let wait = waits.get(attempt as usize - 1);
        let wait = wait.map(|w| least.map_or(*w, |least| least.max(*w)));
        eprintln!(
            "repo store: {}/{}#{}: reading {path} failed ({attempt} of {of}): {why}",
            t.owner, t.name, t.number
        );
        tell((attempt + 1).min(of), wait);
        let Some(wait) = wait else {
            return Came::Not(why);
        };
        tokio::time::sleep(wait).await;
    }
}

/// One of the files that came, or nothing.
struct Part(Arc<Vec<(Sha, Bytes)>>, Option<usize>);

impl AsRef<[u8]> for Part {
    fn as_ref(&self) -> &[u8] {
        self.1.map_or(&[], |at| &self.0[at].1)
    }
}

/// One attempt at bringing a file, with its diff.
async fn one(app: &App, job: &Job, file: (Pair, Langs)) -> Result<Came, Failed> {
    let (pair, _) = file;
    let turns = &app.repo_store().diffs.readers;
    let all: Vec<Sha> = pair.blobs().collect();
    let missing = code::missing(app, job.target.repo, all.clone()).await?;
    if !missing.is_empty() && missing.len() == all.len() {
        use git_fetch::Error::TooMuch;
        // Both are in one answer: the diff is worked out while they're put on the disk.
        match code::files_of(app, job, &missing, Priority::Reader).await {
            Ok((came, _room)) => {
                let at = Instant::now();
                let gate = kinds::in_hand(app, job, &came, file);
                let bytes = came.iter().map(|(_, f)| f.len() as i64).sum();
                let _turn = turns.take(bytes).await;
                let io = |e| Failed::Db(dbrt::Error::Io(e));
                let came = Arc::new(came);
                let files = came.clone();
                let worked = blocking(move || {
                    let open = |sha: Option<Sha>| {
                        let at = files.iter().position(|f| Some(f.0) == sha);
                        let bytes = io::Cursor::new(Part(files.clone(), at));
                        Ok(Box::new(bytes) as Reader)
                    };
                    work_out(pair, || open(pair.old), || open(pair.new))
                });
                let placed = async {
                    let packed = blocking(move || repo_db::pack(came.iter().map(|f| (f.0, &f.1))));
                    code::place(app, job, packed.await?.map_err(io)?).await
                };
                let (worked, placed) = tokio::try_join!(worked, placed)?;
                let worked = [worked.map_err(io)?];
                code::put_files(app, job, placed, move |tx| stored(tx, &worked)).await?;
                gate.open();
                super::tidy_later(app, job.target.repo);
                return Ok(Came::Here(at));
            }
            Err(Failed::Git(TooMuch(_))) => {}
            Err(e) => return Err(e),
        }
    }
    let too_large = code::bring(app, job, missing, Priority::Reader).await?;
    if !too_large.is_empty() {
        return Ok(Came::TooLarge);
    }
    let at = Instant::now();
    kinds::ahead(app, job, [file]).await?;
    make(app, job, vec![pair], turns).await?;
    super::tidy_later(app, job.target.repo);
    Ok(Came::Here(at))
}
