//! Pull requests: what GitHub does for a PR that it doesn't for an issue.
//!
//! - A PR's own changes (its title, body, state and labels) send `pull_request` deliveries
//!   (`edited`, `closed`, `reopened`, `labeled`, `unlabeled`) carrying the PR as the pulls API
//!   serialises it ([`pr_json`]), never `issues` ones. Comments on it still send `issue_comment`.
//! - Its closing references (`closingIssuesReferences`, the mirror schema's `closes` edges) come
//!   from closing keywords in its body (`closes #12`, `fixes acme/web#3`, a link to the issue)
//!   and from links made in the Development sidebar. A body edit replaces the links its old body's
//!   keywords made with those of the new one; sidebar links stay ([`relink`]).
//! - A sidebar link or unlink (`add_linked_issue`/`remove_linked_issue` on an outside edit of
//!   the PR) sends no webhook: it records `connected` or `disconnected` in the feeds of both
//!   the PR and the issue (`events.rs`).
//! - A review (`review` on an outside edit: `approve`, `request_changes`, `comment`, or
//!   `dismiss` for the latest approval or request for changes) bumps its `updated_at`, sets its
//!   review decision as GitHub would ([`review`]: a null one stays null) and sends
//!   `pull_request_review` (`submitted`, or `dismissed`) for the review, on the PR's head commit.
//! - Its code: a base, commits and changed files made by git from beghu's own merged PRs
//!   (`fixture::code`), its head being the fixture's head SHA for it (`headRefOid` in GraphQL).
//!   `GET /repos/{owner}/{repo}/pulls/{number}`, `…/files` and `…/commits` answer from the lists
//!   the truth keeps ([`router`]).
//! - A push on the control port (`POST /push`, [`push`]) makes real commits in the repo's git
//!   (`code.rs`) and sends `pull_request` `synchronize`; what they change is git's answer too. A
//!   push may instead name a commit no clone here holds (an analysis of a PR of another repo's,
//!   tiled over the fixture's): the PR's commits and files are then only what the pushes say,
//!   with no code behind them.
//! - GitHub's limits: `…/files` pages 30 by default and stops at 3,000. A page past 1 MiB of
//!   patches, or 20,000 lines of them, reports 0 and 0 for each file from there on
//!   (docs/research/github-pr-reads.md). `…/commits` lists the newest 250, oldest first.
//!   A number that isn't a PR, or a repo the token can't see, is a 404.

use crate::Fake;
use crate::api::{self, AnyToken, rfc3339};
use crate::code::Code;
use crate::events;
use crate::repos::{Params, paged, visible_repo};
use crate::webhooks::{Delivery, envelope, issue_json};
use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use fake_db::q;
use fixture::git::{self, Edit, NewCommit, Parent};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::Digest as _;
use std::collections::BTreeSet;

/// The most files GitHub lists for a PR (`GET …/pulls/{number}/files`: "Responses include a
/// maximum of 3000 files").
pub(crate) const MAX_FILES: i64 = 3_000;

/// What one `/files` answer holds of patches before GitHub stops counting: bytes and lines.
const PAGE_PATCH_BYTES: i64 = 1024 * 1024;
const PAGE_PATCH_LINES: i64 = 20_000;
/// A file whose patch is longer than either has none, keeps its counts and takes nothing of its
/// page's (docs/research/github-pr-reads.md).
const FILE_PATCH_BYTES: i64 = 100 * 1024;
const FILE_PATCH_LINES: i64 = 3_000;

/// The most commits GitHub lists for a PR (`GET …/pulls/{number}/commits`: "Lists a maximum of
/// 250 commits for a pull request").
pub(crate) const MAX_COMMITS: i64 = 250;

/// GitHub's closing keywords (`/issues/tracking-your-work-with-issues/linking-a-pull-request-to-an-issue`).
const KEYWORDS: [&str; 9] = [
    "close", "closes", "closed", "fix", "fixes", "fixed", "resolve", "resolves", "resolved",
];

/// The PR as the pulls API and `pull_request` deliveries serialise it.
pub(crate) fn pr_json(c: &Connection, id: i64) -> rusqlite::Result<Value> {
    let issue = issue_json(c, id)?;
    let i = q::issue(c, id)?;
    let p = q::pr_details(c, id)?;
    let r = q::repo(c, i.repo_id)?;
    let full = format!("{}/{}", r.owner, r.name);
    let (head, totals) = code(c, id)?;
    let branch = |owner: &str, name: Option<&str>, sha: String| {
        let name = name.unwrap_or("main");
        let mut repo = crate::webhooks::repo_json(&r);
        if owner != r.owner {
            // GitHub's own id for the fork; the fixture has no such repo.
            repo["id"] = json!(FORKS + i.repo_id);
            repo["full_name"] = json!(format!("{owner}/{}", r.name));
            repo["owner"]["login"] = json!(owner);
            repo["fork"] = json!(true);
        }
        json!({
            "label": format!("{owner}:{name}"),
            "ref": name,
            "sha": sha,
            "repo": repo,
        })
    };
    let from = fork(&r, i.number).unwrap_or(&r.owner);
    Ok(json!({
        "url": format!("https://api.github.com/repos/{full}/pulls/{}", i.number),
        "id": p.pr_id,
        "node_id": i.node_id,
        "html_url": format!("https://github.com/{full}/pull/{}", i.number),
        "diff_url": format!("https://github.com/{full}/pull/{}.diff", i.number),
        "patch_url": format!("https://github.com/{full}/pull/{}.patch", i.number),
        "issue_url": format!("https://api.github.com/repos/{full}/issues/{}", i.number),
        "number": i.number,
        "state": i.state,
        "locked": i.locked,
        "title": i.title,
        "user": issue["user"],
        "body": i.body,
        "created_at": issue["created_at"],
        "updated_at": issue["updated_at"],
        "closed_at": issue["closed_at"],
        "merged_at": p.merged_at.map(rfc3339),
        "merge_commit_sha": null,
        "assignee": issue["assignee"],
        "assignees": issue["assignees"],
        "requested_reviewers": [],
        "requested_teams": [],
        "labels": issue["labels"],
        "milestone": issue["milestone"],
        "draft": p.draft.unwrap_or(false),
        "head": branch(from, p.head_ref.as_deref(), head.sha.clone()),
        "base": branch(
            &r.owner,
            p.base_ref.as_deref(),
            head.base_sha.clone(),
        ),
        "author_association": issue["author_association"],
        "auto_merge": null,
        "active_lock_reason": null,
        "merged": p.merged_at.is_some(),
        "mergeable": null,
        "comments": i.comments_count,
        "review_comments": 0,
        "maintainer_can_modify": false,
        "commits": head.commits,
        "additions": totals.additions,
        "deletions": totals.deletions,
        "changed_files": totals.files,
    }))
}

