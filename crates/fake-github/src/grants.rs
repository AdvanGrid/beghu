//! What the App asks for, what each installation has granted it, and what a token then may do.
//!
//! - The App asks for all of `github-app/manifest.json`, and every installation grants it, until
//!   the control port says otherwise ([`change`], `PUT /grants`).
//! - An installation holds what it granted and the App still asks for: a permission the App drops
//!   is gone from every installation at once, and one it adds waits for each owner's approval.
//! - A token holds what it was minted with, less whatever its installation lost since. A user's
//!   token holds what the App holds on the repo's installation.
//! - What a token lacks is refused as each API does it: REST with a 403 ([`middleware`]), GraphQL
//!   with a null and a `FORBIDDEN` error (`objects.rs`), git with its 404 (`git.rs`), a token asked
//!   for more than the installation holds with a 422 (`app.rs`).
//! - An event goes only to an installation that holds the permission behind it ([`subscribed`]).

use crate::Fake;
use crate::api::{self, bearer};
use axum::extract::{MatchedPath, Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use fake_db::q;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::LazyLock;

/// Permissions by name, each with its level.
pub(crate) type Set = BTreeMap<String, String>;

#[derive(Deserialize)]
struct Manifest {
    default_permissions: Set,
    default_events: Vec<String>,
}

static MANIFEST: LazyLock<Manifest> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../github-app/manifest.json"))
        .expect("the committed manifest")
});

/// A permission level's rank: `read` < `write` < `admin`; 0 for none.
fn level(l: &str) -> u8 {
    match l {
        "read" => 1,
        "write" => 2,
        "admin" => 3,
        _ => 0,
    }
}

pub(crate) fn holds(set: &Set, permission: &str, least: &str) -> bool {
    set.get(permission)
        .is_some_and(|l| level(l) >= level(least))
}

/// What both sets hold, each at its lower level.
fn both(a: &Set, b: &Set) -> Set {
    a.iter()
        .filter_map(|(p, la)| {
            let lb = b.get(p)?;
            let least = if level(la) <= level(lb) { la } else { lb };
            Some((p.clone(), least.clone()))
        })
        .collect()
}

fn parse(json: &str) -> Set {
    serde_json::from_str(json).unwrap_or_default()
}

/// What the App asks for.
pub(crate) fn asked(c: &Connection) -> rusqlite::Result<Set> {
    Ok(match q::app_permissions(c)? {
        Some(json) => parse(&json),
        None => MANIFEST.default_permissions.clone(),
    })
}

/// What installation `id` grants now.
pub(crate) fn held(c: &Connection, id: i64) -> rusqlite::Result<Set> {
    let asked = asked(c)?;
    Ok(match q::installation_permissions(c, id)?.flatten() {
        Some(json) => both(&asked, &parse(&json)),
        None => asked,
    })
}

/// The App's events that go with `held`: GitHub sends those whose permission is there.
pub(crate) fn events(held: &Set) -> Vec<&'static str> {
    let all = MANIFEST.default_events.iter().map(String::as_str);
    all.filter(|e| holds(held, behind(e), "read")).collect()
}

/// The permission an event needs.
fn behind(event: &str) -> &'static str {
    match event {
        "pull_request" | "pull_request_review" => "pull_requests",
        "repository" => "metadata",
        "check_run" | "check_suite" => "checks",
        "status" => "statuses",
        "workflow_job" => "actions",
        "merge_group" => "merge_queues",
        "push" => "contents",
        _ => "issues",
    }
}

/// Whether GitHub sends `event` to installation `id`. The App's own events always go.
pub(crate) fn subscribed(c: &Connection, id: i64, event: &str) -> rusqlite::Result<bool> {
    if matches!(event, "installation" | "github_app_authorization") {
        return Ok(true);
    }
    Ok(holds(&held(c, id)?, behind(event), "read"))
}

/// What `token` holds on `repo` now; `None` where the App isn't installed (what's public is all
/// there is) or the token is dead.
pub(crate) fn of_token(
    c: &Connection,
    token: &str,
    repo: i64,
    now: i64,
) -> rusqlite::Result<Option<Set>> {
    let Some(installation) = q::repo(c, repo)?.installation_id else {
        return Ok(None);
    };
    let held = held(c, installation)?;
    if !token.starts_with("ghs_") {
        return Ok(Some(held));
    }
    let minted = q::token_permissions(c, token, now)?;
    Ok(minted.map(|m| both(&held, &parse(&m))))
}

/// The permissions a token request's body asks for, within the installation's; none asked is
/// all of them. GitHub's status and message when the body isn't JSON (400) or asks for more
/// (422).
pub(crate) fn mint(held: &Set, body: &[u8]) -> Result<Set, (StatusCode, &'static str)> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(held.clone());
    }
    let req: Value = serde_json::from_slice(body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Problems parsing JSON"))?;
    let Some(asked) = req.get("permissions").and_then(Value::as_object) else {
        return Ok(held.clone());
    };
    let mut set = Set::new();
    for (name, want) in asked {
        let want = want.as_str().filter(|w| level(w) > 0);
        match want.filter(|w| holds(held, name, w)) {
            Some(w) => set.insert(name.clone(), w.to_owned()),
            None => {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "The permissions requested are not granted to this installation.",
                ));
            }
        };
    }
    Ok(set)
}

