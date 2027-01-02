//! Live push: `GET /api/stream`, one server-sent event stream per tab.
//!
//! - `ids` (`{"ids":[…]}`): one per mirror transaction that changed what the account sees.
//! - `defs` (`{}`): a repo's labels or milestones changed while no item carrying them did: what
//!   offers them (the filter bar, the detail's pickers) reads again; rows needn't.
//! - `reset` (`{"build":…,"tab":…}`): refetch everything shown. Every stream opens with one, so a change
//!   that landed between the tab's data response and the stream opening is never missed; a
//!   stream that falls more than [`BUFFER`] events behind gets one in place of what it missed. It
//!   names the server's build, as `X-Beghu-Build` does (which an `EventSource` can't read): a tab
//!   whose stream reconnects to a new build after a deploy hears so at once. `tab` is the
//!   stream's own name, by which the tab says what PR it shows (below).
//! - `status` (`{"import":…,"sync":…}`): what the status slot shows, whenever it changes: the
//!   import's phase and progress, `null` once it's done; and the sync state ("sync degraded ·
//!   Resync", "resyncing…"), `null` while sync is healthy. Every `reset` is followed by the
//!   current one, `null`s included, so a tab that missed the change (it was reconnecting) catches
//!   up.
//! - `github` (`{"state":"up"|"down"}`): whether GitHub is answering, process-wide. Sent right
//!   after the opening `reset` and its `status`, then on every change; while it's down the tab
//!   pauses writes.
//! - `switched` (`{"account":…,"sign_in_again":…}`): the tab's account is no longer the one it
//!   can use, and the stream ends. Pushed to every stream of a browser session when its active
//!   account changes (a switch, a sign-in, a sign-out or Disconnect in another tab), with the
//!   account now active (`null` once none is signed in); and to an account's streams when it
//!   lost access (`sign_in_again`). A stream opened for another account than the active one
//!   (`?account=`, the stream's `X-Beghu-Account`: an `EventSource` can't send headers), for an
//!   account that must sign in again, or once the session ended gets one at once, never a 401
//!   or 409 the tab couldn't read.
//! - `prefs` (`{}`): the account's preferences changed (prefs.rs), in this tab or another,
//!   maybe in another browser: the tab reads `/api/me` again.
//! - `analysis` (`{"repo":…,"number":…,"analysis"?:…}`): a PR's analysis run changed state
//!   (started, attached, refused, ended, expired), its agent was heard from (at most once a
//!   minute), its "N behind" was counted, or an upload was accepted, when `analysis` names the
//!   PR's new analysis (`analyses/`). The PR panel reads the PR's detail again; an open
//!   PR view compares the ID with its own.
//! - `pull` (`{"repo":…,"number":…,"parts":[…]}`): what beghu keeps of a PR's code changed
//!   (`repo_store/`): its `head` (its totals and file list) or its `commits`. At most one a second
//!   per PR. A tab with that PR open reads those parts again.
//! - `fetch` (`{"repo":…,"number":…,"path"?:…,"attempt":…,"of":…,"wait":…}`): GitHub failed a read
//!   of a PR the account has selected, and attempt `attempt` of `of` comes in `wait` seconds;
//!   `null` once the last one failed. `path` is the file it's for, when it's for one. A stream
//!   that opens hears of those reads as they are then, after its `status`.
//! - A heartbeat comment every 15 s keeps the connection alive through the edge.
//! - An open stream is its account's use: it moves `last_active_at` hourly, so an account with a
//!   tab open never goes dormant (accounts.rs).
//!
//! **Which PRs are open** ([`Hub::open_pulls`]): those a tab shows now, in the panel, on a page or
//! in the PR view. A tab says so with `PUT /api/open` as that changes, in the name its stream gave
//! it, and with nothing while it's in the background. It's forgotten as the stream ends, and every
//! stream opens with a `reset`, on which the tab says it again: so after a reconnect or a restart
//! beghu knows within a second or two, and it never takes a PR someone once looked at for an open one.
//!
//! Each account has one broadcast channel, created with its first stream and dropped with its
//! last, so a mirror write fans out to that account's streams and no one else's. Each browser
//! session has one too, for `switched`; a sign-in, which gives the session a new id, moves the
//! channel to it ([`Hub::rekey_session`]).