const FORKS: i64 = 900_000_000;

/// Whose fork PR `number` of `r` comes from, if it does: a state PR's.
pub(crate) fn fork(r: &q::RepoRow, number: i64) -> Option<&'static str> {
    let is_it = format!("{}/{}", r.owner, r.name) == fixture::recorded::REPO;
    let state = fixture::state::STATE_PRS.iter();
    let state = state.filter(|_| is_it).find(|p| p.number == number);
    state.and_then(|p| p.fork)
}

/// 40 hex digits derived from `what`: a commit or blob SHA the fixture doesn't hold.
fn derived_sha(what: &str) -> String {
    let digest = sha2::Sha256::digest(what.as_bytes());
    digest.iter().take(20).map(|b| format!("{b:02x}")).collect()
}

/// Where a PR's code stands.
#[derive(Clone)]
pub(crate) struct Head {
    pub sha: String,
    pub commits: i64,
    /// Its base branch's tip as GitHub reports it: where it was when the PR last changed.
    pub base_sha: String,
    /// The commit its own commits start from, which its files are compared with.
    merge_base: String,
    diff_id: i64,
    /// The head before its last push.
    before: Option<String>,
    /// No clone here holds its head: its commits and files are what the pushes said.
    named: bool,
}

/// PR `id`'s head.
pub(crate) fn head(c: &Connection, id: i64) -> rusqlite::Result<Head> {
    Ok(match q::pull_code(c, id)? {
        Some(p) => Head {
            sha: p.head_sha,
            commits: p.commits,
            base_sha: p.base_sha,
            merge_base: p.merge_base,
            diff_id: p.diff_id,
            before: p.before_sha,
            named: p.named,
        },
        // A PR of a repo the App isn't installed on has no code: nothing shows it.
        None => Head {
            sha: derived_sha(&format!("pull {id}")),
            commits: 0,
            base_sha: derived_sha(&format!("base {id}")),
            merge_base: derived_sha(&format!("base {id}")),
            diff_id: -1,
            before: None,
            named: true,
        },
    })
}

/// PR `id`'s head, and what it changes all told.
pub(crate) fn code(c: &Connection, id: i64) -> rusqlite::Result<(Head, q::DiffTotalsRow)> {
    let head = head(c, id)?;
    let totals = q::diff_totals(c, head.diff_id)?;
    Ok((head, totals))
}

pub(crate) fn router() -> Router<Fake> {
    Router::new()
        .route("/repos/{owner}/{repo}/pulls/{number}", get(pull))
        .route("/repos/{owner}/{repo}/pulls/{number}/files", get(files))
        .route("/repos/{owner}/{repo}/pulls/{number}/commits", get(commits))
}

/// PR `number` of the visible repo `owner/name`: its item id, or GitHub's 404 (no such repo for
/// the token, or the number names an issue or nothing).
async fn find_pull(
    fake: &Fake,
    token: AnyToken,
    owner: String,
    name: String,
    number: i64,
) -> Result<i64, Response> {
    let repo = visible_repo(fake, token, owner, name).await?;
    let found = fake
        .state()
        .truth
        .read(move |c| {
            Ok(match q::any_item_id(c, repo, number)? {
                Some(id) if q::issue(c, id)?.kind == "pr" => Some(id),
                _ => None,
            })
        })
        .await
        .map_err(api::internal)?;
    match found {
        Some(id) => Ok(id),
        None => Err(api::not_found().await),
    }
}

/// `GET /repos/{owner}/{repo}/pulls/{number}`.
async fn pull(
    State(fake): State<Fake>,
    token: AnyToken,
    Path((owner, name, number)): Path<(String, String, i64)>,
) -> Response {
    let id = match find_pull(&fake, token, owner, name, number).await {
        Ok(id) => id,
        Err(r) => return r,
    };
    match fake.state().truth.read(move |c| pr_json(c, id)).await {
        Ok(p) => axum::Json(p).into_response(),
        Err(e) => api::internal(e),
    }
}

/// `GET /repos/{owner}/{repo}/pulls/{number}/files`: at most [`MAX_FILES`], however many the PR
/// changes.
async fn files(
    State(fake): State<Fake>,
    token: AnyToken,
    headers: HeaderMap,
    Path((owner, name, number)): Path<(String, String, i64)>,
    Query(p): Query<Params>,
) -> Response {
    let path = format!("/repos/{owner}/{name}/pulls/{number}/files");
    let id = match find_pull(&fake, token, owner.clone(), name.clone(), number).await {
        Ok(id) => id,
        Err(r) => return r,
    };
    let (offset, limit) = (p.offset(), p.per_page());
    let limit = limit.min(MAX_FILES - offset).max(0);
    let read = fake
        .state()
        .truth
        .read(move |c| {
            let r = q::repo(c, q::issue(c, id)?.repo_id)?;
            let head = head(c, id)?;
            let (mut bytes, mut lines) = (0, 0);
            Ok(q::diff_files(c, head.diff_id, limit, offset)?
                .into_iter()
                .map(|f| {
                    let too_long =
                        f.patch_bytes > FILE_PATCH_BYTES || f.patch_lines > FILE_PATCH_LINES;
                    if !too_long {
                        bytes += f.patch_bytes;
                        lines += f.patch_lines;
                    }
                    let counted =
                        too_long || (bytes <= PAGE_PATCH_BYTES && lines <= PAGE_PATCH_LINES);
                    file_json(&r, &head.sha, &f, counted)
                })
                .collect::<Vec<_>>())
        })
        .await;
    match read {
        Ok(items) => paged(&headers, &path, &p, items, &[]),
        Err(e) => api::internal(e),
    }
}

/// A changed file as the pulls API lists it; past the page's limits (not `counted`), with none of
/// its lines. `patch` is left out, as GitHub leaves it out of a file too large or binary to diff.
fn file_json(r: &q::RepoRow, head: &str, f: &q::DiffFilesRow, counted: bool) -> Value {
    let full = format!("{}/{}", r.owner, r.name);
    let (additions, deletions) = match counted {
        true => (f.additions, f.deletions),
        false => (0, 0),
    };
    let mut v = json!({
        "sha": f.sha,
        "filename": f.filename,
        "status": f.status,
        "additions": additions,
        "deletions": deletions,
        "changes": additions + deletions,
        "blob_url": format!("https://github.com/{full}/blob/{head}/{}", f.filename),
        "raw_url": format!("https://github.com/{full}/raw/{head}/{}", f.filename),
        "contents_url": format!("https://api.github.com/repos/{full}/contents/{}?ref={head}", f.filename),
    });
    if let Some(prev) = &f.previous_filename {
        v["previous_filename"] = json!(prev);
    }
    v
}

