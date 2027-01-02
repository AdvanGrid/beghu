//! The pristine repo stores: what `beghu-server` itself reads of every open PR of a fixture from
//! this fake, once, saved for each later start of the stack and of the perf gates to copy.
//!
//! One real sync makes them, so they hold what a sync does and nothing here knows how a store is
//! written: a server on pristine mirrors, with `tomsj` signed in, reads ahead until the store of
//! each repo has every PR its mirror has open. The installation's quota is lifted meanwhile, as
//! the 50k fixture takes more than GitHub's hour. What the sync took goes to stderr: it's the one
//! time beghu reads a whole fixture's code.

use crate::{ACCESS_TTL, Config, DEV_APP_ID, DEV_APP_KEY, Fake, REFRESH_TTL, random};
use reqwest::header::{COOKIE, LOCATION, SET_COOKIE};
use rusqlite::{Connection, OpenFlags};
use sha2::Digest as _;
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

/// An account that sees every repo of the fixture.
const LOGIN: &str = "tomsj";
/// How many of a PR's commits the server asks the lines of (`repo_store/code.rs`).
const LINES_OF: i64 = 1_000;
/// A sync that reads no PR for this long has stopped.
const STUCK: Duration = Duration::from_secs(120);

/// Where the pristine repo stores of `fixture` are, in `cache`: made there with the server at
/// `server` the first time. The name carries the fixture's own, which has its generator's hash,
/// and the stores' schema's.
pub async fn pristine_repos(
    fixture: &Path,
    server: &Path,
    cache: &Path,
) -> Result<PathBuf, String> {
    let stem = fixture.file_stem().unwrap_or_default().to_string_lossy();
    let mut schema = sha2::Sha256::new();
    for m in repo_db::MIGRATIONS {
        schema.update(m.sql);
    }
    let schema: String = schema.finalize()[..4]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let to = cache.join(format!("repos-{stem}-{schema}"));
    if to.exists() {
        return Ok(to);
    }
    // Beside where they go, so a rename moves them there whole.
    let work = cache.join(format!(".repos-{stem}-{}", std::process::id()));
    let made = sync(fixture, server, &work).await;
    let kept = made.and_then(|()| match std::fs::rename(work.join("data/repos"), &to) {
        // Another run made them meanwhile.
        Err(_) if to.exists() => Ok(()),
        r => r.map_err(|e| e.to_string()),
    });
    let _ = std::fs::remove_dir_all(&work);
    kept.map(|()| to)
}

