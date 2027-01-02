//! PRs' checks through the server's HTTP surface, with Fake GitHub running them: the webhooks that
//! move them, the reads that bring what webhooks don't say, and what's shown without a permission.

mod common;

use common::pulls::*;
use common::*;
use fixture::state::{
    CHECKS_RUNNING, FORK, NO_CHECKS, OPTIONAL_FAILING, OTHER_CI, REQUIRED_FAILING, THIRTY_JOBS,
    TYPICAL,
};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

/// PRs are read ahead, and nothing here reads checks but what a test is about: the reads after
/// webhooks come half a second after them, and none because someone looks.
fn checks(c: &mut beghu_server::Config) {
    ahead(c);
    c.repo_store.checks_settle = Duration::from_millis(500);
    c.repo_store.checks_every = Duration::from_secs(3600);
}

/// As [`checks`], but the reads after webhooks never come: what shows is what the webhooks said.
fn webhooks_alone(c: &mut beghu_server::Config) {
    checks(c);
    c.repo_store.checks_settle = Duration::from_secs(3600);
}

async fn checks_of(s: &Stack, b: &Browser, pr: &Pr) -> Value {
    let (status, c) = s.api(&mut b.clone(), &pr.api("checks")).await;
    assert_eq!(status, 200, "{c}");
    c
}

