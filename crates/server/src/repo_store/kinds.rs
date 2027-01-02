//! What each piece of PRs' files is, and where their functions are (`crates/code-kinds`): worked out
//! once per blob and language, as soon as a file is here, and stored beside it for every account that
//! syncs the repo. What an older beghu worked out is worked out again when its file is next opened. A
//! file that takes too much time or memory is stored as plain, so it isn't tried twice, unless it was
//! the machine that had no time for it; one that's too large never gets here.
//!
//! The files are anyone's, and one of 100 KB can take all it may ([`Limits::of`]). So a few threads do
//! all of it ([`THREADS`]), each with the stack the parser needs; what's read ahead gets [`AHEAD`] of
//! them and one PR [`A_PULL`]; large files go one at a time; and together they stay within [`ROOM`],
//! which leaves one over 1 MB a single small file beside it. What someone waits for goes first, and
//! repos and PRs take turns, for large files and small ones apart ([`State::pick`]): however many files of others wait, someone's first small
//! one waits for the small ones being worked on at most, never for a large one. What waits is only
//! named: a file is read when its turn comes.

use super::code::{Failed, Job};
use super::diffs::Pair;
use crate::App;
use axum::body::Bytes;
use code_kinds::{LARGE, Lang, Limits, MOST_BYTES, Marks, Plain, ROOM, STACK, VERSION, mark};
use mirror_db::Caller;
use repo_db::{Connection, QueryResult, Sha, q, squeeze, unsqueeze};
use std::collections::{HashMap, HashSet};
use std::io::{self, Read as _};
use std::sync::{Arc, Mutex};
use tokio::runtime::Handle;
use tokio::sync::watch;
use tokio::time::Instant;

const THREADS: usize = 4;
const AHEAD: usize = 2;
const A_PULL: usize = 3;
/// What's freed after a file no larger than this stays with the heaps: it's little, and soon used.
const SMALL: usize = 64 << 10;

/// The languages of a changed file's two sides, by its names: two for one that was renamed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Langs {
    pub old: Option<Lang>,
    pub new: Option<Lang>,
}

impl Langs {
    pub fn of(path: &str, previous: Option<&str>) -> Langs {
        let new = Lang::of_path(path);
        Langs {
            old: previous.map_or(new, Lang::of_path),
            new,
        }
    }

    /// Both in an address: one name when they're the same, `<old>.<new>` when not. None for a file
    /// that has no kinds on either side.
    pub fn name(&self) -> Option<String> {
        let name = |lang: Option<Lang>| lang.map_or("none", Lang::name);
        match (self.old, self.new) {
            (None, None) => None,
            (old, new) if old == new => Some(name(new).to_owned()),
            (old, new) => Some(format!("{}.{}", name(old), name(new))),
        }
    }

    /// Reads [`Langs::name`]'s form.
    pub fn named(name: &str) -> Option<Langs> {
        let (old, new) = name.split_once('.').unwrap_or((name, name));
        let lang = |name: &str| match name {
            "none" => Some(None),
            name => Lang::named(name).map(Some),
        };
        Some(Langs {
            old: lang(old)?,
            new: lang(new)?,
        })
    }

    /// The blobs of `pair` that may have kinds, each with its language.
    fn with(self, pair: Pair) -> impl Iterator<Item = (Sha, Lang)> {
        [pair.old.zip(self.old), pair.new.zip(self.new)]
            .into_iter()
            .flatten()
    }
}

/// What came of a file in a language.
#[derive(Debug)]
pub(super) enum Kinds {
    Marked(Marks),
    Plain(Plain),
}

impl Kinds {
    /// Whether it's plain only because the machine had no time for it.
    pub fn starved(&self) -> bool {
        matches!(self, Kinds::Plain(Plain::Starved))
    }
}

/// What's stored of a file's kinds, packed still.
pub(super) struct Row {
    plain: i64,
    kinds: Vec<u8>,
    definitions: Vec<u8>,
}

