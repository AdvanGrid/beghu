//! What a PR's checks are, whoever said so: a webhook or a read. Nothing here does any I/O.
//!
//! - **Which row is which.** GitHub makes a new check run for each attempt, so a run's id names a row
//!   for good. A commit status is replaced by the next one with its context, so the context does.
//! - **Which counts** ([`newest`]): the newest run per App, workflow, event and name. Without the
//!   Actions permission GitHub doesn't say the workflow, nor does a webhook say the event until a
//!   read; the suite stands in, which a re-run keeps.
//! - **What a webhook may change** ([`hear`]). Deliveries come late, twice and out of order, so each
//!   only ever moves a run on: queued, running, finished.
//! - **What a read may** ([`settle`]): everything, but for what a webhook said as it was asked, or
//!   moments before.

use repo_db::q::ChecksRow;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

pub(super) const RUN: i64 = 0;
pub(super) const STATUS: i64 = 1;
/// The App GitHub Actions' checks are of.
pub(super) const ACTIONS: &str = "github-actions";
/// GitHub's reads can be this far behind its own webhooks (ms).
pub(super) const LAG: i64 = 10_000;

/// How a check stands, in the order they're listed.
#[derive(Serialize, TS, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum CheckState {
    Failed,
    Running,
    Queued,
    /// For something else than its turn: an approval, or to be reported at all.
    Waiting,
    Passed,
    Skipped,
}

impl CheckState {
    pub fn finished(self) -> bool {
        use CheckState::{Failed, Passed, Skipped};
        matches!(self, Failed | Passed | Skipped)
    }
}

/// What GitHub's word for a check run or a status means.
pub(super) fn state(kind: i64, word: &str) -> CheckState {
    match word {
        "success" | "neutral" => CheckState::Passed,
        "skipped" => CheckState::Skipped,
        "in_progress" => CheckState::Running,
        // Whoever reports statuses says this from its start to its end.
        "pending" if kind == STATUS => CheckState::Running,
        "queued" | "requested" | "pending" => CheckState::Queued,
        "waiting" | "expected" => CheckState::Waiting,
        // `failure`, `error`, `timed_out`, `cancelled`, `action_required`, `startup_failure`, `stale`,
        // and a word GitHub adds: a check that didn't pass is never hidden.
        _ => CheckState::Failed,
    }
}

pub(super) fn state_of(c: &ChecksRow) -> CheckState {
    state(c.kind, &c.state)
}

/// How far a run has come.
fn rank(c: &ChecksRow) -> u8 {
    match state_of(c) {
        CheckState::Queued | CheckState::Waiting => 0,
        CheckState::Running => 1,
        _ => 2,
    }
}

pub(super) fn run_key(id: i64) -> String {
    format!("r{id}")
}

pub(super) fn status_key(context: &str) -> String {
    format!("s{context}")
}

/// A check run as a webhook or a read has it, with nothing known of it but its id, its name, its App
/// and its state.
pub(super) fn run(id: i64, name: &str, app: Option<&str>, state: &str) -> ChecksRow {
    ChecksRow {
        key: run_key(id),
        kind: RUN,
        id,
        name: name.to_owned(),
        app: app.map(str::to_owned),
        suite: None,
        run: None,
        workflow: None,
        event: None,
        state: state.to_ascii_lowercase(),
        started_at: None,
        completed_at: None,
        title: None,
        url: None,
        required: None,
        heard_at: 0,
    }
}

/// A commit status set at `at`.
pub(super) fn status(id: i64, context: &str, state: &str, at: Option<i64>) -> ChecksRow {
    ChecksRow {
        key: status_key(context),
        kind: STATUS,
        id,
        started_at: at,
        ..run(id, context, None, state)
    }
}

/// What makes two attempts the same check.
#[derive(PartialEq, Eq, Hash)]
enum Same<'a> {
    Status(&'a str),
    /// The App, the workflow and the event, and the name.
    Workflow(Option<&'a str>, &'a str, &'a str, &'a str),
    /// Of a run whose workflow or event isn't known: the App, the suite and the name.
    Suite(Option<&'a str>, Option<i64>, &'a str),
    /// Of one whose suite isn't either, as `workflow_job` leaves both out: the workflow and the name.
    Job(Option<&'a str>, &'a str),
}

fn same(c: &ChecksRow) -> Same<'_> {
    let app = c.app.as_deref();
    match (c.kind, &c.workflow, &c.event) {
        (STATUS, ..) => Same::Status(&c.name),
        (_, Some(w), Some(e)) => Same::Workflow(app, w, e, &c.name),
        // Another App's suite is one per commit, whatever it does: nothing else tells its attempts
        // apart. Actions has one a run.
        _ if app == Some(ACTIONS) && c.suite.is_none() => Same::Job(c.workflow.as_deref(), &c.name),
        _ if app == Some(ACTIONS) => Same::Suite(app, c.suite, &c.name),
        _ => Same::Suite(app, None, &c.name),
    }
}

/// The checks that count: the newest run of each.
pub(super) fn newest(all: &[ChecksRow]) -> Vec<&ChecksRow> {
    let mut best: HashMap<Same<'_>, &ChecksRow> = HashMap::new();
    for c in all {
        let held = best.entry(same(c)).or_insert(c);
        if c.id > held.id {
            *held = c;
        }
    }
    let mut out: Vec<_> = best.into_values().collect();
    out.sort_by(|a, b| a.key.cmp(&b.key));
    out
}

