//! The repo's history and its PRs' code, read over git from Fake GitHub's: what the server's HTTP
//! surface says of them, held against `git` itself, and what it keeps on the disk and for how long.
//!
//! Nothing serves a file of a PR yet, so these tests open the repo store beside the server and
//! read it with the store's own functions. They never write to it. What a crash leaves half done
//! they make with the server stopped, in the folder the large files are in.

mod common;

use common::pulls::*;
use common::*;
use fixture::git::Repo;
use fixture::recorded::{OWNER, REPO_ID};
use fixture::state::{BEHIND, FORK, LARGE, ONE_COMMIT, TYPICAL};
use repo_db::{Caller, Connection, QueryResult, RepoStores, Sha, q};
use rusqlite::OpenFlags;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::path::PathBuf;
use std::time::Duration;

/// PRs are read ahead at once, and everything of them is let go of within seconds.
fn brief(c: &mut beghu_server::Config) {
    ahead(c);
    c.repo_store.tend_every = Duration::from_millis(300);
    c.repo_store.unused_for = Duration::from_secs(2);
}

/// The repo as GitHub has it now: the clone the fake serves.
fn github(s: &Stack, repo: &str) -> Repo {
    let (owner, name) = repo.split_once('/').unwrap();
    let pushed = s.data.with_file_name("fake").join("truth.git");
    let pushed = pushed.join(owner).join(format!("{name}.git"));
    match pushed.join("packed-refs").exists() {
        true => Repo::at(&pushed),
        false => fixture::code::repo(&fixture::code::dir(&fixture()), owner, name),
    }
}

/// One of a PR's files as the store has it.
#[derive(Clone, Debug)]
struct Kept {
    path: String,
    lines: i64,
    old: Option<Sha>,
    new: Option<Sha>,
    sizes: (Option<i64>, Option<i64>),
    kept: i64,
}

impl Kept {
    fn blobs(&self) -> impl Iterator<Item = Sha> {
        [self.old, self.new].into_iter().flatten()
    }
}

/// Repo `id`'s store, read beside the server.
struct Store {
    stores: RepoStores,
    db: PathBuf,
    made: tokio::sync::OnceCell<()>,
    id: i64,
}

impl Store {
    fn of(s: &Stack, id: i64) -> Store {
        let dir = s.data.join("repos");
        Store {
            db: dir.join(format!("{id}.db")),
            stores: RepoStores::new(dir, repo_db::Config::default()),
            made: Default::default(),
            id,
        }
    }

    /// The store, once the server has made it: opened before that it would be made here too, by two
    /// at once, which SQLite takes for a broken file.
    async fn stores(&self) -> &RepoStores {
        let made = || async {
            let c = Connection::open_with_flags(&self.db, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
            q::holds_code(&c).ok().map(drop)
        };
        self.made
            .get_or_init(|| until(WAIT, "the repo's store", made))
            .await;
        &self.stores
    }

    async fn read<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Connection) -> QueryResult<T> + Send + 'static,
    ) -> T {
        let stores = self.stores().await;
        stores.read(self.id, Caller::Request, f).await.unwrap()
    }

    async fn code(&self, number: i64) -> Option<q::PullCodeRow> {
        self.read(move |c| q::pull_code(c, number)).await
    }

    /// Waits until PR `number`'s code is what `f` asks for.
    async fn until_code(&self, number: i64, what: &str, f: impl Fn(&q::PullCodeRow) -> bool) {
        until(WAIT, what, || async {
            self.code(number).await.filter(|c| f(c)).map(drop)
        })
        .await;
    }

    /// Waits until nothing is missing of any open PR.
    async fn until_whole(&self) {
        until(3.0 * WAIT, "all of the repo's code", || async {
            let open = self.read(|c| q::open_code(c, 1_000)).await;
            (!open.is_empty() && open.iter().all(|p| !p.missing)).then_some(())
        })
        .await;
    }

    /// The PR's files, once their two sides are read at the head the list is.
    async fn files(&self, number: i64) -> Vec<Kept> {
        let sha = |b: Option<Vec<u8>>| b.map(|b| Sha::try_from(b).unwrap());
        let (files, sides) = until(WAIT, "both sides of the PR's files", || async {
            self.read(move |c| {
                let at = |c: &Connection| q::pull_code(c, number).map(|k| Some(hex(&k?.head)));
                let before = at(c)?;
                let both = (q::files(c, number)?, q::sides(c, number)?);
                let pull = q::pull(c, number)?;
                // A push may land between any two of these.
                let same = pull.is_some_and(|p| {
                    before.as_ref() == Some(&p.head_sha) && both.0.len() == both.1.len()
                });
                Ok((same && before == at(c)?).then_some(both))
            })
            .await
        })
        .await;
        let both = files.into_iter().zip(sides);
        both.map(|(f, s)| Kept {
            path: f.path,
            lines: f.additions + f.deletions,
            old: sha(s.old_sha),
            new: sha(s.new_sha),
            sizes: (s.old_size, s.new_size),
            kept: s.kept,
        })
        .collect()
    }

    async fn file(&self, number: i64, path: &str) -> Kept {
        let files = self.files(number).await;
        files.into_iter().find(|f| f.path == path).unwrap()
    }

    /// The blob's content, if the store holds it.
    async fn blob(&self, sha: Sha) -> Option<Vec<u8>> {
        let (stores, id) = (self.stores().await.clone(), self.id);
        let file = self.read(move |c| stores.file(c, id, &sha)).await?;
        let mut bytes = Vec::new();
        match file.open() {
            Ok(mut f) => f.read_to_end(&mut bytes).unwrap(),
            // It went since.
            Err(_) => return None,
        };
        Some(bytes)
    }

    async fn until_gone(&self, sha: Sha) {
        until(WAIT, "the unused file gone", || async {
            self.blob(sha).await.is_none().then_some(())
        })
        .await;
    }

    /// Where the blob is when it has a file of its own.
    fn outside(&self, sha: Sha) -> PathBuf {
        let name = format!("{}.zst", hex(&sha));
        self.stores.blobs_dir(self.id).join(name)
    }

    /// How many compressed files' first bytes the store's file and its log have in them, whatever its
    /// rows say.
    fn frames(&self) -> usize {
        let log = PathBuf::from(format!("{}-wal", self.db.display()));
        let found = |at: &PathBuf| {
            let bytes = std::fs::read(at).unwrap_or_default();
            let frame = [0x28, 0xb5, 0x2f, 0xfd];
            bytes.windows(4).filter(|w| *w == frame).count()
        };
        found(&self.db) + found(&log)
    }

    fn holds_bytes(&self, bytes: &[u8]) -> bool {
        let log = PathBuf::from(format!("{}-wal", self.db.display()));
        [&self.db, &log].into_iter().any(|at| {
            let all = std::fs::read(at).unwrap_or_default();
            all.windows(bytes.len()).any(|w| w == bytes)
        })
    }

    /// Waits until nothing of the repo's code is anywhere on the disk.
    async fn until_erased(&self) {
        until(WAIT, "no byte of the code left", || async {
            (self.frames() == 0 && self.beside().is_empty()).then_some(())
        })
        .await;
    }

    /// Waits until the store is gone, with everything of its name.
    async fn until_deleted(&self) {
        let dir = self.db.parent().unwrap();
        let id = self.id.to_string();
        until(WAIT, "the store deleted", || async {
            let mut left = std::fs::read_dir(dir).unwrap();
            let its = |name: &str| name.split('.').next() == Some(&id);
            let none = !left.any(|e| its(e.unwrap().file_name().to_str().unwrap()));
            none.then_some(())
        })
        .await;
    }

    /// The names of the files beside the store.
    fn beside(&self) -> Vec<String> {
        std::fs::read_dir(self.stores.blobs_dir(self.id)).map_or(Vec::new(), |d| {
            d.map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect()
        })
    }
}