/// What a REST call on a repo needs: any one of these permissions, at a level.
fn needs(method: &Method, path: &str) -> Option<(&'static [&'static str], &'static str)> {
    let rest = path.strip_prefix("/repos/{owner}/{repo}/")?;
    let any: &[&str] = match rest.split('/').next()? {
        "pulls" => &["pull_requests"],
        // A PR is an issue too, so either will do.
        "issues" | "labels" | "milestones" | "assignees" => &["issues", "pull_requests"],
        _ => return None,
    };
    let least = if *method == Method::GET {
        "read"
    } else {
        "write"
    };
    Some((any, least))
}

/// REST's refusal of a call whose token lacks the permission.
pub(crate) async fn middleware(State(fake): State<Fake>, req: Request, next: Next) -> Response {
    let matched = req.extensions().get::<MatchedPath>();
    let needs = matched.and_then(|p| needs(req.method(), p.as_str()));
    // `/repos/{owner}/{repo}/…`
    let mut segments = req.uri().path().split('/').skip(2).map(str::to_owned);
    if let Some((any, least)) = needs
        && let Some(token) = bearer(req.headers())
        && let (Some(owner), Some(name)) = (segments.next(), segments.next())
    {
        let now = fake.now();
        let held = fake
            .state()
            .truth
            .read(move |c| match q::repo_named(c, &owner, &name)? {
                Some(repo) => of_token(c, &token, repo, now),
                None => Ok(None),
            })
            .await;
        match held {
            Ok(Some(held)) if !any.iter().any(|p| holds(&held, p, least)) => {
                return api::error(
                    StatusCode::FORBIDDEN,
                    "Resource not accessible by integration",
                );
            }
            Ok(_) => {}
            Err(e) => return api::internal(e),
        }
    }
    next.run(req).await
}

/// `PUT /grants {login?, withhold?, pending?, grant?}`: what an installation holds, by its
/// account's login, or with none, what the App asks for.
#[derive(Deserialize)]
pub(crate) struct Change {
    pub login: Option<String>,
    /// These go, with no word from GitHub. From the App: from every installation at once.
    #[serde(default)]
    pub withhold: Vec<String>,
    /// The App asks for these, and the installation's owner hasn't approved yet: it goes on with
    /// what it had.
    #[serde(default)]
    pub pending: Vec<String>,
    /// The owner approves: GitHub sends `installation` `new_permissions_accepted`.
    #[serde(default)]
    pub grant: Vec<String>,
}

/// Makes the change; whether an owner approved something, on which installation. An error is what's
/// wrong with it.
pub(crate) fn change(
    tx: &rusqlite::Transaction,
    r: &Change,
) -> rusqlite::Result<Result<Option<i64>, String>> {
    let all = &MANIFEST.default_permissions;
    let named = r.withhold.iter().chain(&r.pending).chain(&r.grant);
    if let Some(unknown) = named.into_iter().find(|p| !all.contains_key(*p)) {
        let names: Vec<&str> = all.keys().map(String::as_str).collect();
        return Ok(Err(format!(
            "{unknown} isn't a permission beghu asks for: {}",
            names.join(", ")
        )));
    }
    let add = |set: &mut Set, names: &[String]| {
        for n in names {
            set.insert(n.clone(), all[n].clone());
        }
    };
    let drop = |set: &mut Set, names: &[String]| set.retain(|p, _| !names.contains(p));
    let json = |set: &Set| serde_json::to_string(set).unwrap_or_default();
    let mut app = asked(tx)?;
    let Some(login) = &r.login else {
        // Every installation keeps what it has now: more is for its owner to approve.
        for i in q::installations(tx)? {
            q::set_installation_permissions(tx, i.id, &json(&held(tx, i.id)?))?;
        }
        drop(&mut app, &r.withhold);
        add(&mut app, &r.pending);
        add(&mut app, &r.grant);
        q::set_app_permissions(tx, &json(&app))?;
        return Ok(Ok(None));
    };
    let Some(id) = q::installation_on(tx, login)? else {
        return Ok(Err(format!("the App isn't installed on {login}")));
    };
    let mut set = held(tx, id)?;
    drop(&mut set, &r.withhold);
    drop(&mut set, &r.pending);
    add(&mut set, &r.grant);
    add(&mut app, &r.pending);
    add(&mut app, &r.grant);
    q::set_app_permissions(tx, &json(&app))?;
    q::set_installation_permissions(tx, id, &json(&set))?;
    Ok(Ok((!r.grant.is_empty()).then_some(id)))
}