/// `GET /repos/{owner}/{repo}/pulls/{number}/commits`: the newest [`MAX_COMMITS`], oldest first,
/// the last one the PR's head.
async fn commits(
    State(fake): State<Fake>,
    token: AnyToken,
    headers: HeaderMap,
    Path((owner, name, number)): Path<(String, String, i64)>,
    Query(p): Query<Params>,
) -> Response {
    let path = format!("/repos/{owner}/{name}/pulls/{number}/commits");
    let id = match find_pull(&fake, token, owner, name, number).await {
        Ok(id) => id,
        Err(r) => return r,
    };
    let (offset, per_page) = (p.offset(), p.per_page());
    let read = fake
        .state()
        .truth
        .read(move |c| {
            let r = q::repo(c, q::issue(c, id)?.repo_id)?;
            let head = head(c, id)?;
            let first = (head.commits - MAX_COMMITS).max(0) + offset;
            let mut parent = match first {
                0 => head.merge_base,
                // The commit before the page's first.
                n => q::pull_commits(c, id, 1, n - 1)?
                    .pop()
                    .map_or(head.merge_base, |c| c.sha),
            };
            let mut out = Vec::new();
            for k in q::pull_commits(c, id, per_page, first)? {
                let author = k
                    .author_id
                    .map(|a| q::user_row(c, a))
                    .transpose()?
                    .flatten();
                out.push(commit_json(&r, &k, &parent, author.as_ref()));
                parent = k.sha;
            }
            Ok(out)
        })
        .await;
    match read {
        Ok(items) => paged(&headers, &path, &p, items, &[]),
        Err(e) => api::internal(e),
    }
}

/// A commit as the pulls API lists it, unsigned.
fn commit_json(
    r: &q::RepoRow,
    k: &q::PullCommitsRow,
    parent: &str,
    author: Option<&q::UserRowRow>,
) -> Value {
    let (sha, at) = (&k.sha, k.at);
    let full = format!("{}/{}", r.owner, r.name);
    let api = format!("https://api.github.com/repos/{full}");
    let (name, user) = match author {
        Some(u) => (
            u.login.clone(),
            crate::webhooks::user_json(u.id, &u.login, u.avatar_url.as_deref()),
        ),
        None => ("ghost".to_owned(), Value::Null),
    };
    let person = json!({
        "name": name,
        "email": format!("{name}@users.noreply.github.com"),
        "date": rfc3339(at),
    });
    let tree = derived_sha(&format!("tree {sha}"));
    json!({
        "sha": sha,
        "node_id": format!("C_{sha}"),
        "commit": {
            "author": person,
            "committer": person,
            "message": k.message,
            "tree": { "sha": tree, "url": format!("{api}/git/trees/{tree}") },
            "url": format!("{api}/git/commits/{sha}"),
            "comment_count": 0,
            "verification": {
                "verified": false,
                "reason": "unsigned",
                "signature": null,
                "payload": null,
                "verified_at": null,
            },
        },
        "url": format!("{api}/commits/{sha}"),
        "html_url": format!("https://github.com/{full}/commit/{sha}"),
        "comments_url": format!("{api}/commits/{sha}/comments"),
        "author": user,
        "committer": user,
        "parents": [{
            "sha": parent,
            "url": format!("{api}/commits/{parent}"),
            "html_url": format!("https://github.com/{full}/commit/{parent}"),
        }],
    })
}

/// Every fixture PR's code, as `fixture::code` made it.
pub(crate) fn seed(tx: &rusqlite::Transaction, code: &Code) -> rusqlite::Result<()> {
    let made = code
        .pristine()
        .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
    for (diff, files) in made.diffs.iter().enumerate() {
        add_diff(tx, diff as i64, files)?;
    }
    for p in &made.pulls {
        let author = q::issue(tx, p.issue)?.author_id;
        for (k, c) in p.commits.iter().enumerate() {
            q::add_pull_commit(tx, p.issue, k as i64 + 1, &c.sha, &c.message, author, c.at)?;
        }
        let head = p.commits.last().map_or(&p.base, |c| &c.sha);
        q::set_pull_code(
            tx,
            p.issue,
            head,
            &p.base,
            &p.base,
            p.diff as i64,
            None,
            false,
        )?;
    }
    Ok(())
}

fn add_diff(c: &Connection, diff: i64, files: &[git::File]) -> rusqlite::Result<()> {
    for (k, f) in files.iter().enumerate() {
        q::add_diff_file(
            c,
            diff,
            k as i64,
            &f.path,
            f.previous.as_deref(),
            &f.status,
            f.additions,
            f.deletions,
            &f.sha,
            f.patch_bytes,
            f.patch_lines,
        )?;
    }
    Ok(())
}

/// Why a push, or a new base, can't be: the control port answers 400 with the words.
pub(crate) enum Refused {
    Because(String),
    Sql(rusqlite::Error),
}

impl From<String> for Refused {
    fn from(why: String) -> Refused {
        Refused::Because(why)
    }
}

impl From<&str> for Refused {
    fn from(why: &str) -> Refused {
        Refused::Because(why.into())
    }
}

impl From<rusqlite::Error> for Refused {
    fn from(e: rusqlite::Error) -> Refused {
        Refused::Sql(e)
    }
}

