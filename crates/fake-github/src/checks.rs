//! Checks: what GitHub's rollup says of a commit, and the webhooks that come as it changes
//! (docs/research/github-check-webhooks.md).
//!
//! - **A fixture PR's checks follow from its id** ([`derived`]): about 70% all passed, 12% one
//!   failing, 8% some still running, 5% another App's and commit statuses alone, 5% none, with 3 to
//!   12 checks each. Its older commits' mostly passed. The state PRs' say what their titles do. A
//!   commit pushed later has none until something runs.
//! - **The rollup lists every suite's newest attempts**: a re-run takes the place of the old attempt
//!   in its suite, and a second run of a workflow on the same commit stands beside the first. Of
//!   statuses it has each context's newest. A check is required by its name, on every base branch
//!   but `open` ([`REQUIRED`]).
//! - **What a token lacks** is left out as GitHub does it: without Checks and Commit statuses the
//!   rollup is refused, with one of them the other's entries are `null`, without Actions each check's
//!   workflow run is, and a commit's own rollup needs Contents.
//! - **The webhooks**: `check_run` `created` as it's queued and `completed` at its end, with nothing
//!   between them; `check_suite` `completed` just before its last check's; a `status` for each; and
//!   `workflow_job` `queued`, `in_progress` and `completed`, for Actions' jobs. That last one's shape
//!   is GitHub's documented one: no App here has been sent any.
//! - **What moves them**: `POST /checks/check` moves one, and `POST /checks/run` starts a run that
//!   goes by itself, ending after `over` seconds. Started with `--checks auto`, a push does that too.
//!   Otherwise nothing moves unless told to. `PUT /checks` with `hold` stops what moves by itself
//!   where it is, until it's told to go on; its `auto` is the flag's, until a reset.

use crate::Fake;
use crate::api::{self, Token, can_see, rfc3339};
use crate::control::bad_request;
use crate::webhooks::{Delivery, envelope};
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use fake_db::q::{self, CommitChecksRow as Check};
use rusqlite::{Connection, Transaction};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const RUN: i64 = 0;
const STATUS: i64 = 1;
const ACTIONS: &str = "github-actions";
/// The checks the rules of each base branch but `open` require, by name.
const REQUIRED: [&str; 3] = ["server", "web", "test (1)"];
/// How often what moves by itself is looked at.
const TICK: Duration = Duration::from_millis(100);
/// Ids from here on are of checks made since the start; the fixture's are below.
const MADE: i64 = 20_000_000_000_000;

/// Since when the fixture's running checks run.
static STARTED: LazyLock<i64> = LazyLock::new(crate::now);

/// The running checks' own state.
pub(crate) struct Checks {
    /// When they were held, on the real clock (ms).
    held: Mutex<Option<i64>>,
    /// Pushes start runs: now, and after a reset.
    auto: AtomicBool,
    by_default: bool,
}

