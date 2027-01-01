//! One changed file of a PR as the PR view's Files draws it, for an account that may read it:
//!
//! - `GET /api/{owner}/{repo}/pulls/{n}/diffs/{old}/{new}/{version}`: its diff ([`diff`]): every
//!   changed line with three unchanged ones on either side, and how long the gaps between are.
//!   `{old}` and `{new}` name its blobs, `none` a side that isn't there, and `{version}` is the diff's
//!   (`crates/diff`). `?lang=` says what the page takes it for: the address names all that the answer
//!   may ever depend on.
//! - `GET /api/{owner}/{repo}/pulls/{n}/blobs/{sha}/lines/{from}-{to}`: some of a file's lines, a
//!   gap's ([`lines`]), [`AT_ONCE`] at the most.
//! - `GET /api/{owner}/{repo}/pulls/{n}/blobs/{sha}/line/{line}/{from}`: what a line has from
//!   character `{from}` on, for one that was cut ([`line`]).
//! - `GET /api/{owner}/{repo}/pulls/{n}/opening`: what Files opens with ([`opening`]), for a link
//!   followed cold, whose page knows none of the names above. `?file=` is the file it's for, the
//!   list's first without it.
//!
//! The first three are `private, immutable`: a blob's name is its content. A file that isn't here yet is fetched
//! (`diffs.rs`), and the request is held until it is; one that GitHub failed five times is a `503`.
//! A pair of blobs is only worked out for a PR that changes the one to the other. What was asked
//! for once is answered for as long as the store has it, so a page that's a push behind goes on; an
//! hour later it's a `404`.
//!
//! An answer is bounded: a line is cut at [`MOST_CHARS`] characters, and at [`FEW_CHARS`] once the
//! answer holds [`ENOUGH`] bytes. The files are read as they're unpacked, and only the lines shown
//! are held. Their bytes are anyone's: what isn't UTF-8 becomes `�`, and the page puts them in as
//! text only.

use super::code::{MOST_LINES, SUBMODULE};
use super::diffs::{self, Came, Pair, What};
use super::folders::PullFile;
use super::serve::{PullFiles, immutable, list, readable, target};
use crate::App;
use crate::analyses::runs::pr_number;
use crate::auth::Session;
use crate::error::ApiError;
use axum::Json;
use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use diff::{Diff, Line, Part, read_lines};
use repo_db::{Connection, File, QueryResult, RepoStores, Sha, q};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Read as _};
use std::ops::Range;
use std::time::Duration;
use ts_rs::TS;

/// A line longer than this is cut.
const MOST_CHARS: usize = 2_000;
/// Once an answer's lines hold this many bytes, the rest are cut at [`FEW_CHARS`].
const ENOUGH: usize = 16 << 20;
const FEW_CHARS: usize = 100;
/// How many of a gap's lines come at once.
const AT_ONCE: u32 = 1_000;
/// How much of a cut line does.
const REST_CHARS: usize = 200_000;
/// How long an answer about a binary waits for its sizes, which GitHub's API gives a moment after
/// git has named it.
const SIZES_WITHIN: Duration = Duration::from_secs(5);

/// A changed file, as Files shows it.
#[derive(Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum PullFileDiff {
    /// Its changed lines.
    Lines(PullFileLines),
    /// It has none to show: a binary.
    Binary(PullFileSizes),
    /// It's in Git LFS: the sizes are the files', not the pointers'.
    Lfs(PullFileSizes),
    /// It's larger than beghu fetches, or has more lines than it compares.
    TooLarge(PullFileSizes),
}

