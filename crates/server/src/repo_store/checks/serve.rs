//! What a browser gets of a PR's checks:
//!
//! - with the PR's detail ([`brief`]), how many there are of each state, and how each of the last
//!   commits' went;
//! - `GET /api/{owner}/{repo}/pulls/{n}/checks`: every check, and how each commit's went. It's
//!   `no-store`: they change by the second while they run, and a `pull` event with `checks` says so.
//!
//! An older commit's are read with Contents, so they go out only while it's granted. What beghu
//! isn't granted of the two permissions that say how checks stand is in both.

use super::super::serve;
use super::super::serve::{json, readable};
use super::rows::{self, CheckState, CommitChecks};
use crate::App;
use crate::analyses::runs::pr_number;
use crate::auth::Session;
use crate::error::ApiError;
use crate::permissions::MissingPermission;
use axum::extract::{Extension, Path, State};
use axum::http::{HeaderValue, header};
use axum::response::Response;
use repo_db::{Connection, QueryResult, q};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use ts_rs::TS;

/// How a PR's checks stand, for its Brief.
#[derive(Serialize, TS, Default)]
#[ts(export)]
pub struct PullChecksBrief {
    /// Left out until they're read, and when there are none that beghu sees while it may not see them
    /// all.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub counts: Option<CheckCounts>,
    /// What of them beghu isn't granted: Checks, Commit statuses, or both.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<MissingPermission>>")]
    pub missing: Vec<MissingPermission>,
}

/// How many checks a PR has in each state, in the order they're listed: a bar of them, one segment
/// each, is as good as drawn.
#[derive(Serialize, TS, Default, Clone, Copy, PartialEq, Eq)]
#[ts(export)]
pub struct CheckCounts {
    pub failed: i64,
    pub running: i64,
    pub queued: i64,
    pub waiting: i64,
    pub passed: i64,
    pub skipped: i64,
}

/// A PR's checks.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullChecks {
    /// The commit they're of: the PR's head.
    pub head: String,
    /// Whether they were read since that became its head: if not, `checks` may lack some.
    pub read: bool,
    /// As the detail has it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<MissingPermission>>")]
    pub missing: Vec<MissingPermission>,
    /// Failed first, then running, queued, waiting, passed and skipped.
    pub checks: Vec<PullCheck>,
    /// How the checks of each commit went, by its SHA, for those beghu knows of: one it sees none of
    /// is left out while it may not see them all.
    pub commits: BTreeMap<String, CommitChecks>,
}

/// The newest run of one check.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullCheck {
    pub name: String,
    /// The Actions workflow it's a job of.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub workflow: Option<String>,
    /// What tells it from another with the same workflow and name: the event that started it, or its
    /// App.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub of: Option<String>,
    pub state: CheckState,
    /// GitHub's own word, where it says more than the state does: `timed_out`, `cancelled`,
    /// `pending`…
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub word: Option<String>,
    /// Whether it's GitHub Actions', whose checks wait for a runner.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub actions: bool,
    /// Whether the PR can't merge without it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub required: bool,
    /// Since when it runs, or is queued (Unix seconds).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub started_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub completed_at: Option<i64>,
    /// Its output's title, or a commit status's description.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// Its page: on GitHub, but for a commit status, which names its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub url: Option<String>,
}

/// What [`brief`] reads of the store: the counts, and how each commit's checks went.
pub(in super::super) struct Stored {
    pub counts: Option<CheckCounts>,
    pub commits: HashMap<String, CommitChecks>,
}

impl Stored {
    /// With some of them not granted (`missing`), that a commit has no checks is only that beghu
    /// sees none: nothing is said of it.
    pub fn without(mut self, missing: &[MissingPermission]) -> Stored {
        if !missing.is_empty() {
            self.commits.retain(|_, n| n.total > 0);
            self.counts = self.counts.filter(|n| *n != CheckCounts::default());
        }
        self
    }
}

