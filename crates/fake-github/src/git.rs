//! Git over HTTP, for the PRs' code (`code.rs`): `/{owner}/{repo}.git/info/refs` and
//! `/git-upload-pack`, answered by `git upload-pack` itself, so filters, shallow fetches, deltas
//! and `want` by SHA are git's own. Only dev and CI need the `git` binary.
//!
//! What GitHub adds to git:
//!
//! - The token, as Basic auth's password. A repo it can't see, or whose installation doesn't grant
//!   Contents, is a 404 "Repository not found."; git can't tell one from the other. A dead token is
//!   a 401.
//! - HTTP/2, without TLS here, so it has a listener of its own: axum exposes neither of the next
//!   two. A connection with nothing to do for 30 seconds (5 for one that never asked anything) is
//!   ended with `GOAWAY`, and a stream may be refused with `REFUSED_STREAM`.
//! - A pack begins to arrive only once all of it is made.
//!
//! The faults are the API's (`faults.rs`): git's own endpoint is `/*/*/git-upload-pack`, and `*` is
//! git too. Refused
//! streams and a `GOAWAY` now are git's own (`PUT /git` on the control port).

use crate::Fake;
use crate::api::{Token, can_see};
use axum::body::Bytes;
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use fake_db::q;
use fixture::git::Repo;
use http_body_util::BodyExt as _;
use hyper::body::Incoming;
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use serde::Deserialize;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::Notify;
use tokio::time::Instant;

/// How long GitHub keeps a connection with nothing to do, and one that never asked anything.
const IDLE: Duration = Duration::from_secs(30);
const NEVER_ASKED: Duration = Duration::from_secs(5);

#[derive(Default)]
pub(crate) struct Git {
    /// How many streams to refuse from now on.
    refuse: AtomicU32,
    /// Tells every connection to end.
    end: Notify,
    /// How long git has taken to make its answers, in microseconds.
    making: AtomicU64,
}

impl Git {
    pub fn clear(&self) {
        self.refuse.store(0, Ordering::Relaxed);
    }

    pub fn refusing(&self) -> u32 {
        self.refuse.load(Ordering::Relaxed)
    }

    /// How many milliseconds git has taken to make its answers, all told, without the latency a
    /// fault adds: a gate on what beghu adds to GitHub's time takes it off.
    pub fn making_ms(&self) -> f64 {
        self.making.load(Ordering::Relaxed) as f64 / 1000.0
    }
}

/// `PUT /git {refuse?, goaway?}`.
#[derive(Deserialize)]
pub(crate) struct Change {
    /// The next this many streams are refused.
    pub refuse: Option<u32>,
    /// Every open connection is ended, as GitHub ends an idle one.
    #[serde(default)]
    pub goaway: bool,
}

pub(crate) fn change(fake: &Fake, r: &Change) {
    let git = &fake.state().git;
    if let Some(n) = r.refuse {
        git.refuse.store(n, Ordering::Relaxed);
    }
    if r.goaway {
        git.end.notify_waiters();
    }
}