/// A file's bytes before and after; left out for a side that isn't there, or not known.
#[derive(Serialize, TS, Default)]
#[ts(export)]
pub struct PullFileSizes {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub old_size: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub new_size: Option<i64>,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullFileLines {
    /// How many lines the file had, and has.
    pub old_lines: u32,
    pub new_lines: u32,
    /// From the top of the file to its end.
    pub parts: Vec<PullFilePart>,
    /// The lines that are cut.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<PullFileCut>>")]
    pub cut: Vec<PullFileCut>,
    /// Whether the last line of the old file has no newline, and of the new one.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub old_bare: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub new_bare: bool,
}

/// A stretch of a file. `old` and `new` number its first line on each side, from 1; the ones after
/// follow. Two changes may be next to each other: each is a removed block and the added one it
/// became, and they stay apart.
#[derive(Serialize, TS)]
#[serde(untagged)]
#[ts(export)]
pub enum PullFilePart {
    /// `gap` unchanged lines that aren't here.
    Gap { old: u32, new: u32, gap: u32 },
    /// Unchanged lines.
    Same {
        old: u32,
        new: u32,
        same: Vec<String>,
    },
    /// Lines that went, and the ones that came in their place.
    Change {
        old: u32,
        new: u32,
        removed: Vec<String>,
        added: Vec<String>,
    },
}

/// A line that's cut.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullFileCut {
    /// `true`: of the old file.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub old: bool,
    /// From 1.
    pub line: u32,
    /// How many characters it has that aren't here.
    pub more: usize,
}

/// Some of a file's lines.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullBlobLines {
    pub lines: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<PullFileCut>>")]
    pub cut: Vec<PullFileCut>,
}

/// More of a line that was cut.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullBlobLine {
    pub text: String,
    /// How many characters it has after these.
    pub more: usize,
}

/// What Files opens with. All of it is left out for a PR beghu has read nothing of.
#[derive(Serialize, TS, Default)]
#[ts(export)]
pub struct PullOpening {
    /// Names the file list, as the detail does.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub digest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub files: Option<PullFiles>,
    /// The file it opens at, if beghu has its diff.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub open: Option<PullOpenFile>,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullOpenFile {
    pub path: String,
    pub diff: PullFileDiff,
}

/// A blob's name in an address; `none` for a side that isn't there.
fn sha(name: &str) -> Result<Option<Sha>, ApiError> {
    if name == "none" {
        return Ok(None);
    }
    let id: git_fetch::Oid = name.parse().map_err(|_| ApiError::Gone)?;
    Ok(Some(id.0))
}

/// A diff the store has, and its files.
struct Here {
    what: What,
    changes: Vec<u8>,
    old: Option<File>,
    new: Option<File>,
}

impl Here {
    fn find(
        stores: &RepoStores,
        c: &Connection,
        repo: i64,
        pair: Pair,
    ) -> QueryResult<Option<Here>> {
        let (old, new) = pair.names();
        let Some(d) = q::diff(c, old, new)?.filter(|d| d.version == ::diff::VERSION) else {
            return Ok(None);
        };
        Ok(pair.files(stores, c, repo)?.map(|(old, new)| Here {
            what: What::of(d.kind),
            changes: d.changes,
            old,
            new,
        }))
    }
}

/// What the store has of the file.
enum Found {
    Here(Here),
    /// The PR changes it, but it isn't all here.
    Side(q::SideOfRow),
}

