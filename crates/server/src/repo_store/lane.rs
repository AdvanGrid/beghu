//! Whose turn it is to ask a repo's git. GitHub recommends at most 15 git reads a second of one
//! repo (docs.github.com, "Repository limits"), and more than about four at once gain nothing
//! (docs/research/diff-on-selection.md). Who goes next is decided when a place frees up, not when it was
//! asked for: a file someone opened, then the PR selected last, then the others selected, then the newest-updated. What was
//! asked for a selection alone is dropped if nobody looks at that PR any more.

use super::RepoStore;
use crate::App;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

/// How many of a repo's requests are under way at once.
const AT_ONCE: usize = 4;
/// How many more there may be for files someone opened, who waits for them.
const FOR_READERS: usize = 4;

/// Who asks: a PR, or the repo's history, which everything waits for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Who {
    pub repo: i64,
    /// 0: the repo itself.
    pub number: i64,
    pub updated_at: i64,
    /// Only worth asking while the PR is the one someone looks at.
    pub for_selection: bool,
    /// Someone opened the file it's for.
    pub reader: bool,
}

#[derive(Default)]
pub(super) struct Lanes(Mutex<HashMap<i64, Lane>>);

#[derive(Default)]
struct Lane {
    running: usize,
    waiting: Vec<(Who, oneshot::Sender<Option<Turn>>)>,
    /// When the last requests went, the oldest first.
    went: VecDeque<Instant>,
    /// Something looks again once the second is over.
    timed: bool,
}

/// A place among a repo's requests, until it's dropped.
pub(super) struct Turn {
    app: App,
    repo: i64,
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.app.repo_store().code.lanes.with(|lanes| {
            if let Some(l) = lanes.get_mut(&self.repo) {
                l.running -= 1;
            }
        });
        go_on(&self.app, self.repo);
    }
}

impl Lanes {
    fn with<T>(&self, f: impl FnOnce(&mut HashMap<i64, Lane>) -> T) -> T {
        f(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// Which of two goes first: the greater.
fn rank(store: &RepoStore, w: &Who) -> (bool, bool, Option<u64>, i64) {
    let selected = store.looked_at(w.repo, w.number);
    (w.reader, w.number == 0, selected, w.updated_at)
}

/// Waits for `who`'s turn; `None` if what it was for is over.
pub(super) async fn turn(app: &App, who: Who) -> Option<Turn> {
    let (tx, rx) = oneshot::channel();
    app.repo_store()
        .code
        .lanes
        .with(|lanes| lanes.entry(who.repo).or_default().waiting.push((who, tx)));
    go_on(app, who.repo);
    rx.await.ok().flatten()
}

/// Gives the repo's free places to who's first in line.
fn go_on(app: &App, repo: i64) {
    let store = app.repo_store();
    let per_second = store.cfg.git_per_second;
    // Places nobody took after all: given back once the lanes are let go of.
    let mut back = Vec::new();
    let again = store.code.lanes.with(|lanes| {
        let l = lanes.get_mut(&repo)?;
        let over = |w: &Who| w.for_selection && store.looked_at(w.repo, w.number).is_none();
        for at in (0..l.waiting.len()).rev() {
            if over(&l.waiting[at].0) {
                drop(l.waiting.swap_remove(at).1.send(None));
            }
        }
        l.waiting.retain(|(_, tx)| !tx.is_closed());
        let first = |l: &Lane| {
            let first = (0..l.waiting.len()).max_by_key(|at| rank(store, &l.waiting[*at].0))?;
            let places = match l.waiting[first].0.reader {
                true => AT_ONCE + FOR_READERS,
                false => AT_ONCE,
            };
            (l.running < places).then_some(first)
        };
        while let Some(first) = first(l) {
            let now = Instant::now();
            l.went.retain(|at| now - *at < Duration::from_secs(1));
            if let Some(most) = per_second
                && l.went.len() >= most as usize
            {
                if std::mem::replace(&mut l.timed, true) {
                    return None;
                }
                return Some(Duration::from_secs(1) - (now - l.went[0]));
            }
            let (_, tx) = l.waiting.swap_remove(first);
            l.running += 1;
            l.went.push_back(now);
            let turn = Turn {
                app: app.clone(),
                repo,
            };
            // A place given to someone who's gone comes back.
            back.extend(tx.send(Some(turn)).err().flatten());
        }
        None
    });
    drop(back);
    if let Some(wait) = again {
        app.spawn(move |app| async move {
            tokio::time::sleep(wait).await;
            app.repo_store().code.lanes.with(|lanes| {
                if let Some(l) = lanes.get_mut(&repo) {
                    l.timed = false;
                }
            });
            go_on(&app, repo);
        });
    }
}
