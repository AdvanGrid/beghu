//! How long what's in the stores stays: closed PRs, files nothing needs, PRs kept whole, and the
//! ceiling over all of them.

use crate::App;
use mirror_db::Caller;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// Deletes the repo's PRs that closed, and were last selected, longer ago than they're kept, and
/// takes the PRs kept whole that nobody has selected for as long as that lasts back to their first
/// screen. What a crash left beside the store goes too.
pub(super) async fn prune(app: &App, repo: i64) {
    let s = app.repo_store();
    let before = crate::now() - s.cfg.closed_kept_for.as_secs() as i64;
    match s.stores.prune(repo, before, crate::now()).await {
        Ok(gone) if gone.is_empty() => {}
        Ok(gone) => eprintln!("repo store: repo {repo}: pruned {} closed PRs", gone.len()),
        Err(dbrt::Error::Sealed | dbrt::Error::Deleted) => {}
        Err(e) => eprintln!("repo store: pruning repo {repo}: {e}"),
    }
    let before = crate::now() - s.cfg.whole_for.as_secs() as i64;
    let less = s.stores.write(repo, Caller::Sweep, move |tx| {
        for p in repo_db::q::kept_code(tx)? {
            if p.level == 2 && p.selected_at.unwrap_or(0) <= before {
                repo_db::keep_less(tx, p.number, 1, crate::now())?;
            }
        }
        Ok(())
    });
    if let Err(e) = less.await
        && !matches!(e, dbrt::Error::Sealed | dbrt::Error::Deleted)
    {
        eprintln!("repo store: letting go of repo {repo}'s files: {e}");
    }
    if tidy(app, repo).await {
        tidy_later(app, repo);
    }
}

/// Deletes the repo's files that nothing has needed for their hour, and those no row names; whether
/// that worked.
async fn tidy(app: &App, repo: i64) -> bool {
    let s = app.repo_store();
    let hour = s.cfg.unused_for.as_secs() as i64;
    let done = s.stores.tidy(repo, crate::now() - hour).await;
    if let Err(e) = &done
        && !matches!(e, dbrt::Error::Sealed | dbrt::Error::Deleted)
    {
        eprintln!("repo store: deleting repo {repo}'s unused files: {e}");
    }
    done.is_ok()
}

/// Deletes the repo's files that nothing needs, each once its hour is over.
pub(super) fn tidy_later(app: &App, repo: i64) {
    let tidying = |app: &App, f: &dyn Fn(&mut HashSet<i64>) -> bool| {
        let s = app.repo_store();
        f(&mut s.tidying.lock().unwrap_or_else(|e| e.into_inner()))
    };
    if !tidying(app, &|t| t.insert(repo)) {
        return;
    }
    app.spawn(move |app| async move {
        let s = app.repo_store();
        let hour = s.cfg.unused_for.as_secs() as i64;
        loop {
            let read = s
                .stores
                .read(repo, Caller::Sweep, repo_db::q::oldest_unused);
            let Ok(Some(since)) = read.await else { break };
            let left = (since + hour - crate::now()).max(0) as u64;
            // A second more: the times are whole seconds.
            tokio::time::sleep(Duration::from_secs(left)).await;
            if !tidy(&app, repo).await {
                break;
            }
        }
        tidying(&app, &|t| t.remove(&repo));
    });
}

/// Keeps all stores together under [`RepoStoreConfig::max_bytes`]: the files nothing needs go
/// first, then PRs kept whole go back to their first screen, the least recently selected first,
/// then first screens go, the longest untouched first. Histories and lists stay. At most once a
/// minute: what a busy minute adds past that goes with the next time, an hour later at most.
pub(super) async fn keep_under(app: &App) {
    let s = app.repo_store();
    s.grew.store(true, Ordering::Relaxed);
    // One at a time: whoever does it does it again for those who came meanwhile.
    while let Ok(mut measured) = s.measured.try_lock() {
        if !s.grew.swap(false, Ordering::Relaxed)
            || measured.is_some_and(|at| at.elapsed() < s.cfg.measure_every)
        {
            return;
        }
        *measured = Some(Instant::now());
        hold_under(app, s.cfg.max_bytes).await;
    }
}

async fn hold_under(app: &App, most: u64) {
    let disk = app.repo_store().stores.disk().await;
    if disk.is_ok_and(|bytes| bytes <= most) {
        return;
    }
    if let Err(e) = make_room(app, most).await
        && !matches!(e, dbrt::Error::Sealed | dbrt::Error::Deleted)
    {
        eprintln!("repo store: making room: {e}");
    }
}

async fn make_room(app: &App, most: u64) -> Result<(), dbrt::Error> {
    let s = app.repo_store();
    let held = s.held().await.map_err(dbrt::Error::Io)?;
    let mut used: HashMap<i64, u64> = HashMap::new();
    let mut kept = Vec::new();
    for repo in held {
        used.insert(repo, s.stores.used(repo).await?);
        let rows = s
            .stores
            .read(repo, Caller::Sweep, repo_db::q::kept_code)
            .await?;
        kept.extend(rows.into_iter().map(|p| (repo, p)));
    }
    let over = |used: &HashMap<i64, u64>| used.values().sum::<u64>() > most;
    if !over(&used) {
        return Ok(());
    }
    for (repo, bytes) in &mut used {
        if s.stores.tidy(*repo, crate::now()).await? > 0 {
            *bytes = s.stores.used(*repo).await?;
        }
    }
    let mut whole: Vec<_> = kept.iter().filter(|(_, p)| p.level == 2).collect();
    whole.sort_by_key(|(_, p)| p.selected_at);
    let mut first: Vec<_> = kept.iter().collect();
    first.sort_by_key(|(_, p)| p.updated_at);
    let less = whole.iter().map(|w| (w, 1));
    let none = first.iter().map(|f| (f, 0));
    let mut went = [0, 0];
    for ((repo, p), level) in less.chain(none) {
        if !over(&used) {
            break;
        }
        let number = p.number;
        s.stores
            .write(*repo, Caller::Sweep, move |tx| {
                repo_db::keep_less(tx, number, level, crate::now())
            })
            .await?;
        s.stores.tidy(*repo, crate::now()).await?;
        used.insert(*repo, s.stores.used(*repo).await?);
        went[level as usize] += 1;
    }
    eprintln!(
        "repo store: the stores reached their ceiling ({} MB, BEGHU_REPO_STORE_MAX): {} PRs went back to their first screen, {} lost theirs{}",
        most >> 20,
        went[1],
        went[0],
        match over(&used) {
            true => "; the rest is history and lists, which stay",
            false => "",
        }
    );
    Ok(())
}