fn hex(sha: &[u8]) -> String {
    sha.iter().map(|b| format!("{b:02x}")).collect()
}

/// `lines` lines that compress to about half.
fn noise(lines: usize, seed: u64) -> String {
    let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
    let mut line = || {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        format!("{x:016x}\n")
    };
    (0..lines).map(|_| line()).collect()
}

/// How many requests of each kind the fake has had with installations' tokens, by its name.
async fn calls(s: &Stack) -> HashMap<String, u64> {
    let state = s.fake("GET", "/state", Value::Null).await;
    let of = state["calls"]["installation"].as_object().cloned();
    of.unwrap_or_default()
        .into_iter()
        .map(|(k, n)| (k, n.as_u64().unwrap()))
        .collect()
}

/// The commits' list at the address the section gives.
async fn listed(s: &Stack, b: &Browser, pr: &Pr, section: &Value) -> Vec<Value> {
    let (status, list) = s.api(&mut b.clone(), &commits_at(pr, section)).await;
    assert_eq!(status, 200, "{list}");
    list["commits"].as_array().unwrap().clone()
}

/// Installation `login` loses `permissions`, with no word from GitHub.
async fn withhold(s: &Stack, login: &str, permissions: &[&str]) {
    let change = json!({ "login": login, "withhold": permissions });
    s.fake("PUT", "/grants", change).await;
}

/// Its owner approves them.
async fn grant(s: &Stack, login: &str, permissions: &[&str]) {
    let change = json!({ "login": login, "grant": permissions });
    s.fake("PUT", "/grants", change).await;
}

