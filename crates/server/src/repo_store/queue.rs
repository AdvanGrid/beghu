//! The line of PRs to read, one per installation, since GitHub's quota is the installation's.
//!
//! A PR someone selected goes first, whatever quota is left. The rest are read ahead: the
//! newest-updated first, [`AHEAD_AT_ONCE`] at a time, and only while more than a fifth of the
//! installation's hour is left and GitHub hasn't asked it to wait. One read of a PR runs at a
//! time; what comes for it meanwhile runs once after.

use super::read::{self, Facts, Target, Want};
use crate::App;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

/// How many PRs of an installation are read ahead at once.
const AHEAD_AT_ONCE: usize = 4;
/// How many selected ones are, beside those.
const SELECTED_AT_ONCE: usize = 8;

/// A PR: its repo's id and its number.
type Key = (i64, i64);

#[derive(Default)]
pub(super) struct Queue(Mutex<HashMap<i64, Line>>);

/// An installation's line. It's there while anything waits or runs, with one task driving it.
#[derive(Default)]
struct Line {
    selected: VecDeque<Key>,
    /// By when each was last updated.
    ahead: BTreeSet<(i64, Key)>,
    waiting: HashMap<Key, Waiting>,
    /// The PRs being read, and whether each was selected.
    running: HashMap<Key, bool>,
    /// The driver is told of whatever changes.
    changed: Arc<Notify>,
}

struct Waiting {
    target: Target,
    updated_at: i64,
    want: Want,
}

/// What the driver does next.
enum Next {
    Read(Target, Box<Want>),
    /// A PR waits to be read ahead; whether the quota lets it is to be seen.
    Ahead,
    Wait,
    Done,
}

impl Line {
    fn next(&mut self, ahead_may_run: bool) -> Next {
        let busy = |selected: bool| self.running.values().filter(|s| **s == selected).count();
        let free = |k: &Key| !self.running.contains_key(k);
        if busy(true) < SELECTED_AT_ONCE
            && let Some(at) = self.selected.iter().position(free)
            && let Some(key) = self.selected.remove(at)
        {
            return self.take(key, true);
        }
        if busy(false) < AHEAD_AT_ONCE
            && let Some(&(at, key)) = self.ahead.iter().rev().find(|(_, k)| free(k))
        {
            if !ahead_may_run {
                return Next::Ahead;
            }
            self.ahead.remove(&(at, key));
            return self.take(key, false);
        }
        match self.waiting.is_empty() && self.running.is_empty() {
            true => Next::Done,
            false => Next::Wait,
        }
    }

    fn take(&mut self, key: Key, selected: bool) -> Next {
        match self.waiting.remove(&key) {
            Some(w) => {
                self.running.insert(key, selected);
                Next::Read(w.target, Box::new(w.want))
            }
            None => Next::Wait,
        }
    }
}

impl Queue {
    fn with<T>(&self, f: impl FnOnce(&mut HashMap<i64, Line>) -> T) -> T {
        f(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// Reads PR `t`, updated at `updated_at`, when the quota lets it.
    pub fn ahead(&self, app: &App, t: Target, updated_at: i64, facts: Option<Facts>) {
        let want = Want {
            facts,
            updated_at,
            code: true,
            ..Want::default()
        };
        self.add(app, t, updated_at, want);
    }

    /// Reads PR `t`'s commits from GitHub's API: git doesn't bring them.
    pub fn commits(&self, app: &App, t: Target, updated_at: i64, selected: bool) {
        let want = Want {
            updated_at,
            selected,
            commits: true,
            ..Want::default()
        };
        self.add(app, t, updated_at, want);
    }

    /// Reads PR `t` before every other.
    pub fn selected(&self, app: &App, t: Target) {
        let want = Want {
            selected: true,
            code: true,
            ..Want::default()
        };
        self.add(app, t, 0, want);
    }

    fn add(&self, app: &App, t: Target, updated_at: i64, want: Want) {
        let (installation, key) = (t.installation, (t.repo, t.number));
        let drive = self.with(|lines| {
            let drive = !lines.contains_key(&installation);
            let line = lines.entry(installation).or_default();
            let selected = want.selected;
            let at = match line.waiting.get_mut(&key) {
                Some(w) => {
                    line.ahead.remove(&(w.updated_at, key));
                    w.updated_at = w.updated_at.max(updated_at);
                    // What GitHub says to a selection is newer than what it said before, so
                    // that read asks again.
                    w.want.facts = want.facts.or(w.want.facts.take()).filter(|_| !selected);
                    w.want.selected |= selected;
                    w.want.commits |= want.commits;
                    w.want.code |= want.code;
                    w.want.updated_at = w.updated_at;
                    w.target = t;
                    w.updated_at
                }
                None => {
                    let w = Waiting {
                        target: t,
                        updated_at,
                        want,
                    };
                    line.waiting.insert(key, w);
                    updated_at
                }
            };
            if selected {
                line.selected.retain(|k| *k != key);
                // The newest selection is what someone looks at now.
                line.selected.push_front(key);
            } else if !line.selected.contains(&key) {
                line.ahead.insert((at, key));
            }
            line.changed.notify_one();
            drive
        });
        if drive {
            app.spawn(move |app| drive_line(app, installation));
        }
    }
}

/// Drives an installation's line until it's empty.
async fn drive_line(app: App, installation: i64) {
    let queue = || &app.repo_store().queue;
    let mut paused = false;
    loop {
        let budget = app.reconcile().budget(installation);
        // A quota nobody has read since the start is asked for before anything spends it.
        let may_run = budget.core.is_some() && !budget.holds_off_core();
        let (next, changed) = queue().with(|lines| {
            let line = lines.entry(installation).or_default();
            let next = line.next(may_run);
            let changed = line.changed.clone();
            if matches!(next, Next::Done) {
                lines.remove(&installation);
            }
            (next, changed)
        });
        match next {
            Next::Done => return,
            Next::Wait => changed.notified().await,
            Next::Read(target, want) => {
                app.spawn(move |app| async move {
                    let key = (target.repo, target.number);
                    // The place in line is given back however the read ends.
                    let _done = Done {
                        app: app.clone(),
                        installation,
                        key,
                    };
                    read::run(&app, &target, *want).await;
                });
            }
            Next::Ahead => {
                if budget.core.is_none() && budget.paused().is_none() {
                    crate::reconcile::read_budget(&app, installation).await;
                    if app.reconcile().budget(installation).core.is_some() {
                        continue;
                    }
                } else if !paused {
                    eprintln!(
                        "repo store: installation {installation}: under a fifth of its quota left; reading ahead waits"
                    );
                    paused = true;
                }
                // `/rate_limit` costs nothing. A selection goes ahead meanwhile.
                let wait = app.repo_store().cfg.quota_check_every;
                tokio::select! {
                    () = changed.notified() => continue,
                    () = tokio::time::sleep(wait) => {}
                }
                if app.reconcile().budget(installation).paused().is_none() {
                    crate::reconcile::read_budget(&app, installation).await;
                }
                if !app.reconcile().budget(installation).holds_off_core() {
                    eprintln!("repo store: installation {installation}: reading ahead again");
                    paused = false;
                }
            }
        }
    }
}

struct Done {
    app: App,
    installation: i64,
    key: Key,
}

impl Drop for Done {
    fn drop(&mut self) {
        self.app.repo_store().queue.with(|lines| {
            if let Some(line) = lines.get_mut(&self.installation) {
                line.running.remove(&self.key);
                line.changed.notify_one();
            }
        });
    }
}