/// `POST /push` on the control port: a push to a PR's head branch. With none of `sha`, `files`,
/// `file_count`, `changes`, `undo` and `merge_base`, a line added to the first `touch` files of
/// the PR.
#[derive(Deserialize)]
pub(crate) struct Push {
    /// `owner/name`, or a name that is unique.
    pub(crate) repo: String,
    pub(crate) number: i64,
    /// The new head, made elsewhere: a commit this clone holds, or one it doesn't (then the PR's
    /// commits and files are only what the pushes say).
    sha: Option<String>,
    /// The base branch's tip from now on, as main moved meanwhile; left out, it stays. It moves
    /// `base.sha` only: the PR's commits stay on what they were on, unless the push is a force
    /// push.
    base_sha: Option<String>,
    /// A force push: one new history replaces the PR's, so none of its old commits is in its list
    /// any more. It starts from `base_sha` when that's given (a rebase).
    #[serde(default)]
    force: bool,
    /// The files the PR changes from now on, with generated content of these lengths. The base
    /// branch moves to hold the old version of each, and the push merges it in.
    files: Option<Vec<PushedFile>>,
    /// Or this many generated files (`src/pushed/file{k}.rs`, one line added each), for a PR
    /// past GitHub's 3,000-file cap.
    file_count: Option<i64>,
    /// What the push does to files it names; the PR's others stay as they are.
    changes: Option<Vec<NamedChange>>,
    /// How many of the PR's files the push adds a line to (one by default).
    touch: Option<usize>,
    /// The push takes back the one before it. With `force`, the head goes back to what it was.
    #[serde(default)]
    undo: bool,
    /// The push merges the base branch's tip in.
    #[serde(default)]
    merge_base: bool,
    /// How many commits the push brings (one by default), the last being the new head: one
    /// `synchronize` for them all, as for a push of several. For a PR past GitHub's 250-commit
    /// list.
    commits: Option<i64>,
    /// Who pushed: a fixture account's login. Left out, the PR's author, or the fixture's first
    /// account for a PR whose author is gone.
    login: Option<String>,
    /// When the push happened (Unix seconds), for a fixture that dates it; left out, now.
    pub(crate) at: Option<i64>,
}

#[derive(Deserialize)]
pub(crate) struct PushedFile {
    filename: String,
    previous_filename: Option<String>,
    status: String,
    additions: i64,
    deletions: i64,
}

impl PushedFile {
    fn lines(&self, what: &str, n: i64) -> String {
        (1..=n)
            .map(|i| format!("{what} {} {i}\n", self.filename))
            .collect()
    }

    /// The lines both versions have; most of a renamed file, so git sees the rename.
    fn kept(&self) -> String {
        match self.status.as_str() {
            "added" | "removed" => String::new(),
            _ => self.lines("kept", 2 * (self.additions + self.deletions) + 10),
        }
    }

    /// Where the base has the file; `None` for one the PR adds.
    fn from(&self) -> Option<&str> {
        match self.status.as_str() {
            "added" => None,
            _ => Some(self.previous_filename.as_ref().unwrap_or(&self.filename)),
        }
    }
}

/// What a push does to a file it names: `text` is its whole content from now on, `to` moves it,
/// `remove` removes it, and with none of them it gets a line more (a new file, its first).
#[derive(Deserialize)]
struct NamedChange {
    path: String,
    text: Option<String>,
    to: Option<String>,
    #[serde(default)]
    remove: bool,
}

/// Who pushes, and when.
struct Pusher {
    user: q::UserRowRow,
    at: i64,
}