use crate::App;
use crate::auth::Refusal;
use crate::error::ApiError;
use crate::import::ImportStatus;
use crate::reconcile::SyncStatus;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;
use ts_rs::TS;

/// How many events a stream may fall behind before it gets a `reset` instead.
pub const BUFFER: usize = 256;

/// The shortest wait between two moves of `last_active_at` by one open stream.
const MIN_TOUCH_GAP: std::time::Duration = std::time::Duration::from_secs(60);

/// What a mirror write tells the account's tabs.
#[derive(Debug, Clone, PartialEq)]
pub enum Push {
    /// These items changed: a comment change names its issue.
    Ids(Arc<[i64]>),
    /// Refetch everything shown.
    Reset,
    /// A label or milestone itself changed, and no item carrying it: what offers them reads
    /// again.
    Defs,
    /// The import's status changed: this is it now.
    Status(Option<ImportStatus>),
    /// The tab's account is no longer the one it can use.
    Switched(StreamSwitched),
    /// The sync state changed: the stream reads it as the event goes out.
    Sync,
    /// The account's preferences changed (prefs.rs): its tabs read `/api/me` again.
    Prefs,
    /// What the account may do changed (a role or a repo's archived flag, roles.rs): its tabs
    /// read `/api/me` and the open detail again.
    Roles,
    /// A PR's analysis run or analysis changed (`analyses/`).
    Analysis(StreamAnalysis),
    /// What beghu keeps of a PR's code changed (`repo_store/`).
    Pull(StreamPull),
    /// GitHub failed a read of a PR the account has selected.
    Fetch(StreamFetch),
}

/// The `pull` event's data.
#[derive(Serialize, TS, Debug, Clone, PartialEq)]
#[ts(export)]
pub struct StreamPull {
    /// `owner/name`.
    pub repo: String,
    pub number: i64,
    /// What changed: `head` (the totals and the file list), `commits`, `code` (its first
    /// screen is stored, or how far behind its base branch it is changed), `checks`.
    pub parts: Vec<String>,
}

/// The `fetch` event's data.
#[derive(Serialize, TS, Debug, Clone, PartialEq)]
#[ts(export)]
pub struct StreamFetch {
    /// `owner/name`.
    pub repo: String,
    pub number: i64,
    /// The file being read, when it's one file's read.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    /// Whether it's the read of its checks, which nothing else of the PR waits for.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub checks: bool,
    /// The attempt that comes next, from 2; the last one, once it failed too.
    pub attempt: u32,
    /// How many attempts there are.
    pub of: u32,
    /// How many seconds until it; `null` once none is left.
    #[ts(type = "number | null")]
    pub wait: Option<u64>,
}

/// The `analysis` event's data.
#[derive(Serialize, TS, Debug, Clone, PartialEq)]
#[ts(export)]
pub struct StreamAnalysis {
    /// `owner/name`.
    pub repo: String,
    pub number: i64,
    /// The PR's new analysis, when an upload was just accepted.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub analysis: Option<String>,
}

impl Push {
    /// `switched`: the browser session's active account is now `account` (`None`: none is
    /// signed in), or, with `sign_in_again`, the tab's account `account` lost access.
    pub fn switched(account: Option<i64>, sign_in_again: bool) -> Push {
        Push::Switched(StreamSwitched {
            account,
            sign_in_again,
        })
    }
}

/// The `switched` event's data.
#[derive(Serialize, TS, Debug, Clone, PartialEq)]
#[ts(export)]
pub struct StreamSwitched {
    /// The browser session's active account now; `null` once none is signed in.
    pub account: Option<i64>,
    /// The tab's account lost access to GitHub (a revoke, a refused refresh): it must sign in
    /// again.
    pub sign_in_again: bool,
}

/// The `status` event's data.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct StreamStatus {
    /// The import running, if any.
    pub import: Option<ImportStatus>,
    /// Sync degraded, or resyncing; `null` while sync is healthy.
    pub sync: Option<SyncStatus>,
}