/// How a commit's checks went. Skipped ones aren't counted.
#[derive(Serialize, TS, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[ts(export)]
pub struct CommitChecks {
    /// How many there are; 0: none ran.
    pub total: i64,
    /// How many have finished.
    pub run: i64,
    pub failed: i64,
}

pub(super) fn count(all: &[ChecksRow]) -> CommitChecks {
    let mut n = CommitChecks::default();
    for c in newest(all) {
        let state = state_of(c);
        if state != CheckState::Skipped {
            n.total += 1;
            n.run += i64::from(state.finished());
            n.failed += i64::from(state == CheckState::Failed);
        }
    }
    n
}

/// What `held` and the other attempts here know of `new` that the webhook it came with doesn't say.
fn fill(new: &mut ChecksRow, held: Option<&ChecksRow>, all: &[ChecksRow]) {
    fn or<T: Clone>(new: &mut Option<T>, held: &Option<T>) {
        if new.is_none() {
            new.clone_from(held);
        }
    }
    if let Some(h) = held {
        or(&mut new.app, &h.app);
        or(&mut new.suite, &h.suite);
        or(&mut new.title, &h.title);
        or(&mut new.url, &h.url);
        or(&mut new.started_at, &h.started_at);
    }
    // A suite is of one workflow run.
    let beside = new.suite.is_some().then(|| {
        let of = |c: &&ChecksRow| c.suite == new.suite && c.workflow.is_some();
        all.iter().find(of)
    });
    for h in held.into_iter().chain(beside.flatten()) {
        or(&mut new.run, &h.run);
        or(&mut new.workflow, &h.workflow);
        or(&mut new.event, &h.event);
    }
    // A rule requires a check by its name.
    let by_name = all
        .iter()
        .find(|c| c.name == new.name && c.required.is_some());
    or(
        &mut new.required,
        &by_name
            .and_then(|c| c.required)
            .or(held.and_then(|h| h.required)),
    );
}

/// What a webhook said, put with what's held: the row as it's to be written, or `None` if it's old
/// news.
pub(super) fn hear(all: &[ChecksRow], mut new: ChecksRow) -> Option<ChecksRow> {
    let held = all.iter().find(|c| c.key == new.key);
    if let Some(h) = held {
        let moves_on = match new.kind {
            STATUS if h.id == 0 && new.started_at == h.started_at => {
                // A read doesn't say which of two in one second is the later.
                rank(&new) > rank(h)
            }
            STATUS => (new.started_at, new.id) > (h.started_at, h.id),
            _ => (rank(&new), new.completed_at) >= (rank(h), h.completed_at),
        };
        if !moves_on {
            return None;
        }
    }
    fill(&mut new, held, all);
    let same_but_when = |h: &ChecksRow| {
        let mut h = h.clone();
        h.heard_at = new.heard_at;
        h == new
    };
    match held.is_some_and(same_but_when) {
        true => None,
        false => Some(new),
    }
}

/// What a read, asked for at `asked` (ms), leaves of what's held.
pub(super) struct Settled {
    pub put: Vec<ChecksRow>,
    pub drop: Vec<String>,
    /// Something a webhook said then stands against the read: another is to settle it.
    pub again: bool,
}

pub(super) fn settle(held: &[ChecksRow], read: Vec<ChecksRow>, asked: i64) -> Settled {
    let by_key: HashMap<&str, &ChecksRow> = held.iter().map(|c| (&*c.key, c)).collect();
    let mut out = Settled {
        put: Vec::new(),
        drop: Vec::new(),
        again: false,
    };
    let fresh = |c: &ChecksRow| c.heard_at > asked - LAG;
    let mut listed = HashSet::new();
    for mut c in read {
        listed.insert(c.key.clone());
        if let Some(h) = by_key.get(&*c.key) {
            let older = match c.kind {
                STATUS => c.started_at < h.started_at,
                _ => rank(&c) < rank(h),
            };
            if fresh(h) && older {
                out.again = true;
                // What only a read says is as true of it.
                let mut kept = (*h).clone();
                (kept.run, kept.workflow) = (c.run, c.workflow);
                (kept.event, kept.required) = (c.event, c.required);
                if kept != **h {
                    out.put.push(kept);
                }
                continue;
            }
            c.heard_at = h.heard_at;
            if c.kind == STATUS && (&c.state, c.started_at) == (&h.state, h.started_at) {
                c.id = h.id;
            }
            if c == **h {
                continue;
            }
        }
        out.put.push(c);
    }
    let put: HashSet<&str> = out.put.iter().map(|c| &*c.key).collect();
    let rest = held.iter().filter(|h| !put.contains(&*h.key));
    let all: Vec<_> = out.put.iter().chain(rest).cloned().collect();
    let counts: HashSet<&str> = newest(&all).into_iter().map(|c| &*c.key).collect();
    for h in held.iter().filter(|h| !listed.contains(&h.key)) {
        // GitHub doesn't list the older attempts of one suite. A run that's new may not be listed yet.
        match fresh(h) && counts.contains(&*h.key) {
            true => out.again = true,
            false => out.drop.push(h.key.clone()),
        }
    }
    out
}
