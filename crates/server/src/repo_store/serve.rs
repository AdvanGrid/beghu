//! What a browser gets of a PR's code, for an account that may read it ([`super::RepoStore::read`]):
//!
//! - the detail's `pull` section ([`section`]): GitHub's totals, the busiest folders and the last
//!   commits (the panel's Brief), and the names the two lists below are at;
//! - `GET /api/{owner}/{repo}/pulls/{n}/files/{digest}`: the file list, by folder
//!   (`folders.rs`), with each file's blobs once the PR's code is read, which name its diff
//!   (`file.rs`);
//! - `GET /api/{owner}/{repo}/pulls/{n}/commits/{digest}`: the commits.
//!
//! What a link to Files needs first, that list and one file's diff, is one answer (`file.rs`).
//!
//! Both lists are `private, immutable`, so each is named by what's in it (the head alone doesn't
//! name the commits: a base branch that moves gives it others) and by the version of the form it's
//! sent in. A new list has a new address, and an old one is a `404`, which tells the tab to read the
//! detail again.
//!
//! What came with Contents goes out only while the installation grants it: commits listed from the
//! history and how far behind its base branch a PR is. The section says what's missing, and that the
//! PR's code is being read for the first time.
//!
//! - `POST /api/{owner}/{repo}/pulls/{n}/select`: someone looks at the PR now. Its reads go first,
//!   and GitHub's head is compared with the one read. Nothing on screen waits for it: `204` before
//!   GitHub is asked anything. It takes the same access as reading the store does.
//! - `PUT /api/open`: which PR a tab shows now (live.rs). Selecting one is an act, this is how things
//!   are: what's read every so often of a PR is read while it's open.

use super::checks::{self, CommitChecks, PullChecksBrief};
use super::folders::{self, PullBusyFolder, PullFolder, RULES};
use super::read::Target;
use super::{Readable, RepoStore, file};
use crate::App;
use crate::analyses::runs::pr_number;
use crate::auth::Session;
use crate::error::ApiError;
use crate::live::Push;
use crate::permissions::MissingPermission;
use axum::Json;
use axum::extract::{Extension, Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mirror_db::Caller;
use repo_db::{Connection, QueryResult, q};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

const IMMUTABLE: &str = "private, max-age=31536000, immutable";
/// The version of [`PullCommits`]'s form: part of the list's address, so one in an older form is
/// never served from a cache.
const COMMITS_FORM: u32 = 2;
/// The same of [`PullFiles`]; the rules it's grouped by have their own, [`RULES`].
const FILES_FORM: u32 = 3;
/// How many commits the Brief shows, and how much of each one's title.
const LAST_COMMITS: i64 = 3;
const TITLE_MAX: usize = 200;

/// What a PR changes, all told: the detail's `pull` section.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullSection {
    /// The head these were read at.
    pub head: String,
    pub files: i64,
    pub additions: i64,
    pub deletions: i64,
    pub commits: i64,
    /// Names the file list.
    pub digest: String,
    /// Names the commits' list; left out until there's one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub commits_digest: Option<String>,
    /// How many commits its base branch has that it doesn't, for an open PR whose code is read.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub behind: Option<i64>,
    /// While its code is read for the first time, with every other open PR's or on its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reading: Option<PullReading>,
    /// Why beghu can't read its code, if it can't.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub missing: Option<MissingPermission>,
    /// The five folders with the most changed lines, most first: ranked as the file list is.
    pub busiest: Vec<PullBusyFolder>,
    /// The last three commits, newest first.
    pub last_commits: Vec<PullLastCommit>,
    /// How its checks stand.
    pub checks: PullChecksBrief,
    /// `true` while they're behind a push, or a new base branch, that beghu knows of.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub updating: bool,
}

/// Whose code is read for the first time.
#[derive(Serialize, TS, Clone, Copy)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum PullReading {
    /// The whole repo's: it was synced, or its owner let beghu read code, a moment ago.
    Repo,
    /// The PR's.
    Pull,
}

