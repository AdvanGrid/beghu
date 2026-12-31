//! A repo's history: every commit its PRs' base branches and heads reach, fetched once and topped
//! up on every push. In memory it's a [`Graph`], read from the store when it's first needed and
//! let go of hourly; one at a time works on it, so a repo's commits are never fetched twice at
//! once.

use super::code::{self, Failed, Job, Priority, hex, oid};
use super::graph::Graph;
use crate::App;
use git_fetch::{Commit, Error, Fetch, Kind, Oid, parse_commit};
use mirror_db::Caller;
use repo_db::{Connection, QueryResult, q};
use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex};
use tokio::sync::{Mutex as Lock, OwnedMutexGuard};

/// The most commits a PR's list has: its newest. GitHub's own stops at 250.
const MOST_COMMITS: usize = 10_000;
/// Where the branches are asked for.
const HEADS: &str = "refs/heads/";

#[derive(Default)]
pub(super) struct Histories(Mutex<HashMap<i64, Arc<Lock<Option<History>>>>>);

/// What's known of a repo's history.
pub(super) struct History {
    pub graph: Graph,
    /// Where each base branch is.
    pub branches: HashMap<String, Oid>,
}

type Held = OwnedMutexGuard<Option<History>>;

impl Histories {
    fn of(&self, repo: i64) -> Arc<Lock<Option<History>>> {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        all.entry(repo).or_default().clone()
    }

    /// Lets go of the ones nobody is using.
    pub fn rest(&self) {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        all.retain(|_, h| Arc::strong_count(h) > 1);
    }

    /// Forgets repo `repo`'s, once whoever is at it is done.
    pub async fn forget(&self, repo: i64) {
        *self.of(repo).lock_owned().await = None;
    }
}

fn load(c: &Connection) -> QueryResult<(Vec<(Oid, Vec<Oid>, i64)>, HashMap<String, Oid>)> {
    let commits = q::commit_graph(c)?.into_iter().filter_map(|r| {
        let parents = r.parents.chunks(20).filter_map(Oid::from_bytes).collect();
        Some((Oid::from_bytes(&r.sha)?, parents, r.committed_at))
    });
    let commits = commits.collect();
    let branches = q::branches(c)?.into_iter();
    let branches = branches.filter_map(|b| Some((b.name, Oid::from_bytes(&b.sha)?)));
    Ok((commits, branches.collect()))
}

