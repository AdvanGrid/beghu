//! One changed file of a PR as the PR view's Files draws it, for an account that may read it:
//!
//! - `GET /api/{owner}/{repo}/pulls/{n}/diffs/{old}/{new}/{version}`: its diff ([`diff`]): every
//!   changed line with three unchanged ones on either side, and how long the gaps between are.
//!   `{old}` and `{new}` name its blobs, `none` a side that isn't there, and `{version}` is the
//!   diff's and the kinds' ([`version`]). `?lang=` is what its list says it's coloured as: the address
//!   names all that the answer depends on.
//! - `GET /api/{owner}/{repo}/pulls/{n}/blobs/{sha}/lines/{from}-{to}`: some of a file's lines, a
//!   gap's ([`lines`]), [`AT_ONCE`] at the most; `?lang=&version=` as for the diff.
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
//! A file is parsed only as what the PR's own names say it is, whatever `?lang=` asks for: each
//! language costs a parse and is kept. One that's here and wasn't parsed as that is sent plain, and
//! not to be kept.
//!
//! Each line comes with its kinds (`crates/code-kinds`), a removed one's from the old file and the
//! others' from the new, and each gap with the name of the function the next change is in. They're
//! usually stored before anyone asks (`kinds.rs`), and the request is held for them when they aren't.
//! Only a file over [`LARGE`] that had to come from GitHub first isn't held longer than [`COLOURED_WITHIN`]:
//! it's sent plain then, as `pending`, and the page asks again.
//!
//! An answer is bounded: a line is cut at [`MOST_CHARS`] characters, and at [`FEW_CHARS`] once the
//! answer holds [`ENOUGH`] bytes. The files are read as they're unpacked, and only the lines shown
//! are held. Their bytes are anyone's: what isn't UTF-8 becomes `�`, and the page puts them in as
//! text only.

use super::Readable;
use super::code::Job;
use super::code::{MOST_LINES, SUBMODULE};
use super::diffs::{self, Came, Pair, What};
use super::folders::PullFile;
use super::kinds::{self, Kinds, Langs};
use super::serve::{PullFiles, immutable, list, readable, target};
use crate::App;
use crate::analyses::runs::pr_number;
use crate::auth::Session;
use crate::error::ApiError;
use axum::Json;
use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use code_kinds::{Definition, Lang, Plain, Words};
use diff::{Change, Diff, Line, Part, read_lines};
use repo_db::{Connection, File, QueryResult, RepoStores, Sha, q};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Read as _};
use std::ops::Range;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;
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
/// A file larger than this, and how long it waits for its colours once GitHub has sent it.
const LARGE: i64 = 1 << 20;
const COLOURED_WITHIN: Duration = Duration::from_secs(1);

/// The version in a diff's address: of what works out the diff, and of what works out the kinds.
pub(super) fn version() -> String {
    format!("{}.{}", ::diff::VERSION, code_kinds::VERSION)
}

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
    /// Why it has no colours, if it's for its size or for the time they take. Neither side has any
    /// then, nor a gap a name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plain: Option<PullFilePlain>,
    /// It has no colours yet: the same address has them in a moment.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub pending: bool,
}

#[derive(Serialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PullFilePlain {
    /// A side is over 4 MB.
    Size,
    /// A side takes the parser over 2 s.
    Time,
    /// A side takes the parser more memory than it gets.
    Memory,
}