/// Pushes to the PR's head branch: its head, commits and files are the pushed ones, and its
/// `updated_at` moves to `at` (never back). GitHub sends `pull_request` `synchronize`, with the
/// head before and after (`/webhooks/webhook-events-and-payloads#pull_request`), from the pusher:
/// `login`, else the PR's author, else the fixture's first account.
/// Before that comes the `push` of the branch, and of its base's when that moved for this; none of
/// a branch in someone's fork. Answers the PR's new head and counts, and the deliveries.
pub(crate) fn push(
    tx: &rusqlite::Transaction,
    code: &Code,
    p: &Push,
    at: i64,
) -> Result<(Value, Vec<Delivery>), Refused> {
    let repo = crate::edits::find_repo(tx, &p.repo)??;
    let id = match q::any_item_id(tx, repo, p.number)? {
        Some(id) if q::issue(tx, id)?.kind == "pr" => id,
        _ => return Err(format!("{}#{} isn't a PR", p.repo, p.number).into()),
    };
    if p.commits.is_some_and(|n| n < 1) {
        return Err("commits must be at least 1".into());
    }
    let hex = |s: &Option<String>| {
        s.as_ref()
            .is_none_or(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    if !hex(&p.sha) || !hex(&p.base_sha) {
        return Err("sha and base_sha must be 40 hex digits".into());
    }
    if p.files.is_some() && p.file_count.is_some() {
        return Err("give files or file_count, not both".into());
    }
    let i = q::issue(tx, id)?;
    let r = q::repo(tx, i.repo_id)?;
    let by = Pusher {
        user: pusher(tx, p.login.as_deref(), i.author_id)?,
        at,
    };
    let before = head(tx, id)?;
    let git = code.repo(&r.owner, &r.name)?;
    let named = match &p.sha {
        Some(sha) => !git.has_commit(sha)?,
        None => before.named,
    };
    let sender =
        crate::webhooks::user_json(by.user.id, &by.user.login, by.user.avatar_url.as_deref());
    let had = q::pull_commits(tx, id, i64::MAX, 0)?;
    crate::checks::keep(tx, i.repo_id, &before.sha)?;
    let mut sent = Vec::new();
    if named {
        push_named(tx, p, id, &before, &by)?;
    } else {
        let base_ref = q::pr_details(tx, id)?.base_ref;
        let base_ref = format!("refs/heads/{}", base_ref.as_deref().unwrap_or("main"));
        let tip = git.resolve(&base_ref)?;
        let (sha, base) = match &p.sha {
            Some(sha) => (sha.clone(), None),
            None => commit(tx, &git, p, &before, &base_ref, &by)?,
        };
        let base = p
            .base_sha
            .clone()
            .or(base)
            .unwrap_or(before.base_sha.clone());
        settle(tx, &git, id, i.number, &before, &sha, &base, &by)?;
        if let (Some(was), Some(now)) = (tip, git.resolve(&base_ref)?)
            && was != now
        {
            let moved = Moved {
                name: &base_ref,
                before: &was,
                after: &now,
                forced: false,
            };
            sent.push(moved.delivery(&r, &sender, &git)?);
        }
    }
    crate::checks::pushed(tx, i.repo_id, id, &had)?;
    q::touch_pull(tx, id, at)?;
    let after = head(tx, id)?;
    let totals = q::diff_totals(tx, after.diff_id)?;
    if let Some(head_ref) = q::pr_details(tx, id)?.head_ref
        && fork(&r, i.number).is_none()
    {
        let moved = Moved {
            name: &format!("refs/heads/{head_ref}"),
            before: &before.sha,
            after: &after.sha,
            forced: p.force,
        };
        sent.push(moved.delivery(&r, &sender, &git)?);
    }
    let mut d = envelope(&r, &sender);
    d["action"] = json!("synchronize");
    d["number"] = json!(i.number);
    d["before"] = json!(before.sha);
    d["after"] = json!(after.sha);
    d["pull_request"] = pr_json(tx, id)?;
    sent.push(Delivery::new("pull_request", d));
    Ok((
        json!({
            "head": after.sha,
            "commits": after.commits,
            "changed_files": totals.files,
            "additions": totals.additions,
            "deletions": totals.deletions,
        }),
        sent,
    ))
}

/// `POST /push {repo, branch, …}` on the control port: a push to a branch PRs go to. GitHub says so
/// with a `push` alone: nothing of the PRs changes until they do.
#[derive(Deserialize)]
pub(crate) struct BranchPush {
    repo: String,
    branch: String,
    /// What it does to files it names; without them, a line more in a file no PR here touches.
    changes: Option<Vec<NamedChange>>,
    /// How many commits it brings: one by default.
    commits: Option<usize>,
    /// The push replaces the branch's last commit.
    #[serde(default)]
    force: bool,
    login: Option<String>,
    pub(crate) at: Option<i64>,
}

/// Pushes to a branch. Answers its new tip, and the delivery.
pub(crate) fn push_branch(
    tx: &rusqlite::Transaction,
    code: &Code,
    p: &BranchPush,
    at: i64,
) -> Result<(Value, Vec<Delivery>), Refused> {
    let r = q::repo(tx, crate::edits::find_repo(tx, &p.repo)??)?;
    let user = pusher(tx, p.login.as_deref(), None)?;
    let git = code.repo(&r.owner, &r.name)?;
    let name = format!("refs/heads/{}", p.branch);
    let tip = git
        .resolve(&name)?
        .ok_or_else(|| format!("{} has no branch {}", p.repo, p.branch))?;
    let onto = match p.force {
        true => git
            .resolve(&format!("{tip}^"))?
            .ok_or("the branch has one commit")?,
        false => tip.clone(),
    };
    let edits = match &p.changes {
        Some(named) => name_edits(&git, named, &onto)?,
        None => {
            let path = "src/pushed/base.rs".to_owned();
            let held = git.read(&onto, &path)?.unwrap_or_default();
            vec![a_line_more(path, held)]
        }
    };
    let n = p.commits.unwrap_or(1).max(1);
    let made = git.commit_all(
        &(0..n)
            .map(|k| NewCommit {
                author: user.login.clone(),
                at,
                message: format!("Change {}", p.branch),
                parents: vec![match k {
                    0 => Parent::Sha(onto.clone()),
                    k => Parent::Made(k - 1),
                }],
                edits: if k == n - 1 {
                    edits.clone()
                } else {
                    Vec::new()
                },
            })
            .collect::<Vec<_>>(),
    )?;
    let now = made.last().ok_or("git made no commit")?;
    git.set_ref(&name, now)?;
    let sender = crate::webhooks::user_json(user.id, &user.login, user.avatar_url.as_deref());
    let moved = Moved {
        name: &name,
        before: &tip,
        after: now,
        forced: p.force,
    };
    let sent = vec![moved.delivery(&r, &sender, &git)?];
    Ok((json!({ "head": now }), sent))
}

/// A branch that moved.
struct Moved<'a> {
    name: &'a str,
    before: &'a str,
    after: &'a str,
    forced: bool,
}

impl Moved<'_> {
    /// GitHub's `push` (`/webhooks/webhook-events-and-payloads#push`), with the newest 20 of its
    /// commits, oldest first.
    fn delivery(
        &self,
        r: &q::RepoRow,
        sender: &Value,
        git: &git::Repo,
    ) -> Result<Delivery, Refused> {
        let full = format!("{}/{}", r.owner, r.name);
        // A commit no clone here holds says nothing.
        let log = match git.has_commit(self.before)? && git.has_commit(self.after)? {
            true => git.log(self.before, self.after)?,
            false => Vec::new(),
        };
        let newest = log.len().saturating_sub(20);
        let commits: Vec<Value> = log[newest..]
            .iter()
            .map(|(sha, at, message)| {
                let person = json!({
                    "name": sender["login"],
                    "email": format!("{}@users.noreply.github.com", sender["login"].as_str().unwrap_or("ghost")),
                    "username": sender["login"],
                    "date": rfc3339(*at),
                });
                json!({
                    "id": sha,
                    "tree_id": derived_sha(&format!("tree {sha}")),
                    "distinct": true,
                    "message": message,
                    "timestamp": rfc3339(*at),
                    "url": format!("https://github.com/{full}/commit/{sha}"),
                    "author": person,
                    "committer": person,
                    "added": [],
                    "removed": [],
                    "modified": [],
                })
            })
            .collect();
        let mut d = envelope(r, sender);
        d["ref"] = json!(self.name);
        d["before"] = json!(self.before);
        d["after"] = json!(self.after);
        d["base_ref"] = Value::Null;
        d["created"] = json!(false);
        d["deleted"] = json!(false);
        d["forced"] = json!(self.forced);
        d["compare"] = json!(format!(
            "https://github.com/{full}/compare/{}...{}",
            &self.before[..12],
            &self.after[..12]
        ));
        d["head_commit"] = commits.last().cloned().unwrap_or(Value::Null);
        d["commits"] = json!(commits);
        d["pusher"] = json!({ "name": sender["login"], "email": null });
        Ok(Delivery::new("push", d))
    }
}

/// GitHub always names who pushed.
fn pusher(
    c: &Connection,
    login: Option<&str>,
    author: Option<i64>,
) -> Result<q::UserRowRow, Refused> {
    let account = match login {
        Some(login) => Some(
            q::account_by_login(c, login)?
                .ok_or_else(|| format!("{login} isn't a fixture account"))?
                .id,
        ),
        None => author,
    };
    if let Some(id) = account
        && let Some(u) = q::user_row(c, id)?
    {
        return Ok(u);
    }
    let first = q::accounts(c)?.first().map(|a| a.id);
    match first.map(|a| q::user_row(c, a)).transpose()?.flatten() {
        Some(u) => Ok(u),
        None => Err("no fixture user to push as".into()),
    }
}