/// One of a PR's last commits, as its Brief shows it.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullLastCommit {
    pub sha: String,
    /// Its message's first line, cut at 200 characters.
    pub title: String,
    pub author: PullCommitAuthor,
    /// When it was authored (Unix seconds).
    pub at: i64,
    #[serde(flatten)]
    pub lines: CommitLines,
    /// How its checks went, once beghu knows (an older commit's only with Contents).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub checks: Option<CommitChecks>,
}

/// How many lines a commit changes, once beghu knows (GitHub says so only with Contents).
#[derive(Serialize, TS)]
pub struct CommitLines {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub additions: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deletions: Option<i64>,
}

impl PullLastCommit {
    fn of(c: q::LastCommitsRow, checks: Option<CommitChecks>) -> PullLastCommit {
        let title = c.message.lines().next().unwrap_or("");
        PullLastCommit {
            checks,
            sha: c.sha,
            title: title.chars().take(TITLE_MAX).collect(),
            author: PullCommitAuthor {
                name: c.author_name,
                login: c.author_login,
            },
            at: c.authored_at,
            lines: CommitLines {
                additions: c.additions,
                deletions: c.deletions,
            },
        }
    }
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
    let longest = app.repo_store().cfg.longest_history as i64;
    let held = app
        .repo_store()
        .read(app, account, repo, move |c, code| {
            let Some(mut p) = q::pull(c, number)? else {
                return Ok(None);
            };
            let mut commits = q::last_commits(c, number, LAST_COMMITS)?;
            if p.from_history.is_some() && !code {
                // On its way out of the store.
                (p.commits_head, p.from_history) = (None, None);
                commits.clear();
            }
            let read = match code {
                true => q::pull_code(c, number)?,
                false => None,
            };
            let reading = match (code, &read) {
                // Nothing reads it: GitHub's own list of its commits is all there is.
                (true, None) if q::too_long(c, longest)? => None,
                (true, None) if q::catching_up(c, number)? => Some(PullReading::Repo),
                (true, None) => Some(PullReading::Pull),
                _ => None,
            };
            let busiest = match p.busiest.as_deref().and_then(folders::from_kept) {
                Some(kept) => kept,
                None => folders::busiest(q::files(c, number)?),
            };
            let checks = checks::brief(c, number, &p.head_sha, code)?;
            Ok(Some((p, busiest, commits, read, reading, code, checks)))
        })
        .await;
    let (p, busiest, commits, read, reading, code, stored) = match held {
        Ok(p) => p.flatten()?,
        Err(e) => {
            eprintln!("repo store: reading PR {number} of repo {repo}: {e}");
            return None;
        }
    };
    let behind_a_push = head.is_some_and(|h| h != p.head_sha)
        || base.is_some_and(|b| b != p.base_ref)
        || p.commits_head.as_ref().is_some_and(|h| *h != p.head_sha);
    let failed = || {
        let f = app.repo_store().failing_lists(repo, number);
        f.is_some_and(|f| f.wait.is_none())
    };
    let digest = files_address(&p, read.as_ref());
    let unseen = checks::missing(app, account, repo).await;
    let stored = stored.without(&unseen);
    Some(PullSection {
        updating: behind_a_push && !(p.commits_head.is_some() && failed()),
        behind: read
            .as_ref()
            .filter(|_| p.closed_at.is_none())
            .map(|r| r.behind),
        reading: reading.filter(|_| !failed()),
        missing: match code {
            true => None,
            false => missing(app, account, repo).await,
        },
        head: p.head_sha,
        files: p.file_count,
        additions: p.additions,
        deletions: p.deletions,
        commits: p.from_history.unwrap_or(p.commit_count),
        digest,
        commits_digest: p
            .commits_head
            .map(|_| address(&p.commits_digest, COMMITS_FORM)),
        busiest,
        last_commits: commits
            .into_iter()
            .map(|c| {
                let checks = stored.commits.get(&c.sha).copied();
                PullLastCommit::of(c, checks)
            })
            .collect(),
        checks: PullChecksBrief {
            counts: stored.counts,
            missing: unseen,
        },
    })
}

/// Why the repo's installation doesn't let beghu read its code, as far as beghu knows.
async fn missing(app: &App, account: i64, repo: i64) -> Option<MissingPermission> {
    let installation = installation(app, account, repo).await?;
    app.permissions().missing(installation, "contents", "read")
}

