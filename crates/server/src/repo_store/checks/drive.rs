//! When a repo's checks are read. One task per repo makes its reads, one after another, each of
//! several PRs; it's there while anything waits. Why a PR's are read ([`Why`]) says when:
//!
//! - **Asked**: someone selected the PR, or has it open as it gets a new head or closes. At once, and
//!   alone, whatever else waits and however little quota is left.
//! - **Heard**: a webhook said something of them, and what webhooks don't carry is to be read. One
//!   read takes everything that waits, [`crate::config::RepoStoreConfig::checks_settle`] after the
//!   first delivery no read has covered, and the next comes no sooner than that after it. So however
//!   many PRs run, and whichever is open, a repo takes one every five seconds while deliveries come
//!   and one after the last: a run of 73 over 27 seconds takes six. Only what's past [`PULLS`] waits
//!   for the next one.
//! - **Ahead**: nothing says they changed, or nobody waits: what the store has none of, what the
//!   nightly sweep found different, and every [`crate::config::RepoStoreConfig::checks_every`] the
//!   unfinished checks of the PRs that are open ([`watch`]). At once in a quiet repo. While
//!   deliveries come, with the reads they cause.
//!
//! The last two are made only while more than a fifth of the installation's hour is left.
//!
//! A read that fails is made again after the waits every read of a PR has, five attempts in all, and
//! whoever has the PR selected sees them.

use super::super::read::tell_failed;
use super::super::{Source, Target};
use super::read::{self, Failed};
use crate::App;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

/// How many PRs a read after webhooks asks for: GitHub takes 2.6 s over them, which is over before
/// the next (docs/research/github-check-webhooks.md).
const PULLS: usize = 40;
/// How many any other read asks for, and one that's made again: GitHub takes a second.
const FEW: usize = 10;

/// The repos with checks to read.
#[derive(Default)]
pub(crate) struct Lines(Mutex<HashMap<i64, Line>>);

#[derive(Default)]
struct Line {
    due: HashMap<i64, Due>,
    /// When its last read after webhooks began.
    began: Option<Instant>,
    /// When the last read of each PR's head began, Unix ms, for a minute.
    read: HashMap<i64, i64>,
    driven: bool,
    changed: Arc<Notify>,
}

/// What of a PR is to be read: its head's checks, or only its other commits'. The first brings the
/// second with it.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(super) enum What {
    Commits,
    Head,
}

/// Why it's read, the most pressing last.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(super) enum Why {
    Ahead,
    Heard,
    Asked,
}

#[derive(Clone)]
pub(super) struct Due {
    pub target: Target,
    pub what: What,
    pub why: Why,
    at: Instant,
    /// How many attempts failed.
    tries: u32,
}

impl Due {
    fn new(target: Target, what: What, why: Why, at: Instant) -> Due {
        let tries = 0;
        Due {
            target,
            what,
            why,
            at,
            tries,
        }
    }

    /// `new` is to be read too: one read does for both.
    fn join(&mut self, new: Due) {
        let sooner = match (self.tries, new.tries) {
            // What's more pressing says when.
            (0, 0) if self.why != new.why => new.why > self.why,
            // And what just happened is a reason to ask now, however often it failed.
            _ => new.at <= self.at,
        };
        if sooner {
            (self.at, self.tries) = (new.at, new.tries);
        }
        self.what = self.what.max(new.what);
        self.why = self.why.max(new.why);
        self.target = new.target;
    }
}

enum Next {
    Read(Vec<Due>),
    Wait(Instant, Arc<Notify>),
    Done,
}