/// A push of a commit no clone here holds, or on top of one: the PR's commits get SHAs derived
/// from the head before (the last one the push's own), and its files are the ones it names.
fn push_named(
    tx: &rusqlite::Transaction,
    p: &Push,
    id: i64,
    before: &Head,
    by: &Pusher,
) -> Result<(), Refused> {
    let diff_id = match named_files(p) {
        None => before.diff_id,
        Some(files) => {
            let files: Vec<git::File> = files
                .into_iter()
                .map(|f| git::File {
                    sha: derived_sha(&format!("blob {} {}", before.sha, f.filename)),
                    path: f.filename,
                    previous: f.previous_filename,
                    status: f.status,
                    additions: f.additions,
                    deletions: f.deletions,
                    patch_bytes: 0,
                    patch_lines: 0,
                })
                .collect();
            let diff = q::next_diff_id(tx)?;
            add_diff(tx, diff, &files)?;
            diff
        }
    };
    let held = match p.force {
        true => {
            q::clear_pull_commits(tx, id)?;
            0
        }
        false => before.commits,
    };
    let brought = p.commits.unwrap_or(1);
    let mut sha = String::new();
    for k in 1..=brought {
        sha = match &p.sha {
            Some(s) if k == brought => s.clone(),
            _ => derived_sha(&format!("commit {id} {} {k}", before.sha)),
        };
        let message = format!("Commit {}", held + k);
        q::add_pull_commit(tx, id, held + k, &sha, &message, Some(by.user.id), by.at)?;
    }
    let base = p.base_sha.as_ref().unwrap_or(&before.base_sha);
    let merge_base = if p.force { base } else { &before.merge_base };
    q::set_pull_code(
        tx,
        id,
        &sha,
        base,
        merge_base,
        diff_id,
        Some(&before.sha),
        true,
    )?;
    Ok(())
}

/// The PR's whole file list, when the push gives one.
fn named_files(p: &Push) -> Option<Vec<PushedFile>> {
    let generated = |k| PushedFile {
        filename: format!("src/pushed/file{k}.rs"),
        previous_filename: None,
        status: "modified".into(),
        additions: 1,
        deletions: 0,
    };
    match (&p.files, p.file_count) {
        (Some(files), _) => Some(
            files
                .iter()
                .map(|f| PushedFile {
                    filename: f.filename.clone(),
                    previous_filename: f.previous_filename.clone(),
                    status: f.status.clone(),
                    ..*f
                })
                .collect(),
        ),
        (None, n) => n.map(|n| (0..n).map(generated).collect()),
    }
}

/// Makes the push's commits. Answers the new head, and the base branch's tip when the push saw it.
fn commit(
    tx: &rusqlite::Transaction,
    git: &git::Repo,
    p: &Push,
    before: &Head,
    base_ref: &str,
    by: &Pusher,
) -> Result<(String, Option<String>), Refused> {
    let tip = git
        .resolve(base_ref)?
        .unwrap_or_else(|| before.base_sha.clone());
    let new = |message: &str, parents: Vec<Parent>, edits| NewCommit {
        author: by.user.login.clone(),
        at: by.at,
        message: message.to_owned(),
        parents,
        edits,
    };
    let from = |sha: &str| Parent::Sha(sha.to_owned());
    let changes = |a: &str, b: &str| -> git::Result<Vec<Edit>> {
        Ok(git.changes(a, b)?.into_iter().map(Edit::from).collect())
    };
    let mut base = None;
    // What the push's last commit does to the head's tree, and any second parent it has.
    let mut merged = None;
    let (message, mut edits) = if p.undo {
        let back = before
            .before
            .as_deref()
            .ok_or("nothing was pushed to undo")?;
        if p.force {
            return Ok((back.to_owned(), None));
        }
        ("Revert the last push", changes(&before.sha, back)?)
    } else if p.merge_base {
        let shared = git.merge_base(&tip, &before.sha)?;
        if shared == tip {
            return Err("the PR has all of its base branch already".into());
        }
        let tree = git
            .merge_tree(&shared, &before.sha, &tip)?
            .ok_or("the base branch conflicts with the PR")?;
        (merged, base) = (Some(tip.clone()), Some(tip));
        ("Merge the base branch", changes(&before.sha, &tree)?)
    } else if let Some(files) = named_files(p) {
        let (tip, edits) = rewrite(git, &files, &tip, base_ref, new)?;
        let mut all = changes(&before.sha, &tip)?;
        all.extend(edits);
        (merged, base) = (Some(tip.clone()), Some(tip));
        ("Change the PR's files", all)
    } else if let Some(named) = &p.changes {
        (
            "Change the named files",
            name_edits(git, named, &before.sha)?,
        )
    } else {
        let k = p.touch.unwrap_or(1).max(1);
        ("Address the review", touch(tx, git, before, k)?)
    };
    let mut parents = vec![from(&before.sha)];
    parents.extend(merged.as_deref().map(from));
    if p.force {
        // One history in place of the old: everything the PR changed, on where it starts.
        let onto = match (&merged, &p.base_sha) {
            (Some(tip), _) => tip.clone(),
            (None, Some(b)) if git.has_commit(b)? => b.clone(),
            (None, _) => before.merge_base.clone(),
        };
        let tree = match onto == before.merge_base || merged.is_some() {
            true => before.sha.clone(),
            false => git
                .merge_tree(&before.merge_base, &onto, &before.sha)?
                .ok_or("the PR conflicts with base_sha")?,
        };
        let mut all = changes(&onto, &tree)?;
        all.append(&mut edits);
        (parents, edits) = (vec![from(&onto)], all);
    }
    let n = p.commits.unwrap_or(1) as usize;
    let mut commits: Vec<NewCommit> = Vec::with_capacity(n);
    for k in 1..n {
        // The earlier ones change nothing: only how many there are matters.
        let parents = match k {
            1 => vec![parents[0].clone()],
            _ => vec![Parent::Made(k - 2)],
        };
        commits.push(new(&format!("Step {k}"), parents, Vec::new()));
    }
    if n > 1 {
        parents[0] = Parent::Made(n - 2);
    }
    commits.push(new(message, parents, edits));
    let made = git.commit_all(&commits)?;
    let head = made.last().cloned().ok_or("git made no commit")?;
    Ok((head, base))
}

/// For a push that names the PR's whole file list: a commit on the base branch, from `tip`, with
/// the version of each file the PR starts from, and what the PR then does to them.
fn rewrite(
    git: &git::Repo,
    files: &[PushedFile],
    tip: &str,
    base_ref: &str,
    new: impl Fn(&str, Vec<Parent>, Vec<Edit>) -> NewCommit,
) -> Result<(String, Vec<Edit>), Refused> {
    let there = git.paths(tip)?;
    let (mut old, mut edits) = (Vec::new(), Vec::new());
    let bytes = |path: &str, a: String, b: String| Edit::Bytes {
        mode: "100644",
        path: path.to_owned(),
        bytes: (a + &b).into_bytes(),
    };
    for f in files {
        let from = f.from();
        if from != Some(&*f.filename) && there.contains(&f.filename) {
            old.push(Edit::Remove {
                path: f.filename.clone(),
            });
        }
        if let Some(from) = from {
            old.push(bytes(from, f.lines("old", f.deletions), f.kept()));
            if from != f.filename || f.status == "removed" {
                edits.push(Edit::Remove { path: from.into() });
            }
        }
        if f.status != "removed" {
            edits.push(bytes(&f.filename, f.lines("new", f.additions), f.kept()));
        }
    }
    if old.is_empty() {
        return Ok((tip.to_owned(), edits));
    }
    let made = git.commit_all(&[new(
        "Start what the PR changes",
        vec![Parent::Sha(tip.to_owned())],
        old,
    )])?;
    git.set_ref(base_ref, &made[0])?;
    Ok((made[0].clone(), edits))
}