impl Row {
    fn of(kinds: &Kinds) -> io::Result<Row> {
        let (plain, marks) = match kinds {
            Kinds::Marked(marks) => (0, marks),
            Kinds::Plain(why) => {
                let why = match why {
                    Plain::TooSlow | Plain::Starved => 1,
                    Plain::Failed | Plain::TooLarge => 2,
                    Plain::TooMuch => 3,
                };
                (why, &Marks::default())
            }
        };
        Ok(Row {
            plain,
            kinds: squeeze(&marks.kinds)?,
            definitions: squeeze(&code_kinds::Definition::write(&marks.definitions))?,
        })
    }

    pub fn open(&self) -> io::Result<Kinds> {
        let plain = match self.plain {
            0 => {
                let definitions = unsqueeze(&self.definitions)?;
                return Ok(Kinds::Marked(Marks {
                    kinds: unsqueeze(&self.kinds)?,
                    definitions: code_kinds::Definition::read(&definitions)
                        .ok_or_else(|| io::Error::other("stored definitions that aren't any"))?,
                }));
            }
            1 => Plain::TooSlow,
            3 => Plain::TooMuch,
            _ => Plain::Failed,
        };
        Ok(Kinds::Plain(plain))
    }
}

/// Whether a file of `size` bytes is past the limit, and so stays plain: nothing is stored to say so.
pub(super) fn too_large(size: i64) -> bool {
    size > MOST_BYTES as i64
}

/// What the store has of the blob's kinds, if it's of this version.
pub(super) fn stored(c: &Connection, sha: &Sha, lang: Lang) -> QueryResult<Option<Row>> {
    let row = q::kinds(c, sha, lang.name())?.filter(|k| k.version == VERSION);
    Ok(row.map(|k| Row {
        plain: k.plain,
        kinds: k.kinds,
        definitions: k.definitions,
    }))
}

/// A repo's blob in a language.
type Key = (i64, Sha, Lang);
/// What a file's kinds came to, for whoever waits; `Some(None)` if beghu couldn't read the file.
type Outcome = Option<Option<Arc<Kinds>>>;

/// A file whose kinds are wanted.
struct Work {
    key: Key,
    job: Job,
    size: i64,
    /// Someone waits for it.
    reader: bool,
    from: From,
}

/// Where its bytes are.
enum From {
    Store,
    /// Just fetched, and on their way into the store. They're there once the gate is open; shut, they
    /// never will be.
    Hand(Bytes, watch::Receiver<bool>),
}

/// A file that's being worked on, for the limits.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Running {
    pull: (i64, i64),
    ahead: bool,
    large: bool,
    /// What it may take of it.
    memory: usize,
}

impl Work {
    fn running(&self) -> Running {
        Running {
            pull: (self.key.0, self.job.target.number),
            ahead: !self.reader,
            large: self.size > LARGE as i64,
            memory: Limits::of(self.size.max(0) as usize).memory,
        }
    }
}

/// Kinds to be stored. Until they are, whoever asks for them gets them from here.
struct Finished {
    key: Key,
    job: Job,
    row: Row,
}

#[derive(Default)]
pub(super) struct Pool(Mutex<State>);

#[derive(Default)]
struct State {
    waiting: Vec<Work>,
    running: Vec<Running>,
    /// Which start each repo's last file was, and each PR's, while anything waits: large files and small
    /// ones apart.
    turns: HashMap<(bool, i64, Option<i64>), u64>,
    starts: u64,
    threads: usize,
    /// What's asked for and not stored yet.
    coming: HashMap<Key, watch::Sender<Outcome>>,
    finished: HashMap<i64, Vec<Finished>>,
    /// The repos whose finished ones are being stored: what finishes meanwhile goes in one write.
    storing: HashSet<i64>,
}

