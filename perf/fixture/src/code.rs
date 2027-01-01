//! The code of the fixture's PRs: real code, from beghu's own merged PRs.
//!
//! Each fixture repo's `main` stands at an earlier point of beghu's history, and its PRs are the
//! merged PRs that apply cleanly there ([`POINTS`]), each remade as commits by the fixture's
//! authors, with the fixture's dates and messages, over the trees the merge gives. The points and
//! the PRs are a committed list of SHAs, so the fixture stays the same as beghu's history grows.
//!
//! [`build`] writes, beside a fixture's mirror ([`dir`]), one bare repo per fixture repo
//! (`<owner>/<name>.git`), whose content is this clone's (`objects/info/alternates`), and
//! `pulls.json` ([`Pulls`]): each PR's base, commits and files, counted by git once per merged PR
//! and point. Fake GitHub serves them. A PR's head SHA goes in the mirror's row.
//!
//! It needs the whole history: a shallow clone fails, saying what to run.

use crate::colours;
use crate::git::{Edit, File, NewCommit, Parent, Repo, clone_objects};
use crate::kinds::{self, Change};
use crate::state::{Code, STATE_PRS, StatePr};
use crate::{git, recorded};
use mirror_db::q;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::collections::btree_map::Entry;
use std::path::{Path, PathBuf};

/// beghu's merged PRs the fixture is made of: `(number, the commit it branched from, its head)`.
const MERGED: &[(u32, &str, &str)] = &[
    (
        119,
        "a37a7ae4247fd31e2ed4da6789242a9232417344",
        "7b5484465347d8584fbeb2c1f4b1346bcbb87c66",
    ),
    (
        120,
        "a37a7ae4247fd31e2ed4da6789242a9232417344",
        "b9241b13d470a13b717c8f1c60ca9424a1959f85",
    ),
    (
        121,
        "11898afb386796a840e982c64fe52ad37a5b55f2",
        "2c3ffb58ea03b9273dc0b6494e550a83ce155671",
    ),
    (
        122,
        "11898afb386796a840e982c64fe52ad37a5b55f2",
        "a923046358c801e5893fb63f9f5b06af8fe23346",
    ),
    (
        123,
        "cb2a1426895d8dc4a85a7a017ba57f53c6f6f55d",
        "f72e9817376b9790bccc81ddf988c299cfdd3937",
    ),
    (
        124,
        "cf25c1998e69a51c255485a066127fe0ecbd29a9",
        "adc2e91220eec39fd9ccd8fb779c999b5251bf68",
    ),
    (
        125,
        "98b717f93428ac8623d7c814fd5a100b03003311",
        "2f08fb2446c09cf984c483c50eca16bf48894cf5",
    ),
    (
        126,
        "1988e34c41ebdb0b9ebbc485c645627bf505eb72",
        "56aa32e697a1abfbbcc26c3b4f53eab53161ad5b",
    ),
    (
        127,
        "4111f79487bc06c9ebcf5b53446162d23f31ad1e",
        "c0d2f3c743617f3af04b41d76576e63ee056c51c",
    ),
    (
        128,
        "1988e34c41ebdb0b9ebbc485c645627bf505eb72",
        "441d5f582f5b42f0380e11076c1eb12f3b548b88",
    ),
    (
        130,
        "4e52c4cc06478f6008565f2132b2d5ffd75d4903",
        "5c6ceb549ab51c8dfb271c703d555e381517a475",
    ),
    (
        131,
        "ff20398522381878a0ef73a1c608a7057721e22f",
        "a014a4bf4c7b77e2e91a138a5a09ebdfa128be22",
    ),
    (
        133,
        "93732441a920c0edc8e0149b83d2cd8d42c0c0e0",
        "bda3c397deba566f38f991cefa9930be0d9f66f8",
    ),
    (
        135,
        "ecbcd69525e3dcfb870642e8664360437ca79e94",
        "13b73678dedcbefa926959dfa5a27466c8de6f6b",
    ),
    (
        137,
        "f9f1d59521bd867116fe96b34f6071d67092fd23",
        "ce0cb154e01a59b882c465ae0f7127c03881ff59",
    ),
    (
        138,
        "aba7a01205f8175fb050cb86356bffde3a577d47",
        "2121d66c606c838e787c227b5024d272ca874c9f",
    ),
    (
        139,
        "ecbcd69525e3dcfb870642e8664360437ca79e94",
        "fcd16d832daea2772cf03ff05d3d1558495f2b17",
    ),
    (
        140,
        "aba7a01205f8175fb050cb86356bffde3a577d47",
        "1c10ca5f7bcb0dbb8fff4756830f3d3da84e6f5f",
    ),
    (
        141,
        "5e975b2c428b1b50706981eb124d84b76a8e811d",
        "bec46240553917251f3e89d99964d1ce29a2e7b8",
    ),
    (
        153,
        "bd265fe842e4a250707bd4dbfc1db3cdcb6a51a4",
        "d0250ab52ffe03ec26f25a30b8880a570c8566bc",
    ),
    (
        154,
        "a496b5cdf4efbd1df0d1aeba090e0154c0ca1d0d",
        "13a56092d7cc5e8ec58f46d57620ad37f015415b",
    ),
    (
        157,
        "775b0bcfc652f92b792ff2067a65e38e15b6a338",
        "2424825be9a66620eea88f4aa5bca8fbe2a17832",
    ),
    (
        164,
        "21f72a82d850c4336aa555ad914f1de39afa7005",
        "1d5ad36f671d2a233ad93d781065b31466ed7fe8",
    ),
    (
        197,
        "39e94cf24c82a83de85745d8f6f1d90d1891b997",
        "04db8751cf6ef0e04736ff63aeba42dd165ecbb3",
    ),
    (
        201,
        "5924304bf0b24c44d706bedbd1603eef919f86ba",
        "8eb13aabb456d7caad421599eb496f964200b768",
    ),
    (
        210,
        "1054c44071e27d6c58e4957a54ba9eaec814540c",
        "1b01327e7e1abfb5f48ca5426cad91bbbaed2ec1",
    ),
    (
        212,
        "fae538c8676af5f2056493299f474896c391603e",
        "9870b8c214fec1c83a2911226f065db9c29cfa2d",
    ),
    (
        218,
        "8b3393905540733527d771a3f722d804fc4d1844",
        "6dd9c0734809ed9d7b5889eb330415982ace044e",
    ),
    (
        222,
        "4a5642255fc222161512892c2c604be4dbb0e3b1",
        "c8b4d4e5a79884f454d6dd7757377ca46e823fa7",
    ),
    (
        223,
        "4a5642255fc222161512892c2c604be4dbb0e3b1",
        "c6f1d0c61ea3019ddcec77a1344a86b75b371502",
    ),
];