/// Waits for the PR's checks to be what `f` asks for.
async fn until_checks(
    s: &Stack,
    b: &Browser,
    pr: &Pr,
    what: &str,
    f: impl Fn(&Value) -> bool,
) -> Value {
    let deadline = Instant::now() + Duration::from_secs_f64(WAIT);
    loop {
        let (status, c) = s.api(&mut b.clone(), &pr.api("checks")).await;
        if status == 200 && f(&c) {
            return c;
        }
        assert!(Instant::now() < deadline, "{what}: not in time: {c}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The states of the checks called `name`.
fn states(c: &Value, name: &str) -> Vec<String> {
    let all = c["checks"].as_array().unwrap().iter();
    all.filter(|c| c["name"] == name)
        .map(|c| c["state"].as_str().unwrap().to_owned())
        .collect()
}

fn is(c: &Value, name: &str, state: &str) -> bool {
    states(c, name) == [state]
}

/// State PR `number`, with its code and its checks read.
async fn read(s: &Stack, b: &Browser, number: i64) -> Pr {
    let pr = state_pr(s, b, number).await;
    until_read(s, b, &pr).await;
    until_checks(s, b, &pr, "the checks", |c| c["read"] == true).await;
    pr
}

async fn moves(s: &Stack, pr: &Pr, name: &str, state: &str, more: Value) {
    let mut m = json!({ "repo": pr.repo, "number": pr.number, "name": name, "state": state });
    for (k, v) in more.as_object().unwrap() {
        m[k] = v.clone();
    }
    s.fake("POST", "/checks/check", m).await;
}

async fn state(s: &Stack) -> Value {
    s.fake("GET", "/state", Value::Null).await
}

/// How often GitHub was asked for PRs' checks.
async fn reads(s: &Stack) -> u64 {
    let n = &state(s).await["graphql"]["operations"]["PullChecks"];
    n.as_u64().unwrap_or(0)
}

/// How the newest check run of an event, or the newest status, is named in the fake's log.
async fn delivered(s: &Stack) -> u64 {
    let d = &state(s).await["webhooks"]["deliveries"]["attempts"];
    d.as_u64().unwrap()
}

/// Waits for `n` more deliveries than `before`.
async fn all_delivered(s: &Stack, before: u64, n: u64) {
    until(WAIT, "the deliveries", || async {
        (delivered(s).await >= before + n).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn each_state_pr_has_its_checks_as_its_title_says() {
    let s = start_with(checks).await;
    let b = tomsj(&s).await;

    let pr = read(&s, &b, CHECKS_RUNNING).await;
    let c = checks_of(&s, &b, &pr).await;
    let listed: Vec<(&str, &str)> = (c["checks"].as_array().unwrap().iter())
        .map(|c| (c["name"].as_str().unwrap(), c["state"].as_str().unwrap()))
        .collect();
    assert_eq!(
        listed,
        [
            ("server", "running"),
            ("e2e", "running"),
            ("docker", "queued"),
            ("compare", "queued"),
            ("web", "passed"),
            ("lint", "passed"),
            ("supply-chain", "passed"),
            ("zizmor", "skipped"),
        ]
    );
    let server = &c["checks"][0];
    assert_eq!(
        (&server["workflow"], &server["required"], &server["actions"]),
        (&json!("CI"), &json!(true), &json!(true))
    );
    assert!(
        server["started_at"].is_i64() && server["completed_at"].is_null(),
        "{server}"
    );
    let url = server["url"].as_str().unwrap();
    assert!(
        url.starts_with("https://github.com/AdvanGrid/beghu/actions/runs/"),
        "{url}"
    );
    let lint = &c["checks"][5];
    assert_eq!(lint["required"], Value::Null);
    let took = lint["completed_at"].as_i64().unwrap() - lint["started_at"].as_i64().unwrap();
    assert_eq!(took, 31);

    // The detail has the same, counted, and how each of the last commits' went.
    let p = section(&s, &b, &pr).await;
    assert_eq!(
        p["checks"],
        json!({ "counts": { "failed": 0, "running": 2, "queued": 2, "waiting": 0, "passed": 3, "skipped": 1 } })
    );
    assert_eq!(
        p["last_commits"][0]["checks"],
        json!({ "total": 7, "run": 3, "failed": 0 })
    );
    let older = &p["last_commits"][1];
    until_checks(&s, &b, &pr, "the older commit's", |c| {
        c["commits"][older["sha"].as_str().unwrap()]["total"].as_i64() > Some(0)
    })
    .await;
    // They change by the second while they run.
    let res = s.get(&mut b.clone(), &pr.api("checks")).await;
    assert_eq!(res.headers()["cache-control"], "no-store");

    let counts = |n: i64| {
        let (s, b) = (&s, &b);
        async move {
            let pr = read(s, b, n).await;
            (
                section(s, b, &pr).await["checks"]["counts"].clone(),
                checks_of(s, b, &pr).await,
            )
        }
    };
    let (n, c) = counts(REQUIRED_FAILING).await;
    assert_eq!((&n["failed"], &n["passed"]), (&json!(1), &json!(6)));
    let first = &c["checks"][0];
    assert_eq!(
        (&first["name"], &first["required"]),
        (&json!("server"), &json!(true))
    );
    let (n, c) = counts(OPTIONAL_FAILING).await;
    assert_eq!(n["failed"], 1);
    let first = &c["checks"][0];
    assert_eq!(
        (&first["name"], &first["required"]),
        (&json!("e2e"), &Value::Null)
    );
    let (n, c) = counts(NO_CHECKS).await;
    assert_eq!(
        n,
        json!({ "failed": 0, "running": 0, "queued": 0, "waiting": 0, "passed": 0, "skipped": 0 })
    );
    assert_eq!((&c["read"], &c["checks"]), (&json!(true), &json!([])));
    let (n, _) = counts(THIRTY_JOBS).await;
    assert_eq!((&n["failed"], &n["passed"]), (&json!(1), &json!(29)));
    let (_, c) = counts(OTHER_CI).await;
    let named: Vec<(&str, Option<&str>)> = (c["checks"].as_array().unwrap().iter())
        .map(|c| (c["name"].as_str().unwrap(), c["title"].as_str()))
        .collect();
    assert_eq!(
        named,
        [
            (
                "buildkite/beghu",
                Some("Build #4118 passed (3 minutes, 12 seconds)")
            ),
            ("codecov/patch", Some("87.31% of diff hit (target 85.00%)")),
            (
                "netlify/beghu/deploy-preview",
                Some("Deploy Preview ready!")
            ),
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn each_webhook_moves_its_check_with_no_read() {
    let s = start_with(webhooks_alone).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, TYPICAL).await;
    quiet(&s).await;
    let asked = reads(&s).await;
    let mut tab = s.stream(&b).await;
    tab.reset().await;

    // `check_run` created, then `workflow_job` in_progress: nothing else says a job started.
    moves(&s, &pr, "CI / deploy", "queued", json!({})).await;
    let ev = told(&mut tab, "pull", &pr).await;
    assert_eq!(ev["parts"], json!(["checks"]));
    let c = until_checks(&s, &b, &pr, "queued", |c| is(c, "deploy", "queued")).await;
    let deploy = c["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "deploy");
    // Its workflow's from the run its suite is of.
    assert_eq!(deploy.unwrap()["workflow"], "CI", "{c}");
    moves(&s, &pr, "CI / deploy", "in_progress", json!({})).await;
    until_checks(&s, &b, &pr, "running", |c| is(c, "deploy", "running")).await;
    moves(
        &s,
        &pr,
        "CI / deploy",
        "failure",
        json!({ "title": "2 tests failed" }),
    )
    .await;
    let c = until_checks(&s, &b, &pr, "failed", |c| is(c, "deploy", "failed")).await;
    assert_eq!(c["checks"][0]["title"], "2 tests failed");
    assert!(c["checks"][0]["completed_at"].is_i64());
    // The detail's counts are its too.
    assert_eq!(section(&s, &b, &pr).await["checks"]["counts"]["failed"], 1);

    // A `status` is one check per context.
    for (state, shown) in [
        ("pending", "running"),
        ("success", "passed"),
        ("error", "failed"),
    ] {
        moves(
            &s,
            &pr,
            "ci/bot",
            state,
            json!({ "status": true, "title": state }),
        )
        .await;
        until_checks(&s, &b, &pr, shown, |c| is(c, "ci/bot", shown)).await;
    }

    // A re-run is another attempt in the same suite: it takes the old one's place.
    moves(&s, &pr, "CI / deploy", "queued", json!({})).await;
    let c = until_checks(&s, &b, &pr, "the re-run", |c| is(c, "deploy", "queued")).await;
    assert_eq!(c["checks"].as_array().unwrap().len(), 10, "{c}");
    moves(&s, &pr, "CI / deploy", "success", json!({})).await;
    until_checks(&s, &b, &pr, "the re-run's end", |c| {
        is(c, "deploy", "passed")
    })
    .await;
    assert_eq!(reads(&s).await, asked, "the webhooks said it all");
}

#[tokio::test(flavor = "multi_thread")]
async fn deliveries_out_of_order_and_twice_end_in_the_right_state() {
    let s = start_with(webhooks_alone).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, TYPICAL).await;
    let before = delivered(&s).await;
    // `deploy` starts and ends, and `ci/bot` passes: the newest delivery comes first. Eight of them,
    // and two more of each, twice.
    s.fake("POST", "/faults/webhooks", json!({ "reorder": 8 }))
        .await;
    moves(&s, &pr, "CI / deploy", "queued", json!({})).await;
    moves(&s, &pr, "CI / deploy", "in_progress", json!({})).await;
    moves(&s, &pr, "CI / deploy", "failure", json!({})).await;
    moves(&s, &pr, "ci/bot", "pending", json!({ "status": true })).await;
    moves(&s, &pr, "ci/bot", "success", json!({ "status": true })).await;
    all_delivered(&s, before, 8).await;
    let c = until_checks(&s, &b, &pr, "the newest of each", |c| {
        is(c, "deploy", "failed") && is(c, "ci/bot", "passed")
    })
    .await;
    assert!(c["checks"][0]["completed_at"].is_i64(), "{c}");

    let before = delivered(&s).await;
    s.fake("POST", "/faults/webhooks", json!({ "duplicate": 4 }))
        .await;
    moves(&s, &pr, "CI / deploy", "queued", json!({})).await;
    moves(&s, &pr, "CI / deploy", "success", json!({})).await;
    all_delivered(&s, before, 8).await;
    until_checks(&s, &b, &pr, "the re-run", |c| is(c, "deploy", "passed")).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_workflows_with_a_job_of_one_name_are_two_checks() {
    let s = start_with(checks).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, TYPICAL).await;
    moves(&s, &pr, "Nightly / server", "queued", json!({})).await;
    // Which workflow it's of comes with a read, if its job's webhook didn't say.
    let of = |c: &Value| -> Vec<(String, String, Value)> {
        let all = c["checks"].as_array().unwrap().iter();
        let mut of: Vec<_> = all
            .filter(|c| c["name"] == "server")
            .map(|c| {
                let text = |k: &str| c[k].as_str().unwrap_or_default().to_owned();
                (text("workflow"), text("state"), c["of"].clone())
            })
            .collect();
        of.sort_by(|a, b| a.0.cmp(&b.0));
        of
    };
    let workflows = |c: &Value| of(c).into_iter().map(|c| (c.0, c.1)).collect::<Vec<_>>();
    let two = |state: &str| {
        vec![
            ("CI".to_owned(), "passed".to_owned()),
            ("Nightly".to_owned(), state.to_owned()),
        ]
    };
    until_checks(&s, &b, &pr, "both", |c| workflows(c) == two("queued")).await;
    moves(&s, &pr, "Nightly / server", "failure", json!({})).await;
    let c = until_checks(&s, &b, &pr, "its own end", |c| {
        workflows(c) == two("failed")
    })
    .await;
    assert!(
        of(&c).iter().all(|c| c.2.is_null()),
        "the workflow tells them apart: {c}"
    );

    // One workflow started by two events has two of each, and only then does the event show.
    moves(
        &s,
        &pr,
        "CI / server",
        "success",
        json!({ "event": "push", "again": true }),
    )
    .await;
    let c = until_checks(&s, &b, &pr, "the event", |c| {
        of(c).len() == 3 && !of(c)[0].2.is_null()
    })
    .await;
    let mut events: Vec<String> = of(&c)[..2]
        .iter()
        .map(|c| c.2.as_str().unwrap().to_owned())
        .collect();
    events.sort();
    assert_eq!(events, ["pull_request", "push"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_forks_checks_are_matched_by_their_commit() {
    let s = start_with(webhooks_alone).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, FORK).await;
    quiet(&s).await;
    let asked = reads(&s).await;
    // GitHub names no PR and no branch in them.
    moves(&s, &pr, "CI / deploy", "failure", json!({})).await;
    until_checks(&s, &b, &pr, "the fork's", |c| is(c, "deploy", "failed")).await;
    assert_eq!(reads(&s).await, asked);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_push_starts_with_no_checks_and_the_old_heads_become_its_commits() {
    let s = start_with(checks).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, REQUIRED_FAILING).await;
    let old = checks_of(&s, &b, &pr).await["head"]
        .as_str()
        .unwrap()
        .to_owned();
    let head = push(&s, &pr, json!({})).await["head"].clone();
    let c = until_checks(&s, &b, &pr, "the push", |c| {
        c["head"] == head && c["read"] == true
    })
    .await;
    assert_eq!(c["checks"], json!([]));
    assert_eq!(
        c["commits"][&old],
        json!({ "total": 7, "run": 7, "failed": 1 })
    );
    // None ran on the new one.
    let p = until_section(&s, &b, &pr, "its commit", |p| {
        p["last_commits"][0]["sha"] == head
    })
    .await;
    assert_eq!(
        p["last_commits"][0]["checks"],
        json!({ "total": 0, "run": 0, "failed": 0 })
    );

    // A check of an older commit changes that commit's count.
    moves(&s, &pr, "CI / server", "success", json!({ "sha": old })).await;
    until_checks(&s, &b, &pr, "the older commit's", |c| {
        c["commits"][&old] == json!({ "total": 7, "run": 7, "failed": 0 })
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_of_73_deliveries_takes_few_reads_and_ends_right() {
    // The five seconds between reads are half a second here, and the run's 27 are 2.7.
    let s = start_with(checks).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, NO_CHECKS).await;
    quiet(&s).await;
    let (asked, before) = (reads(&s).await, delivered(&s).await);
    let run = json!({ "repo": pr.repo, "number": pr.number, "jobs": 30, "over": 2.7 });
    s.fake("POST", "/checks/run", run).await;
    // 34 jobs queued and finished, two suites and three of one status: 73. And each job's own three.
    let deliveries = 73 + 3 * 34;
    all_delivered(&s, before, deliveries).await;
    let c = until_checks(&s, &b, &pr, "its end", |c| {
        let all = c["checks"].as_array().unwrap();
        all.len() == 35 && all.iter().all(|c| c["state"] == "passed")
    })
    .await;
    let first = c["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "server")
        .unwrap();
    assert_eq!(first["workflow"], "CI");
    quiet(&s).await;
    assert_eq!(delivered(&s).await - before, deliveries);
    let n = reads(&s).await - asked;
    // Six at GitHub's pace (`sync.checks.requests` in the perf gates); a slow machine's run is longer.
    assert!((2..=9).contains(&n), "{n} reads");
    let c = checks_of(&s, &b, &pr).await;
    assert!(
        c["checks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["state"] == "passed"),
        "{c}"
    );
}

/// The most reads deliveries over `over` may cause: one each half second ([`checks`]), and a last.
fn most(over: Duration) -> u64 {
    over.as_millis() as u64 / 500 + 1
}

#[tokio::test(flavor = "multi_thread")]
async fn however_many_prs_run_and_whichever_is_open_a_repo_takes_one_read_at_a_time() {
    let s = start_with(|c| {
        checks(c);
        c.repo_store.checks_every = Duration::from_secs(1);
    })
    .await;
    let b = tomsj(&s).await;
    let mut all = open_prs(&s, &b, &format!("repo:{REPO}")).await;
    // Their runs end within the first hundred checks a read asks for.
    all.retain(|p| ![fixture::state::LARGE, THIRTY_JOBS].contains(&p.number));
    all.truncate(12);
    let shown = state_pr(&s, &b, CHECKS_RUNNING).await;
    for pr in all.iter().chain([&shown]) {
        until_checks(&s, &b, pr, "the checks", |c| c["read"] == true).await;
    }
    let mut tab = s.stream(&b).await;
    let name = tab.reset().await;
    for (several, what) in [(&all[..2], "two"), (&all[..], "twelve")] {
        // One of them is open, and so is one whose checks stand unfinished.
        for pr in [&several[0], &shown] {
            assert_eq!(select(&s, &b, pr).await, 204);
        }
        quiet(&s).await;
        for pr in [&several[0], &shown] {
            assert_eq!(open(&s, &b, &name, Some(pr)).await, 204);
        }
        let (asked, before) = (reads(&s).await, delivered(&s).await);
        let started = Instant::now();
        for pr in several {
            let run = json!({ "repo": pr.repo, "number": pr.number, "jobs": 4, "over": 4.0 });
            s.fake("POST", "/checks/run", run).await;
        }
        for pr in several {
            until_checks(&s, &b, pr, "its run", |c| {
                let all = c["checks"].as_array().unwrap();
                let of = |w: &str| {
                    all.iter()
                        .filter(|c| c["workflow"] == w)
                        .collect::<Vec<_>>()
                };
                let ran = of("Matrix");
                ran.len() == 4 && ran.iter().all(|c| c["state"] == "passed")
            })
            .await;
        }
        let n = reads(&s).await - asked;
        let over = started.elapsed();
        assert!(delivered(&s).await > before + 8 * several.len() as u64);
        assert!(n >= 2 && n <= most(over), "{what}: {n} reads in {over:?}");
        open(&s, &b, &name, None).await;
        quiet(&s).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn while_a_pr_is_open_its_unfinished_checks_are_read_every_so_often() {
    let mut s = start_with(often).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, CHECKS_RUNNING).await;
    let done = read(&s, &b, TYPICAL).await;
    // No webhook comes of anything here.
    s.fake("PUT", "/webhooks", json!({ "url": null })).await;
    let mut tab = s.stream(&b).await;
    let name = tab.reset().await;
    /// None is made in three times as long as there is between two.
    async fn none(s: &Stack, why: &str) {
        quiet(s).await;
        let asked = reads(s).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(reads(s).await, asked, "{why}");
    }
    async fn more(s: &Stack, why: &str) {
        let asked = reads(s).await;
        until(WAIT, why, || async {
            (reads(s).await >= asked + 3).then_some(())
        })
        .await;
    }

    // Selected, as a pointer over its row does too, and not opened.
    assert_eq!(select(&s, &b, &pr).await, 204);
    none(&s, "nobody has it open").await;
    assert_eq!(open(&s, &b, &name, Some(&done)).await, 204);
    none(&s, "its checks are finished").await;
    assert_eq!(open(&s, &b, &name, Some(&pr)).await, 204);
    more(&s, "it's open").await;
    // The tab's stream goes on, with the PR closed in it.
    assert_eq!(open(&s, &b, &name, None).await, 204);
    none(&s, "it was closed").await;

    // Another account's tab can't be spoken for, nor can a repo one may not read.
    let other = s.sign_in("newcomer").await;
    let mut theirs = s.stream(&other).await;
    let their_name = theirs.reset().await;
    assert_eq!(open(&s, &other, &their_name, Some(&pr)).await, 404);
    assert_eq!(open(&s, &b, &their_name, Some(&pr)).await, 404);
    none(&s, "nobody who may has it open").await;

    // The server restarts: nothing is selected, the tab says what it shows by its new name.
    assert_eq!(open(&s, &b, &name, Some(&pr)).await, 204);
    s.restart_with(often).await;
    s.fake("PUT", "/webhooks", json!({ "url": null })).await;
    assert_eq!(open(&s, &b, &name, Some(&pr)).await, 404);
    none(&s, "no tab is there").await;
    let mut tab = s.stream(&b).await;
    let name = tab.reset().await;
    assert_eq!(open(&s, &b, &name, Some(&pr)).await, 204);
    more(&s, "it's open again").await;

    // And it stops with the tab.
    drop(tab);
    none(&s, "the tab closed").await;

    // Once its checks are finished, there's nothing to wait for.
    let mut tab = s.stream(&b).await;
    let name = tab.reset().await;
    assert_eq!(open(&s, &b, &name, Some(&pr)).await, 204);
    for name in ["CI / e2e", "CI / server", "CI / docker", "Perf / compare"] {
        moves(&s, &pr, name, "success", json!({})).await;
    }
    until_checks(&s, &b, &pr, "their end", |c| {
        let all = c["checks"].as_array().unwrap();
        let over = |c: &Value| ["passed", "skipped"].contains(&c["state"].as_str().unwrap());
        all.iter().all(over)
    })
    .await;
    none(&s, "they're finished").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fifth_of_the_quota_is_left_to_what_someone_asks_for() {
    let s = start_with(often).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, CHECKS_RUNNING).await;
    let mut tab = s.stream(&b).await;
    let name = tab.reset().await;
    quiet(&s).await;
    s.fake("PUT", "/quota", json!({ "remaining": 900 })).await;
    // Its answer says how little is left.
    select(&s, &b, &pr).await;
    until(WAIT, "the selection's read", || async {
        quiet(&s).await;
        (reads(&s).await > 0).then_some(())
    })
    .await;
    let asked = reads(&s).await;
    // Open, and with a webhook: what the webhook says shows, and nothing is read.
    assert_eq!(open(&s, &b, &name, Some(&pr)).await, 204);
    moves(&s, &pr, "CI / docker", "in_progress", json!({})).await;
    until_checks(&s, &b, &pr, "docker", |c| is(c, "docker", "running")).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(reads(&s).await, asked);
    select(&s, &b, &pr).await;
    until(WAIT, "another selection's read", || async {
        (reads(&s).await > asked).then_some(())
    })
    .await;
    let asked = reads(&s).await;
    s.fake("PUT", "/quota", json!({ "remaining": null })).await;
    until(WAIT, "the rest", || async {
        (reads(&s).await >= asked + 3).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_jobs_of_one_name_are_two_checks_before_anything_says_their_suites() {
    let s = start_with(webhooks_alone).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, TYPICAL).await;
    // Their `workflow_job` comes, and the `check_run` that names the suite is late.
    let lost = json!({ "drop": 2, "drop_only": "check_run.created" });
    s.fake("POST", "/faults/webhooks", lost).await;
    moves(&s, &pr, "Nightly / deploy", "queued", json!({})).await;
    moves(&s, &pr, "Weekly / deploy", "in_progress", json!({})).await;
    let c = until_checks(&s, &b, &pr, "both", |c| states(c, "deploy").len() == 2).await;
    assert_eq!(states(&c, "deploy"), ["running", "queued"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_commit_status_links_only_to_a_web_page() {
    let s = start_with(webhooks_alone).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, TYPICAL).await;
    let said = [
        ("ci/web", "https://ci.example.com/1", true),
        ("ci/script", "javascript:alert(1)", false),
        ("ci/data", "data:text/html,<script>alert(1)</script>", false),
        ("ci/none", "", false),
    ];
    for (context, url, _) in said {
        let more = json!({ "status": true, "url": url });
        moves(&s, &pr, context, "success", more).await;
    }
    // As the webhooks have them, and then as a read does.
    for how in ["webhooks", "a read"] {
        let c = until_checks(&s, &b, &pr, how, |c| {
            said.iter().all(|(context, ..)| is(c, context, "passed"))
        })
        .await;
        for (context, url, links) in said {
            let all = c["checks"].as_array().unwrap();
            let one = all.iter().find(|c| c["name"] == context).unwrap();
            let want = if links { json!(url) } else { Value::Null };
            assert_eq!(one["url"], want, "{context}, by {how}");
        }
        let asked = reads(&s).await;
        select(&s, &b, &pr).await;
        until(WAIT, "the read", || async {
            (reads(&s).await > asked).then_some(())
        })
        .await;
        quiet(&s).await;
    }
}

/// Reads every second what's open and unfinished.
fn often(c: &mut beghu_server::Config) {
    checks(c);
    c.repo_store.checks_every = Duration::from_secs(1);
}

/// `AdvanGrid` withholds or grants these permissions. Withholding has no webhook, and beghu asks
/// what's granted at most once a minute.
async fn grants(s: &Stack, what: &str, permissions: &[&str]) {
    let body = json!({ "login": "AdvanGrid", what: permissions });
    s.fake("PUT", "/grants", body).await;
}

fn missing(c: &Value) -> Vec<String> {
    let all = c["missing"].as_array().into_iter().flatten();
    all.map(|m| m["permission"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn without_checks_or_commit_statuses_what_is_missing_is_named() {
    let s = start_with(often).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, OTHER_CI).await;
    let jobs = read(&s, &b, TYPICAL).await;
    let _tab = s.stream(&b).await;
    let listed = |c: &Value| c["checks"].as_array().unwrap().len();

    grants(&s, "withhold", &["checks", "statuses"]).await;
    select(&s, &b, &pr).await;
    let c = until_checks(&s, &b, &pr, "neither", |c| {
        missing(c).len() == 2 && listed(c) == 0
    })
    .await;
    assert_eq!(missing(&c), ["Checks", "Commit statuses"]);
    let p = section(&s, &b, &pr).await;
    assert_eq!(missing(&p["checks"]), ["Checks", "Commit statuses"]);
    assert_eq!(p["checks"]["counts"], Value::Null, "{p}");
    // Granted again, they're read at once; until the other is, it's still named.
    grants(&s, "grant", &["statuses"]).await;
    let c = until_checks(&s, &b, &pr, "the statuses", |c| listed(c) == 2).await;
    assert_eq!(missing(&c), ["Checks"]);
    // A commit beghu sees no check of may have some: nothing is said of it.
    until_checks(&s, &b, &jobs, "no statuses", |c| {
        c["read"] == true && c["commits"] == json!({})
    })
    .await;
    let p = section(&s, &b, &jobs).await;
    assert!(p["last_commits"][0]["checks"].is_null(), "{p}");
    assert!(p["checks"]["counts"].is_null(), "{p}");
    grants(&s, "grant", &["checks"]).await;
    let c = until_checks(&s, &b, &pr, "both", |c| listed(c) == 3).await;
    assert!(missing(&c).is_empty(), "{c}");
}

#[tokio::test(flavor = "multi_thread")]
async fn without_actions_a_check_has_no_workflow_and_without_contents_older_commits_none() {
    let s = start_with(often).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, CHECKS_RUNNING).await;
    let _tab = s.stream(&b).await;
    let commits = |c: &Value| c["commits"].as_object().unwrap().len();
    until_checks(&s, &b, &pr, "the older commit's", |c| commits(c) == 2).await;

    grants(&s, "withhold", &["actions", "contents"]).await;
    select(&s, &b, &pr).await;
    let c = until_checks(&s, &b, &pr, "no workflows", |c| {
        let all = c["checks"].as_array().unwrap();
        all.len() == 8 && all.iter().all(|c| c["workflow"].is_null())
    })
    .await;
    assert!(missing(&c).is_empty(), "the checks are all there: {c}");
    until_checks(&s, &b, &pr, "only the head's", |c| commits(c) == 1).await;
    // No webhook says it started, only that it ended.
    moves(&s, &pr, "CI / docker", "failure", json!({})).await;
    until_checks(&s, &b, &pr, "its end", |c| is(c, "docker", "failed")).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_repo_an_account_cant_read_shows_it_no_checks() {
    let s = start_with(checks).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, TYPICAL).await;
    let other = s.sign_in("newcomer").await;
    let (status, _) = s.api(&mut other.clone(), &pr.api("checks")).await;
    assert_eq!(status, 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_full_sweep_finds_a_delivery_that_never_came() {
    let s = start_with(checks).await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, TYPICAL).await;
    quiet(&s).await;
    s.fake("PUT", "/webhooks", json!({ "url": null })).await;
    moves(&s, &pr, "CI / server", "failure", json!({})).await;
    moves(&s, &pr, "ci/bot", "success", json!({ "status": true })).await;
    let asked = reads(&s).await;
    let c = checks_of(&s, &b, &pr).await;
    assert!(
        is(&c, "server", "passed") && states(&c, "ci/bot").is_empty(),
        "{c}"
    );
    let res = s
        .api_write(&b, reqwest::Method::POST, "/api/resync")
        .send()
        .await;
    assert_eq!(res.unwrap().status(), 202);
    until_checks(&s, &b, &pr, "what was missed", |c| {
        is(c, "server", "failed") && is(c, "ci/bot", "passed")
    })
    .await;
    quiet(&s).await;
    assert_eq!(
        reads(&s).await - asked,
        1,
        "the others' are as GitHub counts them"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_read_is_made_again_and_says_so() {
    let s = start_with(|c| {
        checks(c);
        c.repo_store.retry_waits = vec![Duration::from_millis(1500), Duration::from_millis(1500)];
    })
    .await;
    let b = tomsj(&s).await;
    let pr = read(&s, &b, TYPICAL).await;
    quiet(&s).await;
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    // The select's other reads are REST and git.
    fail(
        &s,
        json!({ "endpoint": "POST /graphql", "count": 1, "status": 502 }),
    )
    .await;
    let asked = reads(&s).await;
    select(&s, &b, &pr).await;
    let ev = told(&mut tab, "fetch", &pr).await;
    assert_eq!(ev["attempt"], 2, "{ev}");
    // Apart from what the PR's files wait for.
    assert_eq!(ev["checks"], true, "{ev}");
    until(WAIT, "the second attempt", || async {
        (reads(&s).await > asked).then_some(())
    })
    .await;
    until_section(&s, &b, &pr, "no failure left", |p| p["failing"].is_null()).await;
}