impl State {
    /// Which of `waiting` is the next file there's room for: one somebody waits for if there is. Of
    /// those, one of the repo with the fewest files being worked on, or else of the one whose last turn
    /// was the longest ago; of its PRs the same; and of its files the first asked for. Large files and small ones
    /// take these turns apart, or a repo's small ones would put its large one behind every other repo's,
    /// and the other way round. The next large
    /// one has its memory kept for it, since one over 1 MB would never start between others that keep
    /// coming: no other large one starts meanwhile, and small ones go on one by one.
    fn pick(&self) -> Option<usize> {
        let count = |f: &dyn Fn(&Running) -> bool| self.running.iter().filter(|r| f(r)).count();
        let may = |w: &Work| {
            let it = w.running();
            (!it.ahead || count(&|r| r.ahead) < AHEAD)
                && count(&|r| r.pull == it.pull) < A_PULL
                && (!it.large || count(&|r| r.large) == 0)
        };
        let turn = |of| self.turns.get(&of).copied().unwrap_or(0);
        let order = |(at, w): &(usize, &Work)| {
            let Running { pull, large, .. } = w.running();
            let running = |f: &dyn Fn(&Running) -> bool| count(&|r| r.large == large && f(r));
            let of_repo = (
                running(&|r| r.pull.0 == pull.0),
                turn((large, pull.0, None)),
            );
            let of_pull = (
                running(&|r| r.pull == pull),
                turn((large, pull.0, Some(pull.1))),
            );
            (!w.reader, of_repo, of_pull, *at)
        };
        let taken: usize = self.running.iter().map(|r| r.memory).sum();
        let free = || self.waiting.iter().enumerate().filter(|(_, w)| may(w));
        let large = free().filter(|(_, w)| w.running().large).min_by_key(order);
        let fits = |(at, w): &(usize, &Work)| {
            let it = w.running();
            if it.large && large.is_none_or(|(next, _)| next != *at) {
                return false;
            }
            // Not for one that's read ahead, when someone waits for this one.
            let kept = large.filter(|(_, l)| !it.large && (l.reader || it.ahead));
            let kept = kept.map_or(0, |(_, l)| l.running().memory);
            taken + it.memory + kept <= ROOM
        };
        let (at, _) = free().filter(fits).min_by_key(order)?;
        Some(at)
    }

    /// The next file, which whoever asks works on.
    fn next(&mut self) -> Option<Work> {
        let work = self.waiting.remove(self.pick()?);
        let it = work.running();
        self.running.push(it);
        self.starts += 1;
        let (repo, number) = it.pull;
        self.turns.insert((it.large, repo, None), self.starts);
        self.turns
            .insert((it.large, repo, Some(number)), self.starts);
        if self.waiting.is_empty() {
            self.turns.clear();
        }
        Some(work)
    }

    /// Whether one more thread has something to do. It's then counted already.
    fn one_more(&mut self) -> bool {
        let more = self.threads < THREADS && self.pick().is_some();
        self.threads += usize::from(more);
        more
    }
}