/// The installation that reaches the repo, as the account's mirror has it.
pub(super) async fn installation(app: &App, account: i64, repo: i64) -> Option<i64> {
    let row = app.mirrors().read(account, Caller::Request, move |c| {
        mirror_db::q::repo_installation(c, repo)
    });
    row.await.ok()??.installation_id
}

/// Whether the files' sides are those of the file list: the code of a push comes after its list.
fn sides_known(p: &q::PullRow, read: &q::PullCodeRow) -> bool {
    hex(&read.head) == p.head_sha
}

/// The file list's address. With the sides it's another list, which the merge base names: it's what
/// they were before, and the list has what they are now.
fn files_address(p: &q::PullRow, read: Option<&q::PullCodeRow>) -> String {
    let base = read.filter(|r| sides_known(p, r));
    let base = base.map(|r| format!("-{}", &hex(&r.merge_base)[..12]));
    let digest = format!("{}{}", p.files_digest, base.unwrap_or_default());
    address(
        &digest,
        format_args!("{RULES}.{FILES_FORM}.{}", file::version()),
    )
}

pub(super) fn hex(sha: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    // A list has hundreds of these.
    let mut out = String::with_capacity(sha.len() * 2);
    for b in sha {
        out.push(DIGITS[usize::from(b >> 4)].into());
        out.push(DIGITS[usize::from(b & 15)].into());
    }
    out
}

/// A list's address: what it holds, and the version of the form it's sent in.
fn address(digest: &str, form: impl std::fmt::Display) -> String {
    format!("{digest}-{form}")
}

/// The repo a request names, if its account may read the store; `404` otherwise.
pub(super) async fn readable(
    app: &App,
    s: &Session,
    owner: &str,
    name: &str,
) -> Result<Readable, ApiError> {
    RepoStore::readable(app, s.account, owner, name)
        .await?
        .ok_or(ApiError::Gone)
}

/// PR `number` of `repo`, with the installation that reads it; `404` if the account's mirror holds no
/// such PR.
pub(super) async fn target(
    app: &App,
    s: &Session,
    repo: &Readable,
    number: i64,
) -> Result<Target, ApiError> {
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
    Ok(Target {
        repo: id,
        owner: repo.owner.clone(),
        name: repo.name.clone(),
        number,
        installation,
    })
}

/// The files a PR changes. GitHub lists 3,000 at most; the detail has the true total.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullFiles {
    /// Most changed lines first, generated files left out of the count.
    pub folders: Vec<PullFolder>,
    /// The version their diffs are asked for with; left out while beghu doesn't know the files'
    /// blobs before the PR, so there are no diffs to ask for.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub diffs: Option<String>,
}

/// The commits of a PR: all of them by the repo's history (10,000 at most), or GitHub's own newest
/// 250; the detail has the true total.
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
    #[serde(flatten)]
    pub lines: CommitLines,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullCommitAuthor {
    /// As the commit has it.
    pub name: String,
    /// The GitHub account its email belongs to, if any.
    pub login: Option<String>,
}

/// `body` as JSON, as `Json` answers it. That one writes into a `BytesMut`, which takes a diff of a
/// MB or two, its lines a string each, three times as long as a `Vec` does.
pub(super) fn json(body: impl Serialize) -> Response {
    match serde_json::to_vec(&body) {
        Ok(json) => ([(header::CONTENT_TYPE, "application/json")], json).into_response(),
        // `Json` says why it can't be written.
        Err(_) => Json(body).into_response(),
    }
}

pub(super) fn immutable(body: impl Serialize) -> Response {
    let mut res = json(body);
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(IMMUTABLE));
    res
}

