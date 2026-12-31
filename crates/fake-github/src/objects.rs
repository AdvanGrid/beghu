//! GraphQL's `repository { o0: object(oid:) … }`, for the two queries beghu asks a repo's git with:
//! `CommitLines` (each commit's lines, and who on GitHub wrote it) and `BlobSizes`. Both need
//! Contents: without it each object is null, with a `FORBIDDEN` error of its own
//! (docs/research/github-pr-reads.md, section 5). So is one the repo doesn't hold, with no error.
//!
//! Counting lines is slow at GitHub: 100 commits in one query took up to 10 s, or a 502. The fake
//! refuses more than [`MOST_LINES`] with that 502.

use crate::Fake;
use crate::api::{self, Token, can_see};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use fake_db::q;
use fixture::git::Repo;
use serde_json::{Map, Value, json};

const MOST_LINES: usize = 50;

/// Answers `op` for the token `secret`, which is `token`'s.
pub(crate) async fn answer(
    fake: &Fake,
    token: Token,
    secret: String,
    op: &str,
    vars: &Value,
) -> Response {
    let text = |k: &str| vars[k].as_str().unwrap_or_default().to_owned();
    let (owner, name) = (text("owner"), text("name"));
    let mut asked: Vec<(String, String)> = Vec::new();
    while let Some(sha) = vars[format!("o{}", asked.len())].as_str() {
        asked.push((format!("o{}", asked.len()), sha.to_owned()));
    }
    let lines = op == "CommitLines";
    if lines && asked.len() > MOST_LINES {
        return (StatusCode::BAD_GATEWAY, "502 Bad Gateway").into_response();
    }
    let now = fake.now();
    let (o, n) = (owner.clone(), name.clone());
    let repo = fake
        .state()
        .truth
        .read(move |c| {
            let found = match q::repo_named(c, &o, &n)? {
                Some(r) if can_see(c, token, r)? => r,
                _ => return Ok(None),
            };
            let held = crate::grants::of_token(c, &secret, found, now)?;
            let reads = held.is_none_or(|h| crate::grants::holds(&h, "contents", "read"));
            let r = q::repo(c, found)?;
            Ok(Some((r.owner, r.name, reads)))
        })
        .await;
    let (owner, name) = match repo {
        Ok(Some((owner, name, true))) => (owner, name),
        Ok(Some((.., false))) => return refused(&asked),
        Ok(None) => {
            return axum::Json(json!({
                "data": { "repository": null },
                "errors": [{
                    "type": "NOT_FOUND",
                    "path": ["repository"],
                    "locations": [],
                    "message": format!("Could not resolve to a Repository with the name '{owner}/{name}'."),
                }],
            }))
            .into_response();
        }
        Err(e) => return api::internal(e),
    };
    let git = fake.state().code.current(&owner, &name);
    let shas: Vec<String> = asked.iter().map(|(_, sha)| sha.clone()).collect();
    let read = tokio::task::spawn_blocking(move || match git {
        Some(git) => read(&git, &shas, lines),
        None => Ok(vec![Object::None; shas.len()]),
    });
    let found = match read.await {
        Ok(Ok(found)) => found,
        Ok(Err(e)) => return api::internal(e),
        Err(e) => return api::internal(e),
    };
    let users = fake
        .state()
        .truth
        .read(move |c| {
            let mut out = Map::new();
            for ((alias, _), object) in asked.into_iter().zip(found) {
                let v = match object {
                    Object::None => Value::Null,
                    // The other kinds select nothing.
                    Object::Other => json!({}),
                    Object::Blob(size) => json!({ "byteSize": size }),
                    Object::Commit(author, additions, deletions) => {
                        let user = q::user_by_login(c, &author)?;
                        json!({
                            "additions": additions,
                            "deletions": deletions,
                            "author": { "user": user.map(|u| json!({ "login": u.login })) },
                        })
                    }
                };
                out.insert(alias, v);
            }
            Ok(out)
        })
        .await;
    match users {
        Ok(objects) => axum::Json(json!({ "data": { "repository": objects } })).into_response(),
        Err(e) => api::internal(e),
    }
}

#[derive(Clone)]
enum Object {
    None,
    Other,
    Blob(i64),
    /// Its author, and the lines it adds and takes away.
    Commit(String, i64, i64),
}

fn read(git: &Repo, shas: &[String], lines: bool) -> fixture::git::Result<Vec<Object>> {
    let sizes = git.sizes(shas)?;
    let is_commit = |s: &Option<(String, i64)>| matches!(s, Some((kind, _)) if kind == "commit");
    let commits: Vec<String> = shas
        .iter()
        .zip(&sizes)
        .filter(|(_, s)| lines && is_commit(s))
        .map(|(sha, _)| sha.clone())
        .collect();
    let mut counted = match commits.is_empty() {
        true => Vec::new(),
        false => git.commit_lines(&commits)?,
    }
    .into_iter();
    Ok(sizes
        .into_iter()
        .map(|s| match s {
            None => Object::None,
            Some((kind, size)) if kind == "blob" && !lines => Object::Blob(size),
            s if lines && is_commit(&s) => match counted.next() {
                Some((author, additions, deletions)) => {
                    Object::Commit(author, additions, deletions)
                }
                None => Object::None,
            },
            Some(_) => Object::Other,
        })
        .collect())
}

fn refused(asked: &[(String, String)]) -> Response {
    let nulls: Map<String, Value> = asked
        .iter()
        .map(|(alias, _)| (alias.clone(), Value::Null))
        .collect();
    let errors: Vec<Value> = asked
        .iter()
        .map(|(alias, _)| {
            json!({
                "type": "FORBIDDEN",
                "path": ["repository", alias],
                "extensions": { "saml_failure": false, "ip_allow_list_failure": false },
                "locations": [],
                "message": "Resource not accessible by integration",
            })
        })
        .collect();
    axum::Json(json!({ "data": { "repository": nulls }, "errors": errors })).into_response()
}