impl Pool {
    fn with<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        f(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// Asks for files' kinds, once whoever does, and starts a thread if there's room for one.
fn ask(app: &App, works: Vec<Work>) -> Vec<watch::Receiver<Outcome>> {
    let pool = &app.repo_store().kinds;
    let (coming, more) = pool.with(|s| {
        let mut out = Vec::new();
        for work in works {
            if let Some(there) = s.coming.get(&work.key) {
                out.push(there.subscribe());
                if work.reader
                    && let Some(w) = s.waiting.iter_mut().find(|w| w.key == work.key)
                {
                    w.reader = true;
                }
                continue;
            }
            let (tx, rx) = watch::channel(None);
            s.coming.insert(work.key, tx);
            s.waiting.push(work);
            out.push(rx);
        }
        let more = s.one_more();
        (out, more)
    });
    if more {
        begin(app, &Handle::current());
    }
    coming
}

/// Starts a thread that [`State::one_more`] counted.
fn begin(app: &App, rt: &Handle) {
    let (of, rt) = (app.clone(), rt.clone());
    let thread = std::thread::Builder::new()
        .name("code kinds".into())
        .stack_size(STACK);
    if let Err(e) = thread.spawn(move || work_on(&of, &rt)) {
        eprintln!("repo store: no thread to colour code on: {e}");
        app.repo_store().kinds.with(|s| {
            s.threads -= 1;
            if s.threads == 0 {
                for work in std::mem::take(&mut s.waiting) {
                    s.coming.remove(&work.key);
                }
            }
        });
    }
}

/// A thread's life: one file after the other, until none waits that there's room for. Each starts the
/// next thread, if there's more to do: they end while a large file's memory is kept for it.
fn work_on(app: &App, rt: &Handle) {
    let pool = &app.repo_store().kinds;
    loop {
        let (next, more) = pool.with(|s| {
            let next = s.next();
            s.threads -= usize::from(next.is_none());
            (next, s.one_more())
        });
        if more {
            begin(app, rt);
        }
        let Some(work) = next else { return };
        let done = work_out(app, rt, &work);
        let (kinds, row) = match done {
            Ok((kinds, row)) => (Some(Arc::new(kinds)), row),
            Err(e) => {
                if let Some(e) = e {
                    eprintln!("repo store: a file's kinds: {e}");
                }
                (None, None)
            }
        };
        pool.with(|s| {
            let it = work.running();
            let at = s.running.iter().position(|r| *r == it);
            s.running.swap_remove(at.expect("put there by `next`"));
            if let Some(tx) = s.coming.get(&work.key) {
                tx.send_replace(Some(kinds));
            }
            if row.is_none() {
                s.coming.remove(&work.key);
            }
        });
        if let Some(row) = row {
            let Work { key, job, from, .. } = work;
            let gate = match from {
                From::Store => None,
                From::Hand(_, gate) => Some(gate),
            };
            let _in = rt.enter();
            app.spawn(move |app| store(app, Finished { key, job, row }, gate));
        }
    }
}

/// A file's kinds, and the row to store unless that's where they came from or another time may find
/// others. No error for a file that has gone.
fn work_out(
    app: &App,
    rt: &Handle,
    work: &Work,
) -> Result<(Kinds, Option<Row>), Option<dbrt::Error>> {
    let (repo, sha, lang) = work.key;
    let found = |kinds| {
        if Kinds::starved(&kinds) {
            return Ok((kinds, None));
        }
        let row = Row::of(&kinds).map_err(dbrt::Error::Io)?;
        Ok((kinds, Some(row)))
    };
    if let From::Hand(bytes, _) = &work.from {
        return found(marked(lang, bytes));
    }
    let stores = app.repo_store().stores.clone();
    let files = stores.clone();
    let held = rt.block_on(stores.read(repo, Caller::Sweep, move |c| {
        Ok((stored(c, &sha, lang)?, files.file(c, repo, &sha)?))
    }));
    let file = match held? {
        (Some(row), _) => return Ok((row.open().map_err(dbrt::Error::Io)?, None)),
        (None, Some(file)) => file,
        (None, None) => return Err(None),
    };
    let mut bytes = Vec::with_capacity(file.size.max(0) as usize);
    match file.open().and_then(|mut f| f.read_to_end(&mut bytes)) {
        Ok(_) => found(marked(lang, &bytes)),
        // Deleted since.
        Err(e) if e.kind() == io::ErrorKind::NotFound => Err(None),
        Err(e) => Err(Some(dbrt::Error::Io(e))),
    }
}

fn marked(lang: Lang, file: &[u8]) -> Kinds {
    let kinds = match mark(lang, file, Limits::of(file.len())) {
        Ok(marks) => Kinds::Marked(marks),
        Err(plain) => Kinds::Plain(plain),
    };
    if file.len() > SMALL || matches!(kinds, Kinds::Plain(_)) {
        give_back();
    }
    kinds
}

/// Gives the system back what a parse has freed. glibc keeps it, in each heap of its own
/// (`main.rs`'s `share_memory`): after a few large files that's more than any one of them takes.
fn give_back() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: it only looks through the heaps, each under its lock.
    unsafe {
        libc::malloc_trim(0);
    }
}

/// Stores `one`, once its file is, with whatever else of the repo finishes meanwhile.
async fn store(app: App, one: Finished, gate: Option<watch::Receiver<bool>>) {
    let pool = &app.repo_store().kinds;
    let repo = one.key.0;
    if let Some(mut gate) = gate
        && gate.wait_for(|open| *open).await.is_err()
    {
        pool.with(|s| s.coming.remove(&one.key));
        return;
    }
    let first = pool.with(|s| {
        s.finished.entry(repo).or_default().push(one);
        s.storing.insert(repo)
    });
    if !first {
        return;
    }
    loop {
        let some = pool.with(|s| {
            let some = s.finished.remove(&repo);
            if some.is_none() {
                s.storing.remove(&repo);
            }
            some
        });
        let Some(some) = some else { return };
        let keys: Vec<Key> = some.iter().map(|f| f.key).collect();
        let of = app.clone();
        let wrote = app
            .repo_store()
            .stores
            .write(repo, Caller::Sweep, move |tx| {
                // None of a repo whose code may not be kept any more.
                for f in some.iter().filter(|f| f.job.allowed(&of)) {
                    let (_, sha, lang) = &f.key;
                    let Row {
                        plain,
                        kinds,
                        definitions,
                    } = &f.row;
                    q::put_kinds(tx, sha, lang.name(), VERSION, *plain, kinds, definitions)?;
                }
                Ok(())
            });
        if let Err(e) = wrote.await
            && !matches!(e, dbrt::Error::Sealed | dbrt::Error::Deleted)
        {
            eprintln!("repo store: storing the kinds of repo {repo}'s files: {e}");
        }
        pool.with(|s| {
            for key in &keys {
                s.coming.remove(key);
            }
        });
    }
}

/// Has the kinds of those of `files` worked out that are here and have none of this version. Nothing
/// waits for them.
pub(super) async fn ahead(
    app: &App,
    job: &Job,
    files: impl IntoIterator<Item = (Pair, Langs)>,
) -> Result<(), Failed> {
    let repo = job.target.repo;
    let wants: HashSet<(Sha, Lang)> = files
        .into_iter()
        .flat_map(|(pair, langs)| langs.with(pair))
        .collect();
    let missing = app.repo_store().stores.read(repo, Caller::Sweep, move |c| {
        let mut missing = Vec::new();
        for (sha, lang) in wants {
            let held = q::kinds_of(c, &sha, lang.name())?;
            if let Some(f) = held.filter(|f| f.version != Some(VERSION) && !too_large(f.size)) {
                missing.push((sha, lang, f.size));
            }
        }
        Ok(missing)
    });
    let work = |(sha, lang, size)| Work {
        key: (repo, sha, lang),
        job: job.clone(),
        size,
        reader: false,
        from: From::Store,
    };
    ask(app, missing.await?.into_iter().map(work).collect());
    Ok(())
}

/// Says that the files [`in_hand`] got are in the store. Dropped without, they never will be.
pub(super) struct Gate(watch::Sender<bool>);

impl Gate {
    pub fn open(self) {
        self.0.send_replace(true);
    }
}

/// Starts on the files of `pair`, which someone waits for, while they're being stored.
pub(super) fn in_hand(
    app: &App,
    job: &Job,
    files: &[(Sha, Bytes)],
    (pair, langs): (Pair, Langs),
) -> Gate {
    let (gate, opens) = watch::channel(false);
    let work = |(sha, lang)| {
        let (_, bytes) = files.iter().find(|f| f.0 == sha)?;
        (!too_large(bytes.len() as i64)).then(|| Work {
            key: (job.target.repo, sha, lang),
            job: job.clone(),
            size: bytes.len() as i64,
            reader: true,
            from: From::Hand(bytes.clone(), opens.clone()),
        })
    };
    ask(app, langs.with(pair).filter_map(work).collect());
    Gate(gate)
}

/// The kinds of blobs, each `None` if beghu couldn't read the file.
type Came = Vec<Option<Arc<Kinds>>>;

/// Waits for the kinds of `files`, blobs the store holds, each with its size, none too large; no longer than `until`:
/// `None` then, and they're ready later.
pub(super) async fn wait(
    app: &App,
    job: &Job,
    files: Vec<(Sha, Lang, i64)>,
    until: Option<Instant>,
) -> Option<Came> {
    let work = |(sha, lang, size)| Work {
        key: (job.target.repo, sha, lang),
        job: job.clone(),
        size,
        reader: true,
        from: From::Store,
    };
    let coming = ask(app, files.into_iter().map(work).collect());
    let all = async {
        let mut out = Vec::new();
        for mut one in coming {
            let done = one.wait_for(Option::is_some).await;
            out.push(done.ok().and_then(|k| k.clone()).flatten());
        }
        out
    };
    match until {
        Some(until) => tokio::time::timeout_at(until, all).await.ok(),
        None => Some(all.await),
    }
}