/// Each acme repo, where its `main` stands in beghu's history, and the PRs of [`MERGED`] that
/// apply cleanly there without conflict or loss (tried at every point: these ten have the most).
const POINTS: &[(&str, &str, &[u32])] = &[
    (
        "web",
        "c7927aa46b284b4d2ec33e406f89aa89adcbca89",
        &[
            212, 164, 157, 141, 139, 135, 138, 137, 133, 131, 128, 127, 120, 125, 124, 123, 122,
        ],
    ),
    (
        "api",
        "11898afb386796a840e982c64fe52ad37a5b55f2",
        &[
            212, 164, 157, 141, 139, 135, 138, 137, 133, 131, 128, 127, 120, 125, 124, 122, 121,
        ],
    ),
    (
        "mobile",
        "cb2a1426895d8dc4a85a7a017ba57f53c6f6f55d",
        &[
            212, 164, 157, 141, 139, 135, 138, 137, 133, 131, 128, 127, 120, 125, 124, 123,
        ],
    ),
    (
        "infra",
        "cf25c1998e69a51c255485a066127fe0ecbd29a9",
        &[
            212, 164, 157, 141, 139, 135, 138, 137, 133, 131, 128, 127, 120, 125, 124,
        ],
    ),
    (
        "docs",
        "98b717f93428ac8623d7c814fd5a100b03003311",
        &[
            212, 164, 157, 141, 139, 135, 138, 137, 133, 131, 128, 127, 120, 125,
        ],
    ),
    (
        "design",
        "7569877b5bc496faf472addc868a5fee749d9055",
        &[
            212, 164, 157, 141, 139, 135, 138, 137, 133, 131, 128, 126, 127, 120,
        ],
    ),
    (
        "sync",
        "ba8269326d4babd95dab1d50a9e71a1fab529f5f",
        &[
            212, 164, 157, 154, 153, 141, 139, 135, 138, 137, 133, 131, 130, 128,
        ],
    ),
    (
        "cli",
        "4e52c4cc06478f6008565f2132b2d5ffd75d4903",
        &[
            212, 164, 157, 154, 153, 141, 139, 135, 138, 137, 133, 131, 130,
        ],
    ),
    (
        "billing",
        "aba7a01205f8175fb050cb86356bffde3a577d47",
        &[
            223, 212, 210, 197, 164, 157, 154, 153, 140, 141, 139, 135, 138,
        ],
    ),
    (
        "ops",
        "a37a7ae4247fd31e2ed4da6789242a9232417344",
        &[
            212, 164, 157, 141, 139, 135, 138, 137, 133, 131, 128, 120, 122, 119,
        ],
    ),
];

