//! What the webhooks say of checks: `check_run`, `check_suite`, `status` and `workflow_job`. Each
//! names a commit, and every open PR with it as its head has the check changed at once, a fork's PR
//! among them (GitHub lists no PRs for those). One that's an older commit of a PR has its checks
//! counted again. Any other commit is nobody's, yet: the read that follows a push finds what came
//! before it.
//!
//! GitHub sends nothing when a check starts but `workflow_job`, which only Actions' jobs have and
//! takes the Actions permission.

use super::super::{Target, read::tell};
use super::{drive, rows};
use crate::App;
use crate::webhook::parse_time;
use mirror_db::Caller;
use repo_db::q::{self, ChecksRow};
use serde::Deserialize;

/// A delivery about a commit's checks.
pub(crate) struct Heard {
    /// The repo it's in.
    target: Target,
    sha: String,
    /// The check as it is now; `None` for a whole suite, which says nothing of its own checks.
    check: Option<ChecksRow>,
}

#[derive(Deserialize)]
struct Repository {
    id: i64,
    full_name: String,
}

#[derive(Deserialize)]
struct Id {
    id: i64,
}

#[derive(Deserialize)]
struct Slug {
    slug: Option<String>,
}

#[derive(Deserialize)]
struct Output {
    title: Option<String>,
}

#[derive(Deserialize)]
struct CheckRun {
    id: i64,
    name: String,
    head_sha: String,
    status: String,
    conclusion: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    html_url: Option<String>,
    output: Option<Output>,
    check_suite: Option<Id>,
    app: Option<Slug>,
}

#[derive(Deserialize)]
struct Suite {
    head_sha: String,
}

/// An Actions job, which has its check run's id.
#[derive(Deserialize)]
struct Job {
    id: i64,
    run_id: i64,
    workflow_name: Option<String>,
    name: String,
    head_sha: String,
    status: String,
    conclusion: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    html_url: Option<String>,
}

#[derive(Deserialize)]
struct Delivery {
    #[serde(default)]
    action: String,
    repository: Repository,
    installation: Id,
    check_run: Option<CheckRun>,
    check_suite: Option<Suite>,
    workflow_job: Option<Job>,
}

/// A `status` delivery has the status itself at its top.
#[derive(Deserialize)]
struct Status {
    id: i64,
    sha: String,
    context: String,
    state: String,
    description: Option<String>,
    target_url: Option<String>,
    created_at: Option<String>,
}

/// Whether `event` is about a commit's checks.
pub(crate) fn about_checks(event: &str) -> bool {
    matches!(
        event,
        "check_run" | "check_suite" | "status" | "workflow_job"
    )
}

/// What a delivery says; `None` for one that says nothing new, such as that someone asked for a
/// re-run, whose checks are still the old ones.
pub(crate) fn parse(event: &str, payload: &[u8]) -> Result<Option<Heard>, serde_json::Error> {
    let d: Delivery = serde_json::from_slice(payload)?;
    let at = |t: &Option<String>| t.as_deref().and_then(parse_time);
    let over = |status: &str, conclusion: Option<String>| match status {
        "completed" => conclusion.unwrap_or_else(|| "neutral".into()),
        status => status.to_owned(),
    };
    let found = match event {
        "check_run" if matches!(&*d.action, "created" | "completed") => d.check_run.map(|c| {
            let app = c.app.and_then(|a| a.slug);
            let row = rows::run(
                c.id,
                &c.name,
                app.as_deref(),
                &over(&c.status, c.conclusion),
            );
            let row = ChecksRow {
                suite: c.check_suite.map(|s| s.id),
                started_at: at(&c.started_at),
                completed_at: at(&c.completed_at),
                title: c.output.and_then(|o| o.title),
                url: c.html_url,
                ..row
            };
            (c.head_sha, Some(row))
        }),
        "workflow_job" => d.workflow_job.map(|j| {
            let row = rows::run(
                j.id,
                &j.name,
                Some(rows::ACTIONS),
                &over(&j.status, j.conclusion),
            );
            let row = ChecksRow {
                run: Some(j.run_id),
                workflow: j.workflow_name,
                started_at: at(&j.started_at),
                completed_at: at(&j.completed_at),
                url: j.html_url,
                ..row
            };
            (j.head_sha, Some(row))
        }),
        "check_suite" => d.check_suite.map(|s| (s.head_sha, None)),
        "status" => {
            let s: Status = serde_json::from_slice(payload)?;
            let row = rows::status(s.id, &s.context, &s.state, at(&s.created_at));
            let row = ChecksRow {
                title: s.description,
                url: s.target_url,
                ..row
            };
            Some((s.sha, Some(row)))
        }
        _ => None,
    };
    let Some((owner, name)) = d.repository.full_name.split_once('/') else {
        return Ok(None);
    };
    Ok(found.map(|(sha, check)| Heard {
        target: Target {
            repo: d.repository.id,
            owner: owner.to_owned(),
            name: name.to_owned(),
            number: 0,
            installation: d.installation.id,
        },
        sha,
        check,
    }))
}

/// Puts what a delivery that came at `received` (Unix ms) says into the repo's store, and has what it
/// doesn't say read in a moment.
pub(crate) async fn heard(app: &App, h: Heard, received: i64) {
    let s = app.repo_store();
    if !s.cfg.read_ahead {
        return;
    }
    // GitHub sends these to every repo the App is on: one nobody syncs has no store, and gets none.
    let repo = h.target.repo;
    let who = app
        .control()
        .read(move |c| control_db::q::fan_out_targets(c, repo));
    if !matches!(who.await, Ok(who) if !who.is_empty()) {
        return;
    }
    let (sha, check, now) = (h.sha, h.check, crate::now_ms());
    let wrote = s.stores.write(repo, Caller::Webhook, move |tx| {
        let heads = q::open_pulls_at(tx, &sha)?;
        let mut changed = Vec::new();
        for &number in &heads {
            let Some(check) = &check else { continue };
            let mut check = check.clone();
            check.heard_at = now;
            let held = q::checks(tx, number)?;
            if let Some(row) = rows::hear(&held, check) {
                super::put(tx, number, &row)?;
                changed.push(number);
            }
        }
        Ok((heads, changed, q::commit_checks_changed(tx, &sha, now)?))
    });
    let (heads, changed, older) = match wrote.await {
        Ok(wrote) => wrote,
        Err(dbrt::Error::Sealed | dbrt::Error::Deleted) => return,
        Err(e) => {
            eprintln!("repo store: keeping what a webhook says of repo {repo}'s checks: {e}");
            return;
        }
    };
    let at = |number| Target {
        number,
        ..h.target.clone()
    };
    for number in changed {
        tell(app, &at(number), &["checks"]);
    }
    for number in heads {
        drive::settle(app, at(number), drive::What::Head, received);
    }
    for number in older {
        drive::settle(app, at(number), drive::What::Commits, received);
    }
}