/// A stretch of a file. `old` and `new` number its first line on each side, from 1; the ones after
/// follow. Two changes may be next to each other: each is a removed block and the added one it
/// became, and they stay apart.
///
/// Lines come with their kinds: a word per line with a space between two, each word the line's runs,
/// a length in UTF-16 units and then a letter (`a` attr, `c` comment, `k` keyword, `n` number, `s`
/// string, `t` title, `y` type, `_` none): `3k1_9t`. What's after a line's last run has none. Left
/// out when no line has any.
#[derive(Serialize, TS)]
#[serde(untagged)]
#[ts(export)]
pub enum PullFilePart {
    /// `gap` unchanged lines that aren't here.
    Gap {
        old: u32,
        new: u32,
        gap: u32,
        /// The function the next change is in, if any.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        name: Option<String>,
    },
    /// Unchanged lines.
    Same {
        old: u32,
        new: u32,
        same: Vec<String>,
        #[serde(skip_serializing_if = "String::is_empty")]
        #[ts(optional, as = "Option<String>")]
        kinds: String,
    },
    /// Lines that went, and the ones that came in their place.
    Change {
        old: u32,
        new: u32,
        removed: Vec<String>,
        added: Vec<String>,
        #[serde(skip_serializing_if = "String::is_empty")]
        #[ts(optional, as = "Option<String>")]
        removed_kinds: String,
        #[serde(skip_serializing_if = "String::is_empty")]
        #[ts(optional, as = "Option<String>")]
        added_kinds: String,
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
    /// As [`PullFilePart`]'s.
    #[serde(skip_serializing_if = "String::is_empty")]
    #[ts(optional, as = "Option<String>")]
    pub kinds: String,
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
    /// The file it opens at, if beghu has its diff and its colours.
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
    /// Each side's kinds as the store has them, if it does; `Some(None)` for a side that has none.
    kinds: [Option<Option<kinds::Row>>; 2],
    /// A side is too large to have any, so the file is plain.
    too_large: bool,
}

/// What's drawn with them: each side's kinds, if it has any.
type Coloured = [Option<Arc<Kinds>>; 2];

impl Here {
    fn find(
        stores: &RepoStores,
        c: &Connection,
        repo: i64,
        pair: Pair,
        langs: Langs,
    ) -> QueryResult<Option<Here>> {
        let (old, new) = pair.names();
        let Some(d) = q::diff(c, old, new)?.filter(|d| d.version == ::diff::VERSION) else {
            return Ok(None);
        };
        let Some((old, new)) = pair.files(stores, c, repo)? else {
            return Ok(None);
        };
        let what = What::of(d.kind);
        let kinds = |sha: Option<Sha>, lang: Option<Lang>| match sha.zip(lang) {
            Some((sha, lang)) if what == What::Lines => {
                let row: QueryResult<_> = kinds::stored(c, &sha, lang);
                row.map(|row| row.map(Some))
            }
            _ => Ok(Some(None)),
        };
        let too_large = |lang: Option<Lang>, file: &Option<File>| {
            lang.is_some() && file.as_ref().is_some_and(|f| kinds::too_large(f.size))
        };
        let too_large = too_large(langs.old, &old) || too_large(langs.new, &new);
        Ok(Some(Here {
            what,
            too_large: too_large && what == What::Lines,
            changes: d.changes,
            kinds: [kinds(pair.old, langs.old)?, kinds(pair.new, langs.new)?],
            old,
            new,
        }))
    }

    /// Whether nothing is missing of its kinds.
    fn has_kinds(&self) -> bool {
        self.too_large || self.kinds.iter().all(Option::is_some)
    }

