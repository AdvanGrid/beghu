//! What the App asks GitHub for, and what each installation has granted it.
//!
//! An installation takes an App's whole update or keeps what it had, and until its owner approves,
//! beghu runs with that (docs/deploy.md, "Upgrading to a build that asks for more"). So everything
//! that needs a permission asks here whether it's granted now, and says in its place what's
//! missing and who can give it ([`MissingPermission`]).
//!
//! - **What this build needs** is `github-app/manifest.json`, the one an App is made from
//!   ([`needed`]). What the server's own App lacks of it is logged at startup.
//! - **What's granted** is read at startup and daily (`GET /app`, `GET /app/installations`), kept in
//!   step by the `installation` webhook, which carries the whole new sets, and read again when GitHub
//!   refuses something that names a permission, at most once a minute an installation
//!   ([`refused`]). The control DB keeps it for a start while GitHub is down.
//! - **Contents that comes or goes** is the repo store's to follow (`repo_store::contents_changed`),
//!   whichever way it was noticed, and so are the permissions that say something of checks
//!   (`checks_changed`).

use crate::App;
use crate::github::{self, Granted};
use control_db::Control;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use ts_rs::TS;

const MANIFEST: &str = include_str!("../../../github-app/manifest.json");
/// The shortest wait between two reads of an installation's grants because GitHub refused it.
const REREAD_AFTER: Duration = Duration::from_secs(60);
/// The App's own row in the control DB.
const APP: i64 = 0;

/// Permissions by name, each with its level, and the events that go with them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct Grants {
    #[serde(default, rename = "default_permissions", alias = "permissions")]
    pub permissions: BTreeMap<String, String>,
    #[serde(default, rename = "default_events", alias = "events")]
    pub events: Vec<String>,
}

fn level(name: &str) -> u8 {
    match name {
        "read" => 1,
        "write" => 2,
        "admin" => 3,
        _ => 0,
    }
}

impl Grants {
    /// Whether `permission` is granted at `least` (`read`, `write`).
    fn has(&self, permission: &str, least: &str) -> bool {
        self.permissions
            .get(permission)
            .is_some_and(|l| level(l) >= level(least))
    }

    /// What of `needed` this lacks, in words for a log.
    fn lacks(&self, needed: &Grants) -> Vec<String> {
        let permissions = needed.permissions.iter();
        let permissions = permissions
            .filter(|(p, l)| !self.has(p, l))
            .map(|(p, l)| format!("{p}: {l}"));
        let events = needed.events.iter().filter(|e| !self.events.contains(e));
        permissions
            .chain(events.map(|e| format!("the {e} event")))
            .collect()
    }
}

/// What this build asks for.
pub fn needed() -> Grants {
    serde_json::from_str(MANIFEST).expect("the committed manifest")
}

/// Why something that needs a permission isn't there, for the page to say in its place.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
#[ts(export)]
pub struct MissingPermission {
    /// As GitHub's settings name it: `Contents`.
    pub permission: String,
    pub cause: MissingCause,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "who", rename_all = "lowercase")]
#[ts(export)]
pub enum MissingCause {
    /// The installation hasn't approved it: an owner of `owner`, or `owner` itself if it's a person,
    /// does at `url`.
    Installation {
        owner: String,
        personal: bool,
        url: String,
    },
    /// This server's App doesn't ask for it.
    App,
}

#[derive(Default)]
struct Known {
    app: Option<Grants>,
    installations: HashMap<i64, Installed>,
    /// GitHub has listed them all since this start: one that isn't here isn't installed.
    listed: bool,
    /// When GitHub's refusal last had an installation read.
    reread: HashMap<i64, Instant>,
}

struct Installed {
    grants: Grants,
    owner: String,
    personal: bool,
}

/// What's granted, as last heard.
pub struct Permissions {
    known: Mutex<Known>,
    control: Arc<Control>,
    web: String,
}

impl Permissions {
    /// As the control DB has it from before this start.
    pub async fn open(control: Arc<Control>, web: &str) -> Result<Permissions, String> {
        let rows = control
            .read(control_db::q::grants)
            .await
            .map_err(|e| format!("can't read what the App was granted: {e}"))?;
        let mut known = Known::default();
        for r in rows {
            let grants = Grants {
                permissions: serde_json::from_str(&r.permissions).unwrap_or_default(),
                events: serde_json::from_str(&r.events).unwrap_or_default(),
            };
            match r.installation_id {
                APP => known.app = Some(grants),
                id => {
                    let installed = Installed {
                        grants,
                        owner: r.owner,
                        personal: r.personal,
                    };
                    known.installations.insert(id, installed);
                }
            }
        }
        Ok(Permissions {
            known: Mutex::new(known),
            control,
            web: web.trim_end_matches('/').to_owned(),
        })
    }

