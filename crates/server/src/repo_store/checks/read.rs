//! Reading PRs' checks from GitHub: one GraphQL query for up to forty PRs' rollups and up to
//! [`COMMITS`] of their older commits, and another for each hundred checks a PR has past its first.
//! It costs one point whatever it asks (docs/research/github-check-webhooks.md).
//!
//! A PR's rollup says every check run and status of its head, and takes no Contents. A commit's
//! does, so without it only the head's checks are known. Of the three permissions that say
//! something of checks, the token asks for those the installation grants: without Checks the
//! rollup has only commit statuses, without Commit statuses only check runs, and without Actions no
//! check's workflow or event.

use super::super::Target;
use super::super::read::tell;
use super::drive::{Due, What, Why};
use super::rows::{self, CommitChecks};
use crate::App;
use crate::github::{Answered, CallError, Error};
use crate::installations::Scope;
use crate::reconcile::SECONDARY_WAIT;
use crate::webhook::parse_time;
use mirror_db::Caller;
use repo_db::q::{self, ChecksRow};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::time::Duration;

/// How many older commits one query asks for.
const COMMITS: i64 = 50;
/// The most checks read of one PR: ten pages.
const PAGES: usize = 10;

/// `PullChecks`, for one PR and one commit ([`asking`] has it ask for more of both).
pub(crate) const QUERY: &str = "query PullChecks($owner: String!, $name: String!, $n0: Int!, $a0: String, $c0: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    p0: pullRequest(number: $n0) { headRefOid statusCheckRollup { contexts(first: 100, after: $a0) { pageInfo { hasNextPage endCursor } nodes { __typename ... on CheckRun { databaseId name status conclusion startedAt completedAt title permalink isRequired(pullRequestNumber: $n0) checkSuite { databaseId app { slug } workflowRun { databaseId event workflow { name } } } } ... on StatusContext { context state description targetUrl createdAt isRequired(pullRequestNumber: $n0) } } } } }
    c0: object(oid: $c0) { ... on Commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } checkRunCountsByState { state count } statusContextCountsByState { state count } nodes { __typename ... on CheckRun { databaseId name status conclusion checkSuite { databaseId app { slug } workflowRun { event workflow { name } } } } ... on StatusContext { context state } } } } } }
  }
}";

/// The nightly sweep's: every open PR's head, and how many of its checks stand how.
pub(crate) const SWEEP: &str = "query SweepPullChecks($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes { number headRefOid statusCheckRollup { contexts(first: 1) { checkRunCountsByState { state count } statusContextCountsByState { state count } } } }
    }
  }
}";

/// [`QUERY`], asking for `pulls` PRs and `commits` commits.
fn asking(pulls: usize, commits: usize) -> String {
    let line = |name: &str| {
        let has = |l: &&str| l.trim_start().starts_with(name);
        QUERY
            .split_inclusive('\n')
            .find(has)
            .expect("the query asks for it")
    };
    let each = |part: &str, names: &[&str], n: usize| -> String {
        (0..n)
            .map(|k| {
                names.iter().fold(part.to_owned(), |part, name| {
                    part.replace(&format!("{name}0"), &format!("{name}{k}"))
                })
            })
            .collect()
    };
    let (pull, commit) = (line("p0:"), line("c0:"));
    let (pull_vars, commit_var) = (", $n0: Int!, $a0: String", ", $c0: GitObjectID!");
    QUERY
        .replace(pull, &each(pull, &["p", "$n", "$a"], pulls))
        .replace(commit, &each(commit, &["c"], commits))
        .replace(pull_vars, &each(pull_vars, &["$n", "$a"], pulls))
        .replace(commit_var, &each(commit_var, &["$c"], commits))
}

/// Why a read failed.
pub(super) enum Failed {
    /// Worth another attempt, after this long at the least.
    Again { why: String, wait: Option<Duration> },
    /// Nothing more to do: the repo or its checks are out of reach, or the server stops.
    Over,
}

impl Failed {
    fn again(why: impl Into<String>) -> Failed {
        Failed::Again {
            why: why.into(),
            wait: None,
        }
    }
}

