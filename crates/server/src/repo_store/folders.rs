//! A PR's files by folder: the grouping the panel, the PR view and the first screen share, worked
//! out here once and sent with the file list.
//!
//! A file's group is the first two folders of its path. A group with more than a third of the
//! PR's files is split a level deeper, again and again, until none is or nothing is left to
//! split; files directly in a split folder stay under that folder's own name. Files in the root
//! are a group of their own, with an empty name. Groups come most changed lines first, generated
//! files left out of the count (`generated.rs`), and the files inside one by path.

use super::code::SUBMODULE;
use super::generated::is_generated;
use super::kinds::Langs;
use super::serve::hex;
use repo_db::q::{FilesRow, SidesRow};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

/// The version of these rules and of what's generated: part of a file list's address, so a list
/// grouped by older rules is never served from a cache.
pub const RULES: u32 = 1;

/// A folder of a PR's changed files.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullFolder {
    /// The folder's path; empty for the files in the root.
    pub path: String,
    /// By path.
    pub files: Vec<PullFile>,
}

/// A file a PR changes.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct PullFile {
    pub path: String,
    /// Where a renamed or copied file was.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub previous: Option<String>,
    /// GitHub's word: `added`, `removed`, `modified`, `renamed`, `copied`, `changed` or
    /// `unchanged`.
    pub status: String,
    pub additions: i64,
    pub deletions: i64,
    /// The file's blob at the head; the base's for a removed file.
    pub sha: String,
    /// Its blob before the PR, if the PR didn't add it, once beghu has read its code.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub old: Option<String>,
    /// Its modes as git has them, before and after, where they differ or it's a submodule
    /// (`160000`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub modes: Option<(String, String)>,
    /// What beghu colours it as: its diff and its lines are asked for with this. Left out for a file
    /// that stays plain.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lang: Option<String>,
    /// `true` for a file nobody wrote by hand.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub generated: bool,
}

/// The first `depth` folders of `path`, or all it has.
fn folder(path: &str, depth: usize) -> &str {
    let folders = path.rsplit_once('/').map_or("", |(f, _)| f);
    match folders.match_indices('/').nth(depth - 1) {
        Some((end, _)) => &folders[..end],
        None => folders,
    }
}

/// A file, and its blobs where they're known.
type Held<'a> = (&'a FilesRow, Option<&'a SidesRow>);

/// The files by folder, as the module says. `sides` has the blobs of each, or is empty.
pub fn group(files: Vec<FilesRow>, sides: &[SidesRow]) -> Vec<PullFolder> {
    // Two folders deep, to begin with; each group with the depth it's split to.
    let mut groups: BTreeMap<(String, usize), Vec<Held>> = BTreeMap::new();
    for (i, f) in files.iter().enumerate() {
        let key = (folder(&f.path, 2).to_owned(), 2);
        groups.entry(key).or_default().push((f, sides.get(i)));
    }
    // A group too big is taken apart a level at a time; one that stays whole (every file of it
    // directly in the folder) is done.
    let mut done: BTreeMap<String, Vec<Held>> = BTreeMap::new();
    while let Some(((name, depth), held)) = groups.pop_first() {
        let deeper = |f: &FilesRow| folder(&f.path, depth + 1).len() > name.len();
        if held.len() * 3 > files.len() && held.iter().any(|(f, _)| deeper(f)) {
            for (f, side) in held {
                let key = (folder(&f.path, depth + 1).to_owned(), depth + 1);
                match deeper(f) {
                    true => groups.entry(key).or_default().push((f, side)),
                    false => done.entry(name.clone()).or_default().push((f, side)),
                }
            }
        } else {
            done.entry(name).or_default().extend(held);
        }
    }
    let mut folders: Vec<(i64, PullFolder)> = done
        .into_iter()
        .map(|(path, held)| {
            let mut files: Vec<PullFile> = held
                .into_iter()
                .map(|(f, side)| PullFile {
                    generated: is_generated(&f.path),
                    lang: Langs::of(&f.path, f.previous_path.as_deref()).name(),
                    path: f.path.clone(),
                    previous: f.previous_path.clone(),
                    status: f.status.clone(),
                    additions: f.additions,
                    deletions: f.deletions,
                    sha: f.blob_sha.clone(),
                    old: side.and_then(|s| s.old_sha.as_deref()).map(hex),
                    modes: side.and_then(modes),
                })
                .collect();
            files.sort_by(|a, b| a.path.cmp(&b.path));
            let written = files.iter().filter(|f| !f.generated);
            let lines = written.map(|f| f.additions + f.deletions).sum();
            (lines, PullFolder { path, files })
        })
        .collect();
    folders.sort_by(|(a, x), (b, y)| b.cmp(a).then_with(|| x.path.cmp(&y.path)));
    folders.into_iter().map(|(_, f)| f).collect()
}

fn modes(s: &SidesRow) -> Option<(String, String)> {
    let mode = |m: Option<i64>| m.map_or(String::new(), |m| format!("{m:06o}"));
    let one = s.old_mode.is_none() || s.new_mode.is_none() || s.old_mode == s.new_mode;
    let submodule = [s.old_mode, s.new_mode].contains(&Some(SUBMODULE));
    (!one || submodule).then(|| (mode(s.old_mode), mode(s.new_mode)))
}

/// How many folders the Brief shows.
const BUSIEST: usize = 5;
/// A PR with no more files than this has its busiest folders worked out each time it's asked for:
/// that costs little, and most PRs then take no room in the store for them.
const FEW_FILES: usize = 50;

/// One of the folders a PR changes most, as its Brief shows it.
#[derive(Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PullBusyFolder {
    /// The folder's path, as in the file list; empty for the files in the root.
    pub path: String,
    pub files: i64,
    pub additions: i64,
    pub deletions: i64,
    /// Its changed lines without the generated files': what the folders are ranked by.
    pub written: i64,
}

/// The folders with the most changed lines, in the file list's order.
pub fn busiest(files: Vec<FilesRow>) -> Vec<PullBusyFolder> {
    let folders = group(files, &[]).into_iter().take(BUSIEST);
    folders
        .map(|PullFolder { path, files }| {
            let written = files.iter().filter(|f| !f.generated);
            PullBusyFolder {
                path,
                files: files.len() as i64,
                additions: files.iter().map(|f| f.additions).sum(),
                deletions: files.iter().map(|f| f.deletions).sum(),
                written: written.map(|f| f.additions + f.deletions).sum(),
            }
        })
        .collect()
}

/// The busiest folders as the store keeps them, with the rules they were grouped by; `None` for a
/// PR of few files.
pub fn kept(files: Vec<FilesRow>) -> Option<String> {
    (files.len() > FEW_FILES)
        .then(|| serde_json::to_string(&(RULES, busiest(files))).expect("plain data"))
}

/// What [`kept`] kept; `None` if other rules grouped it.
pub fn from_kept(kept: &str) -> Option<Vec<PullBusyFolder>> {
    let (rules, folders): (u32, _) = serde_json::from_str(kept).ok()?;
    (rules == RULES).then_some(folders)
}