    fn with<T>(&self, f: impl FnOnce(&mut Known) -> T) -> T {
        f(&mut self.known.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// Whether `installation` grants `permission` at `least` now, as far as beghu has heard.
    pub fn granted(&self, installation: i64, permission: &str, least: &str) -> bool {
        self.with(|k| {
            let i = k.installations.get(&installation);
            i.is_some_and(|i| i.grants.has(permission, least))
        })
    }

    /// Whether beghu may read the installation's code.
    pub fn reads_code(&self, installation: i64) -> bool {
        self.granted(installation, "contents", "read")
    }

    /// Whether beghu knows that it may not read the installation's code: it doesn't grant Contents, or
    /// it's gone. Not while nothing has been heard of it since a start.
    pub fn code_withdrawn(&self, installation: i64) -> bool {
        self.with(|k| match k.installations.get(&installation) {
            Some(i) => !i.grants.has("contents", "read"),
            None => k.listed,
        })
    }

    /// Why `installation` doesn't grant `permission` at `least`; `None` if it does, or if beghu
    /// hasn't heard yet.
    pub fn missing(
        &self,
        installation: i64,
        permission: &str,
        least: &str,
    ) -> Option<MissingPermission> {
        self.with(|k| {
            let i = k.installations.get(&installation)?;
            if i.grants.has(permission, least) {
                return None;
            }
            let asks = k.app.as_ref().is_none_or(|a| a.has(permission, least));
            Some(MissingPermission {
                permission: title(permission),
                cause: match asks {
                    true => MissingCause::Installation {
                        owner: i.owner.clone(),
                        personal: i.personal,
                        url: self.settings(installation, i),
                    },
                    false => MissingCause::App,
                },
            })
        })
    }

    /// Where the installation's owner approves what the App asks for, if anything of it waits.
    pub fn pending(&self, installation: i64) -> Option<String> {
        self.with(|k| {
            let i = k.installations.get(&installation)?;
            let waits = !i.grants.lacks(k.app.as_ref()?).is_empty();
            waits.then(|| self.settings(installation, i))
        })
    }

    /// The installation's page in its owner's settings.
    fn settings(&self, id: i64, i: &Installed) -> String {
        match i.personal {
            true => format!("{}/settings/installations/{id}", self.web),
            false => format!(
                "{}/organizations/{}/settings/installations/{id}",
                self.web, i.owner
            ),
        }
    }

    async fn keep(&self, id: i64, owner: &str, personal: bool, grants: &Grants) {
        let owner = owner.to_owned();
        let permissions = serde_json::to_string(&grants.permissions).expect("plain data");
        let events = serde_json::to_string(&grants.events).expect("plain data");
        let kept = self.control.write(move |tx| {
            control_db::q::put_grants(tx, id, &owner, personal, &permissions, &events)
        });
        if let Err(e) = kept.await {
            eprintln!("permissions: keeping installation {id}'s: {e}");
        }
    }
}

/// `pull_requests` as GitHub's settings write it: `Pull requests`.
fn title(permission: &str) -> String {
    if permission == "statuses" {
        return "Commit statuses".into();
    }
    let words = permission.replace('_', " ");
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => words,
    }
}

/// What an installation grants now, wherever it was heard: nothing while it's suspended.
async fn heard(app: &App, now: Granted) {
    if now.suspended {
        return uninstalled(app, now.id).await;
    }
    let p = app.permissions();
    let grants = Grants {
        permissions: now.permissions,
        events: now.events,
    };
    let (id, owner, personal) = (now.id, now.owner, now.personal);
    let checks = |g: &Grants| ["checks", "statuses", "actions"].map(|p| g.has(p, "read"));
    let (changed, had, had_checks) = p.with(|k| {
        let was = k.installations.get(&id);
        let changed =
            was.is_none_or(|w| w.grants != grants || (&w.owner, w.personal) != (&owner, personal));
        let had = was.map(|w| w.grants.has("contents", "read"));
        let had_checks = was.map(|w| checks(&w.grants));
        if changed {
            let installed = Installed {
                grants: grants.clone(),
                owner: owner.clone(),
                personal,
            };
            k.installations.insert(id, installed);
        }
        (changed, had, had_checks)
    });
    if !changed {
        return;
    }
    p.keep(id, &owner, personal, &grants).await;
    // Not for one first heard of: its checks were read with what it granted, if they were at all.
    if had_checks.is_some_and(|had| had != checks(&grants)) {
        crate::repo_store::checks_changed(app, id);
    }
    let has = grants.has("contents", "read");
    if had != Some(has) {
        crate::repo_store::contents_changed(app, id);
    }
    // What waits for an approval, and what's missing for want of one, is on their pages.
    if had.is_some() {
        tell(app, id).await;
    }
}

/// The open tabs of the accounts that see a repo of `installation` read again what depends on
/// what it grants.
pub(crate) async fn tell(app: &App, installation: i64) {
    for account in app.hub().live_accounts() {
        let sees = app
            .mirrors()
            .read(account, mirror_db::Caller::Sweep, move |c| {
                mirror_db::q::sees_installation(c, installation)
            });
        if matches!(sees.await, Ok(true)) {
            app.hub().publish(account, crate::live::Push::Reset);
        }
    }
}

/// The installation is gone, or suspended, and so is what it granted.
pub async fn uninstalled(app: &App, installation: i64) {
    let p = app.permissions();
    if p.with(|k| k.installations.remove(&installation)).is_none() {
        return;
    }
    let dropped = p
        .control
        .write(move |tx| control_db::q::drop_grants(tx, installation));
    if let Err(e) = dropped.await {
        eprintln!("permissions: dropping installation {installation}'s: {e}");
    }
    crate::repo_store::checks_changed(app, installation);
    crate::repo_store::contents_changed(app, installation);
}

/// An `installation` delivery carries the whole sets it grants from now on, whatever happened to
/// it (`created`, `new_permissions_accepted`, `suspend`…).
pub async fn delivered(app: &App, event: &str, payload: &[u8]) {
    #[derive(Deserialize)]
    struct Delivery {
        action: String,
        installation: github::InstallationObject,
    }
    if event != "installation" {
        return;
    }
    let Ok(d) = serde_json::from_slice::<Delivery>(payload) else {
        eprintln!("permissions: an installation delivery beghu can't read");
        return;
    };
    let now = Granted::from(d.installation);
    if d.action == "deleted" {
        return uninstalled(app, now.id).await;
    }
    app.installations().drop_tokens(now.id);
    heard(app, now).await;
}

/// GitHub refused `installation` something that names a permission: what it grants is read again,
/// and what the App asks for, whose owner may have dropped it, at most once a minute.
pub async fn refused(app: &App, installation: i64) {
    let due = app.permissions().with(|k| {
        let now = Instant::now();
        let due = k
            .reread
            .get(&installation)
            .is_none_or(|at| now - *at >= REREAD_AFTER);
        if due {
            k.reread.insert(installation, now);
        }
        due
    });
    if !due {
        return;
    }
    match read_one(app, installation).await {
        Ok(Some(now)) => {
            app.installations().drop_tokens(installation);
            heard(app, now).await;
        }
        Ok(None) => uninstalled(app, installation).await,
        Err(e) => eprintln!("permissions: reading installation {installation}'s: {e}"),
    }
}

async fn read_one(app: &App, installation: i64) -> Result<Option<Granted>, github::Error> {
    let jwt = app.installations().jwt()?;
    let own = app.github().app_grants(&jwt).await?;
    let now = app.github().app_installation(&jwt, installation).await?;
    asks(app, own).await;
    Ok(now)
}

/// What the App asks for now.
async fn asks(app: &App, (permissions, events): (BTreeMap<String, String>, Vec<String>)) {
    let own = Grants {
        permissions,
        events,
    };
    let p = app.permissions();
    if p.with(|k| k.app.replace(own.clone())).as_ref() != Some(&own) {
        p.keep(APP, "", false, &own).await;
    }
}

/// Reads what the App asks for and what every installation grants it. Whether GitHub answered.
pub async fn read(app: &App) -> bool {
    let read = async {
        let jwt = app.installations().jwt()?;
        let own = app.github().app_grants(&jwt).await?;
        let installed = app.github().app_installations(&jwt).await?;
        Ok::<_, github::Error>((own, installed))
    };
    let (own, installed) = match read.await {
        Ok(read) => read,
        Err(e) => {
            eprintln!("permissions: reading what the App was granted: {e}");
            return false;
        }
    };
    asks(app, own).await;
    let p = app.permissions();
    let known: Vec<i64> = p.with(|k| k.installations.keys().copied().collect());
    let gone = known
        .into_iter()
        .filter(|id| !installed.iter().any(|i| i.id == *id));
    let gone: Vec<i64> = gone.collect();
    for now in installed {
        heard(app, now).await;
    }
    // Only now: until it's heard of, an installation isn't known to grant nothing.
    p.with(|k| k.listed = true);
    for id in gone {
        uninstalled(app, id).await;
    }
    true
}

/// What the App lacks of what this build needs, said once at startup.
fn warn(app: &App) {
    let lacks = app
        .permissions()
        .with(|k| k.app.as_ref().map(|a| a.lacks(&needed())));
    if let Some(lacks) = lacks.filter(|l| !l.is_empty()) {
        eprintln!(
            "warning: this server's GitHub App doesn't ask for everything this build uses: {}. What needs them says so in its place. Add them in the App's settings on GitHub (docs/deploy.md, \"Upgrading to a build that asks for more\")",
            lacks.join(", ")
        );
    }
}

/// Reads the grants at startup, trying again while GitHub is down. The daily check reads them after
/// that (`accounts::daily`).
pub async fn start(app: &App) {
    let wait = app.cfg().roles_retry_after_failure;
    while !read(app).await {
        tokio::time::sleep(wait).await;
    }
    warn(app);
}