/// The `reset` event's data.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct StreamReset {
    /// The build the server runs (`X-Beghu-Build`).
    pub build: String,
    /// The stream's name, for `PUT /api/open`.
    pub tab: String,
}

fn reset_event(app: &App, tab: &str) -> Event {
    let reset = StreamReset {
        build: app.cfg().build_id.clone(),
        tab: tab.to_owned(),
    };
    Event::default()
        .event("reset")
        .data(serde_json::to_string(&reset).expect("plain struct"))
}

/// The `ids` event's data.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct StreamIds {
    pub ids: Vec<i64>,
}

/// The `github` event's data.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct StreamGitHub {
    pub state: GitHubState,
}

#[derive(Serialize, TS, Clone, Copy)]
#[ts(export)]
#[serde(rename_all = "lowercase")]
pub enum GitHubState {
    Up,
    Down,
}

fn github_event(down: bool) -> Event {
    let state = if down {
        GitHubState::Down
    } else {
        GitHubState::Up
    };
    Event::default()
        .event("github")
        .data(serde_json::to_string(&StreamGitHub { state }).expect("plain struct"))
}

/// A browser session's channel. Shared, so a sign-in can move it to the session's new id while
/// its streams keep it.
type SessionChannel = Arc<broadcast::Sender<Push>>;

/// Every account's broadcast channel, and every browser session's, while it has streams.
#[derive(Default)]
pub struct Hub {
    accounts: Mutex<HashMap<i64, broadcast::Sender<Push>>>,
    /// By the session id's hash.
    sessions: Mutex<HashMap<Vec<u8>, SessionChannel>>,
    /// The tabs with a stream, by its name.
    tabs: Mutex<HashMap<String, Tab>>,
}

struct Tab {
    account: i64,
    /// The PR it shows: its repo's id, and its number.
    open: Option<(i64, i64)>,
}

impl Hub {
    /// A new stream for `account`'s tab in browser session `session`, creating their channels
    /// if this is the first.
    pub fn subscribe(self: &Arc<Self>, account: i64, session: &[u8]) -> Subscription {
        let rx = {
            let mut all = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
            all.entry(account)
                .or_insert_with(|| broadcast::channel(BUFFER).0)
                .subscribe()
        };
        let (session_rx, channel) = {
            let mut all = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            let channel = all
                .entry(session.to_vec())
                .or_insert_with(|| Arc::new(broadcast::channel(BUFFER).0))
                .clone();
            (channel.subscribe(), channel)
        };
        // Random, so that no tab of an earlier server's has it.
        let tab = crate::crypto::random_token(16);
        let none = Tab {
            account,
            open: None,
        };
        self.tabs().insert(tab.clone(), none);
        Subscription {
            tab,
            rx: Some(rx),
            session_rx: Some(session_rx),
            session: channel,
            hub: self.clone(),
            account,
        }
    }

    fn tabs(&self) -> std::sync::MutexGuard<'_, HashMap<String, Tab>> {
        self.tabs.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The tab `tab` of `account` shows this PR now, or none; whether it has a stream here.
    pub fn opened(&self, account: i64, tab: &str, pr: Option<(i64, i64)>) -> bool {
        match self.tabs().get_mut(tab).filter(|t| t.account == account) {
            Some(t) => {
                t.open = pr;
                true
            }
            None => false,
        }
    }

    /// The PRs (a repo's id and a number) some tab shows now, each once.
    pub fn open_pulls(&self) -> HashSet<(i64, i64)> {
        self.tabs().values().filter_map(|t| t.open).collect()
    }

    /// Whether `account` has a stream open.
    pub fn has_streams(&self, account: i64) -> bool {
        self.accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(&account)
    }

    /// The accounts with a stream open: those with a live session.
    pub fn live_accounts(&self) -> Vec<i64> {
        self.accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .copied()
            .collect()
    }

    /// Sends `push` to `account`'s streams; with none open, it goes nowhere.
    pub fn publish(&self, account: i64, push: Push) {
        let all = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = all.get(&account) {
            let _ = tx.send(push);
        }
    }

