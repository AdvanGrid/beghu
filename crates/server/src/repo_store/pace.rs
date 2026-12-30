//! How fast one installation's PRs are read. Beside its quota of an hour, GitHub limits an
//! installation to 100 requests at once and 900 points a minute, where a read is a point
//! (docs.github.com, "Rate limits for the REST API", "About secondary rate limits"). Going past
//! either makes GitHub refuse everything the installation does for a while, so the reads here,
//! which can be thousands after the import of a large repo, stay well inside both.
//!
//! Reading ahead is held to [`crate::config::RepoStoreConfig::ahead_per_minute`], after a burst of
//! a sixth of it, so a push is read without waiting. A selected PR's reads don't wait, but count:
//! reading ahead gives way to them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// How many of an installation's reads are under way at once. The rest of GitHub's 100 is for the
/// read-backs, the sweeps and the import.
const AT_ONCE: usize = 80;

pub(super) struct Pace {
    ahead_per_minute: Option<u32>,
    lanes: Mutex<HashMap<i64, Arc<Lane>>>,
}

struct Lane {
    places: Arc<Semaphore>,
    /// When the reads asked for so far would all have been made, had they come evenly.
    due: Mutex<Instant>,
}

impl Pace {
    pub fn new(ahead_per_minute: Option<u32>) -> Pace {
        Pace {
            ahead_per_minute,
            lanes: Mutex::default(),
        }
    }

    /// Waits for `installation`'s next read, and holds its place until it's dropped.
    pub async fn turn(&self, installation: i64, ahead: bool) -> OwnedSemaphorePermit {
        let lane = self
            .lanes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(installation)
            .or_insert_with(|| {
                Arc::new(Lane {
                    places: Arc::new(Semaphore::new(AT_ONCE)),
                    due: Mutex::new(Instant::now()),
                })
            })
            .clone();
        if let Some(per_minute) = self.ahead_per_minute {
            let each = Duration::from_secs(60) / per_minute.max(1);
            let wait = {
                let mut due = lane.due.lock().unwrap_or_else(|e| e.into_inner());
                let now = Instant::now();
                let wait = due.saturating_duration_since(now + each * (per_minute / 6));
                *due = (*due).max(now) + each;
                wait
            };
            if ahead && !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
        }
        lane.places
            .clone()
            .acquire_owned()
            .await
            .expect("the semaphore is never closed")
    }
}