    /// The kinds that are stored, if all are, or why the file is plain.
    fn coloured(&self) -> io::Result<Option<Coloured>> {
        let mut out: Coloured = [None, None];
        if self.too_large {
            out[1] = Some(Arc::new(Kinds::Plain(Plain::TooLarge)));
            return Ok(Some(out));
        }
        for (kinds, out) in self.kinds.iter().zip(&mut out) {
            match kinds {
                Some(Some(row)) => *out = Some(Arc::new(row.open()?)),
                Some(None) => {}
                None => return Ok(None),
            }
        }
        Ok(Some(out))
    }
}

/// Waits for the kinds of a diff's two sides; no longer than `until`, `None` then. A side whose kinds
/// beghu couldn't make (the repo has just left, say) is an error: nothing wrong is kept for good.
async fn colours(
    app: &App,
    job: &Job,
    (pair, langs): (Pair, Langs),
    here: &Here,
    until: Option<Instant>,
) -> Result<Option<Coloured>, ApiError> {
    let sides = [
        (pair.old, langs.old, &here.old),
        (pair.new, langs.new, &here.new),
    ];
    let wants = sides.map(|(sha, lang, file)| Some((sha?, lang?, file.as_ref()?.size)));
    let Some(came) = kinds::wait(app, job, wants.into_iter().flatten().collect(), until).await
    else {
        return Ok(None);
    };
    let mut came = came.into_iter();
    let mut out: Coloured = [None, None];
    for (want, out) in wants.iter().zip(&mut out) {
        if want.is_some() {
            *out = Some(came.next().flatten().ok_or(ApiError::Gone)?);
        }
    }
    Ok(Some(out))
}

/// What the store has of the file.
enum Found {
    Here(Here),
    /// Its kinds aren't, and the PR has no such file of that language.
    Bare(Here),
    /// The PR changes it, but it isn't all here.
    Side(q::SidesOfRow),
}

/// Whether the two blobs of a file with these names are coloured as `langs`.
fn named(langs: Langs, path: &str, previous: Option<&str>) -> bool {
    langs == Langs::default() || langs == Langs::of(path, previous)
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
        String,
    )>,
    Query(As { lang, .. }): Query<As>,
) -> Result<Response, ApiError> {
    let number = pr_number(&number)?;
    let pair = Pair {
        old: sha(&old)?,
        new: sha(&new)?,
    };
    let langs = langs(lang)?;
    if version != self::version() {
        return Err(ApiError::Gone);
    }
    let repo = readable(&app, &s, &owner, &name).await?;
    let store = app.repo_store();
    let until = Instant::now() + SIZES_WITHIN;
    // When GitHub sent the file, if this brought it.
    let mut came = None;
    loop {
        let stores = store.stores.clone();
        let id = repo.id;
        let found = store
            .read(&app, s.account, id, move |c, code| {
                if !code {
                    return Ok(None);
                }
                let here = Here::find(&stores, c, id, pair, langs)?;
                let here = match here {
                    Some(here) if here.has_kinds() => return Ok(Some(Found::Here(here))),
                    here => here,
                };
                let (old, new) = pair.names();
                let sides = q::sides_of(c, number, old, new)?.into_iter();
                let side = { sides }.find(|f| named(langs, &f.path, f.previous_path.as_deref()));
                Ok(match (here, side) {
                    (Some(here), Some(_)) => Some(Found::Here(here)),
                    (Some(here), None) => Some(Found::Bare(here)),
                    (None, side) => side.map(Found::Side),
                })
            })
            .await?
            .flatten()
            .ok_or(ApiError::Gone)?;
        let side = match found {
            Found::Here(here) => {
                let (here, stored) = blocking(move || {
                    let stored = here.coloured()?;
                    Ok((here, stored))
                })
                .await?;
                let coloured = match stored {
                    Some(stored) => Some(stored),
                    None => {
                        let t = target(&app, &s, &repo, number).await?;
                        let job = Job::of(&app, t, 0, true);
                        let large = [&here.old, &here.new].into_iter().flatten();
                        let large = large.map(|f| f.size).any(|size| size > LARGE);
                        let until = came.filter(|_| large).map(|at| at + COLOURED_WITHIN);
                        colours(&app, &job, (pair, langs), &here, until).await?
                    }
                };
                let Some(kinds) = coloured else {
                    return Ok(for_now(blocking(move || answer(here, None)).await?));
                };
                let starved = kinds.iter().flatten().any(|k| k.starved());
                let body = blocking(move || answer(here, Some(kinds))).await?;
                return Ok(match starved {
                    true => for_now(body),
                    false => immutable(body),
                });
            }
            Found::Bare(here) => {
                let plain = Some(Coloured::default());
                return Ok(for_now(blocking(move || answer(here, plain)).await?));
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
            if Instant::now() >= until {
                return Ok(for_now(PullFileDiff::Binary(sizes)));
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        }
        if came.is_some() {
            return Err(ApiError::Internal(format!(
                "{}/{}#{number}: {} came and isn't stored",
                repo.owner, repo.name, side.path
            )));
        }
        let t = target(&app, &s, &repo, number).await?;
        match diffs::want(&app, &t, pair, langs, &side.path).await {
            Came::Here(at) => came = Some(at),
            Came::TooLarge => return Ok(immutable(PullFileDiff::TooLarge(sizes))),
            Came::Not(why) => return Err(ApiError::GitHubDown(why)),
        }
    }
}

/// What a page colours a file as.
#[derive(Deserialize)]
pub struct As {
    lang: Option<String>,
    version: Option<String>,
}

fn langs(name: Option<String>) -> Result<Langs, ApiError> {
    let langs = name.map(|name| Langs::named(&name).ok_or(ApiError::Gone));
    Ok(langs.transpose()?.unwrap_or_default())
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
                    let langs = Langs::of(&f.path, f.previous.as_deref());
                    Here::find(&stores, c, id, pair, langs)?.map(|h| (f.path.clone(), h))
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
            let diff = blocking(move || {
                let kinds = here.coloured()?;
                kinds.map(|kinds| answer(here, Some(kinds))).transpose()
            });
            diff.await?.map(|diff| PullOpenFile { path, diff })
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

/// The answer for a file, with its kinds or while it waits for them.
fn answer(here: Here, kinds: Option<Coloured>) -> io::Result<PullFileDiff> {
    let Here {
        what,
        changes,
        old,
        new,
        ..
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
            let pending = kinds.is_none();
            let mut kinds = kinds.unwrap_or_default();
            let plain = plain(&kinds);
            if plain.is_some() {
                // The other side too: half a file's colours would look like a mistake.
                kinds = Coloured::default();
            }
            let mut lines = file_lines(&d, open(&old)?, open(&new)?, &kinds)?;
            lines.plain = plain;
            lines.pending = pending;
            PullFileDiff::Lines(lines)
        }
    })
}

fn plain(kinds: &Coloured) -> Option<PullFilePlain> {
    kinds.iter().flatten().find_map(|k| match &**k {
        Kinds::Plain(Plain::TooLarge) => Some(PullFilePlain::Size),
        Kinds::Plain(Plain::TooSlow | Plain::Starved) => Some(PullFilePlain::Time),
        Kinds::Plain(Plain::TooMuch) => Some(PullFilePlain::Memory),
        Kinds::Plain(Plain::Failed) | Kinds::Marked(_) => None,
    })
}

/// A side's kinds and definitions; nothing for one that has none.
fn marks(kinds: &Option<Arc<Kinds>>) -> (&str, &[Definition]) {
    match kinds.as_deref() {
        Some(Kinds::Marked(marks)) => (&marks.kinds, &marks.definitions),
        _ => ("", &[]),
    }
}

/// A file's definitions, looked through once from the top.
struct Names<'a> {
    left: std::iter::Peekable<std::slice::Iter<'a, Definition>>,
    /// The ones the last line was in, each inside the one before.
    open: Vec<&'a Definition>,
}