/// The PR past 100 files: one fixture PR in [`LARGE_ONE_IN`] is made of it, so that large PRs are
/// as rare as they are on GitHub.
const LARGE: u32 = 138;
const LARGE_ONE_IN: u64 = 200;

/// `AdvanGrid/beghu`'s `main`: what PR 191 merged into. Its other PRs branched where PR 191 did.
const BEGHU_MAIN: &str = "82790b6eccb036399dff660942e2f84e95c08437";
const BEGHU_POINT: &str = "39e94cf24c82a83de85745d8f6f1d90d1891b997";
const BEGHU_PRS: &[u32] = &[223, 212, 210, 201, 197];
/// PR 191's last commit.
const PR_191: &str = "41a21f65a57474ee97bdd4350d52ab4f89056a11";
/// `AdvanGrid/beghu`'s `open`, the base of the state PRs that need no other: PR 191's merge.
const BEGHU_OPEN: &str = "8b3393905540733527d771a3f722d804fc4d1844";

/// The newcomer's PR, which only Fake GitHub's truth has (their repo isn't in the mirror).
pub const NEWCOMER_REPO: (&str, &str) = ("newcomer", "notes");
pub const NEWCOMER_PR: i64 = 3_950_000_007;

/// The commits after a PR's first, which says the PR's title.
const MESSAGES: [&str; 6] = [
    "Cover it with a test",
    "Handle the empty case",
    "Tidy up after review\n\nThe names now say what they hold, and the two checks are one.",
    "Keep the old behaviour behind the flag",
    "Fix the lint",
    "Say why in a comment\n\nThe next reader would have asked the same thing.",
];

/// Every PR's code, as Fake GitHub's truth takes it in.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Pulls {
    /// The file lists, each shared by the PRs made of one merged PR at one point.
    pub diffs: Vec<Vec<File>>,
    pub pulls: Vec<Pull>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Pull {
    /// The PR's item id.
    pub issue: i64,
    /// Its place in [`Pulls::diffs`].
    pub diff: usize,
    /// The commit it branched from, which its base branch was at.
    pub base: String,
    /// Oldest first; the last is its head.
    pub commits: Vec<Commit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Commit {
    pub sha: String,
    pub message: String,
    pub at: i64,
}

/// Where the code of the fixture mirror at `mirror` is.
pub fn dir(mirror: &Path) -> PathBuf {
    mirror.with_extension("code")
}

/// The bare repo of `owner/name` in a fixture's code directory.
pub fn repo(dir: &Path, owner: &str, name: &str) -> Repo {
    Repo::at(&dir.join(owner).join(format!("{name}.git")))
}

/// The PRs' code in `dir`.
pub fn pulls(dir: &Path) -> std::io::Result<Pulls> {
    let bytes = std::fs::read(dir.join("pulls.json"))?;
    serde_json::from_slice(&bytes).map_err(std::io::Error::other)
}

/// A PR to make code for.
struct Pr {
    id: i64,
    number: i64,
    title: String,
    author: String,
    created: i64,
    code: Source,
}

enum Source {
    /// A merged PR at a point, as this many commits (or as many as it has files).
    Merged {
        pr: u32,
        point: &'static str,
        commits: usize,
    },
    /// Commits of beghu's own.
    Real {
        base: &'static str,
        head: String,
    },
    Files {
        point: &'static str,
        count: usize,
    },
    /// Files over a base branch of the PR's own, which has them as they were.
    Based {
        point: &'static str,
        base_ref: &'static str,
        change: Change,
    },
}

/// A repo to make: its refs besides its PRs', and its PRs.
struct Plan {
    owner: String,
    name: String,
    heads: Vec<(&'static str, &'static str)>,
    prs: Vec<Pr>,
}

/// Writes the code of every PR in the fixture being generated on `tx` into `dir`, and sets the
/// PRs' head SHAs in the mirror.
pub fn build(tx: &Connection, dir: &Path) -> Result<(), mirror_db::Error> {
    let other = |e: String| mirror_db::Error::from(std::io::Error::other(e));
    let plans = plan(tx)?;
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir)?;
    let made = make(plans, dir).map_err(other)?;
    for p in &made.pulls {
        if let Some(c) = p.commits.last() {
            // No row for the newcomer's: the truth's own.
            q::set_head_sha(tx, p.issue, &c.sha)?;
        }
    }
    let json = serde_json::to_vec(&made).map_err(std::io::Error::other)?;
    std::fs::write(dir.join("pulls.json"), json)?;
    Ok(())
}

