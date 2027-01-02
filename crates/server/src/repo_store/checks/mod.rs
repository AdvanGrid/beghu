//! PRs' checks: every check run and commit status of each open PR's head, and how many of each
//! older commit's passed, in the repo's store beside the rest of the PR.
//!
//! - **Webhooks** change a check at once, with no read (`hear.rs`).
//! - **Reads** bring the rest: a PR's checks when it's first read, selected or has a new head, whether
//!   each is required, and the older commits' counts (`read.rs`), as rarely as that takes
//!   (`drive.rs`). What both say is put together in `rows.rs`.
//! - **The browser** gets the counts with the PR's detail, and the checks at an address of their own
//!   (`serve.rs`).
//! - The nightly full sweep compares every open PR's with GitHub's ([`swept`]).

mod drive;
mod hear;
mod read;
mod rows;
mod serve;

pub(super) use drive::{Lines, follow, now, watch};
pub(crate) use hear::{about_checks, heard, parse};
pub(crate) use read::{QUERY, SWEEP};
pub use rows::CommitChecks;
pub use serve::{PullChecksBrief, checks};
pub(super) use serve::{brief, missing};

use super::Target;
use crate::App;
use drive::What;
use mirror_db::Caller;
use repo_db::{Connection, QueryResult, Transaction, q};
use std::collections::HashMap;

fn put(tx: &Connection, number: i64, c: &q::ChecksRow) -> QueryResult<()> {
    q::put_check(
        tx,
        number,
        &c.key,
        c.kind,
        c.id,
        &c.name,
        c.app.as_deref(),
        c.suite,
        c.run,
        c.workflow.as_deref(),
        c.event.as_deref(),
        &c.state,
        c.started_at,
        c.completed_at,
        c.title.as_deref(),
        c.url.as_deref(),
        c.required,
        c.heard_at,
    )?;
    Ok(())
}

/// How the checks of each of the PR's commits but its head went, as far as it's known.
fn commits(c: &Connection, number: i64) -> QueryResult<HashMap<String, CommitChecks>> {
    let rows = q::commit_checks(c, number)?;
    let of = |r: q::CommitChecksRow| CommitChecks {
        total: r.total,
        run: r.run,
        failed: r.failed,
    };
    Ok(rows.into_iter().map(|r| (r.sha.clone(), of(r))).collect())
}

fn unfinished(c: &Connection, number: i64) -> QueryResult<bool> {
    let all = q::checks(c, number)?;
    let newest = rows::newest(&all);
    Ok(newest.iter().any(|c| !rows::state_of(c).finished()))
}

/// The PR is about to be written at `head`: the checks of the head it had become that commit's.
pub(super) fn moving(tx: &Transaction, number: i64, head: &str) -> QueryResult<()> {
    let Some(was) = q::pull(tx, number)?.map(|p| p.head_sha) else {
        return Ok(());
    };
    if was == head {
        return Ok(());
    }
    if let Some(at) = q::checks_read(tx, number)? {
        let n = rows::count(&q::checks(tx, number)?);
        q::put_commit_checks(tx, number, &was, n.total, n.run, n.failed, at)?;
    }
    q::clear_checks(tx, number)?;
    q::clear_checks_read(tx, number)?;
    Ok(())
}

/// The PR's commits were just listed: those whose checks nobody read are to be.
pub(super) async fn listed(app: &App, target: Target) {
    let (repo, number) = (target.repo, target.number);
    let stores = &app.repo_store().stores;
    let unread = stores.read(repo, Caller::Sweep, move |c| {
        let open = q::pull(c, number)?.is_some_and(|p| p.closed_at.is_none());
        Ok(open && !q::commits_unchecked(c, number, 1)?.is_empty())
    });
    if matches!(unread.await, Ok(true)) {
        drive::ahead(app, target, What::Commits);
    }
}

/// Queues the checks the store has none of, of the repo `t`'s open PRs.
pub(super) async fn catch_up(app: &App, t: &Target) {
    let code = app.permissions().reads_code(t.installation);
    let stores = &app.repo_store().stores;
    let unread = stores.read(t.repo, Caller::Sweep, move |c| {
        let commits = match code {
            true => q::pulls_unchecked(c)?,
            false => Vec::new(),
        };
        Ok((q::checks_unread(c)?, commits))
    });
    let Ok((heads, commits)) = unread.await else {
        return;
    };
    let at = |number| Target {
        number,
        ..t.clone()
    };
    for number in commits {
        drive::ahead(app, at(number), What::Commits);
    }
    for number in heads {
        drive::ahead(app, at(number), What::Head);
    }
}

/// The nightly sweep was through the repo: the PRs whose checks GitHub counts otherwise are read.
pub(super) async fn swept(app: &App, t: &Target) {
    let differ = match read::sweep(app, t).await {
        Ok(differ) => differ,
        Err(read::Failed::Over) => return,
        Err(read::Failed::Again { why, .. }) => {
            eprintln!(
                "repo store: {}/{}: comparing its checks: {why}",
                t.owner, t.name
            );
            return;
        }
    };
    for number in differ {
        let t = Target {
            number,
            ..t.clone()
        };
        drive::ahead(app, t, What::Head);
    }
}

/// What the repo's installation grants of checks changed: what it doesn't any more goes, and
/// everything is to be read again.
pub(super) async fn granted_anew(app: &App, t: &Target) -> Result<(), dbrt::Error> {
    let has = |p| app.permissions().granted(t.installation, p, "read");
    let gone = [(rows::RUN, has("checks")), (rows::STATUS, has("statuses"))];
    let stores = &app.repo_store().stores;
    stores
        .write(t.repo, Caller::Sweep, move |tx| {
            for (kind, granted) in gone {
                if !granted {
                    q::forget_checks(tx, kind)?;
                }
            }
            q::unread_checks(tx)?;
            q::forget_commit_checks(tx)?;
            Ok(())
        })
        .await
}