    /// Sends `push` to the streams of the browser session `session` (its id's hash).
    pub fn publish_session(&self, session: &[u8], push: Push) {
        let all = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = all.get(session) {
            let _ = tx.send(push);
        }
    }

    /// The browser session `old` has a new id, `new` (a sign-in): its streams hear what's sent
    /// to `new` from now on.
    pub fn rekey_session(&self, old: &[u8], new: &[u8]) {
        let mut all = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(channel) = all.remove(old) {
            all.insert(new.to_vec(), channel);
        }
    }
}

/// One stream's place in its account's channel and its browser session's. Dropping the last
/// one of either drops that channel.
pub struct Subscription {
    /// The stream's name.
    tab: String,
    /// Always `Some` until the drop takes it.
    rx: Option<broadcast::Receiver<Push>>,
    /// Always `Some` until the drop takes it.
    session_rx: Option<broadcast::Receiver<Push>>,
    session: SessionChannel,
    hub: Arc<Hub>,
    account: i64,
}

impl Subscription {
    /// The next push, from the account's channel or the session's; `Reset` in place of
    /// anything missed by falling behind.
    pub async fn next(&mut self) -> Push {
        let (Some(rx), Some(session)) = (&mut self.rx, &mut self.session_rx) else {
            return std::future::pending().await;
        };
        let got = tokio::select! {
            r = rx.recv() => r,
            r = session.recv() => r,
        };
        match got {
            Ok(p) => p,
            Err(broadcast::error::RecvError::Lagged(_)) => Push::Reset,
            // The senders live in the hub (or, moved out of it, here) for as long as this
            // subscription does.
            Err(broadcast::error::RecvError::Closed) => std::future::pending().await,
        }
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.hub.tabs().remove(&self.tab);
        {
            let mut all = self.hub.accounts.lock().unwrap_or_else(|e| e.into_inner());
            // Dropped under the lock, so two streams closing at once can't each count the other.
            drop(self.rx.take());
            if all
                .get(&self.account)
                .is_some_and(|tx| tx.receiver_count() == 0)
            {
                all.remove(&self.account);
            }
        }
        let mut all = self.hub.sessions.lock().unwrap_or_else(|e| e.into_inner());
        drop(self.session_rx.take());
        if self.session.receiver_count() == 0 {
            all.retain(|_, c| !Arc::ptr_eq(c, &self.session));
        }
    }
}

fn event(push: &Push) -> Event {
    match push {
        Push::Ids(ids) => Event::default()
            .event("ids")
            .data(serde_json::to_string(&StreamIds { ids: ids.to_vec() }).expect("plain struct")),
        // Sent through `reset_event`, which names the build.
        Push::Reset => Event::default().event("reset").data("{}"),
        Push::Defs => Event::default().event("defs").data("{}"),
        Push::Prefs => Event::default().event("prefs").data("{}"),
        Push::Roles => Event::default().event("roles").data("{}"),
        Push::Analysis(a) => Event::default()
            .event("analysis")
            .data(serde_json::to_string(a).expect("plain struct")),
        Push::Pull(p) => Event::default()
            .event("pull")
            .data(serde_json::to_string(p).expect("plain struct")),
        Push::Fetch(f) => Event::default()
            .event("fetch")
            .data(serde_json::to_string(f).expect("plain struct")),
        // Sent through `status_event`, which reads the sync state.
        Push::Status(_) | Push::Sync => Event::default().event("status").data("{}"),
        Push::Switched(sw) => Event::default()
            .event("switched")
            .data(serde_json::to_string(sw).expect("plain struct")),
    }
}

/// The status slot's state for `account`: the `status` event, with `import` as pushed (each of
/// the import's steps is told, in order), or as it is now.
async fn status_event(app: &App, account: i64, import: Option<Option<ImportStatus>>) -> Event {
    let status = StreamStatus {
        import: import.unwrap_or_else(|| app.imports().status(account)),
        sync: crate::reconcile::status(app, account).await,
    };
    Event::default()
        .event("status")
        .data(serde_json::to_string(&status).expect("plain struct"))
}