/// Serves git on `listener` until it fails.
pub(crate) async fn serve(fake: Fake, listener: TcpListener) -> std::io::Result<()> {
    loop {
        let Ok((io, _)) = listener.accept().await else {
            // Out of files, say: it passes.
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        if fake.state().faults.is_down() {
            continue;
        }
        let _ = io.set_nodelay(true);
        tokio::spawn(connection(fake.clone(), TokioIo::new(io)));
    }
}

/// What a connection is doing, for its end.
struct Doing {
    asked: AtomicUsize,
    open: AtomicUsize,
    /// A stream began or ended.
    moved: Notify,
}

async fn connection(fake: Fake, io: TokioIo<tokio::net::TcpStream>) {
    let doing = Arc::new(Doing {
        asked: AtomicUsize::new(0),
        open: AtomicUsize::new(0),
        moved: Notify::new(),
    });
    let service = {
        let (fake, doing) = (fake.clone(), doing.clone());
        hyper::service::service_fn(move |req| {
            let (fake, doing) = (fake.clone(), doing.clone());
            async move {
                doing.asked.fetch_add(1, Ordering::Relaxed);
                doing.open.fetch_add(1, Ordering::Relaxed);
                doing.moved.notify_one();
                let answered = stream(&fake, req).await;
                doing.open.fetch_sub(1, Ordering::Relaxed);
                doing.moved.notify_one();
                answered
            }
        })
    };
    let served = hyper::server::conn::http2::Builder::new(TokioExecutor::new())
        .timer(TokioTimer::new())
        .serve_connection(io, service);
    let mut served = std::pin::pin!(served);
    let mut ended = std::pin::pin!(fake.state().git.end.notified());
    ended.as_mut().enable();
    let idle = |since: Instant| match doing.asked.load(Ordering::Relaxed) {
        0 => since + NEVER_ASKED,
        _ => since + IDLE,
    };
    let mut since = Instant::now();
    loop {
        let busy = doing.open.load(Ordering::Relaxed) > 0;
        tokio::select! {
            _ = served.as_mut() => return,
            _ = ended.as_mut() => break,
            () = doing.moved.notified() => since = Instant::now(),
            () = tokio::time::sleep_until(idle(since)), if !busy => break,
        }
    }
    // `GOAWAY`; what's under way is answered.
    served.as_mut().graceful_shutdown();
    let _ = served.await;
}

async fn stream(fake: &Fake, req: hyper::Request<Incoming>) -> Result<Response, h2::Error> {
    let refuse = |n: u32| n.checked_sub(1);
    let refusing = &fake.state().git.refuse;
    if refusing
        .try_update(Ordering::Relaxed, Ordering::Relaxed, refuse)
        .is_ok()
    {
        return Err(h2::Reason::REFUSED_STREAM.into());
    }
    let (parts, body) = req.into_parts();
    // The client left.
    let body = body.collect().await.map_err(|_| h2::Reason::CANCEL)?;
    let body = body.to_bytes();
    Ok(answer(fake, &parts.method, parts.uri.path(), &parts.headers, body).await)
}

async fn answer(
    fake: &Fake,
    method: &Method,
    path: &str,
    headers: &HeaderMap,
    body: Bytes,
) -> Response {
    let asks = Asks::of(method, path, &body);
    timing(&format!("fake: {}", asks.endpoint()));
    fake.state()
        .calls
        .add(token(headers).as_deref(), asks.endpoint());
    let faults = &fake.state().faults;
    if faults.is_down() {
        return (StatusCode::SERVICE_UNAVAILABLE, "GitHub is down (fake)").into_response();
    }
    if let Some(failed) = crate::faults::git(fake, method, path).await {
        return failed;
    }
    if matches!(asks, Asks::Nothing) {
        return not_found();
    }
    let git = match repo(fake, path, headers).await {
        Ok(git) => git,
        Err(refused) => return refused,
    };
    let refs = matches!(asks, Asks::InfoRefs);
    timing("fake: begins");
    let from = Instant::now();
    let run = tokio::task::spawn_blocking(move || match refs {
        true => git.upload_pack(None),
        false => git.upload_pack(Some(&body)),
    });
    let out = run.await;
    let took = from.elapsed().as_micros() as u64;
    let making = &fake.state().git.making;
    making.fetch_add(took, Ordering::Relaxed);
    timing(&format!("fake: made in {took} us"));
    let out = match out {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => return crate::api::internal(e),
        Err(e) => return crate::api::internal(e),
    };
    let (kind, out) = match refs {
        true => (
            "application/x-git-upload-pack-advertisement",
            [b"001e# service=git-upload-pack\n0000", &*out].concat(),
        ),
        false => ("application/x-git-upload-pack-result", out),
    };
    let headers = [
        (header::CONTENT_TYPE, kind),
        (
            header::CACHE_CONTROL,
            "no-cache, max-age=0, must-revalidate",
        ),
    ];
    (headers, out).into_response()
}

/// What a request asks of git.
enum Asks {
    InfoRefs,
    /// Protocol v2's `ls-refs` and `fetch`.
    Refs,
    Fetch,
    Nothing,
}

impl Asks {
    fn of(method: &Method, path: &str, body: &[u8]) -> Asks {
        let begins = |with: &[u8]| body.get(4..).is_some_and(|b| b.starts_with(with));
        if *method == Method::GET && path.ends_with(".git/info/refs") {
            Asks::InfoRefs
        } else if *method != Method::POST || !path.ends_with(".git/git-upload-pack") {
            Asks::Nothing
        } else if begins(b"command=ls-refs") {
            Asks::Refs
        } else {
            Asks::Fetch
        }
    }

    /// As `/state`'s `calls` names it.
    fn endpoint(&self) -> &'static str {
        match self {
            Asks::InfoRefs => "GIT info/refs",
            Asks::Refs => "GIT ls-refs",
            Asks::Fetch => "GIT fetch",
            Asks::Nothing => "GIT (no such endpoint)",
        }
    }
}

