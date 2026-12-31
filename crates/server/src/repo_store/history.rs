//! A repo's history: every commit its PRs' base branches and heads reach, fetched once and topped
//! up on every push. In memory it's a [`Graph`], read from the store when it's first needed and
//! let go of hourly; one at a time works on it, so a repo's commits are never fetched twice at
//! once.
//!
//! One answer brings nearly every history whole. One too long for that comes in parts, the newest
//! first, each stored as it comes ([`Partial`]), so a later attempt, or a later start, goes on where
//! this one stopped. Nothing uses a part before the last is here. A repo with more commits than
//! [`crate::config::RepoStoreConfig::longest_history`] goes without its history, and so without its
//! PRs' code, and the store remembers that.

use super::code::{self, Failed, Job, Priority, blocking, hex, oid};
use super::graph::{Dated, Graph};
use crate::App;
use git_fetch::{Commit, Error, Fetch, Kind, Oid, parse_commit};
use mirror_db::Caller;
use repo_db::{Connection, QueryResult, q};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tokio::sync::{Mutex as Lock, OwnedMutexGuard};

/// The most commits a PR's list has: its newest. GitHub's own stops at 250.
const MOST_COMMITS: usize = 10_000;
/// Where the branches are asked for.
const HEADS: &str = "refs/heads/";
/// How deep the first part of a long history goes, and how many commits a part starts from.
const DEEP: u32 = 5_000;
const FROM: usize = 1_000;

#[derive(Default)]
pub(super) struct Histories(Mutex<HashMap<i64, Arc<Lock<Option<History>>>>>);

/// What's known of a repo's history.
pub(super) struct History {
    pub graph: Graph,
    /// Where each base branch is.
    pub branches: HashMap<String, Oid>,
    partial: Partial,
    too_long: bool,
}

/// The commits that are here while something before them isn't.
#[derive(Default)]
struct Partial {
    commits: Vec<Dated>,
    here: HashSet<Oid>,
    /// The parents of theirs that aren't here.
    missing: BTreeSet<Oid>,
}

impl Partial {
    fn add(&mut self, graph: &Graph, commits: Vec<Dated>) {
        for c in commits {
            if graph.has(&c.0) || !self.here.insert(c.0) {
                continue;
            }
            self.missing.remove(&c.0);
            let lacks = |p: &&Oid| !graph.has(p) && !self.here.contains(p);
            let lacking: Vec<Oid> = c.1.iter().filter(lacks).copied().collect();
            self.missing.extend(lacking);
            self.commits.push(c);
        }
    }

    /// What's still to be asked for so that `wants` are here with everything before them.
    fn next(&self, graph: &Graph, wants: &BTreeSet<Oid>) -> Vec<Oid> {
        let wants = wants
            .iter()
            .filter(|id| !graph.has(id) && !self.here.contains(id));
        wants.chain(&self.missing).take(FROM).copied().collect()
    }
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

    /// Forgets repo `repo`'s, whose rows went: whoever asks from now on reads the store. Someone at
    /// it now goes on with what they had, and no longer than that.
    pub fn forget(&self, repo: i64) {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        all.remove(&repo);
    }
}