impl Lines {
    fn with<T>(&self, f: impl FnOnce(&mut HashMap<i64, Line>) -> T) -> T {
        f(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// Whether the PR's are to be read already.
    fn waits(&self, repo: i64, number: i64) -> bool {
        self.with(|lines| {
            let line = lines.get(&repo);
            line.is_some_and(|l| l.due.contains_key(&number))
        })
    }
}

impl Line {
    fn first(&self, why: Why) -> Option<Instant> {
        let of = self.due.values().filter(|d| d.why == why);
        of.map(|d| d.at).min()
    }

    fn next(&mut self, settle: Duration) -> Next {
        let now = Instant::now();
        let asked = self.first(Why::Asked);
        if asked.is_some_and(|at| at <= now) {
            return Next::Read(self.take(FEW, |d| d.why == Why::Asked && d.at <= now));
        }
        // What's read ahead goes with the next read after webhooks, if there's one coming, and never
        // just after the last.
        let (heard, ahead) = (self.first(Why::Heard), self.first(Why::Ahead));
        let coming = heard.filter(|at| *at <= now + settle);
        let turn = coming.or(heard.into_iter().chain(ahead).min());
        let turn = turn.map(|at| self.began.map_or(at, |began| at.max(began + settle)));
        match asked.into_iter().chain(turn).min() {
            None => return Next::Done,
            Some(at) if at > now => return Next::Wait(at, self.changed.clone()),
            Some(_) => {}
        }
        // What would come next anyway goes with it, but for what waits after a failure.
        let may = |d: &Due| d.at <= now || d.tries == 0 && d.at <= now + settle;
        let ready = |d: &Due| d.why != Why::Asked && may(d);
        let mut many = coming.is_some();
        many &= !self.due.values().any(|d| ready(d) && d.tries > 0);
        let batch = self.take(if many { PULLS } else { FEW }, ready);
        if batch.iter().any(|d| d.why == Why::Heard) {
            self.began = Some(now);
        }
        Next::Read(batch)
    }

    /// Takes the first `most` that are `ready`: those webhooks said something of, then the ones that
    /// wait longest.
    fn take(&mut self, most: usize, ready: impl Fn(&Due) -> bool) -> Vec<Due> {
        let mut all: Vec<_> = self
            .due
            .iter()
            .filter(|(_, d)| ready(d))
            .map(|(n, d)| (d.why == Why::Ahead, d.at, *n))
            .collect();
        all.sort();
        all.truncate(most);
        let taken: Vec<_> = all
            .iter()
            .filter_map(|(_, _, n)| self.due.remove(n))
            .collect();
        let now = crate::now_ms();
        self.read.retain(|_, began| now - *began < 60_000);
        let heads = taken.iter().filter(|d| d.what == What::Head);
        self.read.extend(heads.map(|d| (d.target.number, now)));
        taken
    }
}

/// Queues reads of PRs of one repo, all at once, so that one read can take them.
fn add(app: &App, all: impl IntoIterator<Item = Due>) {
    let mut all = all.into_iter().peekable();
    let Some(repo) = all.peek().map(|d| d.target.repo) else {
        return;
    };
    let start = app.repo_store().checks.with(|lines| {
        let line = lines.entry(repo).or_default();
        for due in all {
            match line.due.get_mut(&due.target.number) {
                Some(d) => d.join(due),
                None => drop(line.due.insert(due.target.number, due)),
            }
        }
        line.changed.notify_one();
        !std::mem::replace(&mut line.driven, true)
    });
    if start {
        app.spawn(move |app| drive(app, repo));
    }
}

/// Whether a tab shows the PR now.
fn open(app: &App, repo: i64, number: i64) -> bool {
    app.hub().open_pulls().contains(&(repo, number))
}

/// Someone selected the PR: its checks are read now.
pub(in super::super) fn now(app: &App, target: Target) {
    add(
        app,
        [Due::new(target, What::Head, Why::Asked, Instant::now())],
    );
}

/// The PR's totals and files were just read: its checks come after, if it has others now (`anew`) or
/// its checks weren't read yet.
pub(in super::super) async fn follow(app: &App, target: Target, anew: bool, selected: bool) {
    let s = app.repo_store();
    let (repo, number) = (target.repo, target.number);
    if !anew {
        let read = s.stores.read(repo, mirror_db::Caller::Sweep, move |c| {
            repo_db::q::checks_read(c, number)
        });
        if s.checks.waits(repo, number) || !matches!(read.await, Ok(None)) {
            return;
        }
    }
    match selected || open(app, repo, number) {
        true => now(app, target),
        false => ahead(app, target, What::Head),
    }
}

/// Reads them in their turn, while there's quota enough.
pub(super) fn ahead(app: &App, target: Target, what: What) {
    add(app, [Due::new(target, what, Why::Ahead, Instant::now())]);
}

/// A delivery that came at `received` (Unix ms) said something of them: they're read once it has all
/// had a moment to come. A read of the PR's head that began since has it: a busy disk can take
/// seconds to keep what a delivery says, and that's no reason for another read.
pub(super) fn settle(app: &App, target: Target, what: What, received: i64) {
    let s = app.repo_store();
    let has = |l: &Line| {
        l.read
            .get(&target.number)
            .is_some_and(|began| *began > received)
    };
    let covered = |lines: &mut HashMap<i64, Line>| lines.get(&target.repo).is_some_and(has);
    if what == What::Head && s.checks.with(covered) {
        return;
    }
    let at = Instant::now() + s.cfg.checks_settle;
    add(app, [Due::new(target, what, Why::Heard, at)]);
}

async fn drive(app: App, repo: i64) {
    let s = app.repo_store();
    /// The next to ask for anything starts another, however this one ends.
    struct Driven<'a>(&'a Lines, i64);
    impl Drop for Driven<'_> {
        fn drop(&mut self) {
            self.0.with(|lines| {
                if let Some(line) = lines.get_mut(&self.1) {
                    line.driven = false;
                }
            });
        }
    }
    let driven = Driven(&s.checks, repo);
    loop {
        let next = s.checks.with(|lines| {
            let line = lines.entry(repo).or_default();
            let next = line.next(s.cfg.checks_settle);
            if matches!(next, Next::Done) {
                // Under the lock: whoever adds something after this starts another.
                line.driven = false;
            }
            next
        });
        match next {
            // It's said already, and another may have started since.
            Next::Done => return std::mem::forget(driven),
            Next::Wait(at, changed) => {
                tokio::select! {
                    () = tokio::time::sleep_until(at.into()) => {}
                    () = changed.notified() => {}
                }
            }
            Next::Read(batch) => run(&app, batch).await,
        }
    }
}