#[derive(serde::Deserialize)]
pub struct StreamQuery {
    /// The tab's account (`X-Beghu-Account`, which an `EventSource` can't send as a header).
    account: Option<i64>,
}

/// A stream that says only `push` (a `switched`), then ends.
fn once(push: Push) -> Response {
    let once = futures_util::stream::once(async move { Ok::<_, Infallible>(event(&push)) });
    Sse::new(once).into_response()
}

/// `GET /api/stream`. It lets itself in ([`auth::admit`](crate::auth::admit)), so a tab whose
/// stream (re)opens once its account can't be used hears why as an event, as a live one would,
/// rather than an error an `EventSource` can't read: a `switched` to the session's active
/// account (the tab is on another), asking the tab's account to sign in again (it lost access),
/// or with no account (the session ended). Then the stream ends.
pub async fn stream(
    State(app): State<App>,
    Query(sq): Query<StreamQuery>,
    headers: HeaderMap,
) -> Response {
    // From beghu's own pages: no `Origin` (a same-origin `EventSource` sends none) or beghu's.
    if !crate::auth::from_beghu(&app, &headers, true) {
        return ApiError::Forbidden("This stream is only for beghu's own pages".into())
            .into_response();
    }
    if app.draining() {
        return ApiError::Unavailable {
            retry_after: std::time::Duration::from_secs(1),
            why: "beghu is restarting".into(),
        }
        .into_response();
    }
    let claimed = sq.account.map(|a| a.to_string());
    let admitted = match crate::auth::admit(&app, &headers, claimed.as_deref(), false).await {
        Ok(a) => a,
        Err(r) => {
            let hint = r.hint(&headers);
            let mut res = match r {
                Refusal::SignedOut => once(Push::switched(None, false)),
                Refusal::SignInAgain(account) => once(Push::switched(Some(account), true)),
                Refusal::Switched(active) => once(Push::switched(Some(active), false)),
                r => ApiError::from(r).into_response(),
            };
            // The browser's next load is on the session's active account.
            res.headers_mut()
                .extend(hint.map(|c| (axum::http::header::SET_COOKIE, c)));
            return res;
        }
    };
    let s = admitted.session;
    // Subscribed before the first event, so nothing published after the `reset` is missed. Every
    // `reset` (the first, and one in place of pushes missed by falling behind) is followed by the
    // status slot's state, read after it, so a change is either in it or pushed after; `null`
    // too, so a tab that reconnects after an import ended stops showing it.
    let sub = app.hub().subscribe(s.account, &s.id_hash);
    let health = app.github().health();
    let draining = app.drain_watch();
    let (imports, account) = (app.clone(), s.account);
    /// Where a stream is: its opening `reset`, the status slot's state, the reads GitHub is
    /// failing of PRs the account has selected, GitHub's state, then whatever comes; every later
    /// `reset` is followed by the status slot's state and those reads too.
    enum Step {
        Reset,
        Status {
            opening: bool,
        },
        Fetches {
            left: Vec<StreamFetch>,
            opening: bool,
        },
        GitHub,
        Live,
        /// After a `switched`: the stream ends.
        End,
    }
    let fetches = |left: Vec<StreamFetch>, opening| match (left.is_empty(), opening) {
        (false, opening) => Step::Fetches { left, opening },
        (true, true) => Step::GitHub,
        (true, false) => Step::Live,
    };
    // An open stream is the account's use: it moves `last_active_at` every `activity_every`
    // (not more often than a minute), so an account with a tab open never goes dormant.
    let touch_every = app.cfg().activity_every.max(MIN_TOUCH_GAP);
    let touch_at = tokio::time::Instant::now() + touch_every;
    // The stream ends when the drain starts: the tab reconnects to the next server.
    let events = futures_util::stream::unfold(
        (sub, health, draining, Step::Reset, touch_at),
        move |(mut sub, mut health, mut draining, step, mut touch_at)| {
            let imports = imports.clone();
            async move {
                let (ev, next) = match step {
                    Step::Reset => (
                        reset_event(&imports, &sub.tab),
                        Step::Status { opening: true },
                    ),
                    Step::Status { opening } => (
                        status_event(&imports, account, None).await,
                        fetches(imports.repo_store().failing_for(account), opening),
                    ),
                    Step::Fetches { mut left, opening } => {
                        let ev = left.pop().map(|f| event(&Push::Fetch(f)));
                        (ev.unwrap_or_default(), fetches(left, opening))
                    }
                    Step::GitHub => (github_event(*health.borrow_and_update()), Step::Live),
                    Step::End => return None,
                    Step::Live => {
                        let push = loop {
                            tokio::select! {
                                push = sub.next() => break Some(push),
                                // A closed channel (never, while the app lives) leaves only the
                                // pushes.
                                Ok(()) = health.changed() => break None,
                                _ = draining.wait_for(|d| *d) => return None,
                                () = tokio::time::sleep_until(touch_at) => {}
                            }
                            crate::accounts::streaming(&imports, account).await;
                            touch_at = tokio::time::Instant::now() + touch_every;
                        };
                        match push {
                            Some(Push::Status(import)) => (
                                status_event(&imports, account, Some(import)).await,
                                Step::Live,
                            ),
                            Some(Push::Sync) => {
                                (status_event(&imports, account, None).await, Step::Live)
                            }
                            Some(Push::Reset) => (
                                reset_event(&imports, &sub.tab),
                                Step::Status { opening: false },
                            ),
                            // The tab's own account signed in again, or became active again:
                            // nothing changed for it.
                            Some(Push::Switched(sw))
                                if sw.account == Some(account) && !sw.sign_in_again =>
                            {
                                (Event::default().comment("still yours"), Step::Live)
                            }
                            Some(p @ Push::Switched(_)) => (event(&p), Step::End),
                            Some(p) => (event(&p), Step::Live),
                            None => {
                                let down = *health.borrow_and_update();
                                (github_event(down), Step::Live)
                            }
                        }
                    }
                };
                Some((
                    Ok::<_, Infallible>(ev),
                    (sub, health, draining, next, touch_at),
                ))
            }
        },
    );
    let mut res = Sse::new(events)
        .keep_alive(
            KeepAlive::new()
                .interval(app.cfg().stream_heartbeat)
                .text("heartbeat"),
        )
        .into_response();
    // The edge must not buffer the stream.
    res.headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    for c in admitted.cookies {
        res.headers_mut().append(axum::http::header::SET_COOKIE, c);
    }
    res
}