/// `GET /api/{owner}/{repo}/pulls/{n}/diffs/{old}/{new}/{version}`.
pub async fn diff(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number, old, new, version)): Path<(
        String,
        String,
        String,
        String,
        String,
        i64,
    )>,
) -> Result<Response, ApiError> {
    let number = pr_number(&number)?;
    let pair = Pair {
        old: sha(&old)?,
        new: sha(&new)?,
    };
    if version != ::diff::VERSION {
        return Err(ApiError::Gone);
    }
    super::code::timing(&format!("diff: asked {new}"));
    let repo = readable(&app, &s, &owner, &name).await?;
    let store = app.repo_store();
    let until = tokio::time::Instant::now() + SIZES_WITHIN;
    let mut wanted = false;
    loop {
        let stores = store.stores.clone();
        let id = repo.id;
        let found = store
            .read(&app, s.account, id, move |c, code| {
                if !code {
                    return Ok(None);
                }
                if let Some(here) = Here::find(&stores, c, id, pair)? {
                    return Ok(Some(Found::Here(here)));
                }
                let (old, new) = pair.names();
                Ok(q::side_of(c, number, old, new)?.map(Found::Side))
            })
            .await?
            .flatten()
            .ok_or(ApiError::Gone)?;
        let side = match found {
            Found::Here(here) => {
                super::code::timing("diff: here");
                let answer = immutable(blocking(move || answer(here)).await?);
                super::code::timing("diff: answered");
                return Ok(answer);
            }
            Found::Side(side) => side,
        };
        let sizes = PullFileSizes {
            old_size: side.old_size,
            new_size: side.new_size,
        };
        let lines = side.additions + side.deletions;
        let submodule = [side.old_mode, side.new_mode].contains(&Some(SUBMODULE));
        if submodule || lines > MOST_LINES {
            // The page has all there is to say of it.
            return Err(ApiError::Gone);
        }
        if side.kept < 0 {
            return Ok(immutable(PullFileDiff::TooLarge(sizes)));
        }
        if lines == 0 && pair.old != pair.new {
            // A binary: GitHub counts no lines of it, and nothing of it is fetched but its sizes.
            let known = pair.old.is_none() == side.old_size.is_none()
                && pair.new.is_none() == side.new_size.is_none();
            if known {
                return Ok(immutable(PullFileDiff::Binary(sizes)));
            }
            if tokio::time::Instant::now() >= until {
                return Ok(for_now(PullFileDiff::Binary(sizes)));
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        }
        if std::mem::replace(&mut wanted, true) {
            return Err(ApiError::Internal(format!(
                "{}/{}#{number}: {} came and isn't stored",
                repo.owner, repo.name, side.path
            )));
        }
        super::code::timing("diff: target");
        let t = target(&app, &s, &repo, number).await?;
        match diffs::want(&app, &t, pair, &side.path).await {
            Came::Here => {}
            Came::TooLarge => return Ok(immutable(PullFileDiff::TooLarge(sizes))),
            Came::Not(why) => return Err(ApiError::GitHubDown(why)),
        }
    }
}

/// A changed file's blobs, if both are known.
fn pair_of(f: &PullFile) -> Option<Pair> {
    let id = |s: &str| s.parse::<git_fetch::Oid>().ok().map(|o| o.0);
    let old = match &f.old {
        Some(old) => Some(id(old)?),
        None => None,
    };
    Some(match &*f.status {
        "removed" => Pair {
            old: Some(old.or(id(&f.sha))?),
            new: None,
        },
        _ => Pair {
            old,
            new: Some(id(&f.sha)?),
        },
    })
}

#[derive(Deserialize)]
pub struct Opens {
    file: Option<String>,
}

/// `GET /api/{owner}/{repo}/pulls/{n}/opening`. It answers with what's here: a file that isn't is
/// asked for by its blobs, as the list names them.
pub async fn opening(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number)): Path<(String, String, String)>,
    Query(Opens { file }): Query<Opens>,
) -> Result<Response, ApiError> {
    let number = pr_number(&number)?;
    let repo = readable(&app, &s, &owner, &name).await?;
    let (stores, id) = (app.repo_store().stores.clone(), repo.id);
    let found = app
        .repo_store()
        .read(&app, s.account, id, move |c, code| {
            let Some((digest, files)) = list(c, number, code)? else {
                return Ok(None);
            };
            let mut all = files.folders.iter().flat_map(|f| &f.files);
            let asked = file.and_then(|path| all.clone().find(|f| f.path == path));
            let open = asked
                .or_else(|| all.next())
                .filter(|_| files.diffs.is_some());
            let here = match open.and_then(|f| Some((f, pair_of(f)?))) {
                Some((f, pair)) if pair.old != pair.new => {
                    Here::find(&stores, c, id, pair)?.map(|h| (f.path.clone(), h))
                }
                _ => None,
            };
            Ok(Some((digest, files, here)))
        })
        .await?
        // The account can't read it any more.
        .ok_or(ApiError::Gone)?;
    let Some((digest, files, here)) = found else {
        return Ok(for_now(PullOpening::default()));
    };
    let open = match here {
        Some((path, here)) => {
            let diff = blocking(move || answer(here)).await?;
            Some(PullOpenFile { path, diff })
        }
        None => None,
    };
    Ok(for_now(PullOpening {
        digest: Some(digest),
        files: Some(files),
        open,
    }))
}