impl Checks {
    pub(crate) fn new(auto: bool) -> Checks {
        LazyLock::force(&STARTED);
        Checks {
            held: Mutex::default(),
            auto: auto.into(),
            by_default: auto,
        }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Option<i64>> {
        self.held.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What was held goes on.
    pub(crate) fn release(&self) {
        *self.held() = None;
    }

    /// As it started.
    pub(crate) fn reset(&self) {
        self.release();
        self.auto.store(self.by_default, Relaxed);
    }
}

fn now_ms() -> i64 {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since.map_or(0, |d| d.as_millis() as i64)
}

// --- what a commit's checks are -----------------------------------------------------------------

fn check(id: i64, sha: &str, name: &str) -> Check {
    Check {
        id,
        sha: sha.to_owned(),
        kind: RUN,
        name: name.to_owned(),
        app: None,
        suite: None,
        run: None,
        workflow: None,
        event: None,
        status: "queued".into(),
        conclusion: None,
        started_at: None,
        completed_at: None,
        title: None,
        url: None,
        starts_ms: None,
        ends_ms: None,
        ends: None,
    }
}

/// An Actions job of the workflow `workflow`'s run number `run`.
fn job(id: i64, sha: &str, name: &str, workflow: &str, run: i64) -> Check {
    Check {
        app: Some(ACTIONS.into()),
        suite: Some(run + 1),
        run: Some(run),
        workflow: Some(workflow.into()),
        event: Some("pull_request".into()),
        ..check(id, sha, name)
    }
}

/// How a fixture check stands.
#[derive(Clone, Copy, PartialEq)]
enum As {
    Passed,
    Failed,
    Skipped,
    Running,
    Queued,
}

fn stand(c: Check, how: As, at: i64, took: i64) -> Check {
    let (status, conclusion) = match how {
        As::Passed => ("completed", Some("success")),
        As::Failed => ("completed", Some("failure")),
        As::Skipped => ("completed", Some("skipped")),
        As::Running => ("in_progress", None),
        As::Queued => ("queued", None),
    };
    let started = match how {
        As::Queued => at,
        _ => at + 8,
    };
    Check {
        status: status.into(),
        conclusion: conclusion.map(str::to_owned),
        started_at: Some(started),
        completed_at: conclusion.map(|_| match how {
            As::Skipped => started,
            _ => started + took,
        }),
        ..c
    }
}

/// A commit status.
fn said(id: i64, sha: &str, context: &str, state: &str, text: &str, at: i64) -> Check {
    Check {
        kind: STATUS,
        status: state.into(),
        started_at: Some(at),
        title: Some(text.into()),
        ..check(id, sha, context)
    }
}

/// The jobs a fixture PR's checks are the first few of: the workflow, the name, and how long it
/// takes.
const JOBS: [(&str, &str, i64); 12] = [
    ("CI", "server", 302),
    ("CI", "web", 48),
    ("CI", "lint", 31),
    ("CI", "e2e", 214),
    ("CI", "docker", 166),
    ("Perf", "compare", 405),
    ("CI", "supply-chain", 22),
    ("CI", "zizmor", 9),
    ("Analysis", "fixtures", 57),
    ("CI", "contract", 74),
    ("Perf", "sync", 388),
    ("Pages", "preview", 41),
];

/// The checks of commit `k` of `last` of a fixture PR, which was made at `at`. Only an `open` PR's run
/// still.
fn derived(
    (issue, number): (i64, i64),
    sha: &str,
    (k, last): (i64, i64),
    at: i64,
    open: bool,
) -> Vec<Check> {
    use fixture::state;
    let base = (issue % 100_000_000) * 100_000 + (k % 1_000) * 100;
    let head = k == last;
    let pick = (issue as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 32;
    let of_state = (number >= state::LARGE).then_some(number);
    let others = || {
        let codecov = Check {
            app: Some("codecov".into()),
            suite: Some(base + 90),
            title: Some("87.31% of diff hit (target 85.00%)".into()),
            ..check(base + 1, sha, "codecov/patch")
        };
        vec![
            stand(codecov, As::Passed, at, 4),
            said(
                base + 2,
                sha,
                "buildkite/beghu",
                "success",
                "Build #4118 passed (3 minutes, 12 seconds)",
                at + 192,
            ),
            said(
                base + 3,
                sha,
                "netlify/beghu/deploy-preview",
                "success",
                "Deploy Preview ready!",
                at + 61,
            ),
        ]
    };
    let jobs = |n: usize, how: &dyn Fn(usize) -> As| -> Vec<Check> {
        let of = |j: usize, (workflow, name, took): (&str, &str, i64)| {
            let run = base
                + 60
                + 2 * ["CI", "Perf", "Analysis", "Pages"]
                    .iter()
                    .position(|w| *w == workflow)
                    .unwrap_or(0) as i64;
            let how = how(j);
            let at = if matches!(how, As::Running | As::Queued) {
                *STARTED
            } else {
                at
            };
            stand(
                job(base + j as i64, sha, name, workflow, run),
                how,
                at,
                took,
            )
        };
        JOBS.iter()
            .take(n)
            .enumerate()
            .map(|(j, job)| of(j, *job))
            .collect()
    };
    let n = 3 + (pick / 100 % 10) as usize;
    if !head {
        // Of one in nine, a check failed.
        let failed = (pick as i64 + k) % 9 == 0;
        return match of_state {
            Some(state::NO_CHECKS) => Vec::new(),
            Some(state::OTHER_CI) => others(),
            _ => jobs(n, &|j| match (j == 1 && failed, j == 7) {
                (true, _) => As::Failed,
                (_, true) => As::Skipped,
                _ => As::Passed,
            }),
        };
    }
    match of_state {
        Some(state::CHECKS_RUNNING) => jobs(8, &|j| match j {
            0 | 3 => As::Running,
            4 => As::Queued,
            5 => As::Queued,
            7 => As::Skipped,
            _ => As::Passed,
        }),
        Some(state::REQUIRED_FAILING) => jobs(7, &|j| match j {
            0 => As::Failed,
            _ => As::Passed,
        }),
        Some(state::OPTIONAL_FAILING) => jobs(7, &|j| match j {
            3 => As::Failed,
            _ => As::Passed,
        }),
        Some(state::NO_CHECKS) => Vec::new(),
        Some(state::THIRTY_JOBS) => (1..=30)
            .map(|j| {
                let c = job(base + j, sha, &format!("test ({j})"), "Matrix", base + 60);
                let how = if j == 17 { As::Failed } else { As::Passed };
                stand(c, how, at, 40 + 7 * (j % 11))
            })
            .collect(),
        Some(state::OTHER_CI) => others(),
        Some(_) => jobs(8, &|_| As::Passed),
        None => match pick % 100 {
            0..70 => jobs(n, &|j| if j == 7 { As::Skipped } else { As::Passed }),
            70..82 => jobs(n, &|j| if j == 1 { As::Failed } else { As::Passed }),
            82..90 if open => jobs(n, &|j| match j {
                1 => As::Running,
                2 => As::Queued,
                _ => As::Passed,
            }),
            90..95 => others(),
            95.. => Vec::new(),
            _ => jobs(n, &|_| As::Passed),
        },
    }
}

/// Every check the commit has had.
fn all(c: &Connection, repo: i64, sha: &str) -> rusqlite::Result<Vec<Check>> {
    if q::is_checked(c, repo, sha)? {
        return q::commit_checks(c, repo, sha);
    }
    Ok(match q::pull_of_commit(c, repo, sha)? {
        Some(p) => {
            let i = q::issue(c, p.issue_id)?;
            derived(
                (p.issue_id, i.number),
                sha,
                (p.k, p.last),
                p.at,
                i.state == "open",
            )
        }
        None => Vec::new(),
    })
}

fn put(tx: &Transaction, repo: i64, c: &Check) -> rusqlite::Result<()> {
    q::put_check(
        tx,
        c.id,
        repo,
        &c.sha,
        c.kind,
        &c.name,
        c.app.as_deref(),
        c.suite,
        c.run,
        c.workflow.as_deref(),
        c.event.as_deref(),
        &c.status,
        c.conclusion.as_deref(),
        c.started_at,
        c.completed_at,
        c.title.as_deref(),
        c.url.as_deref(),
        c.starts_ms,
        c.ends_ms,
        c.ends.as_deref(),
    )?;
    Ok(())
}

/// The commit's checks are rows from here on.
fn own(tx: &Transaction, repo: i64, sha: &str) -> rusqlite::Result<Vec<Check>> {
    let checks = all(tx, repo, sha)?;
    if !q::is_checked(tx, repo, sha)? {
        q::set_checked(tx, repo, sha)?;
        for c in &checks {
            put(tx, repo, c)?;
        }
    }
    Ok(checks)
}

/// What the rollup lists: each suite's newest attempt at a job, and each context's newest status.
fn rollup(all: Vec<Check>) -> Vec<Check> {
    let mut newest: BTreeMap<(i64, Option<i64>, String), Check> = BTreeMap::new();
    for c in all {
        newest.insert((c.kind, c.suite, c.name.clone()), c);
    }
    let mut out: Vec<Check> = newest.into_values().collect();
    out.sort_by_key(|c| (c.kind, c.id));
    out
}

// --- GraphQL ------------------------------------------------------------------------------------

/// What a token may see of checks.
struct Sees {
    checks: bool,
    statuses: bool,
    actions: bool,
    contents: bool,
}

/// Answers `PullChecks` and `SweepPullChecks`.
pub(crate) async fn answer(
    fake: &Fake,
    token: Token,
    secret: String,
    op: &str,
    vars: &Value,
) -> Response {
    let now = fake.now();
    let (vars, sweep) = (vars.clone(), op == "SweepPullChecks");
    let done = fake.state().truth.read(move |c| {
        let text = |k: &str| vars[k].as_str().unwrap_or_default();
        let (owner, name) = (text("owner"), text("name"));
        let repo = match q::repo_named(c, owner, name)? {
            Some(r) if can_see(c, token, r)? => r,
            _ => {
                return Ok(json!({
                    "data": { "repository": null },
                    "errors": [{
                        "type": "NOT_FOUND",
                        "path": ["repository"],
                        "locations": [],
                        "message": format!("Could not resolve to a Repository with the name '{owner}/{name}'."),
                    }],
                }));
            }
        };
        let held = crate::grants::of_token(c, &secret, repo, now)?;
        let has = |p| held.as_ref().is_none_or(|h| crate::grants::holds(h, p, "read"));
        let sees = Sees {
            checks: has("checks"),
            statuses: has("statuses"),
            actions: has("actions"),
            contents: has("contents"),
        };
        let mut errors = Vec::new();
        let mut repository = Map::new();
        if sweep {
            let after = text("after").parse().unwrap_or(0);
            let mut page = q::open_pulls_page(c, repo, after, 101)?;
            let more = page.len() > 100;
            page.truncate(100);
            let mut nodes = Vec::new();
            for (k, p) in page.iter().enumerate() {
                let head = crate::pulls::head(c, p.id)?.sha;
                let path = vec![json!("repository"), json!("pullRequests"), json!("nodes"), json!(k)];
                let listed = rollup(all(c, repo, &head)?);
                let mut v = json!({ "number": p.number, "headRefOid": head });
                v["statusCheckRollup"] = match listed.is_empty() {
                    true => Value::Null,
                    false if !sees.checks && !sees.statuses => {
                        errors.push(refused(&path, &["statusCheckRollup"]));
                        Value::Null
                    }
                    false => json!({ "contexts": counts(&listed) }),
                };
                nodes.push(v);
            }
            repository.insert("pullRequests".into(), json!({
                "pageInfo": { "hasNextPage": more, "endCursor": page.last().map(|p| p.number.to_string()) },
                "nodes": nodes,
            }));
            return Ok(json!({ "data": { "repository": repository }, "errors": errors }));
        }
        for k in 0.. {
            let Some(number) = vars[format!("n{k}")].as_i64() else { break };
            let alias = format!("p{k}");
            let path = vec![json!("repository"), json!(alias)];
            let pr = match q::any_item_id(c, repo, number)? {
                Some(id) if q::issue(c, id)?.kind == "pr" => id,
                _ => {
                    errors.push(json!({
                        "type": "NOT_FOUND",
                        "path": path,
                        "locations": [],
                        "message": format!("Could not resolve to a PullRequest with the number of {number}."),
                    }));
                    repository.insert(alias, Value::Null);
                    continue;
                }
            };
            let head = crate::pulls::head(c, pr)?.sha;
            let base = q::pr_details(c, pr)?.base_ref;
            let r = q::repo(c, repo)?;
            let listed = rollup(all(c, repo, &head)?);
            let after = vars[format!("a{k}")].as_str().and_then(|a| a.parse().ok()).unwrap_or(0);
            let by_rule = base.as_deref() != Some("open");
            let required = |name: &str| by_rule && REQUIRED.contains(&name);
            let rollup = contexts(&r, &listed, after, &sees, Some(&required), &path, &mut errors);
            repository.insert(alias, json!({ "headRefOid": head, "statusCheckRollup": rollup }));
        }
        for k in 0.. {
            let Some(sha) = vars[format!("c{k}")].as_str() else { break };
            let alias = format!("c{k}");
            if !sees.contents {
                errors.push(refused(&[json!("repository")], &[&alias]));
                repository.insert(alias, Value::Null);
                continue;
            }
            let path = vec![json!("repository"), json!(alias)];
            let r = q::repo(c, repo)?;
            let listed = rollup(all(c, repo, sha)?);
            let rollup = contexts(&r, &listed, 0, &sees, None, &path, &mut errors);
            repository.insert(alias, json!({ "statusCheckRollup": rollup }));
        }
        Ok(json!({ "data": { "repository": repository }, "errors": errors }))
    });
    match done.await {
        Ok(mut body) => {
            // GitHub leaves it out of an answer with none.
            if body["errors"].as_array().is_some_and(Vec::is_empty) {
                body.as_object_mut().map(|b| b.remove("errors"));
            }
            axum::Json(body).into_response()
        }
        Err(e) => api::internal(e),
    }
}

fn refused(path: &[Value], rest: &[&str]) -> Value {
    let path: Vec<Value> = path
        .iter()
        .cloned()
        .chain(rest.iter().map(|p| json!(p)))
        .collect();
    json!({
        "type": "FORBIDDEN",
        "path": path,
        "extensions": { "saml_failure": false, "ip_allow_list_failure": false },
        "locations": [],
        "message": "Resource not accessible by integration",
    })
}

/// A rollup's sums, for every state GitHub names (the empty ones are 0).
fn counts(listed: &[Check]) -> Value {
    const RUNS: [&str; 14] = [
        "ACTION_REQUIRED",
        "CANCELLED",
        "COMPLETED",
        "FAILURE",
        "IN_PROGRESS",
        "NEUTRAL",
        "PENDING",
        "QUEUED",
        "SKIPPED",
        "STALE",
        "STARTUP_FAILURE",
        "SUCCESS",
        "TIMED_OUT",
        "WAITING",
    ];
    const STATUSES: [&str; 5] = ["EXPECTED", "ERROR", "FAILURE", "PENDING", "SUCCESS"];
    let of = |kind: i64, states: &[&str]| -> Vec<Value> {
        let stands = |c: &Check| c.conclusion.as_ref().unwrap_or(&c.status).to_uppercase();
        let all: Vec<String> = listed
            .iter()
            .filter(|c| c.kind == kind)
            .map(stands)
            .collect();
        states
            .iter()
            .map(|s| json!({ "state": s, "count": all.iter().filter(|a| a == s).count() }))
            .collect()
    };
    json!({
        "checkRunCountsByState": of(RUN, &RUNS),
        "statusContextCountsByState": of(STATUS, &STATUSES),
    })
}

/// `statusCheckRollup`, a page of 100 of its contexts from `after` on; null with no checks. A PR's
/// says which are `required`, and a commit's how many stand how.
fn contexts(
    r: &q::RepoRow,
    listed: &[Check],
    after: usize,
    sees: &Sees,
    required: Option<&dyn Fn(&str) -> bool>,
    path: &[Value],
    errors: &mut Vec<Value>,
) -> Value {
    if listed.is_empty() {
        return Value::Null;
    }
    if !sees.checks && !sees.statuses {
        errors.push(refused(path, &["statusCheckRollup"]));
        return Value::Null;
    }
    let full = format!("{}/{}", r.owner, r.name);
    let mut nodes = Vec::new();
    for (k, c) in listed.iter().skip(after).take(100).enumerate() {
        let mut at: Vec<Value> = path.to_vec();
        at.extend([
            json!("statusCheckRollup"),
            json!("contexts"),
            json!("nodes"),
            json!(k),
        ]);
        if !(if c.kind == RUN {
            sees.checks
        } else {
            sees.statuses
        }) {
            errors.push(refused(&at, &[]));
            nodes.push(Value::Null);
            continue;
        }
        let mut node = match c.kind {
            RUN => {
                let run = match (&c.workflow, sees.actions) {
                    (None, _) => Value::Null,
                    (Some(_), false) => {
                        errors.push(refused(&at, &["checkSuite", "workflowRun"]));
                        Value::Null
                    }
                    (Some(w), true) => {
                        let mut run = json!({ "event": c.event, "workflow": { "name": w } });
                        if required.is_some() {
                            run["databaseId"] = json!(c.run);
                        }
                        run
                    }
                };
                json!({
                    "__typename": "CheckRun",
                    "databaseId": c.id,
                    "name": c.name,
                    "status": c.status.to_uppercase(),
                    "conclusion": c.conclusion.as_ref().map(|s| s.to_uppercase()),
                    "checkSuite": {
                        "databaseId": c.suite,
                        "app": { "slug": c.app },
                        "workflowRun": run,
                    },
                })
            }
            _ => json!({
                "__typename": "StatusContext",
                "context": c.name,
                "state": c.status.to_uppercase(),
            }),
        };
        if let Some(required) = required {
            node["isRequired"] = json!(required(&c.name));
            let text = |t: Option<i64>| t.map(rfc3339);
            match c.kind {
                RUN => {
                    node["startedAt"] = json!(text(c.started_at));
                    node["completedAt"] = json!(text(c.completed_at));
                    node["title"] = json!(c.title);
                    node["permalink"] = json!(page(&full, c));
                }
                _ => {
                    node["createdAt"] = json!(text(c.started_at));
                    node["description"] = json!(c.title);
                    node["targetUrl"] = json!(target(c));
                }
            }
        }
        nodes.push(node);
    }
    let more = listed.len() > after + 100;
    let mut out = match required {
        Some(_) => json!({}),
        None => counts(listed),
    };
    out["pageInfo"] = match required {
        Some(_) => json!({ "hasNextPage": more, "endCursor": (after + nodes.len()).to_string() }),
        None => json!({ "hasNextPage": more }),
    };
    out["nodes"] = json!(nodes);
    json!({ "contexts": out })
}

/// A check run's page on GitHub.
fn page(full: &str, c: &Check) -> String {
    match c.run {
        Some(run) => format!("https://github.com/{full}/actions/runs/{run}/job/{}", c.id),
        None => format!("https://github.com/{full}/runs/{}", c.id),
    }
}

/// Where a commit status says more.
fn target(c: &Check) -> String {
    let made_up = || format!("https://ci.example.com/{}/{}", c.name, c.id);
    c.url.clone().unwrap_or_else(made_up)
}

// --- webhooks -----------------------------------------------------------------------------------

/// What a delivery about a commit's checks says beside the check.
struct About<'a> {
    c: &'a Connection,
    r: q::RepoRow,
    sha: String,
    /// The branch it's on; GitHub leaves a fork's out.
    branch: Option<String>,
    pulls: Value,
    message: String,
    by: Value,
}

impl<'a> About<'a> {
    fn new(c: &'a Connection, repo: i64, sha: &str) -> rusqlite::Result<About<'a>> {
        let r = q::repo(c, repo)?;
        let pull = q::pull_of_commit(c, repo, sha)?;
        let mut about = About {
            c,
            sha: sha.to_owned(),
            branch: None,
            pulls: json!([]),
            message: "A commit".into(),
            by: crate::webhooks::user_json(0, "ghost", None),
            r,
        };
        if let Some(p) = pull {
            let i = q::issue(c, p.issue_id)?;
            let d = q::pr_details(c, p.issue_id)?;
            if let Some(u) = i
                .author_id
                .map(|a| q::user_row(c, a))
                .transpose()?
                .flatten()
            {
                about.by = crate::webhooks::user_json(u.id, &u.login, u.avatar_url.as_deref());
            }
            if let Some(k) = q::pull_commits(c, p.issue_id, 1, p.k - 1)?.pop() {
                about.message = k.message;
            }
            if crate::pulls::fork(&about.r, i.number).is_none() {
                about.branch = d.head_ref.clone();
                let full = format!("{}/{}", about.r.owner, about.r.name);
                let url = format!("https://api.github.com/repos/{full}");
                let repo = json!({ "id": about.r.id, "name": about.r.name, "url": url });
                let head = crate::pulls::head(c, p.issue_id)?;
                if i.state == "open" && head.sha == sha {
                    about.pulls = json!([{
                        "id": d.pr_id,
                        "number": i.number,
                        "url": format!("{url}/pulls/{}", i.number),
                        "head": { "ref": d.head_ref, "sha": head.sha, "repo": repo },
                        "base": { "ref": d.base_ref, "sha": head.base_sha, "repo": repo },
                    }]);
                }
            }
        }
        Ok(about)
    }

    fn url(&self, rest: &str) -> String {
        format!(
            "https://api.github.com/repos/{}/{}/{rest}",
            self.r.owner, self.r.name
        )
    }

    fn app(&self, slug: &str) -> Value {
        let owner = crate::webhooks::user_json(
            9_919,
            "github",
            Some("https://avatars.githubusercontent.com/u/9919?v=4"),
        );
        json!({
            "id": slug.bytes().fold(15_000_i64, |a, b| a * 7 % 1_000_003 + i64::from(b)),
            "client_id": format!("Iv1.{slug}"),
            "slug": slug,
            "node_id": format!("A_kw{slug}"),
            "owner": owner,
            "name": slug,
            "description": null,
            "external_url": format!("https://github.com/apps/{slug}"),
            "html_url": format!("https://github.com/apps/{slug}"),
            "created_at": rfc3339(1_533_000_000),
            "updated_at": rfc3339(1_733_000_000),
            "permissions": { "checks": "write", "metadata": "read" },
            "events": ["check_run"],
        })
    }

    /// `check_run` `created` or `completed`.
    fn check_run(&self, c: &Check, action: &str) -> Delivery {
        let full = format!("{}/{}", self.r.owner, self.r.name);
        let app = self.app(c.app.as_deref().unwrap_or(ACTIONS));
        let suite = c.suite.unwrap_or(0);
        let mut d = envelope(&self.r, &self.by);
        d["action"] = json!(action);
        d["check_run"] = json!({
            "id": c.id,
            "name": c.name,
            "node_id": format!("CR_kw{}", c.id),
            "head_sha": self.sha,
            "external_id": format!("{}", c.id),
            "url": self.url(&format!("check-runs/{}", c.id)),
            "html_url": page(&full, c),
            "details_url": page(&full, c),
            "status": c.status,
            "conclusion": c.conclusion,
            "started_at": c.started_at.map(rfc3339),
            "completed_at": c.completed_at.map(rfc3339),
            "output": {
                "title": c.title,
                "summary": null,
                "text": null,
                "annotations_count": 0,
                "annotations_url": self.url(&format!("check-runs/{}/annotations", c.id)),
            },
            "check_suite": {
                "id": suite,
                "node_id": format!("CS_kw{suite}"),
                "head_branch": self.branch,
                "head_sha": self.sha,
                "status": if c.conclusion.is_some() { "in_progress" } else { "queued" },
                "conclusion": null,
                "url": self.url(&format!("check-suites/{suite}")),
                "before": self.sha,
                "after": self.sha,
                "pull_requests": self.pulls,
                "app": app,
                "created_at": c.started_at.map(rfc3339),
                "updated_at": c.started_at.map(rfc3339),
            },
            "app": app,
            "pull_requests": self.pulls,
        });
        Delivery::new("check_run", d)
    }

    /// `check_suite` `completed`, for the suite of these checks.
    fn check_suite(&self, suite: i64, of: &[&Check]) -> Delivery {
        let failed = of
            .iter()
            .any(|c| c.conclusion.as_deref() == Some("failure"));
        let at = of.iter().filter_map(|c| c.completed_at).max().map(rfc3339);
        let person = json!({ "name": self.by["login"], "email": null });
        let mut d = envelope(&self.r, &self.by);
        d["action"] = json!("completed");
        d["check_suite"] = json!({
            "id": suite,
            "node_id": format!("CS_kw{suite}"),
            "head_branch": self.branch,
            "head_sha": self.sha,
            "status": "completed",
            "conclusion": if failed { "failure" } else { "success" },
            "url": self.url(&format!("check-suites/{suite}")),
            "before": self.sha,
            "after": self.sha,
            "pull_requests": self.pulls,
            "app": self.app(of.first().and_then(|c| c.app.as_deref()).unwrap_or(ACTIONS)),
            "created_at": of.iter().filter_map(|c| c.started_at).min().map(rfc3339),
            "updated_at": at,
            "rerequestable": true,
            "runs_rerequestable": false,
            "latest_check_runs_count": of.len(),
            "check_runs_url": self.url(&format!("check-suites/{suite}/check-runs")),
            "head_commit": {
                "id": self.sha,
                "tree_id": self.sha,
                "message": self.message,
                "timestamp": at,
                "author": person,
                "committer": person,
            },
        });
        Delivery::new("check_suite", d)
    }

    fn status(&self, c: &Check) -> rusqlite::Result<Delivery> {
        let sha = &self.sha;
        let at = c.started_at.map(rfc3339);
        let person = json!({
            "name": self.by["login"],
            "email": format!("{}@users.noreply.github.com", self.by["login"].as_str().unwrap_or("ghost")),
            "date": at,
        });
        let html = format!(
            "https://github.com/{}/{}/commit/{sha}",
            self.r.owner, self.r.name
        );
        let branches: Vec<Value> = match &self.branch {
            Some(b) => vec![json!({
                "name": b,
                "commit": { "sha": sha, "url": self.url(&format!("commits/{sha}")) },
                "protected": false,
            })],
            None => Vec::new(),
        };
        let parent = match q::pull_of_commit(self.c, self.r.id, sha)? {
            Some(p) if p.k > 1 => q::pull_commits(self.c, p.issue_id, 1, p.k - 2)?
                .pop()
                .map(|c| c.sha),
            _ => None,
        };
        let parents: Vec<Value> = parent
            .iter()
            .map(|p| json!({
                "sha": p,
                "url": self.url(&format!("commits/{p}")),
                "html_url": format!("https://github.com/{}/{}/commit/{p}", self.r.owner, self.r.name),
            }))
            .collect();
        let mut d = envelope(&self.r, &self.by);
        let own = json!({
            "id": c.id,
            "sha": sha,
            "name": format!("{}/{}", self.r.owner, self.r.name),
            "target_url": target(c),
            "avatar_url": "https://avatars.githubusercontent.com/in/15000",
            "context": c.name,
            "description": c.title,
            "state": c.status,
            "commit": {
                "sha": sha,
                "node_id": format!("C_{sha}"),
                "commit": {
                    "author": person,
                    "committer": person,
                    "message": self.message,
                    "tree": { "sha": sha, "url": self.url(&format!("git/trees/{sha}")) },
                    "url": self.url(&format!("git/commits/{sha}")),
                    "comment_count": 0,
                    "verification": {
                        "verified": false, "reason": "unsigned", "signature": null, "payload": null,
                        "verified_at": null,
                    },
                },
                "url": self.url(&format!("commits/{sha}")),
                "html_url": html,
                "comments_url": self.url(&format!("commits/{sha}/comments")),
                "author": self.by,
                "committer": self.by,
                "parents": parents,
            },
            "branches": branches,
            "created_at": at,
            "updated_at": at,
        });
        if let (Some(d), Value::Object(own)) = (d.as_object_mut(), own) {
            d.extend(own);
        }
        Ok(Delivery::new("status", d))
    }

    /// `workflow_job`, in GitHub's documented shape and the REST API's recorded one of a job.
    fn workflow_job(&self, c: &Check, action: &str) -> Delivery {
        let full = format!("{}/{}", self.r.owner, self.r.name);
        let run = c.run.unwrap_or(0);
        let began = action != "queued" && action != "waiting";
        let mut d = envelope(&self.r, &self.by);
        d["action"] = json!(action);
        d["workflow_job"] = json!({
            "id": c.id,
            "run_id": run,
            "workflow_name": c.workflow,
            "head_branch": self.branch,
            "run_url": self.url(&format!("actions/runs/{run}")),
            "run_attempt": 1,
            "node_id": format!("CR_kw{}", c.id),
            "head_sha": self.sha,
            "url": self.url(&format!("actions/jobs/{}", c.id)),
            "html_url": page(&full, c),
            "status": c.status,
            "conclusion": c.conclusion,
            "created_at": c.started_at.map(rfc3339),
            "started_at": c.started_at.map(rfc3339),
            "completed_at": c.completed_at.map(rfc3339),
            "name": c.name,
            "steps": [],
            "check_run_url": self.url(&format!("check-runs/{}", c.id)),
            "labels": ["ubuntu-latest"],
            "runner_id": began.then_some(1_000_014_465),
            "runner_name": began.then_some("GitHub Actions 1000014465"),
            "runner_group_id": began.then_some(0),
            "runner_group_name": began.then_some("GitHub Actions"),
        });
        Delivery::new("workflow_job", d)
    }

    /// What GitHub sends once `now` is how a check stands, of the commit's `all`. `was`: whether it
    /// was there before.
    fn moved(&self, all: &[Check], now: &Check, was: bool) -> rusqlite::Result<Vec<Delivery>> {
        if now.kind == STATUS {
            return Ok(vec![self.status(now)?]);
        }
        let mut sent = Vec::new();
        let actions = now.app.as_deref() == Some(ACTIONS);
        if !was {
            sent.push(self.check_run(now, "created"));
        }
        if now.conclusion.is_some() {
            let listed = rollup(all.to_vec());
            let of: Vec<&Check> = listed.iter().filter(|c| c.suite == now.suite).collect();
            if let Some(suite) = now
                .suite
                .filter(|_| of.iter().all(|c| c.conclusion.is_some()))
            {
                // It comes before the last of its checks does.
                sent.push(self.check_suite(suite, &of));
            }
            sent.push(self.check_run(now, "completed"));
        }
        if actions {
            sent.push(self.workflow_job(now, &now.status));
        }
        Ok(sent)
    }
}

// --- what moves them ----------------------------------------------------------------------------

fn next_id(c: &Connection) -> rusqlite::Result<i64> {
    Ok(q::last_check_id(c)?.max(MADE) + 1)
}

/// The commit a control names: the PR's head, or one of its commits.
fn commit_of(
    c: &Connection,
    repo: &str,
    number: i64,
    sha: Option<&str>,
) -> rusqlite::Result<Result<(i64, String), String>> {
    let repo_id = match crate::edits::find_repo(c, repo)? {
        Ok(id) => id,
        Err(why) => return Ok(Err(why)),
    };
    Ok(match q::any_item_id(c, repo_id, number)? {
        Some(id) if q::issue(c, id)?.kind == "pr" => match sha {
            Some(sha) => match q::pull_of_commit(c, repo_id, sha)? {
                Some(_) => Ok((repo_id, sha.to_owned())),
                None => Err(format!("{sha} is no PR's commit")),
            },
            None => Ok((repo_id, crate::pulls::head(c, id)?.sha)),
        },
        _ => Err(format!("{repo}#{number} isn't a PR")),
    })
}

#[derive(Deserialize)]
pub(crate) struct Move {
    repo: String,
    number: i64,
    /// `server`, or `CI / server` for one of two with that name.
    name: String,
    /// A check run's status or conclusion, or a commit status's state.
    state: String,
    /// One of its older commits.
    sha: Option<String>,
    title: Option<String>,
    /// The App of a check that's new; GitHub Actions by default.
    app: Option<String>,
    /// The event that started it (`pull_request` by default).
    event: Option<String>,
    /// It's a commit status.
    #[serde(default)]
    status: bool,
    /// Where the commit status links: whoever sets one may write anything.
    url: Option<String>,
    /// Another run of its workflow, beside the one that's there.
    #[serde(default)]
    again: bool,
}

const UNFINISHED: [&str; 5] = ["queued", "in_progress", "waiting", "pending", "requested"];
const CONCLUSIONS: [&str; 9] = [
    "success",
    "failure",
    "neutral",
    "cancelled",
    "skipped",
    "timed_out",
    "action_required",
    "stale",
    "startup_failure",
];

fn move_one(
    tx: &Transaction,
    m: &Move,
    now: i64,
) -> rusqlite::Result<Result<Vec<Delivery>, String>> {
    let (repo, sha) = match commit_of(tx, &m.repo, m.number, m.sha.as_deref())? {
        Ok(at) => at,
        Err(why) => return Ok(Err(why)),
    };
    let known: &[&str] = if m.status {
        &["success", "failure", "error", "pending"]
    } else {
        &[]
    };
    if !(known.contains(&&*m.state)
        || !m.status && (UNFINISHED.contains(&&*m.state) || CONCLUSIONS.contains(&&*m.state)))
    {
        return Ok(Err(format!("{} is no state of a check", m.state)));
    }
    let mut all = own(tx, repo, &sha)?;
    let about = About::new(tx, repo, &sha)?;
    if m.status {
        let id = next_id(tx)?;
        let c = Check {
            url: m.url.clone(),
            ..said(
                id,
                &sha,
                &m.name,
                &m.state,
                m.title.as_deref().unwrap_or("As it was told"),
                now,
            )
        };
        put(tx, repo, &c)?;
        return Ok(Ok(vec![about.status(&c)?]));
    }
    let (workflow, name) = match m.name.split_once(" / ") {
        Some((w, n)) => (Some(w), n),
        None => (None, &*m.name),
    };
    let held = rollup(all.clone())
        .into_iter()
        .filter(|c| c.kind == RUN && c.name == name)
        .filter(|c| workflow.is_none_or(|w| c.workflow.as_deref() == Some(w)))
        .filter(|c| m.event.is_none() || c.event == m.event)
        .rfind(|c| m.app.is_none() || c.app == m.app)
        .filter(|_| !m.again);
    let finished = CONCLUSIONS.contains(&&*m.state);
    let over = held.as_ref().is_some_and(|c| c.conclusion.is_some());
    // From its end a check goes on only as another attempt, in the same suite.
    let was = held.is_some() && !over;
    let mut c = match held {
        Some(c) if !over => c,
        Some(c) => Check {
            id: next_id(tx)?,
            started_at: None,
            ..c
        },
        None => {
            let id = next_id(tx)?;
            let app = m.app.as_deref().unwrap_or(ACTIONS);
            let workflow = workflow.unwrap_or("CI");
            // A job of a run that's there joins it.
            let run = all.iter().find(|c| {
                !m.again
                    && c.app.as_deref() == Some(app)
                    && c.workflow.as_deref() == Some(workflow)
                    && m.event.as_ref().is_none_or(|e| c.event.as_ref() == Some(e))
            });
            let run = run.and_then(|c| c.run);
            match app {
                ACTIONS => Check {
                    event: Some(m.event.clone().unwrap_or_else(|| "pull_request".into())),
                    ..job(id, &sha, name, workflow, run.unwrap_or(id + 1))
                },
                app => Check {
                    app: Some(app.into()),
                    suite: Some(
                        all.iter()
                            .find(|c| c.app.as_deref() == Some(app))
                            .and_then(|c| c.suite)
                            .unwrap_or(id + 1),
                    ),
                    ..check(id, &sha, name)
                },
            }
        }
    };
    if m.title.is_some() {
        c.title.clone_from(&m.title);
    }
    let began = c.status != "in_progress" && m.state == "in_progress";
    c.started_at = Some(c.started_at.filter(|_| !began).unwrap_or(now));
    (c.status, c.conclusion, c.completed_at) = match finished {
        true => ("completed".into(), Some(m.state.clone()), Some(now)),
        false => (m.state.clone(), None, None),
    };
    (c.starts_ms, c.ends_ms, c.ends) = (None, None, None);
    put(tx, repo, &c)?;
    all.retain(|a| a.id != c.id);
    all.push(c.clone());
    Ok(Ok(about.moved(&all, &c, was)?))
}

/// `POST /checks/check`.
pub(crate) async fn one(State(fake): State<Fake>, axum::Json(m): axum::Json<Move>) -> Response {
    let now = fake.now();
    let done = fake
        .state()
        .truth
        .write(move |tx| move_one(tx, &m, now))
        .await;
    told(&fake, done)
}

fn told(fake: &Fake, done: Result<Result<Vec<Delivery>, String>, fake_db::Error>) -> Response {
    match done {
        Ok(Ok(sent)) => {
            let n = sent.len();
            fake.state().webhooks.send(sent);
            axum::Json(json!({ "deliveries": n })).into_response()
        }
        Ok(Err(why)) => bad_request(why),
        Err(e) => api::internal(e),
    }
}

#[derive(Deserialize)]
pub(crate) struct Run {
    repo: String,
    number: i64,
    /// A run of this many jobs, with four of another workflow and a commit status beside them, as the
    /// recorded one of 30 had. Left out, the checks the PR has run again.
    jobs: Option<usize>,
    /// How long it goes: 27 s by default.
    over: Option<f64>,
}

/// Starts a run on the commit `sha`: everything is queued at once, and each job starts and ends at a
/// moment of its own, the last at the very end.
fn start(
    tx: &Transaction,
    repo: i64,
    sha: &str,
    jobs: Option<usize>,
    over: f64,
    now: i64,
) -> rusqlite::Result<Vec<Delivery>> {
    let ms = now_ms();
    let held = own(tx, repo, sha)?;
    let about = About::new(tx, repo, sha)?;
    let first = next_id(tx)?;
    let again: Vec<Check> = match jobs {
        None => rollup(held.clone())
            .into_iter()
            .filter(|c| c.kind == RUN)
            .collect(),
        Some(_) => Vec::new(),
    };
    let mut new: Vec<Check> = match (jobs, again.is_empty()) {
        // Another attempt at each, in its own suite and run.
        (None, false) => again
            .iter()
            .enumerate()
            .map(|(k, c)| Check {
                id: first + k as i64,
                ends: Some(c.conclusion.clone().unwrap_or_else(|| "success".into())),
                ..c.clone()
            })
            .collect(),
        _ => {
            let (a, b) = (first + 1_000, first + 1_002);
            let matrix = (1..=jobs.unwrap_or(4)).map(|j| (format!("test ({j})"), "Matrix", a));
            let rest = ["server", "web", "lint", "e2e"].map(|n| (n.to_owned(), "CI", b));
            matrix
                .chain(rest)
                .enumerate()
                .map(|(k, (name, workflow, run))| job(first + k as i64, sha, &name, workflow, run))
                .collect()
        }
    };
    let n = new.len().max(1) as f64;
    let part = |x: f64| ms + (x * over * 1_000.0) as i64;
    for (k, c) in new.iter_mut().enumerate() {
        let k = k as f64;
        c.status = "queued".into();
        (c.conclusion, c.completed_at, c.started_at) = (None, None, Some(now));
        // As many at a time as there are runners: they start over the first half.
        c.starts_ms = Some(part(0.05 + 0.45 * k / n));
        // The last job there is to start is the last to end.
        c.ends_ms = Some(part(0.25 + 0.75 * (k + 1.0) / n));
        c.ends.get_or_insert_with(|| "success".into());
    }
    let mut all = held;
    let mut sent = Vec::new();
    for c in &new {
        put(tx, repo, c)?;
    }
    all.extend(new.iter().cloned());
    for c in &new {
        sent.extend(about.moved(&all, c, false)?);
    }
    if jobs.is_some() {
        let id = first + 2_000;
        let c = said(
            id,
            sha,
            "deploy/preview",
            "pending",
            "Building the preview",
            now,
        );
        let c = Check {
            starts_ms: Some(part(0.4)),
            ends_ms: Some(part(0.8)),
            ends: Some("success".into()),
            ..c
        };
        put(tx, repo, &c)?;
        sent.push(about.status(&c)?);
    }
    Ok(sent)
}

/// `POST /checks/run`.
pub(crate) async fn run(State(fake): State<Fake>, axum::Json(r): axum::Json<Run>) -> Response {
    let over = r.over.unwrap_or(OVER);
    if !(0.0..=3_600.0).contains(&over) || r.jobs.is_some_and(|n| !(1..=500).contains(&n)) {
        return bad_request("over is at most 3600 seconds, and jobs 1 to 500");
    }
    let now = fake.now();
    let done = fake.state().truth.write(move |tx| {
        let (repo, sha) = match commit_of(tx, &r.repo, r.number, None)? {
            Ok(at) => at,
            Err(why) => return Ok(Err(why)),
        };
        start(tx, repo, &sha, r.jobs, over, now).map(Ok)
    });
    let done = done.await;
    told(&fake, done)
}

/// A run's length in seconds: the recorded one's 73 deliveries came over 25.
const OVER: f64 = 27.0;

/// A push brought PR `id` other commits than the ones it `had`, the last of those its head: a new
/// one has no checks until something runs.
pub(crate) fn pushed(
    tx: &Transaction,
    repo: i64,
    id: i64,
    had: &[q::PullCommitsRow],
) -> rusqlite::Result<()> {
    for c in q::pull_commits(tx, id, i64::MAX, 0)? {
        if !had.iter().any(|h| h.sha == c.sha) {
            q::set_checked(tx, repo, &c.sha)?;
        }
    }
    Ok(())
}

/// Keeps what the checks of a PR's head are, for a push that takes it off the PR and another that
/// brings it back.
pub(crate) fn keep(tx: &Transaction, repo: i64, head: &str) -> rusqlite::Result<()> {
    own(tx, repo, head).map(drop)
}

/// In dev a push starts a run, as the repo's CI would. Its deliveries come after the push's.
pub(crate) fn ran(
    fake: &Fake,
) -> impl Fn(&Transaction, &str, i64) -> rusqlite::Result<Vec<Delivery>> + use<> {
    let (auto, now) = (fake.state().checks.auto.load(Relaxed), fake.now());
    move |tx, repo, number| {
        if !auto {
            return Ok(Vec::new());
        }
        match commit_of(tx, repo, number, None)? {
            Ok((repo, sha)) if all(tx, repo, &sha)?.is_empty() => {
                start(tx, repo, &sha, None, OVER, now)
            }
            _ => Ok(Vec::new()),
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct Hold {
    hold: Option<bool>,
    /// Whether a push starts a run.
    auto: Option<bool>,
}

/// `PUT /checks`.
pub(crate) async fn hold(State(fake): State<Fake>, axum::Json(h): axum::Json<Hold>) -> Response {
    let checks = &fake.state().checks;
    if let Some(auto) = h.auto {
        checks.auto.store(auto, Relaxed);
    }
    let since = {
        let mut held = checks.held();
        match h.hold {
            Some(true) => {
                held.get_or_insert_with(now_ms);
                None
            }
            Some(false) => held.take(),
            None => None,
        }
    };
    if let Some(since) = since {
        let by = now_ms() - since;
        if let Err(e) = fake
            .state()
            .truth
            .write(move |tx| q::delay_checks(tx, by))
            .await
        {
            return api::internal(e);
        }
    }
    axum::Json(json!({ "ok": true })).into_response()
}

/// Moves what moves by itself, for as long as the fake runs.
pub(crate) async fn go(fake: Fake) {
    loop {
        tokio::time::sleep(TICK).await;
        if fake.state().checks.held().is_some() {
            continue;
        }
        let (now, ms) = (fake.now(), now_ms());
        // A read first: a write takes its turn among everything else's.
        let due = fake
            .state()
            .truth
            .read(move |c| Ok(!q::checks_due(c, ms)?.is_empty()));
        if !matches!(due.await, Ok(true)) {
            continue;
        }
        let moved = fake.state().truth.write(move |tx| {
            let mut sent = Vec::new();
            for d in q::checks_due(tx, ms)? {
                let all = q::commit_checks(tx, d.repo_id, &d.sha)?;
                let Some(mut c) = all.iter().find(|c| c.id == d.id).cloned() else {
                    continue;
                };
                let about = About::new(tx, d.repo_id, &d.sha)?;
                if c.kind == STATUS {
                    // Each time it says something it's a new status.
                    let (id, ends) = (next_id(tx)?, c.ends_ms.is_some_and(|at| at <= ms));
                    let (state, text) = match ends {
                        true => (c.ends.clone().unwrap_or_default(), "The preview is ready"),
                        false => ("pending".into(), "Deploying the preview"),
                    };
                    let next = Check {
                        starts_ms: None,
                        ends_ms: c.ends_ms.filter(|_| !ends),
                        ends: c.ends.clone().filter(|_| !ends),
                        ..said(id, &d.sha, &c.name, &state, text, now)
                    };
                    (c.starts_ms, c.ends_ms, c.ends) = (None, None, None);
                    put(tx, d.repo_id, &c)?;
                    put(tx, d.repo_id, &next)?;
                    sent.push(about.status(&next)?);
                    continue;
                }
                if c.ends_ms.is_some_and(|at| at <= ms) {
                    c.status = "completed".into();
                    c.conclusion = c.ends.take();
                    c.completed_at = Some(now);
                    (c.starts_ms, c.ends_ms) = (None, None);
                } else {
                    c.status = "in_progress".into();
                    c.started_at = Some(now);
                    c.starts_ms = None;
                }
                put(tx, d.repo_id, &c)?;
                let all: Vec<Check> = all
                    .into_iter()
                    .map(|a| if a.id == c.id { c.clone() } else { a })
                    .collect();
                sent.extend(about.moved(&all, &c, true)?);
            }
            Ok(sent)
        });
        match moved.await {
            Ok(sent) => fake.state().webhooks.send(sent),
            Err(e) => eprintln!("fake-github: moving checks: {e}"),
        }
    }
}