/// PR `number`'s, whose head is `head`. `code`: whether what came with Contents may go out.
pub(in super::super) fn brief(
    c: &Connection,
    number: i64,
    head: &str,
    code: bool,
) -> QueryResult<Stored> {
    let all = q::checks(c, number)?;
    let read = q::checks_read(c, number)?.is_some();
    let mut commits = match code {
        true => super::commits(c, number)?,
        false => HashMap::new(),
    };
    commits.remove(head);
    if !read {
        return Ok(Stored {
            counts: None,
            commits,
        });
    }
    commits.insert(head.to_owned(), rows::count(&all));
    let mut counts = CheckCounts::default();
    for row in rows::newest(&all) {
        *match rows::state_of(row) {
            CheckState::Failed => &mut counts.failed,
            CheckState::Running => &mut counts.running,
            CheckState::Queued => &mut counts.queued,
            CheckState::Waiting => &mut counts.waiting,
            CheckState::Passed => &mut counts.passed,
            CheckState::Skipped => &mut counts.skipped,
        } += 1;
    }
    Ok(Stored {
        counts: Some(counts),
        commits,
    })
}

/// Which of the permissions that say how checks stand the repo's installation doesn't grant.
pub(in super::super) async fn missing(
    app: &App,
    account: i64,
    repo: i64,
) -> Vec<MissingPermission> {
    let Some(installation) = serve::installation(app, account, repo).await else {
        return Vec::new();
    };
    let lacks = |p| app.permissions().missing(installation, p, "read");
    ["checks", "statuses"]
        .into_iter()
        .filter_map(lacks)
        .collect()
}

fn listed(all: &[q::ChecksRow]) -> Vec<PullCheck> {
    let mut newest = rows::newest(all);
    newest.sort_by(|a, b| {
        let by = |c: &q::ChecksRow| (rows::state_of(c), c.required != Some(true));
        by(a)
            .cmp(&by(b))
            .then_with(|| a.workflow.cmp(&b.workflow))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.key.cmp(&b.key))
    });
    let reads_as = |c: &q::ChecksRow| (c.workflow.clone(), c.name.clone());
    let mut alike: HashMap<_, Vec<&q::ChecksRow>> = HashMap::new();
    for c in &newest {
        alike.entry(reads_as(c)).or_default().push(c);
    }
    // What the ones that read the same differ by.
    let of = |c: &q::ChecksRow| {
        let others = alike.get(&reads_as(c))?;
        let differ = |f: fn(&q::ChecksRow) -> &Option<String>| others.iter().any(|o| f(o) != f(c));
        if differ(|c| &c.event) {
            return c.event.clone();
        }
        differ(|c| &c.app).then(|| c.app.clone()).flatten()
    };
    newest
        .iter()
        .map(|c| {
            let state = rows::state_of(c);
            let plain = match state {
                CheckState::Failed => "failure",
                CheckState::Running => "in_progress",
                CheckState::Queued => "queued",
                CheckState::Waiting => "waiting",
                CheckState::Passed => "success",
                CheckState::Skipped => "skipped",
            };
            PullCheck {
                name: c.name.clone(),
                workflow: c.workflow.clone(),
                of: of(c),
                state,
                word: (c.state != plain).then(|| c.state.clone()),
                actions: c.app.as_deref() == Some(rows::ACTIONS),
                required: c.required == Some(true),
                started_at: c.started_at,
                completed_at: c.completed_at,
                title: c.title.clone(),
                // A commit status says what it likes.
                url: c
                    .url
                    .clone()
                    .filter(|u| u.starts_with("https://") || u.starts_with("http://")),
            }
        })
        .collect()
}

/// `GET /api/{owner}/{repo}/pulls/{n}/checks`; `404` while nothing of the PR is read.
pub async fn checks(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let number = pr_number(&number)?;
    let repo = readable(&app, &s, &owner, &name).await?;
    let id = repo.id;
    let held = app.repo_store().read(&app, s.account, id, move |c, code| {
        let Some(p) = q::pull(c, number)? else {
            return Ok(None);
        };
        let stored = brief(c, number, &p.head_sha, code)?;
        Ok(Some((p.head_sha, stored, listed(&q::checks(c, number)?))))
    });
    let (head, stored, checks) = held.await?.flatten().ok_or(ApiError::Gone)?;
    let missing = missing(&app, s.account, id).await;
    let read = stored.counts.is_some();
    let stored = stored.without(&missing);
    let mut res = json(PullChecks {
        head,
        read,
        missing,
        checks,
        commits: stored.commits.into_iter().collect(),
    });
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}