fn name_edits(git: &git::Repo, named: &[NamedChange], head: &str) -> Result<Vec<Edit>, Refused> {
    let mut edits = Vec::new();
    for n in named {
        let held = git.read(head, &n.path)?;
        if held.is_none() && (n.remove || n.to.is_some()) {
            return Err(format!("the PR's head has no file {}", n.path).into());
        }
        if n.remove {
            edits.push(Edit::Remove {
                path: n.path.clone(),
            });
            continue;
        }
        if let Some(to) = &n.to {
            edits.push(Edit::Move {
                from: n.path.clone(),
                to: to.clone(),
            });
        }
        let path = n.to.as_ref().unwrap_or(&n.path).clone();
        match (&n.text, &n.to) {
            (Some(text), _) => edits.push(Edit::Bytes {
                mode: "100644",
                path,
                bytes: text.clone().into_bytes(),
            }),
            (None, Some(_)) => {}
            (None, None) => edits.push(a_line_more(path, held.unwrap_or_default())),
        }
    }
    Ok(edits)
}

/// A line more in the first `k` of the PR's files that have lines, or in new ones once it has no
/// more of them.
fn touch(c: &Connection, git: &git::Repo, head: &Head, k: usize) -> Result<Vec<Edit>, Refused> {
    let mut edits = Vec::new();
    for f in q::diff_files(c, head.diff_id, i64::MAX, 0)? {
        if edits.len() == k {
            break;
        }
        if f.status != "removed"
            && let Some(bytes) = git.read(&head.sha, &f.filename)?
            && !bytes.contains(&0)
        {
            edits.push(a_line_more(f.filename, bytes));
        }
    }
    for n in edits.len()..k {
        edits.push(a_line_more(format!("src/pushed/more{n}.rs"), Vec::new()));
    }
    Ok(edits)
}

fn a_line_more(path: String, mut bytes: Vec<u8>) -> Edit {
    if bytes.last().is_some_and(|b| *b != b'\n') {
        bytes.push(b'\n');
    }
    let n = bytes.iter().filter(|b| **b == b'\n').count() + 1;
    bytes.extend(format!("// line {n}, pushed\n").bytes());
    Edit::Bytes {
        path,
        mode: "100644",
        bytes,
    }
}

/// Reads the PR's commits and files from git, now that its head is `sha` and its base branch's tip
/// `base`.
#[allow(clippy::too_many_arguments)] // the PR's state before and after, spelled out
fn settle(
    tx: &rusqlite::Transaction,
    git: &git::Repo,
    id: i64,
    number: i64,
    before: &Head,
    sha: &str,
    base: &str,
    by: &Pusher,
) -> Result<(), Refused> {
    let from = if git.has_commit(base)? {
        base
    } else {
        &before.merge_base
    };
    // Git's part first: a push it refuses has written nothing.
    let merge_base = git.merge_base(from, sha)?;
    let commits = git.log(&merge_base, sha)?;
    let files = git.files(&merge_base, sha)?;
    git.set_ref(&format!("refs/pull/{number}/head"), sha)?;
    let authors: std::collections::HashMap<String, Option<i64>> =
        q::pull_commits(tx, id, i64::MAX, 0)?
            .into_iter()
            .map(|c| (c.sha, c.author_id))
            .collect();
    q::clear_pull_commits(tx, id)?;
    for (k, (sha, at, message)) in commits.into_iter().enumerate() {
        let author = authors.get(&sha).copied().unwrap_or(Some(by.user.id));
        q::add_pull_commit(tx, id, k as i64 + 1, &sha, &message, author, at)?;
    }
    let diff = q::next_diff_id(tx)?;
    add_diff(tx, diff, &files)?;
    let last = (before.sha != sha).then_some(&*before.sha);
    q::set_pull_code(
        tx,
        id,
        sha,
        base,
        &merge_base,
        diff,
        last.or(before.before.as_deref()),
        false,
    )?;
    Ok(())
}

/// Changes PR `id`'s base branch to `base`, as someone does on its page: its commits and files are
/// then against that. Answers `pull_request` `edited`'s `changes`; `None` when it's its base
/// already.
pub(crate) fn retarget(
    tx: &rusqlite::Transaction,
    code: &Code,
    id: i64,
    base: &str,
    at: i64,
) -> Result<Option<Value>, Refused> {
    let i = q::issue(tx, id)?;
    let r = q::repo(tx, i.repo_id)?;
    let was = q::pr_details(tx, id)?
        .base_ref
        .unwrap_or_else(|| "main".into());
    if was == base {
        return Ok(None);
    }
    let before = head(tx, id)?;
    let git = code.repo(&r.owner, &r.name)?;
    let tip = git
        .resolve(&format!("refs/heads/{base}"))?
        .ok_or_else(|| format!("{}/{} has no branch {base}", r.owner, r.name))?;
    if !before.named {
        let by = Pusher {
            user: pusher(tx, None, i.author_id)?,
            at,
        };
        settle(tx, &git, id, i.number, &before, &before.sha, &tip, &by)?;
    }
    q::set_base_ref(tx, id, base)?;
    q::touch_pull(tx, id, at)?;
    Ok(Some(json!({
        "base": { "ref": { "from": was }, "sha": { "from": before.base_sha } },
    })))
}

