//! beghu's own small git client: what the repo store keeps of a repo's code, over git's smart HTTP
//! protocol, version 2 (gitprotocol-v2(5), gitprotocol-pack(5)).
//!
//! - [`Git`] asks: the commits alone (`tree:0`), a few commits' trees, blobs by SHA, and where
//!   branches are. One client keeps its HTTP/2 connection for every repo.
//! - [`Answer`] takes an answer apart as it arrives, hands over each object the moment it's
//!   whole, and never keeps the pack.
//! - [`parse_commit`] and [`Trees`] read what came.
//!
//! **None of it is trusted.** Every number a pack gives (its objects, their sizes, a delta's base
//! and result) is held against [`Limits`] before anything is done with it, nothing is allocated for
//! a size only because the pack says so, inflating stops at the size the object's header gave, and
//! each object is named by the SHA-1 worked out here. Paths in trees never touch a disk.

mod answer;
mod client;
mod objects;
mod pack;

pub use answer::{Answer, Ref};
pub use client::{Fetch, Filter, Git, Token};
pub use objects::{Commit, Entry, Oid, Trees, parse_commit};

use bytes::Bytes;
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Commit,
    Tree,
    Blob,
    Tag,
}

/// An object, whole and named by its own bytes.
#[derive(Clone, Debug)]
pub struct Object {
    pub id: Oid,
    pub kind: Kind,
    pub data: Bytes,
}

/// What an answer may cost at the most.
#[derive(Clone, Debug)]
pub struct Limits {
    /// The bytes received.
    pub received: u64,
    /// The objects in one pack.
    pub objects: u32,
    /// One object, inflated or made from its delta.
    pub object: u64,
    /// Every object of a pack together, deltas included, and what keeping each takes ([`EACH`]): what
    /// an answer holds in memory.
    pub inflated: u64,
    /// The longest an answer may take, and be silent for.
    pub time: Duration,
    pub silence: Duration,
}

/// What an object takes in memory beside its own bytes: its name, its places in three tables, and
/// the allocator's share.
pub const EACH: u64 = 200;

impl Default for Limits {
    fn default() -> Limits {
        Limits {
            received: 256 << 20,
            objects: 1_000_000,
            // The largest file GitHub takes.
            object: 100 << 20,
            inflated: 256 << 20,
            time: Duration::from_secs(120),
            silence: Duration::from_secs(30),
        }
    }
}

#[derive(Debug)]
pub enum Error {
    /// GitHub has no such commit or blob in this repo.
    Missing(Oid),
    /// The repo isn't there for this token: it's gone, or the installation may not read its code.
    NoAccess,
    /// GitHub asked to be left alone for a while.
    Limited(Option<Duration>),
    /// The stream was refused before it began: it can be sent again at once (RFC 9113, 8.7).
    Refused,
    Status(u16),
    /// The connection, or a time that ran out.
    Http(String),
    /// What git itself answered instead.
    Git(String),
    /// Past one of [`Limits`].
    TooMuch(&'static str),
    /// An answer that isn't what the protocol or the pack format says.
    Bad(&'static str),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Missing(id) => write!(f, "the repo has no {id}"),
            Error::NoAccess => f.write_str("no such repo for this token"),
            Error::Limited(_) => f.write_str("asked to wait"),
            Error::Refused => f.write_str("the stream was refused"),
            Error::Status(s) => write!(f, "HTTP {s}"),
            Error::Http(e) => f.write_str(e),
            Error::Git(e) => write!(f, "git said: {e}"),
            Error::TooMuch(what) => write!(f, "too much: {what}"),
            Error::Bad(what) => write!(f, "a bad answer: {what}"),
        }
    }
}

impl std::error::Error for Error {}