/// An answer that will be another.
fn for_now(body: impl Serialize) -> Response {
    let mut res = Json(body).into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

/// Runs what reads files on a thread that nobody else waits for.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, ApiError> {
    let done = tokio::task::spawn_blocking(f).await;
    let done = done.map_err(|_| dbrt::Error::Panicked)?;
    done.map_err(|e| match e.kind() {
        // Deleted since it was found.
        io::ErrorKind::NotFound => ApiError::Gone,
        _ => dbrt::Error::Io(e).into(),
    })
}

fn open(file: &Option<File>) -> io::Result<Box<dyn BufRead + Send>> {
    match file {
        Some(f) => f.open(),
        None => Ok(Box::new(io::empty())),
    }
}

fn answer(here: Here) -> io::Result<PullFileDiff> {
    let Here {
        what,
        changes,
        old,
        new,
    } = here;
    let sizes = || PullFileSizes {
        old_size: old.as_ref().map(|f| f.size),
        new_size: new.as_ref().map(|f| f.size),
    };
    Ok(match what {
        What::Binary => PullFileDiff::Binary(sizes()),
        What::TooLong => PullFileDiff::TooLarge(sizes()),
        What::Lfs => {
            let stands_for = |file: &Option<File>| {
                let mut pointer = Vec::new();
                // As much as one may have.
                open(file)?.take(2_048).read_to_end(&mut pointer)?;
                Ok::<_, io::Error>(diffs::lfs_size(&pointer))
            };
            PullFileDiff::Lfs(PullFileSizes {
                old_size: stands_for(&old)?,
                new_size: stands_for(&new)?,
            })
        }
        What::Lines => {
            let d = Diff::decode(&changes)
                .ok_or_else(|| io::Error::other("a stored diff that isn't one"))?;
            PullFileDiff::Lines(file_lines(&d, open(&old)?, open(&new)?)?)
        }
    })
}

/// Reads what the diff shows: removed lines from the old file, the others from the new.
fn file_lines(d: &Diff, old: impl BufRead, new: impl BufRead) -> io::Result<PullFileLines> {
    let parts = d.parts();
    let gone: Vec<Range<u32>> = d.changes.iter().map(|c| c.old.clone()).collect();
    let there = parts.iter().filter_map(|p| match p {
        Part::Gap { .. } => None,
        Part::Same { new, lines, .. } => Some(*new..new + lines),
        Part::Change(c) => Some(c.new.clone()),
    });
    let there: Vec<Range<u32>> = there.collect();
    let cuts = (MOST_CHARS, ENOUGH / 2, FEW_CHARS);
    let mut gone = read_lines(old, &gone, 0, cuts)?.into_iter();
    let mut there = read_lines(new, &there, 0, cuts)?.into_iter();
    let mut cut = Vec::new();
    let mut take = |old: bool, from: u32, lines: u32| {
        let of = if old { &mut gone } else { &mut there };
        texts(of.take(lines as usize), old, from, &mut cut)
    };
    let parts = parts.into_iter().map(|p| match p {
        Part::Gap { old, new, lines } => PullFilePart::Gap {
            old: old + 1,
            new: new + 1,
            gap: lines,
        },
        Part::Same { old, new, lines } => PullFilePart::Same {
            old: old + 1,
            new: new + 1,
            same: take(false, new, lines),
        },
        Part::Change(c) => PullFilePart::Change {
            old: c.old.start + 1,
            new: c.new.start + 1,
            removed: take(true, c.old.start, c.old.len() as u32),
            added: take(false, c.new.start, c.new.len() as u32),
        },
    });
    let parts = parts.collect();
    Ok(PullFileLines {
        old_lines: d.old_lines,
        new_lines: d.new_lines,
        parts,
        cut,
        old_bare: d.bare[0],
        new_bare: d.bare[1],
    })
}