/// The issues `body`'s closing keywords name, in the PR's repo `repo` or another: `#12`,
/// `owner/repo#12`, or a link to the issue on GitHub. A reference to nothing GitHub has (or to a
/// PR) closes nothing.
pub(crate) fn keyword_targets(
    c: &Connection,
    repo: i64,
    body: Option<&str>,
) -> rusqlite::Result<BTreeSet<i64>> {
    let mut out = BTreeSet::new();
    let Some(body) = body else { return Ok(out) };
    let words: Vec<&str> = body.split_whitespace().collect();
    for pair in words.windows(2) {
        let keyword = pair[0].trim_end_matches(':').to_lowercase();
        if !KEYWORDS.contains(&keyword.as_str()) {
            continue;
        }
        let target = pair[1].trim_end_matches(['.', ',', ';', ')', ':']);
        let Some((owner_repo, number)) = reference(target) else {
            continue;
        };
        let repo = match owner_repo {
            None => Some(repo),
            Some((owner, name)) => q::any_repo_by_full_name(c, owner, name)?,
        };
        if let Some(repo) = repo
            && let Some(id) = q::any_issue_id(c, repo, number)?
        {
            out.insert(id);
        }
    }
    Ok(out)
}

/// `#12`, `owner/repo#12` or `https://github.com/owner/repo/issues/12`: the repo, if named, and
/// the number.
fn reference(s: &str) -> Option<(Option<(&str, &str)>, i64)> {
    if let Some(rest) = s.strip_prefix("https://github.com/") {
        let mut parts = rest.split('/');
        let (owner, name, kind, n) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
        if kind != "issues" {
            return None;
        }
        return Some((Some((owner, name)), n.parse().ok()?));
    }
    let (repo, n) = s.split_once('#')?;
    let n = n.parse().ok()?;
    if repo.is_empty() {
        return Some((None, n));
    }
    let (owner, name) = repo.split_once('/')?;
    Some((Some((owner, name)), n))
}

/// After PR `id`'s body changed from `before` to `after`: the links `before`'s keywords made go,
/// and `after`'s come. A link the sidebar made (or one both bodies name) stays.
pub(crate) fn relink(
    c: &Connection,
    id: i64,
    repo: i64,
    before: Option<&str>,
    after: Option<&str>,
) -> rusqlite::Result<()> {
    let (old, new) = (
        keyword_targets(c, repo, before)?,
        keyword_targets(c, repo, after)?,
    );
    for gone in old.difference(&new) {
        q::remove_closes(c, id, *gone)?;
    }
    for issue in new {
        q::add_closes(c, id, issue)?;
    }
    Ok(())
}

/// A Development-sidebar link between PR `pr` and issue `issue` (`add`), or its removal: no
/// webhook, a `connected` (or `disconnected`) event on each. Nothing happens, and nothing is
/// recorded, for a link that's already there (or a removal of one that isn't).
pub(crate) fn sidebar(
    c: &Connection,
    pr: i64,
    issue: i64,
    add: bool,
    actor: i64,
    at: i64,
) -> rusqlite::Result<()> {
    let held = q::closes(c, pr)?.contains(&issue);
    if held == add {
        return Ok(());
    }
    let event = if add {
        q::add_closes(c, pr, issue)?;
        "connected"
    } else {
        q::remove_closes(c, pr, issue)?;
        "disconnected"
    };
    events::record(c, pr, event, Some(actor), None, at)?;
    events::record(c, issue, event, Some(actor), None, at)
}

/// A review of PR `id` by `sender` (`approve`, `request_changes`, `comment` or `dismiss`): its
/// review decision afterwards, and the `pull_request_review` delivery. `None` for another kind,
/// or a dismissal with no approval or request for changes to dismiss.
///
/// GitHub's `reviewDecision` is null on a PR whose base branch requires no reviews, and stays so
/// whatever reviews come; where reviews are required it's what the reviewers' latest standing
/// reviews say (changes requested over approved), or `REVIEW_REQUIRED` with none. The fake reads
/// a fixture PR's null decision as the first kind, and recomputes the second from the reviews it
/// recorded (`fake_reviews`). A dismissal dismisses the PR's latest approval or request for
/// changes, by anyone, and its delivery carries that review.
pub(crate) fn review(
    c: &Connection,
    repo: &q::RepoRow,
    id: i64,
    kind: &str,
    sender: i64,
    at: i64,
) -> rusqlite::Result<Option<Delivery>> {
    let before = q::issue(c, id)?;
    let held = q::pr_details(c, id)?.review_decision;
    // GitHub's clock only moves forward.
    let at = at.max(before.updated_at.unwrap_or(0));
    let pull = pr_json(c, id)?;
    let head = pull["head"]["sha"].as_str().unwrap_or_default().to_owned();
    let (review_id, author, state, commit, submitted) = match kind {
        "approve" | "request_changes" | "comment" => {
            let state = match kind {
                "approve" => "approved",
                "request_changes" => "changes_requested",
                _ => "commented",
            };
            let review = q::add_review(c, id, sender, state, &head, at)?;
            (review, sender, state, head, at)
        }
        "dismiss" => {
            let Some(r) = q::last_dismissable_review(c, id)? else {
                return Ok(None);
            };
            q::dismiss_review(c, r.id)?;
            // The dismissed review still names the commit it was made on.
            (r.id, r.user_id, "dismissed", r.commit_id, r.submitted_at)
        }
        _ => return Ok(None),
    };
    let decision = match held {
        None => None,
        Some(_) if state == "commented" => held.clone(),
        Some(_) => {
            let standing = q::standing_reviews(c, id)?;
            Some(if standing.iter().any(|s| s == "changes_requested") {
                "changes_requested".to_owned()
            } else if standing.iter().any(|s| s == "approved") {
                "approved".to_owned()
            } else {
                "review_required".to_owned()
            })
        }
    };
    q::set_review_decision(c, id, decision.as_deref(), at)?;
    let review_id = 80_000_000 + review_id;
    let full = format!("{}/{}", repo.owner, repo.name);
    let user = |uid: i64| -> rusqlite::Result<Value> {
        Ok(match q::user_row(c, uid)? {
            Some(u) => crate::webhooks::user_json(u.id, &u.login, u.avatar_url.as_deref()),
            None => Value::Null,
        })
    };
    let mut p = envelope(repo, &user(sender)?);
    p["action"] = json!(if kind == "dismiss" {
        "dismissed"
    } else {
        "submitted"
    });
    p["review"] = json!({
        "id": review_id,
        "node_id": format!("PRR_kw{review_id}"),
        "user": user(author)?,
        "body": null,
        "commit_id": commit,
        "submitted_at": rfc3339(submitted),
        "state": state,
        "html_url": format!("https://github.com/{full}/pull/{}#pullrequestreview-{review_id}", before.number),
        "pull_request_url": format!("https://api.github.com/repos/{full}/pulls/{}", before.number),
        "author_association": crate::webhooks::author_association(c, repo, Some(author))?,
    });
    p["pull_request"] = pull;
    Ok(Some(Delivery::new("pull_request_review", p)))
}