/// Reads a batch, and puts back what's to be read again.
async fn run(app: &App, batch: Vec<Due>) {
    let s = app.repo_store();
    let Some(installation) = batch.first().map(|d| d.target.installation) else {
        return;
    };
    let later = |batch: Vec<Due>, wait: Duration| {
        let at = Instant::now() + wait;
        add(app, batch.into_iter().map(|d| Due { at, ..d }));
    };
    let budget = app.reconcile().budget(installation);
    if let Some(wait) = budget.paused() {
        return later(batch, wait);
    }
    let low = budget
        .graphql
        .is_some_and(|q| q.low() && q.reset > crate::now());
    let may = |d: &Due| d.why == Why::Asked || !low;
    let (batch, held): (Vec<_>, Vec<_>) = batch.into_iter().partition(may);
    if !held.is_empty() {
        later(held, s.cfg.quota_check_every);
        // It costs nothing, and says when there's quota again.
        crate::reconcile::read_budget(app, installation).await;
    }
    if batch.is_empty() {
        return;
    }
    let done = match read::batch(app, &batch).await {
        Ok(done) => done,
        Err(Failed::Over) => return,
        Err(Failed::Again { why, wait }) => {
            for d in batch {
                retry(app, d, wait, &why);
            }
            return;
        }
    };
    for d in batch {
        let t = &d.target;
        s.set_failing((t.repo, t.number, Source::Checks), None);
        if done.moved.contains(&t.number) {
            moved(app, d);
        } else if let Some((_, wait)) = done.later.iter().find(|(n, _)| *n == t.number) {
            // Nobody asked for this one.
            let why = Why::Heard;
            later(vec![Due { why, ..d }], *wait);
        } else if done.commits.contains(&t.number) {
            ahead(app, d.target, What::Commits);
        }
    }
}