/// PR `number`'s file list as the store has it now, with its address; `None` while nothing of it is
/// read. `code`: whether the account may have what came with Contents.
pub(super) fn list(
    c: &Connection,
    number: i64,
    code: bool,
) -> QueryResult<Option<(String, PullFiles)>> {
    let named = || -> QueryResult<_> {
        let Some(p) = q::pull(c, number)? else {
            return Ok(None);
        };
        let read = q::pull_code(c, number)?.filter(|r| code && sides_known(&p, r));
        Ok(Some((files_address(&p, read.as_ref()), read.is_some())))
    };
    let at = named()?;
    let files = q::files(c, number)?;
    let sides = q::sides(c, number)?;
    // A push stored meanwhile: these may be another list's, and nothing wrong is kept for good.
    let Some((at, read)) = at else {
        return Ok(None);
    };
    if named()?.is_none_or(|(now, _)| now != at) {
        return Ok(None);
    }
    let files = PullFiles {
        diffs: read.then(file::version),
        folders: folders::group(files, if read { &sides } else { &[] }),
    };
    Ok(Some((at, files)))
}

/// `GET /api/{owner}/{repo}/pulls/{n}/files/{digest}`.
pub async fn files(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number, digest)): Path<(String, String, String, String)>,
) -> Result<Response, ApiError> {
    let number = pr_number(&number)?;
    let repo = readable(&app, &s, &owner, &name).await?;
    let files = app
        .repo_store()
        .read(&app, s.account, repo.id, move |c, code| {
            Ok(list(c, number, code)?.filter(|(at, _)| *at == digest))
        })
        .await?
        .flatten()
        .ok_or(ApiError::Gone)?;
    Ok(immutable(files.1))
}

/// `GET /api/{owner}/{repo}/pulls/{n}/commits/{digest}`.
pub async fn commits(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number, digest)): Path<(String, String, String, String)>,
) -> Result<Response, ApiError> {
    let number = pr_number(&number)?;
    let repo = readable(&app, &s, &owner, &name).await?;
    let commits = app
        .repo_store()
        .read(&app, s.account, repo.id, move |c, code| {
            // The list first: if a push is stored between the two, the address is the old list's no
            // more, and nothing wrong is kept for good.
            let commits = q::commits(c, number)?;
            let at = q::pull(c, number)?
                .filter(|p| code || p.from_history.is_none())
                .map(|p| address(&p.commits_digest, COMMITS_FORM));
            Ok((at.as_deref() == Some(&*digest)).then_some(commits))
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
                lines: CommitLines {
                    additions: c.additions,
                    deletions: c.deletions,
                },
            })
            .collect(),
    }))
}

/// What a tab shows now.
#[derive(Deserialize, TS)]
#[ts(export)]
pub struct Open {
    /// The name its stream gave it.
    tab: String,
    /// The PR; `null` for anything else, and while the tab is in the background.
    pull: Option<OpenPull>,
}

#[derive(Deserialize, TS)]
#[ts(export)]
pub struct OpenPull {
    owner: String,
    repo: String,
    #[ts(type = "number")]
    number: i64,
}

/// `PUT /api/open`: the tab shows this PR, until it says otherwise or its stream ends (live.rs).
pub async fn open(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Json(o): Json<Open>,
) -> Result<StatusCode, ApiError> {
    let pr = match o.pull {
        Some(p) => match readable(&app, &s, &p.owner, &p.repo).await {
            Ok(repo) => Some((repo.id, p.number)),
            Err(e) => {
                app.hub().opened(s.account, &o.tab, None);
                return Err(e);
            }
        },
        None => None,
    };
    // One whose stream just ended hears its new name from the next.
    match app.hub().opened(s.account, &o.tab, pr) {
        true => Ok(StatusCode::NO_CONTENT),
        false => Err(ApiError::Gone),
    }
}

/// `POST /api/{owner}/{repo}/pulls/{n}/select`.
pub async fn select(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    let number = pr_number(&number)?;
    let repo = readable(&app, &s, &owner, &name).await?;
    let target = target(&app, &s, &repo, number).await?;
    let id = repo.id;
    let store = app.repo_store();
    store.note_selected(s.account, (id, number));
    // It's being retried already: they hear of the wait it's in.
    let failing = store.failing(id, number);
    for f in failing.into_iter().filter(|f| f.wait.is_some()) {
        app.hub().publish(s.account, Push::Fetch(f));
    }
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
    // What git brings needn't wait for what the API says, unless there's a push nobody told of.
    super::code::queue(&app, &target, 0, true);
    checks::now(&app, target.clone());
    store.queue.selected(&app, target);
    Ok(StatusCode::NO_CONTENT)
}
