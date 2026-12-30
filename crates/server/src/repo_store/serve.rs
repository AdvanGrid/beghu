//! What a browser gets of a PR's code, for an account that may read it ([`super::RepoStore::read`]):
//!
//! - the detail's `pull` section ([`section`]): GitHub's totals, and the names the two lists below
//!   are at;
//! - `GET /api/{owner}/{repo}/pulls/{n}/files/{digest}`: the file list, by folder
//!   (`folders.rs`);
//! - `GET /api/{owner}/{repo}/pulls/{n}/commits/{head}?base=<branch>`: the commits. The branch is
//!   part of the address because another base gives the same head other commits.
//!
//! Both lists are `private, immutable`: a new list has a new address, and an old one is a `404`,
//! which tells the tab to read the detail again.
//!
//! - `POST /api/{owner}/{repo}/pulls/{n}/select`: someone looks at the PR now. Its reads go first,
//!   and GitHub's head is compared with the one read. Nothing on screen waits for it: `204` before
//!   GitHub is asked anything.

use super::folders::{self, PullFolder, RULES};
use super::read::Target;
use crate::App;
use crate::analyses::runs::{pr_number, readable_repo};
use crate::auth::Session;
use crate::error::ApiError;
use crate::live::Push;
use axum::Json;
use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mirror_db::Caller;
use repo_db::q;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

const IMMUTABLE: &str = "private, max-age=31536000, immutable";

/// What a PR changes, all told: the detail's `pull` section.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullSection {
    /// The head these were read at, which names the commits' list.
    pub head: String,
    pub files: i64,
    pub additions: i64,
    pub deletions: i64,
    pub commits: i64,
    /// Names the file list.
    pub digest: String,
    /// `true` while they're behind a push, or a new base branch, that beghu knows of.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub updating: bool,
}

/// PR `number`'s section, for a detail whose mirror has it at `head` on branch `base`: `None`
/// while nothing of it is read yet, or if the store can't be read (the detail goes out without).
pub async fn section(
    app: &App,
    account: i64,
    repo: i64,
    number: i64,
    head: Option<&str>,
    base: Option<&str>,
) -> Option<PullSection> {
    let held = app
        .repo_store()
        .read(app, account, repo, move |c| q::pull(c, number))
        .await;
    let p = match held {
        Ok(p) => p.flatten()?,
        Err(e) => {
            eprintln!("repo store: reading PR {number} of repo {repo}: {e}");
            return None;
        }
    };
    Some(PullSection {
        updating: head.is_some_and(|h| h != p.head_sha) || base.is_some_and(|b| b != p.base_ref),
        head: p.head_sha,
        files: p.file_count,
        additions: p.additions,
        deletions: p.deletions,
        commits: p.commit_count,
        digest: address(&p.files_digest),
    })
}

/// A list's address: what it holds, and the rules it's grouped by.
fn address(digest: &str) -> String {
    format!("{digest}-{RULES}")
}

/// The files a PR changes. GitHub lists 3,000 at most; the detail has the true total.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullFiles {
    /// Most changed lines first, generated files left out of the count.
    pub folders: Vec<PullFolder>,
}

/// The commits of a PR: the newest 250; the detail has the true total.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullCommits {
    /// Oldest first.
    pub commits: Vec<PullCommit>,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullCommit {
    pub sha: String,
    /// The whole message; its first line is its title.
    pub message: String,
    pub author: PullCommitAuthor,
    /// When it was authored (Unix seconds).
    pub at: i64,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullCommitAuthor {
    /// As the commit has it.
    pub name: String,
    /// The GitHub account its email belongs to, if any.
    pub login: Option<String>,
}

fn immutable(body: impl Serialize) -> Response {
    let mut res = Json(body).into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(IMMUTABLE));
    res
}

/// `GET /api/{owner}/{repo}/pulls/{n}/files/{digest}`.
pub async fn files(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number, digest)): Path<(String, String, String, String)>,
) -> Result<Response, ApiError> {
    let number = pr_number(&number)?;
    let repo = readable_repo(&app, s.account, &owner, &name)
        .await?
        .ok_or(ApiError::Gone)?;
    let files = app
        .repo_store()
        .read(&app, s.account, repo.id, move |c| {
            match q::pull(c, number)? {
                Some(p) if address(&p.files_digest) == digest => q::files(c, number).map(Some),
                _ => Ok(None),
            }
        })
        .await?
        .flatten()
        .ok_or(ApiError::Gone)?;
    Ok(immutable(PullFiles {
        folders: folders::group(files),
    }))
}

#[derive(Deserialize)]
pub struct CommitsQuery {
    base: String,
}

/// `GET /api/{owner}/{repo}/pulls/{n}/commits/{head}?base=<branch>`.
pub async fn commits(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number, head)): Path<(String, String, String, String)>,
    Query(at): Query<CommitsQuery>,
) -> Result<Response, ApiError> {
    let number = pr_number(&number)?;
    let repo = readable_repo(&app, s.account, &owner, &name)
        .await?
        .ok_or(ApiError::Gone)?;
    let commits = app
        .repo_store()
        .read(&app, s.account, repo.id, move |c| {
            match q::pull(c, number)? {
                Some(p) if p.head_sha == head && p.base_ref == at.base => {
                    q::commits(c, number).map(Some)
                }
                _ => Ok(None),
            }
        })
        .await?
        .flatten()
        .ok_or(ApiError::Gone)?;
    Ok(immutable(PullCommits {
        commits: commits
            .into_iter()
            .map(|c| PullCommit {
                sha: c.sha,
                message: c.message,
                author: PullCommitAuthor {
                    name: c.author_name,
                    login: c.author_login,
                },
                at: c.authored_at,
            })
            .collect(),
    }))
}

/// `POST /api/{owner}/{repo}/pulls/{n}/select`.
pub async fn select(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    let number = pr_number(&number)?;
    let repo = readable_repo(&app, s.account, &owner, &name)
        .await?
        .ok_or(ApiError::Gone)?;
    let id = repo.id;
    let installation = app
        .mirrors()
        .read(s.account, Caller::Request, move |c| {
            use mirror_db::q;
            Ok(match q::pull_head(c, id, number)? {
                Some(_) => q::repo_installation(c, id)?.and_then(|r| r.installation_id),
                None => None,
            })
        })
        .await?
        // An issue, or a PR the mirror doesn't hold.
        .ok_or(ApiError::Gone)?;
    let store = app.repo_store();
    store.note_selected(s.account, (id, number));
    // It's being retried already: they hear of the wait it's in.
    let failing = store.failing_for(s.account).into_iter();
    for f in failing.filter(|f| f.number == number && f.wait.is_some()) {
        app.hub().publish(s.account, Push::Fetch(f));
    }
    let target = Target {
        repo: id,
        owner: repo.owner,
        name: repo.name,
        number,
        installation,
    };
    // Kept in the store by a job: a repo whose writer is busy holds nobody up.
    app.spawn(move |app| async move {
        let now = crate::now();
        let store = &app.repo_store().stores;
        let marked = store
            .write(id, Caller::Sweep, move |tx| q::select_pull(tx, number, now))
            .await;
        if let Err(e) = marked
            && !matches!(e, dbrt::Error::Sealed | dbrt::Error::Deleted)
        {
            eprintln!("repo store: marking PR {number} of repo {id} selected: {e}");
        }
    });
    store.queue.selected(&app, target);
    Ok(StatusCode::NO_CONTENT)
}