// Through `/api/stream` (tests/live.rs) a stream can't be made to fall behind: the socket's
// buffers drain the channel faster than any test can fill it. So the one path only a lagging
// stream takes is tested here, at the hub.
#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_stream_that_falls_more_than_the_buffer_behind_gets_a_reset() {
        let hub = Arc::new(Hub::default());
        let mut slow = hub.subscribe(1, b"session");
        for id in 0..=BUFFER as i64 {
            hub.publish(1, Push::Ids(Arc::from([id])));
        }
        assert_eq!(slow.next().await, Push::Reset);
        // Then it carries on from the oldest push still buffered.
        assert_eq!(slow.next().await, Push::Ids(Arc::from([1])));
    }

    // Reads the hub's map: through `/api/stream` two streams can't be made to close at the same
    // instant, and a leaked channel has no effect a client could see.
    #[test]
    fn the_channel_goes_with_the_last_stream_even_when_streams_close_at_once() {
        for _ in 0..5_000 {
            let hub = Arc::new(Hub::default());
            let (a, b) = (hub.subscribe(1, b"one"), hub.subscribe(1, b"two"));
            let together = Arc::new(std::sync::Barrier::new(2));
            let other = {
                let together = together.clone();
                std::thread::spawn(move || {
                    together.wait();
                    drop(a);
                })
            };
            together.wait();
            drop(b);
            other.join().unwrap();
            let all = hub.accounts.lock().unwrap();
            assert!(
                all.get(&1).is_none(),
                "a channel with {} receivers outlived its streams",
                all[&1].receiver_count()
            );
            assert!(hub.sessions.lock().unwrap().is_empty());
        }
    }
}