/// The token a git client sends: Basic auth's password.
fn token(headers: &HeaderMap) -> Option<String> {
    let basic = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let pair = base64::engine::general_purpose::STANDARD.decode(basic.strip_prefix("Basic ")?);
    let pair = String::from_utf8(pair.ok()?).ok()?;
    pair.split_once(':').map(|(_, token)| token.to_owned())
}

/// The repo `path` names, if the request's token may read its code.
async fn repo(fake: &Fake, path: &str, headers: &HeaderMap) -> Result<Repo, Response> {
    let mut segments = path.trim_start_matches('/').split('/');
    let (Some(owner), Some(name)) = (segments.next(), segments.next()) else {
        return Err(not_found());
    };
    let (owner, name) = (owner.to_owned(), name.trim_end_matches(".git").to_owned());
    let unauthorised = || {
        let basic = [(header::WWW_AUTHENTICATE, "Basic realm=\"GitHub\"")];
        (StatusCode::UNAUTHORIZED, basic, "Bad credentials").into_response()
    };
    let Some(secret) = token(headers) else {
        return Err(unauthorised());
    };
    let now = fake.now();
    let read = fake
        .state()
        .truth
        .read(move |c| {
            let whose = match secret.starts_with("ghs_") {
                true => q::installation_token(c, &secret, now)?.map(Token::Installation),
                false => q::access_token_user(c, &secret, now)?.map(Token::User),
            };
            let Some(whose) = whose else {
                return Ok(Err(true));
            };
            let Some(repo) = q::repo_named(c, &owner, &name)? else {
                return Ok(Err(false));
            };
            let held = crate::grants::of_token(c, &secret, repo, now)?;
            let granted = held.is_none_or(|h| crate::grants::holds(&h, "contents", "read"));
            if !granted || !can_see(c, whose, repo)? {
                return Ok(Err(false));
            }
            let r = q::repo(c, repo)?;
            Ok(Ok((r.owner, r.name)))
        })
        .await;
    match read {
        Ok(Ok((owner, name))) => {
            let git = fake.state().code.current(&owner, &name);
            git.ok_or_else(|| crate::api::internal(format!("{owner}/{name} has no code")))
        }
        Ok(Err(true)) => Err(unauthorised()),
        Ok(Err(false)) => Err(not_found()),
        Err(e) => Err(crate::api::internal(e)),
    }
}

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "Repository not found.").into_response()
}

/// Temporary: where a reader's wait goes on CI.
pub fn timing(what: &str) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    eprintln!(
        "timing {:.1} {what}",
        now.unwrap_or_default().as_secs_f64() * 1000.0
    );
}