async fn sync(fixture: &Path, server: &Path, work: &Path) -> Result<(), String> {
    let err = |e: &dyn std::fmt::Display| e.to_string();
    let data = work.join("data");
    let truth = work.join("truth.db");
    std::fs::create_dir_all(&data).map_err(|e| err(&e))?;
    let mirrors = crate::pristine_mirrors(fixture, &truth, &data.join("mirrors"))
        .await
        .map_err(|e| err(&e))?;
    let mirror = mirrors
        .iter()
        .find(|(login, _)| login == LOGIN)
        .map(|(_, path)| path.clone())
        .ok_or_else(|| format!("{LOGIN} has no pristine mirror"))?;
    let mut waiting = open_prs(&mirror).map_err(|e| err(&e))?;
    let (prs, repos) = (waiting.values().map(HashSet::len).sum(), waiting.len());

    let (id, secret) = ("Iv1.pristine".to_owned(), random(20));
    let cfg = Config {
        fixture: fixture.to_owned(),
        db: truth,
        client_id: id.clone(),
        client_secret: secret.clone(),
        access_ttl: ACCESS_TTL,
        refresh_ttl: REFRESH_TTL,
        webhook_url: None,
        webhook_secret: secret.clone(),
        setup_url: None,
        auto_checks: false,
    };
    let fake = tokio::task::spawn_blocking(move || Fake::open(cfg))
        .await
        .map_err(|e| err(&e))?
        .map_err(|e| err(&e))?;
    fake.state().quotas.set_limit(Some(100_000_000));
    let (api, git, ctl) = (listener().await?, listener().await?, listener().await?);
    let github = format!("http://{}", api.local_addr().map_err(|e| err(&e))?);
    let code = format!("http://{}", git.local_addr().map_err(|e| err(&e))?);
    let faking = tokio::spawn(fake.clone().serve(api, git, ctl));

    // A free port, as of now: the server opens it itself.
    let port = listener().await?.local_addr().map_err(|e| err(&e))?.port();
    let url = format!("http://127.0.0.1:{port}");
    let log = work.join("server.log");
    let out = std::fs::File::create(&log).map_err(|e| err(&e))?;
    let mut child = tokio::process::Command::new(server)
        .env("PORT", port.to_string())
        .env("BEGHU_BUILD_ID", "dev")
        .env("BEGHU_DEV_UNPACED", "1")
        .env("BEGHU_PUBLIC_URL", &url)
        .env("BEGHU_DATA_DIR", &data)
        // 48 bytes, for this run only.
        .env("BEGHU_TOKEN_KEY", random(64))
        .env("GITHUB_API_URL", &github)
        .env("GITHUB_WEB_URL", &github)
        .env("GITHUB_GIT_URL", &code)
        .env("GITHUB_CLIENT_ID", &id)
        .env("GITHUB_CLIENT_SECRET", &secret)
        .env("GITHUB_WEBHOOK_SECRET", &secret)
        .env("GITHUB_APP_ID", DEV_APP_ID.to_string())
        .env("GITHUB_APP_SLUG", crate::APP_SLUG)
        .env("GITHUB_APP_PRIVATE_KEY", DEV_APP_KEY)
        .env_remove("BEGHU_WEB_DIR")
        .env_remove("BEGHU_ANALYSIS_DIR")
        .stdin(Stdio::null())
        .stdout(out.try_clone().map_err(|e| err(&e))?)
        .stderr(out)
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("can't run {}: {e}", server.display()))?;

    let started = Instant::now();
    let synced = async {
        sign_in(&url).await?;
        let mut last = Instant::now();
        while !waiting.is_empty() {
            tokio::time::sleep(Duration::from_millis(200)).await;
            let before: usize = waiting.values().map(HashSet::len).sum();
            for (repo, prs) in &mut waiting {
                let held = held(&data.join("repos").join(format!("{repo}.db")));
                prs.retain(|n| !held.contains(n));
            }
            waiting.retain(|_, prs| !prs.is_empty());
            let left: usize = waiting.values().map(HashSet::len).sum();
            if left < before {
                last = Instant::now();
            } else if last.elapsed() > STUCK {
                return Err(format!("{left} PRs were never read"));
            }
        }
        Ok(())
    };
    let synced = tokio::select! {
        r = synced => r.map(|()| started.elapsed()),
        exit = child.wait() => Err(format!("the server ended: {exit:?}")),
    };
    let asked = fake.state().calls.snapshot();
    // SIGTERM, for it to checkpoint every store: the files alone are then whole.
    let took = *synced.as_ref().unwrap_or(&Duration::ZERO);
    let stopped = match (synced.map(|_| ()), child.id()) {
        (Ok(()), Some(pid)) => {
            let sent = tokio::process::Command::new("kill")
                .arg(pid.to_string())
                .status();
            sent.await.map_err(|e| err(&e))?;
            let ended = tokio::time::timeout(Duration::from_secs(60), child.wait()).await;
            match ended {
                Ok(Ok(s)) if s.success() => Ok(()),
                other => Err(format!("the server didn't stop: {other:?}")),
            }
        }
        (r, _) => r,
    };
    faking.abort();
    stopped.map_err(|e| {
        let log = std::fs::read_to_string(&log).unwrap_or_default();
        let lines: Vec<&str> = log.lines().collect();
        let tail = lines[lines.len().saturating_sub(20)..].join("\n");
        format!("{e}; the server's last lines:\n{tail}")
    })?;
    // Emptied by the checkpoint. A repo's directory has its large files.
    for e in std::fs::read_dir(data.join("repos")).map_err(|e| err(&e))? {
        let path = e.map_err(|e| err(&e))?.path();
        if !path.is_dir() && path.extension().is_none_or(|x| x != "db") {
            std::fs::remove_file(path).map_err(|e| err(&e))?;
        }
    }
    let bytes = size(&data.join("repos")).map_err(|e| err(&e))?;
    report(prs, repos, took, bytes, &asked);
    Ok(())
}