fn load(c: &Connection, longest: usize) -> QueryResult<History> {
    let mut graph = Graph::default();
    let mut partial = Partial::default();
    let too_long = q::too_long(c, longest as i64)?;
    if !too_long {
        let commits = q::commit_graph(c)?.into_iter().filter_map(|r| {
            let parents = r.parents.chunks(20).filter_map(Oid::from_bytes).collect();
            Some((Oid::from_bytes(&r.sha)?, parents, r.committed_at))
        });
        let rest = graph.add(commits.collect());
        partial.add(&graph, rest);
    }
    let branches = q::branches(c)?.into_iter();
    let branches = branches.filter_map(|b| Some((b.name, Oid::from_bytes(&b.sha)?)));
    Ok(History {
        graph,
        branches: branches.collect(),
        partial,
        too_long,
    })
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
    let longest = s.cfg.longest_history;
    let mut held = s.code.histories.of(repo).lock_owned().await;
    if held.is_none() {
        let loaded = s
            .stores
            .read(repo, Caller::Sweep, move |c| load(c, longest));
        *held = Some(loaded.await?);
    }
    let h = held.as_mut().expect("just loaded");
    if h.too_long {
        return Err(Failed::TooLong);
    }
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
        let (refs, _) = code::ask(app, job, Priority::History, |git| {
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
    // What this start left half done waits for the store's rows if anything here fails.
    let mut h = held.take().expect("still held");
    let haves = h.graph.tips();
    // All the way, until an answer turns out too long for that.
    let mut resumed = !h.partial.commits.is_empty();
    let mut depth = resumed.then_some(DEEP);
    // What came and isn't stored yet, and what room it has.
    let mut came: (Vec<(Oid, Commit)>, _) = (Vec::new(), None);
    loop {
        let next = match wants.is_empty() {
            true => Vec::new(),
            false => h.partial.next(&h.graph, &wants),
        };
        if next.is_empty() {
            break;
        }
        if !came.0.is_empty() {
            // There's more to come: what's here is kept meanwhile.
            put(app, job, std::mem::take(&mut came.0), Vec::new()).await?;
            came.1 = None;
        }
        let fetch = Fetch::history(next.clone(), haves.clone());
        let fetch = &match depth {
            Some(depth) => fetch.deep(depth),
            None => fetch,
        };
        let got = code::ask(app, job, Priority::History, |git| async move {
            let mut came = Vec::new();
            git.fetch(fetch, |o| {
                if o.kind == Kind::Commit {
                    came.push((o.id, o.data));
                }
            })
            .await?;
            Ok(came)
        });
        let (got, room) = match got.await {
            Ok(got) => got,
            Err(Failed::Git(Error::Missing(id))) if wants.remove(&id) => continue,
            // A part an earlier start left goes on with commits git has let go of since.
            Err(Failed::Git(Error::Missing(_))) if std::mem::take(&mut resumed) => {
                (h.partial, came, depth) = (Partial::default(), (Vec::new(), None), None);
                continue;
            }
            Err(Failed::Git(Error::TooMuch(_))) if depth != Some(1) => {
                depth = Some(depth.map_or(DEEP, |d| (d / 4).max(1)));
                continue;
            }
            Err(e) => return Err(e),
        };
        let parsed = blocking(move || {
            let commits = got.into_iter();
            commits
                .map(|(id, data)| Ok((id, parse_commit(&data)?)))
                .collect::<Result<Vec<_>, Error>>()
        });
        let got = parsed.await?.map_err(|e| Failed::again(e.to_string()))?;
        let new = got
            .iter()
            .map(|(id, c)| (*id, c.parents.clone(), c.committed_at));
        h.partial.add(&h.graph, new.collect());
        if !next.iter().any(|id| h.partial.here.contains(id)) {
            return Err(Failed::again("git left out the commits it was asked for"));
        }
        came = (got, Some(room));
        depth = depth.map(|d| d.saturating_mul(2).min(DEEP));
        if h.graph.len() + h.partial.commits.len() > longest {
            eprintln!(
                "repo store: {}/{}: its history has more than {longest} commits; its PRs go without their code",
                job.target.owner, job.target.name
            );
            s.stores.history_too_long(repo, longest as i64).await?;
            return Err(Failed::TooLong);
        }
    }
    let partial = std::mem::take(&mut h.partial).commits;
    let (mut h, rest) = blocking(move || {
        let rest = h.graph.add(partial);
        (h, rest)
    })
    .await?;
    // What only commits git no longer has come after.
    h.partial.add(&h.graph, rest);
    let changed = tips.iter().filter(|(n, id)| h.branches.get(*n) != Some(id));
    let moved: Vec<(String, Oid)> = changed
        .filter(|(_, id)| h.graph.has(id))
        .map(|(n, id)| (n.clone(), *id))
        .collect();
    if !came.0.is_empty() || !moved.is_empty() {
        put(app, job, came.0, moved.clone()).await?;
        h.branches.extend(moved);
    }
    *held = Some(h);
    Ok(OwnedHistory(held))
}

/// Stores `commits`, and where the branches that `moved` are.
async fn put(
    app: &App,
    job: &Job,
    commits: Vec<(Oid, Commit)>,
    moved: Vec<(String, Oid)>,
) -> Result<(), Failed> {
    code::write(app, &job.target, move |tx| {
        for (id, c) in &commits {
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
}

/// A repo's history, held.
pub(super) struct OwnedHistory(Held);

impl std::ops::Deref for OwnedHistory {
    type Target = History;
    fn deref(&self) -> &History {
        self.0.as_ref().expect("held with its history")
    }
}

/// `own` as a PR lists them: its newest [`MOST_COMMITS`], oldest first. `None` if the store doesn't
/// have one of them any more.
pub(super) fn list(c: &Connection, own: &[Oid]) -> QueryResult<Option<Vec<q::CommitsRow>>> {
    let mut out = Vec::new();
    for id in &own[own.len().saturating_sub(MOST_COMMITS)..] {
        let Some(k) = q::commit(c, &id.0)? else {
            return Ok(None);
        };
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
    Ok(Some(out))
}