/// GitHub has the PR at another head than the store: a push whose webhook is on its way, or never
/// came. The PR is read, and its checks after that, or once more here if the store was right.
fn moved(app: &App, d: Due) {
    let s = app.repo_store();
    if d.tries == 0 {
        match d.why == Why::Asked {
            true => s.queue.selected(app, d.target.clone()),
            false => s.queue.ahead(app, d.target.clone(), 0, None),
        }
    }
    if let Some(wait) = s.cfg.retry_waits.get(d.tries as usize) {
        let (at, tries) = (Instant::now() + *wait, d.tries + 1);
        add(app, [Due { at, tries, ..d }]);
    }
}

/// The next attempt at a PR's read, unless that was the last.
fn retry(app: &App, d: Due, least: Option<Duration>, why: &str) {
    let waits = &app.repo_store().cfg.retry_waits;
    let of = waits.len() as u32 + 1;
    let t = d.target.clone();
    let wait = waits
        .get(d.tries as usize)
        .map(|w| least.map_or(*w, |least| least.max(*w)));
    eprintln!(
        "repo store: reading the checks of {}/{}#{} failed ({} of {of}): {why}",
        t.owner,
        t.name,
        t.number,
        d.tries + 1
    );
    tell_failed(app, &t, Source::Checks, (d.tries + 2).min(of), of, wait);
    if let Some(wait) = wait {
        let (at, tries) = (Instant::now() + wait, d.tries + 1);
        add(app, [Due { at, tries, ..d }]);
    }
}

/// While a PR with unfinished checks is open, they're read every so often: GitHub doesn't say when a
/// check of another App starts, nor one of its own without the Actions permission. A repo's open PRs
/// are read together.
pub(in super::super) async fn watch(app: App) {
    let s = app.repo_store();
    let every = s.cfg.checks_every;
    // When each was last asked for here: a read that fails isn't asked for again at once.
    let mut asked: HashMap<(i64, i64), Instant> = HashMap::new();
    loop {
        tokio::time::sleep(every / 10).await;
        asked.retain(|_, at| at.elapsed() < every);
        let mut repos: HashMap<i64, Vec<i64>> = HashMap::new();
        for (repo, number) in app.hub().open_pulls() {
            if !s.checks.waits(repo, number) {
                repos.entry(repo).or_default().push(number);
            }
        }
        for (repo, numbers) in repos {
            let unfinished = s.stores.read(repo, mirror_db::Caller::Sweep, move |c| {
                let mut out = Vec::new();
                for number in numbers {
                    let open = repo_db::q::pull(c, number)?.is_some_and(|p| p.closed_at.is_none());
                    if open && super::unfinished(c, number)? {
                        out.push((number, repo_db::q::checks_read(c, number)?.unwrap_or(0)));
                    }
                }
                Ok(out)
            });
            let unfinished = unfinished.await.unwrap_or_default();
            let old = crate::now_ms() - every.as_millis() as i64;
            let due = |(n, read): &(i64, i64)| *read <= old && !asked.contains_key(&(repo, *n));
            if !unfinished.iter().any(due) {
                continue;
            }
            let Some(t) = super::super::repo_target(&app, repo).await else {
                continue;
            };
            let at = Instant::now();
            add(
                &app,
                unfinished.iter().map(|(number, _)| {
                    let (number, t) = (*number, t.clone());
                    Due::new(Target { number, ..t }, What::Head, Why::Ahead, at)
                }),
            );
            asked.extend(unfinished.iter().map(|(n, _)| ((repo, *n), at)));
        }
    }
}