/// Points the repos in `dir` at this clone, which may have moved since they were made.
pub fn refresh(dir: &Path) -> std::io::Result<()> {
    let clone = clone_objects().map_err(std::io::Error::other)?;
    for owner in std::fs::read_dir(dir)? {
        let owner = owner?.path();
        if !owner.is_dir() {
            continue;
        }
        for repo in std::fs::read_dir(owner)? {
            Repo::at(&repo?.path())
                .set_alternates(std::slice::from_ref(&clone))
                .map_err(std::io::Error::other)?;
        }
    }
    Ok(())
}

fn point_of(repo: &str) -> &'static (&'static str, &'static str, &'static [u32]) {
    POINTS
        .iter()
        .find(|(name, _, _)| *name == repo)
        .unwrap_or(&POINTS[0])
}

/// The merged PR fixture PR `id` is made of, from `prs`.
fn pick(id: i64, prs: &[u32]) -> u32 {
    let r = crate::splitmix(id as u64);
    let small: Vec<u32> = prs.iter().copied().filter(|n| *n != LARGE).collect();
    if small.len() < prs.len() && r.is_multiple_of(LARGE_ONE_IN) {
        return LARGE;
    }
    small[(r / LARGE_ONE_IN) as usize % small.len()]
}

fn plan(tx: &Connection) -> rusqlite::Result<Vec<Plan>> {
    let logins: BTreeMap<i64, String> = q::dump_users(tx)?
        .into_iter()
        .map(|u| (u.id, u.login))
        .collect();
    let mut by_repo: BTreeMap<i64, Vec<Pr>> = BTreeMap::new();
    let repos = q::dump_repos(tx)?;
    let recorded: BTreeMap<i64, String> = recorded::versions()
        .iter()
        .filter(|v| v.version == 1)
        .map(|v| (i64::from(v.number), v.head_sha().to_owned()))
        .collect();
    for i in q::dump_items(tx)? {
        if i.kind != "pr" || i.is_stub != 0 {
            continue;
        }
        let commits = 1 + i.id.rem_euclid(4) as usize;
        let code = if i.repo_id != recorded::REPO_ID {
            let name = repos
                .iter()
                .find(|r| r.id == i.repo_id)
                .map_or("", |r| r.name.as_str());
            let (_, point, prs) = point_of(name);
            Source::Merged {
                pr: pick(i.id, prs),
                point,
                commits,
            }
        } else if let Some(head) = recorded.get(&i.number) {
            Source::Real {
                base: BEGHU_POINT,
                head: head.clone(),
            }
        } else if let Some(s) = STATE_PRS.iter().find(|s| s.number == i.number) {
            match s.code {
                Code::Pr191 => Source::Real {
                    base: BEGHU_MAIN,
                    head: PR_191.into(),
                },
                Code::Merged { pr, commits } => Source::Merged {
                    pr,
                    point: BEGHU_OPEN,
                    commits,
                },
                Code::Old { pr, commits } => Source::Merged {
                    pr,
                    point: BEGHU_POINT,
                    commits,
                },
                Code::Files(count) => Source::Files {
                    point: BEGHU_OPEN,
                    count,
                },
                Code::Kinds => based(s, kinds::kinds([BEGHU_POINT, BEGHU_MAIN])),
                Code::Huge => based(s, kinds::huge()),
                Code::Languages => based(s, colours::languages()),
                Code::Sizes => based(s, colours::sizes()),
                Code::Slow => based(s, colours::slow()),
                Code::ManySlow => based(s, colours::many_slow()),
            }
        } else {
            Source::Merged {
                pr: pick(i.id, BEGHU_PRS),
                point: BEGHU_POINT,
                commits,
            }
        };
        by_repo.entry(i.repo_id).or_default().push(Pr {
            id: i.id,
            number: i.number,
            title: i.title,
            author: i
                .author_id
                .and_then(|a| logins.get(&a).cloned())
                .unwrap_or_else(|| "ghost".into()),
            created: i.created_at.unwrap_or(crate::FIXTURE_NOW),
            code,
        });
    }
    let mut plans: Vec<Plan> = repos
        .into_iter()
        .filter(|r| r.installation_id.is_some())
        .map(|r| Plan {
            heads: if r.id == recorded::REPO_ID {
                vec![("main", BEGHU_MAIN), ("open", BEGHU_OPEN)]
            } else {
                vec![("main", point_of(&r.name).1)]
            },
            prs: by_repo.remove(&r.id).unwrap_or_default(),
            owner: r.owner,
            name: r.name,
        })
        .collect();
    let (_, point, prs) = &POINTS[0];
    plans.push(Plan {
        owner: NEWCOMER_REPO.0.into(),
        name: NEWCOMER_REPO.1.into(),
        heads: vec![("main", point)],
        prs: vec![Pr {
            id: NEWCOMER_PR,
            number: 8,
            title: "Add a notes index page".into(),
            author: NEWCOMER_REPO.0.into(),
            created: crate::FIXTURE_NOW - 33 * crate::DAY,
            code: Source::Merged {
                pr: pick(NEWCOMER_PR, prs),
                point,
                commits: 2,
            },
        }],
    });
    Ok(plans)
}