impl<'a> Names<'a> {
    fn new(all: &'a [Definition]) -> Names<'a> {
        Names {
            left: all.iter().peekable(),
            open: Vec::new(),
        }
    }

    /// Goes to `line`, which isn't before the last one.
    fn go_to(&mut self, line: u32) {
        loop {
            while self.open.pop_if(|d| d.end < line).is_some() {}
            match self.left.next_if(|d| d.start <= line) {
                Some(d) if d.end >= line => self.open.push(d),
                Some(_) => {}
                None => return,
            }
        }
    }

    /// The function `lines` start in, or else the first that starts in them, or else what holds them.
    fn of(&mut self, lines: &Range<u32>) -> Option<&'a str> {
        self.go_to(lines.start);
        let functions = |d: &&&Definition| !d.holds;
        let inside = self.open.iter().rev().find(functions).copied();
        let starting = || {
            let mut next = self.left.clone().take_while(|d| d.start < lines.end);
            next.find(|d| !d.holds)
        };
        let found = inside.or_else(starting).or(self.open.last().copied());
        found.map(|d| &*d.name)
    }
}

/// Reads what the diff shows: removed lines from the old file, the others from the new.
fn file_lines(
    d: &Diff,
    old: impl BufRead,
    new: impl BufRead,
    kinds: &Coloured,
) -> io::Result<PullFileLines> {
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
    let [(old_kinds, old_names), (new_kinds, new_names)] = [marks(&kinds[0]), marks(&kinds[1])];
    let (mut old_kinds, mut new_kinds) = (Words::new(old_kinds), Words::new(new_kinds));
    let (mut old_names, mut new_names) = (Names::new(old_names), Names::new(new_names));
    // The change after each gap: lines that only went are in the old file's function.
    let mut name = |c: &Change| match c.new.is_empty() {
        true => old_names.of(&c.old),
        false => new_names.of(&c.new),
    };
    let mut changes = d.changes.iter().peekable();
    let parts = parts.into_iter().map(|p| match p {
        Part::Gap { old, new, lines } => {
            while changes.next_if(|c| c.new.start < new + lines).is_some() {}
            PullFilePart::Gap {
                old: old + 1,
                new: new + 1,
                gap: lines,
                name: changes.peek().and_then(|c| name(c)).map(str::to_owned),
            }
        }
        Part::Same { old, new, lines } => PullFilePart::Same {
            old: old + 1,
            new: new + 1,
            same: take(false, new, lines),
            kinds: new_kinds.take(new..new + lines),
        },
        Part::Change(c) => PullFilePart::Change {
            old: c.old.start + 1,
            new: c.new.start + 1,
            removed: take(true, c.old.start, c.old.len() as u32),
            added: take(false, c.new.start, c.new.len() as u32),
            removed_kinds: old_kinds.take(c.old),
            added_kinds: new_kinds.take(c.new),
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
        plain: None,
        pending: false,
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

/// A file, and the language its kinds are wanted in.
struct Held {
    file: File,
    lang: Option<Lang>,
    /// What the store has of them.
    kinds: Option<kinds::Row>,
    /// Whether it's what was asked for: `lang` is none for one that no file of the PR says it is.
    asked: bool,
}

/// The blob `blob` of a file PR `number` changes, brought if it isn't here.
async fn file(
    app: &App,
    s: &Session,
    (repo, number): (&Readable, i64),
    (blob, lang): (Sha, Option<Lang>),
) -> Result<Held, ApiError> {
    let store = app.repo_store();
    for again in [true, false] {
        let (stores, id) = (store.stores.clone(), repo.id);
        let found = store
            .read(app, s.account, id, move |c, code| {
                if !code {
                    return Ok(None);
                }
                let Some(file) = stores.file(c, id, &blob)? else {
                    return Ok(q::sides_with(c, number, &blob)?.into_iter().next().map(Err));
                };
                let row = lang.map(|lang| kinds::stored(c, &blob, lang)).transpose()?;
                let mut held = Held {
                    file,
                    lang,
                    kinds: row.flatten(),
                    asked: true,
                };
                if let Some(lang) = lang
                    && held.kinds.is_none()
                {
                    held.asked = q::sides_with(c, number, &blob)?.iter().any(|f| {
                        let langs = Langs::of(&f.path, f.previous_path.as_deref());
                        let of = |sha: &Option<Vec<u8>>, side| {
                            sha.as_deref() == Some(&blob[..]) && side == Some(lang)
                        };
                        of(&f.old_sha, langs.old) || of(&f.new_sha, langs.new)
                    });
                    held.lang = held.lang.filter(|_| held.asked);
                }
                Ok(Some(Ok(held)))
            })
            .await?
            .flatten()
            .ok_or(ApiError::Gone)?;
        let side = match found {
            Ok(held) => return Ok(held),
            Err(side) if again => side,
            Err(_) => break,
        };
        let pair = Pair::from_row(side.old_sha, side.new_sha);
        let t = target(app, s, repo, number).await?;
        let langs = Langs::of(&side.path, side.previous_path.as_deref());
        if let Came::Not(why) = diffs::want(app, &t, pair, langs, &side.path).await {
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
    Query(As { lang, version }): Query<As>,
) -> Result<Response, ApiError> {
    let range = range
        .split_once('-')
        .and_then(|(from, to)| Some((from.parse::<u32>().ok()?, to.parse::<u32>().ok()?)));
    let (from, to) = range
        .filter(|(from, to)| *from > 0 && from <= to && to - from < AT_ONCE)
        .ok_or_else(|| ApiError::BadRequest(format!("up to {AT_ONCE} lines, from 1")))?;
    let lang = langs(lang)?.new;
    let (number, blob) = (pr_number(&number)?, self::sha(&sha)?.ok_or(ApiError::Gone)?);
    let repo = readable(&app, &s, &owner, &name).await?;
    let held = file(&app, &s, (&repo, number), (blob, lang)).await?;
    let Held {
        file,
        lang,
        kinds: stored,
        asked,
    } = held;
    let came = match lang {
        Some(lang) if stored.is_none() && !kinds::too_large(file.size) => {
            let t = target(&app, &s, &repo, number).await?;
            let wants = vec![(blob, lang, file.size)];
            let came = kinds::wait(&app, &Job::of(&app, t, 0, true), wants, None).await;
            let came = came.into_iter().flatten().next().flatten();
            Some(came.ok_or(ApiError::Gone)?)
        }
        _ => None,
    };
    let starved = came.as_ref().is_some_and(|k| k.starved());
    let body = blocking(move || {
        let kinds = match stored {
            Some(row) => Some(Arc::new(row.open()?)),
            None => came,
        };
        let cuts = (MOST_CHARS, ENOUGH, FEW_CHARS);
        let range = from - 1..to;
        let read = read_lines(file.open()?, std::slice::from_ref(&range), 0, cuts)?;
        let mut cut = Vec::new();
        let lines = texts(read.into_iter(), false, from - 1, &mut cut);
        let kinds =
            Words::new(marks(&kinds).0).take(from - 1..to.min(from - 1 + lines.len() as u32));
        Ok(PullBlobLines { lines, kinds, cut })
    });
    let body = body.await?;
    // A page from before this version has the kinds of this one, and its address isn't theirs.
    let keep = asked && !starved && version.is_none_or(|v| v == self::version());
    Ok(match keep {
        true => immutable(body),
        false => for_now(body),
    })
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
    let (number, blob) = (pr_number(&number)?, self::sha(&sha)?.ok_or(ApiError::Gone)?);
    let repo = readable(&app, &s, &owner, &name).await?;
    let Held { file, .. } = file(&app, &s, (&repo, number), (blob, None)).await?;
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