impl From<dbrt::Error> for Failed {
    fn from(e: dbrt::Error) -> Failed {
        if !matches!(e, dbrt::Error::Sealed | dbrt::Error::Deleted) {
            eprintln!("repo store: reading checks: {e}");
        }
        Failed::Over
    }
}

/// What a batch leaves to do, by PR.
#[derive(Default)]
pub(super) struct Done {
    /// At another head than the store has them.
    pub moved: Vec<i64>,
    /// To be read once more after this long.
    pub later: Vec<(i64, Duration)>,
    /// With more commits than fitted.
    pub commits: Vec<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    #[serde(default)]
    end_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Count {
    state: String,
    count: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Contexts {
    page_info: Option<PageInfo>,
    #[serde(default)]
    check_run_counts_by_state: Option<Vec<Count>>,
    #[serde(default)]
    status_context_counts_by_state: Option<Vec<Count>>,
    /// One the token may not see is `null`.
    #[serde(default)]
    nodes: Vec<Option<Node>>,
}

#[derive(Deserialize)]
struct Rollup {
    contexts: Contexts,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pull {
    #[serde(default)]
    number: i64,
    head_ref_oid: String,
    status_check_rollup: Option<Rollup>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    status_check_rollup: Option<Rollup>,
}

#[derive(Deserialize)]
#[serde(tag = "__typename")]
enum Node {
    #[serde(rename_all = "camelCase")]
    CheckRun {
        database_id: i64,
        name: String,
        status: String,
        conclusion: Option<String>,
        started_at: Option<String>,
        completed_at: Option<String>,
        title: Option<String>,
        permalink: Option<String>,
        is_required: Option<bool>,
        check_suite: Option<Suite>,
    },
    #[serde(rename_all = "camelCase")]
    StatusContext {
        context: String,
        state: String,
        description: Option<String>,
        target_url: Option<String>,
        created_at: Option<String>,
        is_required: Option<bool>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Suite {
    database_id: Option<i64>,
    app: Option<Slug>,
    workflow_run: Option<WorkflowRun>,
}

#[derive(Deserialize)]
struct Slug {
    slug: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkflowRun {
    #[serde(default)]
    database_id: Option<i64>,
    event: String,
    workflow: Option<Named>,
}

#[derive(Deserialize)]
struct Named {
    name: String,
}

impl Node {
    fn row(self) -> ChecksRow {
        let at = |t: Option<String>| t.as_deref().and_then(parse_time);
        match self {
            Node::CheckRun {
                database_id,
                name,
                status,
                conclusion,
                started_at,
                completed_at,
                title,
                permalink,
                is_required,
                check_suite,
            } => {
                let state = match &*status {
                    "COMPLETED" => conclusion.unwrap_or_else(|| "neutral".into()),
                    _ => status,
                };
                let (suite, app, run) = match check_suite {
                    Some(s) => (s.database_id, s.app.map(|a| a.slug), s.workflow_run),
                    None => (None, None, None),
                };
                ChecksRow {
                    suite,
                    run: run.as_ref().and_then(|r| r.database_id),
                    event: run.as_ref().map(|r| r.event.clone()),
                    workflow: run.and_then(|r| r.workflow).map(|w| w.name),
                    started_at: at(started_at),
                    completed_at: at(completed_at),
                    title: title.filter(|t| !t.is_empty()),
                    url: permalink,
                    required: is_required,
                    ..rows::run(database_id, &name, app.as_deref(), &state)
                }
            }
            Node::StatusContext {
                context,
                state,
                description,
                target_url,
                created_at,
                is_required,
            } => ChecksRow {
                title: description.filter(|t| !t.is_empty()),
                url: target_url,
                required: is_required,
                ..rows::status(0, &context, &state, at(created_at))
            },
        }
    }
}

/// How many checks stand how, by kind and GitHub's word.
type Counts = HashMap<(i64, String), i64>;

fn counts(c: &Contexts) -> Counts {
    let runs = c.check_run_counts_by_state.iter().flatten();
    let statuses = c.status_context_counts_by_state.iter().flatten();
    let of = |kind, n: &Count| ((kind, n.state.to_ascii_lowercase()), n.count);
    runs.map(|n| of(rows::RUN, n))
        .chain(statuses.map(|n| of(rows::STATUS, n)))
        .filter(|(_, n)| *n > 0)
        .collect()
}

fn commit_counts(rollup: Option<Rollup>) -> CommitChecks {
    let Some(Rollup { contexts }) = rollup else {
        return CommitChecks::default();
    };
    if contexts.page_info.as_ref().is_some_and(|p| p.has_next_page) {
        // More than a page: GitHub's own sums, which count every attempt.
        let mut all = CommitChecks::default();
        for ((kind, word), n) in counts(&contexts) {
            let state = rows::state(kind, &word);
            if state != rows::CheckState::Skipped {
                all.total += n;
                all.run += if state.finished() { n } else { 0 };
                all.failed += if state == rows::CheckState::Failed {
                    n
                } else {
                    0
                };
            }
        }
        return all;
    }
    let all: Vec<_> = contexts
        .nodes
        .into_iter()
        .flatten()
        .map(Node::row)
        .collect();
    rows::count(&all)
}

/// Whether GitHub refused something the token was minted for. Of a list of checks, each one the token
/// has no permission for is refused on its own, which is as it should be unless it has `both`; and so
/// is each workflow, without Actions.
fn refused(e: &Value, both: bool) -> bool {
    let at = e["path"].as_array().and_then(|p| p.last());
    e["type"] == "FORBIDDEN"
        && match at {
            Some(Value::String(field)) => field != "workflowRun",
            _ => both,
        }
}

/// A question about the repo's checks. `None`: the installation grants neither Checks nor Commit
/// statuses, so there's nothing to ask.
async fn ask(
    app: &App,
    t: &Target,
    ahead: bool,
    query: &str,
    vars: &Value,
) -> Result<Option<Value>, Failed> {
    let operation = query
        .split([' ', '('])
        .nth(1)
        .expect("the query has a name");
    let mut renewed = false;
    loop {
        let grants = app.permissions();
        let has = |p| grants.granted(t.installation, p, "read");
        let (checks, statuses) = (has("checks"), has("statuses"));
        if !checks && !statuses {
            return Ok(None);
        }
        let scope = Scope::Checks {
            checks,
            statuses,
            actions: has("actions"),
            contents: has("contents"),
        };
        let token = match app.installations().token(t.installation, scope).await {
            Ok(token) => token,
            Err(e @ (Error::Status(403 | 404 | 422) | Error::Unprocessable(_))) => {
                crate::permissions::refused(app, t.installation).await;
                return Err(Failed::again(e.to_string()));
            }
            Err(Error::RateLimited(wait)) => {
                return Err(Failed::Again {
                    why: "GitHub's rate limit".into(),
                    wait: Some(wait),
                });
            }
            Err(e) => return Err(Failed::again(e.to_string())),
        };
        let asked = {
            let _turn = app.repo_store().pace.turn(t.installation, ahead).await;
            app.github()
                .graphql_answer(&token, operation, query, vars.clone())
                .await
        };
        let Answered {
            mut data,
            quota,
            errors,
        } = match asked {
            Ok(answered) => answered,
            Err(CallError::Unauthorized) if !renewed => {
                app.installations()
                    .drop_token(t.installation, scope, &token);
                renewed = true;
                continue;
            }
            Err(e) => {
                let wait = match &e {
                    CallError::RateLimited(w) => Some(*w),
                    CallError::SecondaryLimit => Some(SECONDARY_WAIT),
                    _ => None,
                };
                if let Some(w) = wait {
                    app.reconcile().pause(t.installation, w);
                }
                return Err(Failed::Again {
                    why: format!("{operation}: {e}"),
                    wait,
                });
            }
        };
        if let Some(q) = quota {
            app.reconcile()
                .set_budget(t.installation, |b| b.graphql = Some(q));
        }
        if errors.iter().any(|e| refused(e, checks && statuses)) {
            app.installations()
                .drop_token(t.installation, scope, &token);
            crate::permissions::refused(app, t.installation).await;
            return Err(Failed::again("GitHub refused what it granted before"));
        }
        let repo = data["repository"].take();
        if repo.is_null() {
            crate::permissions::refused(app, t.installation).await;
            return Err(Failed::again("GraphQL shows no such repo"));
        }
        return Ok(Some(repo));
    }
}

/// Reads the checks of `batch`, PRs of one repo.
pub(super) async fn batch(app: &App, batch: &[Due]) -> Result<Done, Failed> {
    let Some(t) = batch.first().map(|d| &d.target) else {
        return Ok(Done::default());
    };
    let s = app.repo_store();
    let repo = t.repo;
    let mut done = Done::default();
    let wants: Vec<(i64, What)> = batch.iter().map(|d| (d.target.number, d.what)).collect();
    let code = app.permissions().reads_code(t.installation);
    let (pulls, commits, more) = s
        .stores
        .read(repo, Caller::Sweep, move |c| {
            let (mut pulls, mut more) = (Vec::new(), Vec::new());
            let mut commits: HashMap<String, Vec<i64>> = HashMap::new();
            for (number, what) in wants {
                // Its totals and files come first, and its checks after them.
                if q::pull(c, number)?.is_none() {
                    continue;
                }
                if what == What::Head {
                    pulls.push(number);
                }
                let left = (COMMITS - commits.len() as i64).max(0);
                let mut unread = match code {
                    true => q::commits_unchecked(c, number, left + 1)?,
                    false => Vec::new(),
                };
                if unread.len() as i64 > left {
                    unread.truncate(left as usize);
                    more.push(number);
                }
                for sha in unread {
                    commits.entry(sha).or_default().push(number);
                }
            }
            Ok((pulls, commits, more))
        })
        .await?;
    if pulls.is_empty() && commits.is_empty() {
        return Ok(done);
    }
    let asked = crate::now_ms();
    let ahead = !batch.iter().any(|d| d.why == Why::Asked);
    let commits: Vec<(String, Vec<i64>)> = commits.into_iter().collect();
    let mut read: HashMap<i64, (String, Vec<ChecksRow>)> = HashMap::new();
    let mut counted: Vec<(i64, String, CommitChecks)> = Vec::new();
    let mut pages: Vec<(i64, Option<String>)> = pulls.into_iter().map(|n| (n, None)).collect();
    for page in 0..PAGES {
        let of: &[(String, Vec<i64>)] = if page == 0 { &commits } else { &[] };
        let mut vars = json!({ "owner": t.owner, "name": t.name });
        for (k, (number, after)) in pages.iter().enumerate() {
            vars[format!("n{k}")] = json!(number);
            vars[format!("a{k}")] = json!(after);
        }
        for (k, (sha, _)) in of.iter().enumerate() {
            vars[format!("c{k}")] = json!(sha);
        }
        let query = asking(pages.len(), of.len());
        let Some(mut repo) = ask(app, t, ahead, &query, &vars).await? else {
            return Ok(done);
        };
        fn parse<T: serde::de::DeserializeOwned>(v: Value) -> Result<Option<T>, Failed> {
            serde_json::from_value(v)
                .map_err(|e| Failed::again(format!("an answer beghu can't read: {e}")))
        }
        let mut next = Vec::new();
        for (k, (number, _)) in pages.iter().enumerate() {
            // A PR that GitHub doesn't show any more.
            let Some(p) = parse::<Pull>(repo[format!("p{k}")].take())? else {
                continue;
            };
            let held = read
                .entry(*number)
                .or_insert((p.head_ref_oid.clone(), Vec::new()));
            if held.0 != p.head_ref_oid {
                done.moved.push(*number);
                continue;
            }
            let Some(Rollup { contexts }) = p.status_check_rollup else {
                continue;
            };
            held.1
                .extend(contexts.nodes.into_iter().flatten().map(Node::row));
            if let Some(info) = contexts.page_info.filter(|i| i.has_next_page) {
                next.push((*number, info.end_cursor));
            }
        }
        for (k, (sha, numbers)) in of.iter().enumerate() {
            let c = parse::<Commit>(repo[format!("c{k}")].take())?;
            let n = commit_counts(c.and_then(|c| c.status_check_rollup));
            counted.extend(numbers.iter().map(|number| (*number, sha.clone(), n)));
        }
        pages = next;
        if pages.is_empty() {
            break;
        }
    }
    read.retain(|n, _| !done.moved.contains(n));
    let wrote = s.stores.write(repo, Caller::Sweep, move |tx| {
        write(tx, read, counted, asked)
    });
    let wrote = wrote.await?;
    for number in wrote.changed {
        tell(
            app,
            &Target {
                number,
                ..t.clone()
            },
            &["checks"],
        );
    }
    done.moved.extend(wrote.moved);
    let lag = Duration::from_millis(rows::LAG as u64);
    done.later.extend(wrote.again.into_iter().map(|n| (n, lag)));
    done.commits = more;
    Ok(done)
}

/// What writing a read found.
#[derive(Default)]
struct Wrote {
    /// The PRs whose checks are others now.
    changed: Vec<i64>,
    /// Those the store has at another head.
    moved: Vec<i64>,
    /// Those a webhook says something else of.
    again: Vec<i64>,
}

fn write(
    tx: &repo_db::Transaction,
    read: HashMap<i64, (String, Vec<ChecksRow>)>,
    counted: Vec<(i64, String, CommitChecks)>,
    asked: i64,
) -> repo_db::QueryResult<Wrote> {
    let mut out = Wrote::default();
    for (number, (head, all)) in read {
        match q::pull(tx, number)? {
            None => continue,
            Some(p) if p.head_sha != head => {
                out.moved.push(number);
                continue;
            }
            Some(_) => {}
        }
        let held = q::checks(tx, number)?;
        let settled = rows::settle(&held, all, asked);
        let first = q::checks_read(tx, number)?.is_none();
        if first || !settled.put.is_empty() || !settled.drop.is_empty() {
            out.changed.push(number);
        }
        for key in &settled.drop {
            q::drop_check(tx, number, key)?;
        }
        for row in &settled.put {
            super::put(tx, number, row)?;
        }
        q::set_checks_read(tx, number, asked)?;
        if settled.again {
            out.again.push(number);
        }
    }
    let mut held: HashMap<i64, HashMap<String, CommitChecks>> = HashMap::new();
    for (number, sha, n) in counted {
        // It may have gone meanwhile.
        if q::pull(tx, number)?.is_none() {
            continue;
        }
        let of = match held.entry(number) {
            std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::hash_map::Entry::Vacant(e) => e.insert(super::commits(tx, number)?),
        };
        if of.get(&sha) != Some(&n) && !out.changed.contains(&number) {
            out.changed.push(number);
        }
        q::put_commit_checks(tx, number, &sha, n.total, n.run, n.failed, asked)?;
    }
    Ok(out)
}

/// The nightly sweep's question: the open PRs whose head, or whose count of checks in some state,
/// isn't the one the store has. What the webhooks missed shows here.
pub(super) async fn sweep(app: &App, t: &Target) -> Result<Vec<i64>, Failed> {
    let mut after: Option<String> = None;
    let mut differ = Vec::new();
    loop {
        let vars = json!({ "owner": t.owner, "name": t.name, "after": after });
        let Some(mut repo) = ask(app, t, true, SWEEP, &vars).await? else {
            return Ok(differ);
        };
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Page {
            page_info: PageInfo,
            nodes: Vec<Option<Pull>>,
        }
        let page: Page = serde_json::from_value(repo["pullRequests"].take())
            .map_err(|e| Failed::again(format!("an answer beghu can't read: {e}")))?;
        let theirs: Vec<(i64, String, Counts)> = page
            .nodes
            .into_iter()
            .flatten()
            .map(|p| {
                let n = p.status_check_rollup.map(|r| counts(&r.contexts));
                (p.number, p.head_ref_oid, n.unwrap_or_default())
            })
            .collect();
        let found = app
            .repo_store()
            .stores
            .read(t.repo, Caller::Sweep, move |c| {
                let mut differ = Vec::new();
                for (number, head, theirs) in theirs {
                    let held = q::pull(c, number)?.filter(|p| p.head_sha == head);
                    let mut ours = Counts::new();
                    for row in q::checks(c, number)? {
                        *ours.entry((row.kind, row.state)).or_default() += 1;
                    }
                    if held.is_none() || q::checks_read(c, number)?.is_none() || ours != theirs {
                        differ.push(number);
                    }
                }
                Ok(differ)
            });
        differ.extend(found.await?);
        match page.page_info {
            PageInfo {
                has_next_page: true,
                end_cursor: Some(cursor),
            } => after = Some(cursor),
            _ => return Ok(differ),
        }
    }
}