/// The lines' text, the first of which is line `from` (from 0), with the cut ones put in `cut`.
fn texts(
    lines: impl Iterator<Item = Line>,
    old: bool,
    from: u32,
    cut: &mut Vec<PullFileCut>,
) -> Vec<String> {
    let each = lines.zip(from + 1..).map(|(l, line)| {
        if l.more > 0 {
            cut.push(PullFileCut {
                old,
                line,
                more: l.more,
            });
        }
        l.text
    });
    each.collect()
}

/// The blob `sha` of a file PR `number` changes, brought if it isn't here.
async fn file(
    app: &App,
    s: &Session,
    (owner, name, number): (&str, &str, &str),
    of: &str,
) -> Result<File, ApiError> {
    let number = pr_number(number)?;
    let blob = sha(of)?.ok_or(ApiError::Gone)?;
    let repo = readable(app, s, owner, name).await?;
    let store = app.repo_store();
    for again in [true, false] {
        let (stores, id) = (store.stores.clone(), repo.id);
        let found = store
            .read(app, s.account, id, move |c, code| {
                if !code {
                    return Ok(None);
                }
                if let Some(f) = stores.file(c, id, &blob)? {
                    return Ok(Some(Ok(f)));
                }
                Ok(q::side_with(c, number, &blob)?.map(Err))
            })
            .await?
            .flatten()
            .ok_or(ApiError::Gone)?;
        let side = match found {
            Ok(file) => return Ok(file),
            Err(side) if again => side,
            Err(_) => break,
        };
        let pair = Pair::from_row(side.old_sha, side.new_sha);
        let t = target(app, s, &repo, number).await?;
        if let Came::Not(why) = diffs::want(app, &t, pair, &side.path).await {
            return Err(ApiError::GitHubDown(why));
        }
    }
    Err(ApiError::Gone)
}

/// `GET /api/{owner}/{repo}/pulls/{n}/blobs/{sha}/lines/{from}-{to}`: lines `from` to `to`, counted
/// from 1.
pub async fn lines(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number, sha, range)): Path<(String, String, String, String, String)>,
) -> Result<Response, ApiError> {
    let range = range
        .split_once('-')
        .and_then(|(from, to)| Some((from.parse::<u32>().ok()?, to.parse::<u32>().ok()?)));
    let (from, to) = range
        .filter(|(from, to)| *from > 0 && from <= to && to - from < AT_ONCE)
        .ok_or_else(|| ApiError::BadRequest(format!("up to {AT_ONCE} lines, from 1")))?;
    let file = file(&app, &s, (&owner, &name, &number), &sha).await?;
    let body = blocking(move || {
        let cuts = (MOST_CHARS, ENOUGH, FEW_CHARS);
        let range = from - 1..to;
        let read = read_lines(file.open()?, std::slice::from_ref(&range), 0, cuts)?;
        let mut cut = Vec::new();
        let lines = texts(read.into_iter(), false, from - 1, &mut cut);
        Ok(PullBlobLines { lines, cut })
    });
    Ok(immutable(body.await?))
}

/// `GET /api/{owner}/{repo}/pulls/{n}/blobs/{sha}/line/{line}/{from}`: line `line`, counted from 1,
/// without its first `from` characters.
pub async fn line(
    State(app): State<App>,
    Extension(s): Extension<Session>,
    Path((owner, name, number, sha, line, from)): Path<(
        String,
        String,
        String,
        String,
        u32,
        usize,
    )>,
) -> Result<Response, ApiError> {
    let at = line.checked_sub(1).ok_or(ApiError::Gone)?;
    let file = file(&app, &s, (&owner, &name, &number), &sha).await?;
    let body = blocking(move || {
        let range = at..line;
        let cuts = (REST_CHARS, usize::MAX, 0);
        Ok(read_lines(file.open()?, std::slice::from_ref(&range), from, cuts)?.pop())
    });
    let l = body.await?.ok_or(ApiError::Gone)?;
    Ok(immutable(PullBlobLine {
        text: l.text,
        more: l.more,
    }))
}