/// A state PR's files over a base of its own.
fn based(s: &StatePr, change: Change) -> Source {
    Source::Based {
        point: BEGHU_OPEN,
        base_ref: s.base_ref,
        change,
    }
}

fn make(plans: Vec<Plan>, dir: &Path) -> git::Result<Pulls> {
    let mut needed: Vec<&str> = vec![BEGHU_MAIN, BEGHU_POINT, BEGHU_OPEN, PR_191];
    needed.extend(MERGED.iter().flat_map(|(_, base, head)| [*base, *head]));
    needed.extend(POINTS.iter().map(|p| p.1));
    git::check_clone(&needed)?;
    let clone = clone_objects()?;
    // A repo's PRs are made by a few git processes, one after another: the repos take turns on
    // the cores.
    let made: Vec<git::Result<Pulls>> = std::thread::scope(|s| {
        let running: Vec<_> = plans
            .iter()
            .map(|p| {
                let clone = clone.clone();
                s.spawn(move || make_repo(p, dir, clone))
            })
            .collect();
        running
            .into_iter()
            .map(|t| {
                t.join()
                    .unwrap_or_else(|_| Err("a repo's code panicked".into()))
            })
            .collect()
    });
    let mut all = Pulls::default();
    for part in made {
        let mut part = part?;
        let first = all.diffs.len();
        for p in &mut part.pulls {
            p.diff += first;
        }
        all.diffs.append(&mut part.diffs);
        all.pulls.append(&mut part.pulls);
    }
    Ok(all)
}

/// What a merged PR changes at a point: its place among the repo's file lists, and its edits.
struct Applied {
    diff: usize,
    edits: Vec<Edit>,
}