/// The repo's history, with `heads` and every base branch in it: what of them isn't there is
/// fetched, with every other open PR's head while it's at it. With `again`, the branches are
/// asked where they are now. A head git doesn't have is left out.
pub(super) async fn reach(
    app: &App,
    job: &Job,
    heads: &[Oid],
    base: Option<&str>,
    again: bool,
) -> Result<OwnedHistory, Failed> {
    let s = app.repo_store();
    let repo = job.target.repo;
    let mut held = s.code.histories.of(repo).lock_owned().await;
    if held.is_none() {
        let (commits, branches) = s.stores.read(repo, Caller::Sweep, load).await?;
        let mut graph = Graph::default();
        if graph.add(&commits).is_err() {
            return Err(Failed::again("the stored history isn't whole"));
        }
        *held = Some(History { graph, branches });
    }
    let h = held.as_mut().expect("just loaded");
    let known = base.is_none_or(|b| h.branches.contains_key(b));
    if known && !again && heads.iter().all(|id| h.graph.has(id)) {
        return Ok(OwnedHistory(held));
    }
    let open = s
        .stores
        .read(repo, Caller::Sweep, |c| q::open_code(c, 0))
        .await?;
    let mut tips = h.branches.clone();
    if !known || again {
        let mut names: BTreeSet<&str> = open.iter().map(|p| &*p.base_ref).collect();
        names.extend(base);
        // `HEAD` is the default branch, which most PRs go to: the history starts with it.
        let mut prefixes = vec!["HEAD".to_owned()];
        prefixes.extend(names.iter().map(|n| format!("{HEADS}{n}")));
        let refs = code::ask(app, job, Priority::History, |git| {
            let prefixes = &prefixes;
            async move { git.refs(prefixes).await }
        })
        .await?;
        for r in refs {
            let of = r.target.as_ref().filter(|_| r.name == "HEAD");
            let name = of.unwrap_or(&r.name).strip_prefix(HEADS);
            // A prefix finds longer names too.
            if let Some(name) = name.filter(|n| of.is_some() || names.contains(n)) {
                tips.insert(name.to_owned(), r.id);
            }
        }
    }
    let mut wants: BTreeSet<Oid> = heads.iter().copied().collect();
    wants.extend(tips.values());
    wants.extend(open.iter().filter_map(|p| oid(&p.head_sha)));
    wants.retain(|id| !h.graph.has(id));
    let mut came = Vec::new();
    let mut haves = h.graph.tips();
    while !wants.is_empty() {
        let fetch = &Fetch::history(wants.iter().copied().collect(), haves.clone());
        let got = code::ask(app, job, Priority::History, |git| async move {
            let mut came: Vec<(Oid, Commit)> = Vec::new();
            let mut bad = None;
            git.fetch(fetch, |o| {
                if o.kind == Kind::Commit {
                    match parse_commit(&o.data) {
                        Ok(c) => came.push((o.id, c)),
                        Err(e) => bad = Some(e),
                    }
                }
            })
            .await?;
            bad.map_or(Ok(came), Err)
        });
        let got = match got.await {
            Ok(got) => got,
            Err(Failed::Git(Error::Missing(id))) if wants.remove(&id) => continue,
            Err(e) => return Err(e),
        };
        let new: Vec<_> = got
            .iter()
            .map(|(id, c)| (*id, c.parents.clone(), c.committed_at))
            .collect();
        if h.graph.add(&new).is_ok() {
            came = got;
            break;
        }
        if haves.is_empty() {
            return Err(Failed::again("git sent a history with holes in it"));
        }
        // Something it was told is here isn't, or isn't there any more: all of it, then.
        haves.clear();
    }
    let changed = tips.iter().filter(|(n, id)| h.branches.get(*n) != Some(id));
    let moved: Vec<(String, Oid)> = changed
        .filter(|(_, id)| h.graph.has(id))
        .map(|(n, id)| (n.clone(), *id))
        .collect();
    if came.is_empty() && moved.is_empty() {
        return Ok(OwnedHistory(held));
    }
    let kept = {
        let moved = moved.clone();
        code::write(app, &job.target, move |tx| {
            for (id, c) in &came {
                let parents: Vec<u8> = c.parents.iter().flat_map(|p| p.0).collect();
                let (at, authored) = (c.committed_at, c.authored_at);
                q::put_commit(tx, &id.0, &parents, at, authored, &c.author, &c.message)?;
            }
            for (name, id) in &moved {
                q::put_branch(tx, name, &id.0)?;
            }
            Ok(())
        })
        .await
    };
    if let Err(e) = kept {
        // The store hasn't what the graph has: it's read again.
        *held = None;
        return Err(e);
    }
    held.as_mut().expect("still held").branches.extend(moved);
    Ok(OwnedHistory(held))
}

/// A repo's history, held.
pub(super) struct OwnedHistory(Held);

impl std::ops::Deref for OwnedHistory {
    type Target = History;
    fn deref(&self) -> &History {
        self.0.as_ref().expect("held with its history")
    }
}

/// `own` as a PR lists them: its newest [`MOST_COMMITS`], oldest first.
pub(super) fn list(c: &Connection, own: &[Oid]) -> QueryResult<Vec<q::CommitsRow>> {
    let mut out = Vec::new();
    for id in &own[own.len().saturating_sub(MOST_COMMITS)..] {
        if let Some(k) = q::commit(c, &id.0)? {
            out.push(q::CommitsRow {
                sha: hex(id),
                message: k.message,
                author_name: k.author_name,
                author_login: k.author_login,
                authored_at: k.authored_at,
                additions: k.additions,
                deletions: k.deletions,
            });
        }
    }
    Ok(out)
}
