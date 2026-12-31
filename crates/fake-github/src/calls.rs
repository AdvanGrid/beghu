//! How many requests came with each kind of token, per endpoint, since the start (or the last
//! reset): `/state`'s `calls`, `{"installation": {"GET /repos/{owner}/{repo}/pulls/{number}": 2}}`.
//! Tests and gates read what a push or a selection asked of GitHub from it.

use crate::Fake;
use axum::extract::{MatchedPath, Request, State};
use axum::middleware::Next;
use axum::response::Response;
use std::collections::BTreeMap;
use std::sync::Mutex;

#[derive(Default)]
pub(crate) struct Calls(Mutex<BTreeMap<&'static str, BTreeMap<String, u64>>>);

impl Calls {
    pub fn snapshot(&self) -> serde_json::Value {
        serde_json::json!(*self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }

    pub fn add(&self, token: Option<&str>, endpoint: &str) {
        let kind = match token {
            None => "none",
            Some(t) if t.starts_with("ghs_") => "installation",
            // A JWT: the App itself.
            Some(t) if t.matches('.').count() == 2 => "app",
            Some(_) => "user",
        };
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let of_kind = all.entry(kind).or_default();
        *of_kind.entry(endpoint.to_owned()).or_default() += 1;
    }

    pub fn clear(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

/// Counts every request that arrives, one that a fault then fails included. Git's (`git.rs`) are
/// counted by what they ask: `GIT fetch`.
pub(crate) async fn count(State(fake): State<Fake>, req: Request, next: Next) -> Response {
    let path = req
        .extensions()
        .get::<MatchedPath>()
        .map_or("(no such endpoint)", MatchedPath::as_str);
    let endpoint = format!("{} {path}", req.method());
    let token = crate::api::bearer(req.headers());
    fake.state().calls.add(token.as_deref(), &endpoint);
    next.run(req).await
}
