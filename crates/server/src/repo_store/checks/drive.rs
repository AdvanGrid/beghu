//! When a repo's checks are read. One task per repo makes its reads, one after another, each of up to
//! [`PULLS`] PRs; it's there while anything waits.
//!
//! - **At once** ([`now`]): a PR someone selects, one that opened or has a new head, one that closed,
//!   and every [`crate::config::RepoStoreConfig::checks_every`] while someone looks at a PR with
//!   unfinished checks ([`watch`]).
//! - **Once things settle** ([`settle`]): what webhooks don't carry, whatever they're about. The first
//!   read comes [`crate::config::RepoStoreConfig::checks_settle`] after the first of them, the next
//!   that long after the last read began, and there's one after the last delivery: a run of 73 over 25
//!   seconds takes six.
//! - **Ahead** ([`ahead`]): what the store has none of, or the nightly sweep found different. Only
//!   while more than a fifth of the installation's hour is left.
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

/// How many PRs one read asks for: GitHub takes about a second over these, and 2.6 s over 40
/// (docs/research/github-check-webhooks.md).
const PULLS: usize = 10;

/// The repos with checks to read.
#[derive(Default)]
pub(crate) struct Lines(Mutex<HashMap<i64, Line>>);

#[derive(Default)]
struct Line {
    due: HashMap<i64, Due>,
    /// When its last read began.
    began: Option<Instant>,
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

#[derive(Clone)]
pub(super) struct Due {
    pub target: Target,
    pub what: What,
    at: Instant,
    /// Someone waits for it: a fifth of the quota left doesn't hold it up.
    pub wanted: bool,
    tries: u32,
}

enum Next {
    Read(Vec<Due>),
    Wait(Option<Instant>, Arc<Notify>),
    Done,
}

impl Lines {
    fn with<T>(&self, f: impl FnOnce(&mut HashMap<i64, Line>) -> T) -> T {
        f(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// When the PR's last read began, if its repo's line remembers.
    fn began(&self, repo: i64) -> Option<Instant> {
        self.with(|lines| lines.get(&repo)?.began)
    }
}

impl Line {
    fn next(&mut self, settle: Duration) -> Next {
        let now = Instant::now();
        let Some(first) = self.due.values().map(|d| d.at).min() else {
            return Next::Done;
        };
        if first > now {
            return Next::Wait(Some(first), self.changed.clone());
        }
        // What would come next anyway goes with it, but for what waits after a failure.
        let may = |d: &Due| d.at <= now || (d.tries == 0 && d.at <= now + settle);
        let mut ready: Vec<_> = self
            .due
            .iter()
            .filter(|(_, d)| may(d))
            .map(|(n, d)| (!d.wanted, d.at, *n))
            .collect();
        ready.sort();
        // Nobody waits for a batch of others.
        let wanted = ready.iter().take_while(|r| !r.0).count();
        ready.truncate(match wanted {
            0 => PULLS,
            n => n.min(PULLS),
        });
        self.began = Some(now);
        Next::Read(
            ready
                .iter()
                .filter_map(|(_, _, n)| self.due.remove(n))
                .collect(),
        )
    }
}

fn add(app: &App, due: Due) {
    let repo = due.target.repo;
    let start = app.repo_store().checks.with(|lines| {
        let line = lines.entry(repo).or_default();
        match line.due.get_mut(&due.target.number) {
            Some(d) => {
                // What just happened is a reason to ask now, however often it failed.
                if due.at <= d.at {
                    (d.at, d.tries) = (due.at, due.tries);
                }
                d.what = d.what.max(due.what);
                d.wanted |= due.wanted;
                d.target = due.target;
            }
            None => drop(line.due.insert(due.target.number, due)),
        }
        line.changed.notify_one();
        !std::mem::replace(&mut line.driven, true)
    });
    if start {
        app.spawn(move |app| drive(app, repo));
    }
}

fn due(target: Target, what: What, at: Instant, wanted: bool) -> Due {
    Due {
        target,
        what,
        at,
        wanted,
        tries: 0,
    }
}

/// Reads the PR's checks now.
pub(in super::super) fn now(app: &App, target: Target) {
    add(app, due(target, What::Head, Instant::now(), true));
}

/// The PR's totals and files were just read: its checks come after, if it has others now (`anew`) or
/// its checks weren't read yet.
pub(in super::super) async fn follow(app: &App, target: Target, anew: bool, wanted: bool) {
    let s = app.repo_store();
    let (repo, number) = (target.repo, target.number);
    if !anew {
        let read = s.stores.read(repo, mirror_db::Caller::Sweep, move |c| {
            repo_db::q::checks_read(c, number)
        });
        let waits = s.checks.with(|lines| {
            let line = lines.get(&repo);
            line.is_some_and(|l| l.due.contains_key(&number))
        });
        if waits || !matches!(read.await, Ok(None)) {
            return;
        }
    }
    let wanted = wanted || s.looked_at(repo, number).is_some();
    add(app, due(target, What::Head, Instant::now(), wanted));
}

/// Reads them in their turn, while there's quota enough.
pub(super) fn ahead(app: &App, target: Target, what: What) {
    add(app, due(target, what, Instant::now(), false));
}

/// A webhook said something of them: they're read once it has all had a moment to come.
pub(super) fn settle(app: &App, target: Target, what: What) {
    let s = app.repo_store();
    let (now, wait) = (Instant::now(), s.cfg.checks_settle);
    let after = s.checks.began(target.repo).map(|began| began + wait);
    let at = after.filter(|at| *at > now).unwrap_or(now + wait);
    let wanted = s.looked_at(target.repo, target.number).is_some();
    // One that waits for its moment already keeps it.
    let mut due = due(target, what, at, wanted);
    let kept = s.checks.with(|lines| {
        let d = lines.get(&due.target.repo)?.due.get(&due.target.number)?;
        (d.tries == 0).then_some(d.at)
    });
    due.at = kept.map_or(at, |kept| kept.min(at));
    add(app, due);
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
                let until = async {
                    match at {
                        Some(at) => tokio::time::sleep_until(at.into()).await,
                        None => std::future::pending().await,
                    }
                };
                tokio::select! {
                    () = until => {}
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
        for d in batch {
            let at = Instant::now() + wait;
            add(app, Due { at, ..d });
        }
    };
    let budget = app.reconcile().budget(installation);
    if let Some(wait) = budget.paused() {
        return later(batch, wait);
    }
    let low = budget
        .graphql
        .is_some_and(|q| q.low() && q.reset > crate::now());
    let (batch, held): (Vec<_>, Vec<_>) = batch.into_iter().partition(|d| d.wanted || !low);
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
            later(vec![d], *wait);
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
        match d.wanted {
            true => s.queue.selected(app, d.target.clone()),
            false => s.queue.ahead(app, d.target.clone(), 0, None),
        }
    }
    if let Some(wait) = s.cfg.retry_waits.get(d.tries as usize) {
        let (at, tries) = (Instant::now() + *wait, d.tries + 1);
        add(app, Due { at, tries, ..d });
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
        add(app, Due { at, tries, ..d });
    }
}

/// While someone looks at a PR with unfinished checks, they're read every so often: GitHub doesn't
/// say when a check of another App starts, nor one of its own without the Actions permission.
pub(in super::super) async fn watch(app: App) {
    let s = app.repo_store();
    let every = s.cfg.checks_every;
    // When each was last asked for here: a read that fails isn't asked for again at once.
    let mut asked: HashMap<(i64, i64), Instant> = HashMap::new();
    loop {
        tokio::time::sleep(every / 10).await;
        asked.retain(|_, at| at.elapsed() < every);
        for (repo, number) in s.looking_at(&app.hub().live_accounts()) {
            let waits = s.checks.with(|lines| {
                let line = lines.get(&repo);
                line.is_some_and(|l| l.due.contains_key(&number))
            });
            if waits || asked.contains_key(&(repo, number)) {
                continue;
            }
            let held = s.stores.read(repo, mirror_db::Caller::Sweep, move |c| {
                let read_at = repo_db::q::checks_read(c, number)?;
                let open = repo_db::q::pull(c, number)?.is_some_and(|p| p.closed_at.is_none());
                Ok((open && super::unfinished(c, number)?).then_some(read_at))
            });
            let Ok(Some(read_at)) = held.await else {
                continue;
            };
            let since = crate::now_ms() - read_at.unwrap_or(0);
            if since >= every.as_millis() as i64
                && let Some(t) = super::super::repo_target(&app, repo).await
            {
                asked.insert((repo, number), Instant::now());
                now(&app, Target { number, ..t });
            }
        }
    }
}