/// Checks everything the section and the commits' list say of the PR against `git`.
async fn as_git_has_it(s: &Stack, b: &Browser, store: Option<&Store>, pr: &Pr, base: &str) {
    let p = until_read(s, b, pr).await;
    let git = github(s, &pr.repo);
    let head = p["head"].as_str().unwrap();
    let base = git.resolve(&format!("refs/heads/{base}")).unwrap().unwrap();
    let own = git.log(&base, head).unwrap();
    let list = listed(s, b, pr, &p).await;
    assert_eq!(p["commits"], own.len(), "{pr:?}");
    assert_eq!(list.len(), own.len(), "{pr:?}");
    assert_eq!(list.last().unwrap()["sha"], head, "{pr:?}");
    assert_eq!(
        p["behind"],
        git.log(head, &base).unwrap().len(),
        "how far {pr:?} is behind"
    );
    let shas: Vec<String> = own.iter().map(|c| c.0.clone()).collect();
    let lines = git.commit_lines(&shas).unwrap();
    let want: HashMap<&str, _> = own
        .iter()
        .zip(&lines)
        .map(|(c, l)| (&*c.0, (c, l)))
        .collect();
    for c in &list {
        let (commit, (author, additions, deletions)) = want[c["sha"].as_str().unwrap()];
        assert_eq!(c["at"], commit.1);
        assert_eq!(c["message"].as_str().unwrap().trim_end(), commit.2);
        assert_eq!(c["author"]["name"], author.as_str());
        assert_eq!(
            (&c["additions"], &c["deletions"]),
            (&json!(additions), &json!(deletions)),
            "{c}"
        );
    }
    if let Some(store) = store {
        let code = store.code(pr.number).await.unwrap();
        assert_eq!(hex(&code.head), head);
        assert_eq!(hex(&code.merge_base), git.merge_base(&base, head).unwrap());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_history_gives_each_pr_its_commits_and_how_far_behind_it_is() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    let state = [
        (LARGE, "main"),
        (TYPICAL, "open"),
        (ONE_COMMIT, "open"),
        (BEHIND, "main"),
        // Its branch is in a fork: its commits come through the repo it goes to.
        (FORK, "open"),
    ];
    for (number, base) in state {
        let pr = state_pr(&s, &b, number).await;
        as_git_has_it(&s, &b, Some(&store), &pr, base).await;
    }
    let large = section(&s, &b, &state_pr(&s, &b, LARGE).await).await;
    assert_eq!(large["commits"], 289);
    let behind = section(&s, &b, &state_pr(&s, &b, BEHIND).await).await;
    assert_eq!(behind["behind"], 16);
    // Another repo's, whose code nobody recorded.
    let web = open_prs(&s, &b, "repo:acme/web").await.remove(0);
    until_read(&s, &b, &web).await;

    // A request for each PR's trees, one for its first screen, and at most one for its commits: the
    // first of a repo brings nearly all of them, with its history.
    let git = calls(&s).await;
    let prs = open_prs(&s, &b, "").await;
    assert!(git["GIT fetch"] <= 3 * prs.len() as u64, "{git:?}");
    // And another start asks for none of it again.
    let mut s = s;
    quiet(&s).await;
    let before = calls(&s).await["GIT fetch"];
    s.restart_with(ahead).await;
    tomsj(&s).await;
    quiet(&s).await;
    assert_eq!(calls(&s).await["GIT fetch"], before);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_push_tops_the_history_up_and_a_push_to_the_base_moves_how_far_behind() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    let pr = state_pr(&s, &b, BEHIND).await;
    quiet(&s).await;
    let known = store.read(q::commit_graph).await.len();
    let before = calls(&s).await;

    let new = json!({ "commits": 3, "changes": [{ "path": "docs/new.md", "text": "one\ntwo\n" }] });
    let head = push(&s, &pr, new).await["head"].clone();
    until_section(&s, &b, &pr, "the push", |p| {
        p["head"] == head && p["updating"].is_null()
    })
    .await;
    as_git_has_it(&s, &b, Some(&store), &pr, "main").await;
    quiet(&s).await;
    let after = calls(&s).await;
    let more = |of: &str| after[of] - before.get(of).copied().unwrap_or(0);
    // The new commits, and the trees: its first screen has no other files than before.
    assert_eq!(more("GIT fetch"), 2, "{after:?}");
    assert_eq!(store.read(q::commit_graph).await.len(), known + 3);

    // The base moves on: nothing of the PR is read again.
    let files = calls(&s).await;
    let moved = json!({ "repo": REPO, "branch": "main", "commits": 5 });
    s.fake("POST", "/push", moved).await;
    until_section(&s, &b, &pr, "the base's push", |p| p["behind"] == 21).await;
    as_git_has_it(&s, &b, Some(&store), &pr, "main").await;
    // It's replaced: what was the base's last commit isn't any more.
    let forced = json!({ "repo": REPO, "branch": "main", "commits": 1, "force": true });
    s.fake("POST", "/push", forced).await;
    let git = github(&s, REPO);
    let tip = git.resolve("refs/heads/main").unwrap().unwrap();
    until(WAIT, "the base's new tip", || async {
        let held = store.read(q::branches).await;
        held.iter()
            .any(|h| h.name == "main" && hex(&h.sha) == tip)
            .then_some(())
    })
    .await;
    as_git_has_it(&s, &b, Some(&store), &pr, "main").await;
    quiet(&s).await;
    assert_eq!(calls(&s).await["GIT fetch"] - files["GIT fetch"], 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_force_push_leaves_none_of_the_old_commits_in_the_list() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    let pr = state_pr(&s, &b, BEHIND).await;
    let old = commits(&s, &b, &pr, &until_read(&s, &b, &pr).await).await;
    // A rebase: it starts from where the base is now.
    let tip = github(&s, REPO)
        .resolve("refs/heads/main")
        .unwrap()
        .unwrap();
    let rebased = json!({ "force": true, "commits": 2, "base_sha": tip });
    let head = push(&s, &pr, rebased).await["head"].clone();
    until_section(&s, &b, &pr, "the rebase", |p| {
        p["head"] == head && p["behind"] == 0
    })
    .await;
    let p = until_read(&s, &b, &pr).await;
    let new = commits(&s, &b, &pr, &p).await;
    assert_eq!(new.len(), 2);
    assert!(new.iter().all(|c| !old.contains(c)));
    as_git_has_it(&s, &b, Some(&store), &pr, "main").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_first_screen_is_kept_and_a_push_refreshes_it() {
    let s = start_with(brief).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    let git = github(&s, REPO);
    let pr = state_pr(&s, &b, LARGE).await;
    let files = store.files(LARGE).await;
    assert_eq!(files.len(), 332);
    let code = store.code(LARGE).await.unwrap();
    let (head, base) = (hex(&code.head), hex(&code.merge_base));
    let (first, later): (Vec<_>, Vec<_>) = files.iter().partition(|f| f.kept > 0);
    // What the file list has first, down to about a screen of rows.
    let p = section(&s, &b, &pr).await;
    let list = common::pulls::files(&s, &b, &pr, &p).await;
    let mut rows = 0;
    let want: HashSet<&str> = list
        .iter()
        .take_while(|f| {
            let fits = rows < 100;
            rows += f["additions"].as_i64().unwrap() + f["deletions"].as_i64().unwrap() + 7;
            fits
        })
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    assert_eq!(first.iter().map(|f| &*f.path).collect::<HashSet<_>>(), want);
    for f in &first {
        let old = git.read(&base, &f.path).unwrap();
        let new = git.read(&head, &f.path).unwrap();
        for (sha, want) in [(f.old, old), (f.new, new)] {
            assert_eq!(sha.is_some(), want.is_some(), "{}", f.path);
            if let Some(sha) = sha {
                assert!(store.blob(sha).await == want, "{f:?}");
            }
        }
    }
    // Every other file has both its names, and is fetched only if another PR needs it.
    assert!(later.len() > 300);
    let others: HashSet<Sha> = later.iter().flat_map(|f| f.blobs()).collect();
    let mut absent = 0;
    for sha in others {
        if !store.read(move |c| q::blob_needed(c, &sha)).await {
            assert!(store.blob(sha).await.is_none(), "{}", hex(&sha));
            absent += 1;
        }
    }
    assert!(absent > 200, "{absent}");

    let f = first.iter().find(|f| f.new.is_some()).unwrap();
    let change = json!({ "changes": [{ "path": f.path, "text": "other\nlines\n" }] });
    push(&s, &pr, change).await;
    let was = f.new.unwrap();
    let new = until(WAIT, "the pushed file", || async {
        let now = store.files(LARGE).await;
        let now = now.into_iter().find(|n| n.path == f.path)?;
        now.new.filter(|new| *new != was)
    })
    .await;
    assert_eq!(store.blob(new).await.unwrap(), b"other\nlines\n");
    // The one it replaced goes once its time is up.
    store.until_gone(was).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_binary_a_rename_and_a_file_too_long_are_never_fetched() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    let pr = state_pr(&s, &b, ONE_COMMIT).await;
    until_read(&s, &b, &pr).await;
    // A file its base has: the rename's.
    let git = github(&s, REPO);
    let mut paths: Vec<String> = git.paths("refs/heads/open").unwrap().into_iter().collect();
    paths.sort();
    let touched = store.files(ONE_COMMIT).await;
    let untouched = |p: &&String| p.ends_with(".md") && touched.iter().all(|f| f.path != **p);
    let from = paths.iter().find(untouched).unwrap();
    let long = "x\n".repeat(50_001);
    let changes = json!([
        { "path": "img/a.bin", "text": "\u{0}one\u{0}" },
        { "path": "long.txt", "text": long },
        { "path": from, "to": "moved/there.md" },
        { "path": "short.txt", "text": "short\n" },
    ]);
    push(&s, &pr, json!({ "changes": changes })).await;
    until_section(&s, &b, &pr, "the push", |p| {
        p["files"].as_i64() == Some(touched.len() as i64 + 4) && p["updating"].is_null()
    })
    .await;
    // Whole, too: a selection wants every file there is to show.
    assert_eq!(select(&s, &b, &pr).await, 204);
    store
        .until_code(ONE_COMMIT, "the PR whole", |c| c.level == 2)
        .await;
    let binary = until(WAIT, "the binary's size", || async {
        let f = store.file(ONE_COMMIT, "img/a.bin").await;
        f.sizes.1.is_some().then_some(f)
    })
    .await;
    assert_eq!((binary.lines, binary.sizes), (0, (None, Some(5))));
    let moved = store.file(ONE_COMMIT, "moved/there.md").await;
    assert_eq!((moved.old, moved.lines), (moved.new, 0));
    let long = store.file(ONE_COMMIT, "long.txt").await;
    for f in [binary, moved, long] {
        assert_eq!(f.kept, 0, "{}", f.path);
        for sha in f.blobs() {
            assert_eq!(store.blob(sha).await, None, "{}", f.path);
        }
    }
    let short = store.file(ONE_COMMIT, "short.txt").await;
    assert_eq!(store.blob(short.new.unwrap()).await.unwrap(), b"short\n");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_selected_pr_is_kept_whole_through_pushes_until_nobody_selects_it() {
    let mut s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    let pr = state_pr(&s, &b, LARGE).await;
    let partial = store.files(LARGE).await;
    let first = |files: &[Kept]| files.iter().filter(|f| f.kept == 1).count();
    quiet(&s).await;
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    store
        .until_code(LARGE, "the PR whole", |c| c.level == 2)
        .await;
    // The panel shows nothing of those files: it isn't told to read the PR again for them.
    let events = tab.events_for(Duration::from_secs(2)).await;
    assert!(events.iter().all(|e| e.event != "pull"), "{events:?}");
    let all = store.files(LARGE).await;
    let drawn = |f: &&Kept| (1..=50_000).contains(&f.lines);
    assert!(all.iter().filter(drawn).count() > 300);
    for f in all.iter().filter(drawn) {
        assert!(f.kept > 0, "{f:?}");
        for sha in f.blobs() {
            assert!(store.blob(sha).await.is_some(), "{f:?}");
        }
    }
    assert_eq!(first(&all), first(&partial));

    // A push while nobody looks: the new files are there too.
    let last = all.iter().filter(drawn).rfind(|f| f.kept == 2).unwrap();
    let change = json!({ "changes": [{ "path": last.path, "text": "pushed\n" }] });
    let head = push(&s, &pr, change).await["head"].clone();
    store
        .until_code(LARGE, "the push", |c| {
            hex(&c.head) == head.as_str().unwrap()
        })
        .await;
    store.until_whole().await;
    assert_eq!(store.code(LARGE).await.unwrap().level, 2);
    let pushed = store.file(LARGE, &last.path).await.new.unwrap();
    until(WAIT, "the pushed file", || async {
        (store.blob(pushed).await? == b"pushed\n").then_some(())
    })
    .await;

    // Seven days later, in seconds.
    s.restart_with(|c| {
        brief(c);
        c.repo_store.whole_for = Duration::ZERO;
    })
    .await;
    store
        .until_code(LARGE, "the PR's first screen alone", |c| c.level == 1)
        .await;
    store.until_gone(pushed).await;
    for f in store.files(LARGE).await.iter().filter(|f| f.kept > 0) {
        for sha in f.blobs() {
            assert!(store.blob(sha).await.is_some(), "{f:?}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closed_prs_files_go_with_it_and_selecting_it_fetches_them_again() {
    let mut s = start_with(|c| {
        brief(c);
        c.repo_store.closed_kept_for = Duration::from_secs(3);
    })
    .await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    let pr = state_pr(&s, &b, BEHIND).await;
    let change = json!({ "changes": [{ "path": "only/here.txt", "text": "only here\n" }] });
    push(&s, &pr, change).await;
    let only = until(WAIT, "the push", || async {
        let files = store.files(BEHIND).await;
        files.iter().find(|f| f.path == "only/here.txt")?.new
    })
    .await;
    let p = until_read(&s, &b, &pr).await;
    let own = commits(&s, &b, &pr, &p).await;
    s.edit(json!({ "repo": pr.repo, "number": pr.number, "state": "closed" }))
        .await;
    until_section(&s, &b, &pr, "the prune", Value::is_null).await;
    store.until_gone(only).await;
    // Kept for its day from here on: long enough to be read again on a busy machine.
    s.restart_with(brief).await;
    let b = tomsj(&s).await;
    // The base has moved on since: a closed PR is held against where it was then.
    let moved = json!({ "repo": REPO, "branch": "main", "commits": 2 });
    s.fake("POST", "/push", moved).await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    let p = until_read(&s, &b, &pr).await;
    assert_eq!(commits(&s, &b, &pr, &p).await, own);
    assert_eq!(p["behind"], Value::Null, "a closed PR isn't behind");
    until(WAIT, "its files again", || async {
        (store.blob(only).await? == b"only here\n").then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_two_prs_share_is_kept_once_and_as_long_as_one_needs_it() {
    let s = start_with(brief).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    let (one, other) = (
        state_pr(&s, &b, TYPICAL).await,
        state_pr(&s, &b, ONE_COMMIT).await,
    );
    // More lines than anything else in either PR: it's their whole first screen.
    let same = noise(5_000, 1);
    let with = |text: &str| json!({ "changes": [{ "path": "AAA/shared.txt", "text": text }] });
    let holds = async |pr: &Pr, text: &str| {
        until(WAIT, "the shared file", || async {
            let files = store.files(pr.number).await;
            let sha = files.iter().find(|f| f.path == "AAA/shared.txt")?.new?;
            (store.blob(sha).await? == text.as_bytes()).then_some(sha)
        })
        .await
    };
    push(&s, &one, with(&same)).await;
    push(&s, &other, with(&same)).await;
    let sha = holds(&one, &same).await;
    let packed = store.read(move |c| q::blob(c, &sha)).await.unwrap();
    let packed = packed.data.expect("too small for a file of its own");
    let mark = &packed[..200];
    assert!(store.holds_bytes(mark));
    assert_eq!(holds(&other, &same).await, sha);
    // One moves on, and the file outlives its time: the other still needs it.
    push(&s, &one, with(&noise(5_000, 2))).await;
    holds(&one, &noise(5_000, 2)).await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert!(store.blob(sha).await.is_some());
    push(&s, &other, with(&noise(5_000, 3))).await;
    holds(&other, &noise(5_000, 3)).await;
    store.until_gone(sha).await;
    // The file it was in has no copy of it either.
    until(WAIT, "its bytes gone", || async {
        (!store.holds_bytes(mark)).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_large_file_is_beside_the_store_and_a_crash_halfway_is_put_right() {
    let mut s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    let pr = state_pr(&s, &b, ONE_COMMIT).await;
    until_read(&s, &b, &pr).await;
    // Of a size that takes over 100 KB compressed.
    let with = |text: &str| json!({ "changes": [{ "path": "AAA/large.txt", "text": text }] });
    let at = |text: String| {
        let store = &store;
        async move {
            until(WAIT, "the large file", || async {
                let files = store.files(ONE_COMMIT).await;
                let sha = files.iter().find(|f| f.path == "AAA/large.txt")?.new?;
                (store.blob(sha).await? == text.as_bytes()).then_some(sha)
            })
            .await
        }
    };
    // The state PRs have some of their own.
    store.until_whole().await;
    let others = store.beside();
    let beside = || -> Vec<String> {
        let mut all = store.beside();
        all.retain(|f| !others.contains(f));
        all
    };
    let (one, two) = (noise(20_000, 1), noise(20_000, 2));
    push(&s, &pr, with(&one)).await;
    let sha = at(one.clone()).await;
    let size = std::fs::metadata(store.outside(sha)).unwrap().len();
    assert!((100 << 10..one.len() as u64).contains(&size), "{size}");
    assert_eq!(beside(), [format!("{}.zst", hex(&sha))]);

    // A crash after the next one's file was in place and before its row was: the row that's read
    // is the file's. And what a crash before that left, under its temporary name.
    store.until_whole().await;
    s.stop();
    push(&s, &pr, with(&two)).await;
    let git = github(&s, REPO);
    let head = git.resolve(&format!("refs/pull/{ONE_COMMIT}/head"));
    let blob = git.resolve(&format!("{}:AAA/large.txt", head.unwrap().unwrap()));
    let next: Vec<u8> = {
        let hex = blob.unwrap().unwrap();
        let byte = |k: usize| u8::from_str_radix(&hex[2 * k..2 * k + 2], 16).unwrap();
        (0..20).map(byte).collect()
    };
    let next = Sha::try_from(next).unwrap();
    std::fs::write(store.outside(next), b"of a crash").unwrap();
    let left = store.outside(next).with_extension("0.tmp");
    std::fs::write(&left, b"half").unwrap();
    let old = std::time::SystemTime::now() - Duration::from_secs(2 * 3_600);
    let f = std::fs::File::options().write(true).open(&left).unwrap();
    f.set_modified(old).unwrap();
    assert_eq!(store.blob(next).await, None, "no row says it's there");
    s.restart_with(brief).await;
    let b = tomsj(&s).await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    assert_eq!(at(two.clone()).await, next);
    store.until_gone(sha).await;
    until(WAIT, "nothing else beside the store", || async {
        (beside() == [format!("{}.zst", hex(&next))]).then_some(())
    })
    .await;

    // A file with no row goes at a start, whatever else there's to do.
    s.stop();
    let left = store.outside([7; 20]);
    std::fs::write(&left, b"of a crash").unwrap();
    s.restart_with(ahead).await;
    until(WAIT, "the file of a crash gone", || async {
        (!left.exists()).then_some(())
    })
    .await;
    let b = tomsj(&s).await;

    // Its file lost, and the row still there: it's fetched again for whoever selects the PR.
    std::fs::remove_file(store.outside(next)).unwrap();
    assert_eq!(select(&s, &b, &pr).await, 204);
    assert_eq!(at(two).await, next);
}

#[tokio::test(flavor = "multi_thread")]
async fn over_the_ceiling_the_least_recently_selected_pr_goes_back_first() {
    let mut s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    // Each with a file of its own past its first screen, of about 400 KB on the disk.
    let first = noise(200, 9);
    let mut kept = HashMap::new();
    for (number, seed) in [(TYPICAL, 1), (ONE_COMMIT, 2)] {
        let pr = state_pr(&s, &b, number).await;
        let changes = json!([
            { "path": "AAA/first.txt", "text": first },
            { "path": "AAA/large.txt", "text": noise(48_000, seed) },
        ]);
        let head = push(&s, &pr, json!({ "changes": changes })).await["head"].clone();
        until_section(&s, &b, &pr, "the push", |p| {
            p["head"] == head && p["updating"].is_null()
        })
        .await;
        store.until_whole().await;
        // The times of selections are whole seconds.
        tokio::time::sleep(Duration::from_millis(1_100)).await;
        assert_eq!(select(&s, &b, &pr).await, 204);
        store
            .until_code(number, "the PR whole", |c| c.level == 2)
            .await;
        let large = store.file(number, "AAA/large.txt").await;
        kept.insert(number, large.new.unwrap());
    }
    quiet(&s).await;
    let used = {
        let mut used = 0;
        for id in store.stores.held().unwrap() {
            used += Store::of(&s, id).stores().await.used(id).await.unwrap();
        }
        used
    };
    let nudge = async |s: &Stack, b: &Browser| {
        let pr = state_pr(s, b, FORK).await;
        push(s, &pr, json!({})).await;
    };
    s.restart_with(|c| {
        ahead(c);
        c.repo_store.measure_every = Duration::ZERO;
        c.repo_store.max_bytes = used - (100 << 10);
    })
    .await;
    let b = tomsj(&s).await;
    nudge(&s, &b).await;
    store
        .until_code(TYPICAL, "the first selected let go of", |c| c.level == 1)
        .await;
    store.until_gone(kept[&TYPICAL]).await;
    assert_eq!(store.code(ONE_COMMIT).await.unwrap().level, 2);
    assert!(store.blob(kept[&ONE_COMMIT]).await.is_some());

    // With no room at all, every file goes, and the lists and the history stay.
    s.restart_with(|c| {
        ahead(c);
        c.repo_store.measure_every = Duration::ZERO;
        c.repo_store.max_bytes = 1;
    })
    .await;
    let b = tomsj(&s).await;
    nudge(&s, &b).await;
    until(WAIT, "every file let go of", || async {
        store.read(q::kept_code).await.is_empty().then_some(())
    })
    .await;
    until(WAIT, "nothing beside the store", || async {
        store.beside().is_empty().then_some(())
    })
    .await;
    let pr = state_pr(&s, &b, LARGE).await;
    let p = section(&s, &b, &pr).await;
    assert_eq!(listed(&s, &b, &pr, &p).await.len(), 289);
    assert_eq!(common::pulls::files(&s, &b, &pr, &p).await.len(), 332);
    let files = store.files(LARGE).await;
    assert!(files.iter().all(|f| f.kept <= 0 && f.blobs().count() > 0));
}

/// The PR's section without its code, and why.
async fn until_missing(s: &Stack, b: &Browser, pr: &Pr) -> Value {
    until_section(s, b, pr, "the missing state", |p| {
        p["missing"].is_object() && p["commits_digest"].is_string()
    })
    .await
}

/// Checks that the PR has what beghu shows without Contents: GitHub's own list of its commits, with
/// no lines, and nothing else of its code.
async fn without_contents(s: &Stack, b: &Browser, pr: &Pr, commits: usize) -> Value {
    let p = until_missing(s, b, pr).await;
    assert_eq!(p["missing"]["permission"], "Contents");
    assert_eq!((&p["behind"], &p["reading"]), (&Value::Null, &Value::Null));
    let list = listed(s, b, pr, &p).await;
    assert_eq!(list.len(), commits);
    assert_eq!(list.last().unwrap()["sha"], p["head"]);
    let lines = |c: &Value| c.get("additions").is_some() || c.get("deletions").is_some();
    assert!(!list.iter().any(lines), "{list:?}");
    assert!(!p["last_commits"].as_array().unwrap().iter().any(lines));
    p["missing"]["cause"].clone()
}

/// The owners the repo picker says still have to approve.
async fn waiting(s: &Stack, b: &Browser) -> Vec<String> {
    let (_, picker) = s.api(&mut b.clone(), "/api/repos").await;
    let of = |w: &Value| w["owner"].as_str().unwrap().to_owned();
    picker["waiting"]
        .as_array()
        .unwrap()
        .iter()
        .map(of)
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_installation_that_has_not_approved_shows_githubs_commits_until_it_does() {
    let mut s = start_with(|_| {}).await;
    withhold(&s, OWNER, &["contents"]).await;
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, LARGE).await;
    let cause = without_contents(&s, &b, &pr, 250).await;
    let page = format!(
        "/organizations/{OWNER}/settings/installations/{}",
        fixture::recorded::INSTALLATION_ID
    );
    assert_eq!(
        (&cause["who"], &cause["owner"]),
        (&json!("installation"), &json!(OWNER))
    );
    assert!(cause["url"].as_str().unwrap().ends_with(&page), "{cause}");
    assert_eq!(waiting(&s, &b).await, [OWNER]);
    // Another installation's PRs have their code.
    let web = open_prs(&s, &b, "repo:acme/web").await.remove(0);
    let p = until_read(&s, &b, &web).await;
    assert_eq!(p["missing"], Value::Null);
    let git = calls(&s).await;
    quiet(&s).await;
    let store = Store::of(&s, REPO_ID);
    assert!(store.read(q::commit_graph).await.is_empty());

    // Approved: open tabs hear of it, and it's all caught up.
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    grant(&s, OWNER, &["contents"]).await;
    let told = tab.event_within(Duration::from_secs_f64(WAIT)).await;
    assert_eq!(told.unwrap().event, "reset");
    let p = section(&s, &b, &pr).await;
    assert_eq!(p["missing"], Value::Null, "{p}");
    until_section(&s, &b, &pr, "its code", |p| p["behind"].is_i64()).await;
    let p = until_read(&s, &b, &pr).await;
    assert_eq!(listed(&s, &b, &pr, &p).await.len(), 289);
    store.until_whole().await;
    assert!(calls(&s).await["GIT fetch"] > git["GIT fetch"]);
    assert!(waiting(&s, &b).await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn while_the_code_is_first_read_the_pr_says_so() {
    let s = start_with(|_| {}).await;
    let slow = json!({ "endpoint": "/*/*/git-upload-pack", "ms": 1_500, "count": 1_000 });
    s.fake("POST", "/faults/latency", slow).await;
    let mut s = s;
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let p = until_section(&s, &b, &pr, "the first read", |p| p["reading"] == "repo").await;
    assert_eq!((&p["missing"], &p["behind"]), (&Value::Null, &Value::Null));
    assert_eq!(p["files"], 7, "its file list is there");
    let p = until_section(&s, &b, &pr, "the code", |p| p["reading"].is_null()).await;
    assert!(p["behind"].is_i64(), "{p}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_app_that_does_not_ask_is_said_to_be_the_servers_own() {
    let mut s = start_with(|_| {}).await;
    s.fake("PUT", "/grants", json!({ "withhold": ["contents"] }))
        .await;
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    let cause = without_contents(&s, &b, &pr, 2).await;
    assert_eq!(cause, json!({ "who": "app" }));
    // No owner has anything to approve.
    assert!(waiting(&s, &b).await.is_empty());
    // The App asks from now on, and only the owners who approve get it.
    s.fake(
        "PUT",
        "/grants",
        json!({ "login": OWNER, "pending": ["contents"] }),
    )
    .await;
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    // Until GitHub has said so, it's as it was before the start.
    until_section(&s, &b, &pr, "the owner to ask", |p| {
        p["missing"]["cause"]["who"] == "installation"
    })
    .await;
    until(WAIT, "the owner who has to approve", || async {
        (waiting(&s, &b).await == [OWNER]).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn contents_withdrawn_takes_the_code_with_it() {
    let s = start_with(|c| {
        ahead(c);
        c.repo_store.warm_every = Duration::from_millis(300);
    })
    .await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    let pr = state_pr(&s, &b, LARGE).await;
    // A file beside the store too.
    let large = json!({ "changes": [{ "path": "AAA/large.txt", "text": noise(20_000, 1) }] });
    push(&s, &state_pr(&s, &b, ONE_COMMIT).await, large).await;
    until(WAIT, "the large file", || async {
        (!store.beside().is_empty()).then_some(())
    })
    .await;
    store.until_whole().await;
    quiet_git(&s).await;
    assert!(store.frames() > 50, "{}", store.frames());
    let list = commits_at(&pr, &section(&s, &b, &pr).await);
    assert_eq!(s.api(&mut b.clone(), &list).await.0, 200);
    let mut tab = s.stream(&b).await;
    tab.reset().await;

    // Whoever runs this beghu takes it from their App, and GitHub says nothing of it. Nothing is
    // read meanwhile either: what keeps git's connection notices.
    s.fake("PUT", "/grants", json!({ "withhold": ["contents"] }))
        .await;
    // The tab reads only when it's told, and that's enough for what's missing and GitHub's list.
    loop {
        let ev = tab.event_within(Duration::from_secs_f64(WAIT)).await;
        if ev.expect("the tab told").event != "reset" {
            continue;
        }
        let p = section(&s, &b, &pr).await;
        if p["missing"].is_object() && p["commits_digest"].is_string() {
            break;
        }
    }
    assert_eq!(
        s.api(&mut b.clone(), &list).await.0,
        404,
        "the history's list"
    );
    let cause = without_contents(&s, &b, &pr, 250).await;
    assert_eq!(cause["who"], "app");
    until(WAIT, "the code tables empty", || async {
        let held = store.read(q::holds_code).await;
        let sides = store.read(|c| q::sides(c, LARGE)).await;
        (!held && sides.is_empty()).then_some(())
    })
    .await;
    store.until_erased().await;
    // A push meanwhile is read as GitHub's API has it.
    let head = push(&s, &pr, json!({})).await["head"].clone();
    until_section(&s, &b, &pr, "the push", |p| {
        p["head"] == head && p["updating"].is_null()
    })
    .await;
    without_contents(&s, &b, &pr, 250).await;
    assert!(!store.read(q::holds_code).await);

    // And back.
    grant(&s, OWNER, &["contents"]).await;
    until_section(&s, &b, &pr, "the history again", |p| {
        p["commits"] == 290 && p["behind"].is_i64()
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_a_reader_kept_of_withdrawn_code_goes_at_the_next_start() {
    let mut s = start_with(|c| {
        ahead(c);
        c.repo_store.warm_every = Duration::from_millis(300);
        c.repo_store.retry_waits = vec![Duration::ZERO];
    })
    .await;
    tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    quiet_git(&s).await;
    // Someone reads the store all along, so its log can't be emptied.
    let reader = Connection::open_with_flags(&store.db, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let reading = reader.unchecked_transaction().unwrap();
    assert!(q::holds_code(&reading).unwrap());
    let _tab = s.stream(&s.sign_in("tomsj").await).await;
    s.fake("PUT", "/grants", json!({ "withhold": ["contents"] }))
        .await;
    until(WAIT, "the rows gone", || async {
        let sides = store.read(|c| q::sides(c, LARGE)).await;
        sides.is_empty().then_some(())
    })
    .await;
    s.stop();
    assert!(store.frames() > 0);
    drop(reading);
    drop(reader);
    s.restart_with(ahead).await;
    store.until_erased().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_uninstall_or_a_suspension_deletes_the_code_at_once() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, ONE_COMMIT).await;
    let large = json!({ "changes": [{ "path": "AAA/large.txt", "text": noise(20_000, 1) }] });
    push(&s, &pr, large).await;
    let store = Store::of(&s, REPO_ID);
    until(WAIT, "the large file", || async {
        (!store.beside().is_empty()).then_some(())
    })
    .await;
    store.until_whole().await;
    quiet(&s).await;
    let ids = store.stores().await.held().unwrap();
    let others: Vec<i64> = ids.into_iter().filter(|id| *id != REPO_ID).collect();
    assert!(others.len() > 5, "{others:?}");

    // The accounts can't be asked what they still see, so they go on syncing the repo.
    fail(
        &s,
        json!({ "endpoint": "GET /user/installations", "status": 502, "count": 1_000 }),
    )
    .await;
    s.fake("POST", "/suspend", json!({ "login": OWNER })).await;
    store.until_erased().await;
    assert!(store.db.exists());
    let p = section(&s, &b, &pr).await;
    assert_eq!(p["behind"], Value::Null, "{p}");
    s.fake("POST", "/unsuspend", json!({ "login": OWNER }))
        .await;
    until_section(&s, &b, &pr, "the history again", |p| p["behind"].is_i64()).await;

    // They can, so nobody syncs acme's any more.
    s.fake("DELETE", "/faults", json!({})).await;
    s.fake("POST", "/uninstall", json!({ "login": "acme" }))
        .await;
    for id in others {
        Store::of(&s, id).until_deleted().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_repo_taken_out_of_the_installation_keeps_nothing_of_a_fetch_under_way() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, ONE_COMMIT).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    quiet(&s).await;
    // The accounts can't be asked what they still see, so they go on syncing the repo.
    fail(
        &s,
        json!({ "endpoint": "GET /user/installations", "status": 502, "count": 1_000 }),
    )
    .await;
    let slow = json!({ "endpoint": "/*/*/git-upload-pack", "ms": 1_500, "count": 1_000 });
    s.fake("POST", "/faults/latency", slow).await;
    let before = calls(&s).await["GIT fetch"];
    push(&s, &pr, json!({})).await;
    until(WAIT, "a fetch under way", || async {
        (calls(&s).await["GIT fetch"] > before).then_some(())
    })
    .await;

    // The installation still grants Contents, for the repos it has left.
    let removed = json!({
        "action": "removed",
        "installation": { "id": 41_000_001 },
        "repositories_removed": [{ "id": REPO_ID, "full_name": REPO }],
        "sender": { "id": 1, "login": "someone" },
    });
    let status = s
        .deliver("installation_repositories", "taken-out", &removed)
        .await;
    assert!(status < 300, "{status}");
    store.until_erased().await;
    // Longer than what was under way took.
    quiet_git(&s).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(!store.read(q::holds_code).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_repo_nobody_syncs_has_no_store() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    quiet(&s).await;
    let (_, picker) = s.api(&mut b.clone(), "/api/repos").await;
    let picked = picker["repos"].as_array().unwrap().iter();
    let keep: Vec<i64> = picked
        .filter(|r| r["synced"] == true)
        .map(|r| r["id"].as_i64().unwrap())
        .filter(|id| *id != REPO_ID)
        .collect();
    let res = s
        .api_write(&b, reqwest::Method::PUT, "/api/repos")
        .json(&json!({ "repos": keep }))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success(), "{}", res.status());
    store.until_deleted().await;

    // GitHub tells of a push to it all the same.
    let moved = json!({ "repo": REPO, "branch": "main", "commits": 1 });
    s.fake("POST", "/push", moved).await;
    quiet(&s).await;
    store.until_deleted().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_history_too_long_for_one_answer_comes_in_parts_and_a_start_goes_on_with_it() {
    let small = |c: &mut beghu_server::Config| {
        ahead(c);
        c.repo_store.git_memory = 256 << 10;
    };
    let mut s = start_with(ahead).await;
    s.stop();
    std::fs::remove_dir_all(s.data.join("repos")).ok();
    let slow = json!({ "endpoint": format!("/{REPO}.git/git-upload-pack"), "ms": 250 });
    s.fake("POST", "/faults/latency", slow).await;
    s.restart_with(small).await;
    tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    let first = until(3.0 * WAIT, "a part of the history", || async {
        let commits = store.read(q::commit_graph).await.len();
        (commits > 0).then_some(commits)
    })
    .await;
    s.stop();
    let none = Connection::open_with_flags(&store.db, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert!(q::branches(&none).unwrap().is_empty(), "it isn't whole");
    drop(none);
    s.fake("DELETE", "/faults", json!({})).await;
    s.restart_with(small).await;
    tomsj(&s).await;
    until(3.0 * WAIT, "the rest of the history", || async {
        let branches = store.read(q::branches).await;
        (!branches.is_empty()).then_some(())
    })
    .await;
    assert!(store.read(q::commit_graph).await.len() > first);
    // Its files take more than that.
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    store.until_whole().await;
    for (number, base) in [(LARGE, "main"), (BEHIND, "main"), (FORK, "open")] {
        let pr = state_pr(&s, &b, number).await;
        as_git_has_it(&s, &b, Some(&store), &pr, base).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_history_longer_than_beghu_keeps_leaves_prs_with_githubs_commits() {
    let short = |c: &mut beghu_server::Config| {
        ahead(c);
        c.repo_store.longest_history = 100;
    };
    let mut s = start_with(ahead).await;
    s.stop();
    std::fs::remove_dir_all(s.data.join("repos")).ok();
    s.restart_with(short).await;
    let b = tomsj(&s).await;
    let store = Store::of(&s, REPO_ID);
    let pr = state_pr(&s, &b, LARGE).await;
    let githubs = |head: Option<Value>| {
        let (s, b, pr) = (&s, &b, &pr);
        async move {
            let p = until_section(s, b, pr, "GitHub's own list", |p| {
                p["commits_digest"].is_string()
                    && p["reading"].is_null()
                    && head.as_ref().is_none_or(|h| p["head"] == *h)
                    && p["last_commits"][0]["sha"] == p["head"]
            })
            .await;
            assert_eq!(p["behind"], Value::Null);
            assert_eq!(listed(s, b, pr, &p).await.len(), 250);
        }
    };
    githubs(None).await;
    quiet(&s).await;
    assert!(store.read(q::commit_graph).await.is_empty());
    // Nothing asks git for it again: not a push, and not another start.
    let before = calls(&s).await["GIT fetch"];
    let head = push(&s, &pr, json!({})).await["head"].clone();
    githubs(Some(head)).await;
    quiet(&s).await;
    assert_eq!(calls(&s).await["GIT fetch"], before);
    s.restart_with(short).await;
    tomsj(&s).await;
    quiet(&s).await;
    assert_eq!(calls(&s).await["GIT fetch"], before);
    // A beghu that keeps longer ones reads it.
    s.restart_with(ahead).await;
    let b = tomsj(&s).await;
    store.until_whole().await;
    as_git_has_it(&s, &b, Some(&store), &pr, "main").await;
}

/// As [`quiet`], where git's connection is kept warm all along.
async fn quiet_git(s: &Stack) {
    let fetched = || async { calls(s).await["GIT fetch"] };
    let mut last = fetched().await;
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let now = fetched().await;
        if now == last {
            return;
        }
        last = now;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_without_the_repo_gets_nothing_of_its_code() {
    let s = start_with(ahead).await;
    let owner = tomsj(&s).await;
    let member = s.sign_in("ilze-k").await;
    let pr = open_prs(&s, &member, "repo:acme/web").await.remove(0);
    let p = until_read(&s, &owner, &pr).await;
    let list = commits_at(&pr, &p);
    assert_eq!(s.api(&mut member.clone(), &list).await.0, 200);
    let none = json!({ "login": "ilze-k", "repo": pr.repo, "role": null });
    s.fake("PUT", "/permissions", none).await;
    let member = s.sign_in("ilze-k").await;
    until(WAIT, "the repo gone for them", || async {
        let (status, _) = s.api(&mut member.clone(), &list).await;
        (status == 404).then_some(())
    })
    .await;
    assert_eq!(s.api(&mut owner.clone(), &list).await.0, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_stream_and_a_connection_githubs_ends_cost_no_attempt() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, TYPICAL).await;
    Store::of(&s, REPO_ID).until_whole().await;
    quiet(&s).await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    quiet(&s).await;
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    s.fake("PUT", "/git", json!({ "refuse": 4, "goaway": true }))
        .await;
    let head = push(&s, &pr, json!({})).await["head"].clone();
    let p = until_section(&s, &b, &pr, "the push", |p| {
        p["head"] == head && p["updating"].is_null()
    })
    .await;
    assert_eq!(p["commits"], 3);
    let state = s.fake("GET", "/state", Value::Null).await;
    assert_eq!(state["git"]["refusing"], 0, "they were refused");
    let events = tab.events_for(Duration::from_secs(1)).await;
    assert!(events.iter().any(|e| e.event == "pull"), "{events:?}");
    assert!(events.iter().all(|e| e.event != "fetch"), "{events:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn git_that_fails_is_tried_again_and_after_five_the_commits_are_githubs() {
    let s = start_with(ahead).await;
    let b = tomsj(&s).await;
    let pr = state_pr(&s, &b, LARGE).await;
    let store = Store::of(&s, REPO_ID);
    store.until_whole().await;
    // While it's looked at, whoever does hears of each wait.
    assert_eq!(select(&s, &b, &pr).await, 204);
    store
        .until_code(LARGE, "the PR whole", |c| c.level == 2)
        .await;
    quiet(&s).await;
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    let failing = |n: u32| json!({ "endpoint": "/*/*/git-upload-pack", "status": 502, "count": n });
    fail(&s, failing(2)).await;
    push(&s, &pr, json!({})).await;
    for attempt in 2..=3 {
        assert_eq!(told(&mut tab, "fetch", &pr).await["attempt"], attempt);
    }
    until_section(&s, &b, &pr, "the push", |p| {
        p["commits"] == 290 && p["updating"].is_null()
    })
    .await;
    quiet(&s).await;

    fail(&s, failing(1_000)).await;
    let mut tab = s.stream(&b).await;
    tab.reset().await;
    let head = push(&s, &pr, json!({})).await["head"].clone();
    for attempt in 2..=5 {
        assert_eq!(told(&mut tab, "fetch", &pr).await["attempt"], attempt);
    }
    let last = told(&mut tab, "fetch", &pr).await;
    assert_eq!(last["wait"], Value::Null, "it gave up: {last}");
    // GitHub's own list of its commits comes then. A tab forgets failures at a push: it hears that
    // one again.
    told(&mut tab, "pull", &pr).await;
    let still = told(&mut tab, "fetch", &pr).await;
    assert_eq!(still["wait"], Value::Null, "it's still given up: {still}");
    let p = until_section(&s, &b, &pr, "GitHub's own list", |p| {
        p["last_commits"][0]["sha"] == head
    })
    .await;
    let list = listed(&s, &b, &pr, &p).await;
    assert_eq!((list.len(), &list[249]["sha"]), (250, &head));

    // Git is back, and so is the rest once the PR is selected.
    s.fake("DELETE", "/faults", json!({})).await;
    assert_eq!(select(&s, &b, &pr).await, 204);
    until_section(&s, &b, &pr, "the history's list", |p| {
        p["head"] == head && p["commits"] == 291
    })
    .await;
    let p = until_read(&s, &b, &pr).await;
    assert_eq!(listed(&s, &b, &pr, &p).await.len(), 291);
}