fn make_repo(plan: &Plan, dir: &Path, clone: PathBuf) -> git::Result<Pulls> {
    let at = dir.join(&plan.owner).join(format!("{}.git", plan.name));
    let repo = Repo::create(&at, &[clone])?;
    let mut out = Pulls::default();
    let mut applied: BTreeMap<(u32, &str), Applied> = BTreeMap::new();
    let mut commits: Vec<NewCommit> = Vec::new();
    // Each made PR's: its place in `out.pulls`, and its commits' in `commits`.
    let mut made: Vec<(usize, std::ops::Range<usize>)> = Vec::new();
    let mut lists: Vec<(usize, Parent, usize)> = Vec::new();
    // The base branches made for a PR: their names, and their commits' places in `commits`.
    let mut bases: Vec<(&str, usize)> = Vec::new();
    for pr in &plan.prs {
        let (base, diff, edits, wanted): (Parent, _, _, _) = match &pr.code {
            Source::Real { base, head } => {
                let log = repo.log(base, head)?;
                out.diffs.push(repo.files(base, head)?);
                out.pulls.push(Pull {
                    issue: pr.id,
                    diff: out.diffs.len() - 1,
                    base: (*base).to_owned(),
                    commits: log
                        .into_iter()
                        .map(|(sha, at, message)| Commit { sha, message, at })
                        .collect(),
                });
                continue;
            }
            Source::Merged { pr, point, commits } => {
                let a = match applied.entry((*pr, *point)) {
                    Entry::Occupied(a) => a.into_mut(),
                    Entry::Vacant(v) => {
                        let (_, from, head) = MERGED
                            .iter()
                            .find(|(n, _, _)| n == pr)
                            .ok_or_else(|| format!("PR {pr} isn't in the fixture's list"))?;
                        let tree = repo.merge_tree(from, point, head)?.ok_or_else(|| {
                            format!("PR {pr} doesn't apply at {point}: the fixture's list is wrong")
                        })?;
                        out.diffs.push(repo.files(point, &tree)?);
                        let edits = repo.changes(point, &tree)?;
                        v.insert(Applied {
                            diff: out.diffs.len() - 1,
                            edits: edits.into_iter().map(Edit::from).collect(),
                        })
                    }
                };
                let base = Parent::Sha((*point).to_owned());
                (base, a.diff, a.edits.clone(), *commits)
            }
            Source::Files { point, count } => {
                out.diffs.push(Vec::new());
                let base = Parent::Sha((*point).to_owned());
                (base, out.diffs.len() - 1, small_files(*count), 1)
            }
            Source::Based {
                point,
                base_ref,
                change,
            } => {
                commits.push(NewCommit {
                    author: pr.author.clone(),
                    at: pr.created,
                    message: "The files as they were".into(),
                    parents: vec![Parent::Sha((*point).to_owned())],
                    edits: change.before.clone(),
                });
                bases.push((base_ref, commits.len() - 1));
                out.diffs.push(Vec::new());
                let base = Parent::Made(commits.len() - 1);
                (base, out.diffs.len() - 1, change.after.clone(), 1)
            }
        };
        let n = wanted.clamp(1, edits.len().max(1));
        let first = commits.len();
        for k in 0..n {
            commits.push(NewCommit {
                author: pr.author.clone(),
                at: pr.created + (k as i64 + 1) * 60,
                message: match k {
                    0 => pr.title.clone(),
                    k => MESSAGES[(pr.id as usize + k) % MESSAGES.len()].to_owned(),
                },
                parents: vec![match k {
                    0 => base.clone(),
                    _ => Parent::Made(first + k - 1),
                }],
                edits: edits[edits.len() * k / n..edits.len() * (k + 1) / n].to_vec(),
            });
        }
        if matches!(pr.code, Source::Files { .. } | Source::Based { .. }) {
            lists.push((diff, base.clone(), first + n - 1));
        }
        made.push((out.pulls.len(), first..first + n));
        out.pulls.push(Pull {
            issue: pr.id,
            diff,
            base: match &base {
                Parent::Sha(sha) => sha.clone(),
                // Its commit, once it's made.
                Parent::Made(_) => String::new(),
            },
            commits: Vec::new(),
        });
    }
    let shas = repo.commit_all(&commits)?;
    for (pull, range) in made {
        if let Some(Parent::Made(base)) = commits[range.start].parents.first() {
            out.pulls[pull].base = shas[*base].clone();
        }
        out.pulls[pull].commits = range
            .map(|i| Commit {
                sha: shas[i].clone(),
                message: commits[i].message.clone(),
                at: commits[i].at,
            })
            .collect();
    }
    for (diff, base, head) in lists {
        let base = match &base {
            Parent::Sha(sha) => sha,
            Parent::Made(n) => &shas[*n],
        };
        out.diffs[diff] = repo.files(base, &shas[head])?;
    }
    let mut refs: Vec<(String, String)> = plan
        .heads
        .iter()
        .map(|(name, sha)| (format!("refs/heads/{name}"), (*sha).to_owned()))
        .collect();
    for (name, at) in bases {
        refs.push((format!("refs/heads/{name}"), shas[at].clone()));
    }
    for (pr, pull) in plan.prs.iter().zip(&out.pulls) {
        if let Some(c) = pull.commits.last() {
            refs.push((format!("refs/pull/{}/head", pr.number), c.sha.clone()));
        }
    }
    repo.set_refs(&mut refs)?;
    Ok(out)
}

/// `count` small files, a few lines each, in folders of 60.
fn small_files(count: usize) -> Vec<Edit> {
    (0..count)
        .map(|k| {
            let lines = 3 + crate::splitmix(k as u64) as usize % 12;
            let text: String = (0..lines)
                .map(|l| {
                    format!(
                        "{},{},{}\n",
                        k + 1,
                        l + 1,
                        crate::splitmix((k * 100 + l) as u64) % 10_000
                    )
                })
                .collect();
            Edit::Bytes {
                mode: "100644",
                path: format!("data/readings/{:03}/station-{:05}.csv", k / 60, k),
                bytes: text.into_bytes(),
            }
        })
        .collect()
}