/// What one sync of a whole fixture took: its time, the requests by where they went, and the disk.
fn report(prs: usize, repos: usize, took: Duration, bytes: u64, asked: &serde_json::Value) {
    let (mut api, mut git) = (0, 0);
    let ends = asked.as_object().into_iter().flatten();
    for (end, n) in ends.flat_map(|(_, of_kind)| of_kind.as_object().into_iter().flatten()) {
        let to = if end.starts_with("GIT ") {
            &mut git
        } else {
            &mut api
        };
        *to += n.as_u64().unwrap_or(0);
    }
    eprintln!(
        "one real sync: {prs} open PRs of {repos} repos in {:.1} s, {api} requests to the API and {git} to git, {:.1} MB of repo stores",
        took.as_secs_f64(),
        bytes as f64 / 1e6,
    );
}

/// The bytes of everything in `dir`.
fn size(dir: &Path) -> std::io::Result<u64> {
    let mut sum = 0;
    for e in std::fs::read_dir(dir)? {
        let e = e?;
        let meta = e.metadata()?;
        sum += match meta.is_dir() {
            true => size(&e.path())?,
            false => meta.len(),
        };
    }
    Ok(sum)
}

async fn listener() -> Result<tokio::net::TcpListener, String> {
    tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("can't listen: {e}"))
}

/// Each synced repo's open PRs, as the mirror has them.
fn open_prs(mirror: &Path) -> rusqlite::Result<BTreeMap<i64, HashSet<i64>>> {
    let c = Connection::open(mirror)?;
    let mut all = BTreeMap::new();
    for r in mirror_db::q::synced_repos(&c)? {
        let prs = mirror_db::q::open_pulls(&c, r.id)?;
        if !prs.is_empty() {
            all.insert(r.id, prs.into_iter().map(|p| p.number).collect());
        }
    }
    Ok(all)
}

/// The PRs the store at `path` has with their commits, first screen, lines and checks; none while it isn't
/// there yet.
fn held(path: &Path) -> HashSet<i64> {
    let whole = || -> rusqlite::Result<Vec<repo_db::q::OpenCodeRow>> {
        let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut all = repo_db::q::open_code(&c, LINES_OF)?;
        // And what its checks are, on each commit.
        let mut unread: HashSet<i64> = HashSet::new();
        unread.extend(repo_db::q::checks_unread(&c)?);
        unread.extend(repo_db::q::pulls_unchecked(&c)?);
        all.retain(|p| !p.missing && !unread.contains(&p.number));
        Ok(all)
    };
    let all = whole().unwrap_or_default().into_iter();
    all.map(|p| p.number).collect()
}

/// Signs [`LOGIN`] in to the server at `url`, once it answers, as a browser would.
async fn sign_in(url: &str) -> Result<(), String> {
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let started = Instant::now();
    while http.get(format!("{url}/healthz")).send().await.is_err() {
        if started.elapsed() > STUCK {
            return Err("the server never answered".into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut cookies: BTreeMap<String, String> = BTreeMap::new();
    let mut at = format!("{url}/auth/login?login={LOGIN}");
    for _ in 0..10 {
        let jar: Vec<String> = cookies.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let mut req = http.get(&at);
        if at.starts_with(url) && !jar.is_empty() {
            req = req.header(COOKIE, jar.join("; "));
        }
        let res = req.send().await.map_err(|e| e.to_string())?;
        for c in res.headers().get_all(SET_COOKIE) {
            let pair = c.to_str().unwrap_or_default().split(';').next();
            if let Some((k, v)) = pair.and_then(|p| p.split_once('=')) {
                cookies.insert(k.to_owned(), v.to_owned());
            }
        }
        // Signed in: the server sends the browser on to the app.
        if cookies.contains_key("beghu_acct") {
            return Ok(());
        }
        let to = res.headers().get(LOCATION).and_then(|l| l.to_str().ok());
        at = match to {
            Some(t) if t.starts_with('/') => format!("{url}{t}"),
            Some(t) => t.to_owned(),
            None => return Err(format!("signing in stopped at {}", res.status())),
        };
    }
    Err("signing in went round in circles".into())
}
