//! Commits and trees, read from their bytes (gitformat-pack(5) leaves these to git's own docs:
//! git-cat-file, git-mktree).

use crate::Error;
use bytes::Bytes;
use std::collections::HashMap;
use std::fmt;
use std::str::FromStr;

/// An object's name: its SHA-1.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Oid(pub [u8; 20]);

impl fmt::Display for Oid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|b| write!(f, "{b:02x}"))
    }
}

impl fmt::Debug for Oid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

impl FromStr for Oid {
    type Err = Error;

    fn from_str(s: &str) -> Result<Oid, Error> {
        Oid::from_hex(s.as_bytes()).ok_or(Error::Bad("not an object's name"))
    }
}

impl Oid {
    pub fn from_hex(hex: &[u8]) -> Option<Oid> {
        if hex.len() != 40 {
            return None;
        }
        let digit = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
        let mut out = [0; 20];
        for (o, pair) in out.iter_mut().zip(hex.as_chunks::<2>().0) {
            *o = digit(pair[0])? << 4 | digit(pair[1])?;
        }
        Some(Oid(out))
    }

    pub fn from_bytes(b: &[u8]) -> Option<Oid> {
        b.try_into().ok().map(Oid)
    }
}

/// The most of a commit's message that's kept.
const MESSAGE_MAX: usize = 64 << 10;
/// More parents than any real merge has.
const PARENTS_MAX: usize = 1_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Commit {
    pub tree: Oid,
    pub parents: Vec<Oid>,
    pub author: String,
    pub email: String,
    /// When it was authored, and committed (Unix seconds).
    pub authored_at: i64,
    pub committed_at: i64,
    pub message: String,
}

/// Bytes as text: UTF-8, or else Latin-1, which is what the rest nearly always is.
fn text(b: &[u8]) -> String {
    match std::str::from_utf8(b) {
        Ok(s) => s.to_owned(),
        Err(_) => b.iter().map(|b| *b as char).collect(),
    }
}

/// `Name <email> seconds zone`, as an author or a committer line has it.
fn person(line: &[u8]) -> (String, String, i64) {
    let line = text(line);
    let (who, when) = line.rsplit_once('>').unwrap_or((&line, ""));
    let (name, email) = who.split_once('<').unwrap_or((who, ""));
    let at = when.split_whitespace().next().and_then(|s| s.parse().ok());
    (
        name.trim().to_owned(),
        email.trim().to_owned(),
        at.unwrap_or(0),
    )
}

/// Reads a commit's bytes.
pub fn parse_commit(data: &[u8]) -> Result<Commit, Error> {
    let (mut tree, mut parents, mut author, mut committer) = (None, Vec::new(), None, None);
    let mut rest = data;
    let message = loop {
        let end = rest.iter().position(|b| *b == b'\n').unwrap_or(rest.len());
        let line = &rest[..end];
        rest = rest.get(end + 1..).unwrap_or_default();
        if line.is_empty() {
            break rest;
        }
        // A line that begins with a space goes on with the header before it (a signature).
        let (key, value) = match line.iter().position(|b| *b == b' ') {
            Some(at) => (&line[..at], &line[at + 1..]),
            None => (line, &line[..0]),
        };
        let oid = || Oid::from_hex(value).ok_or(Error::Bad("a commit's header"));
        match key {
            b"tree" if tree.is_none() => tree = Some(oid()?),
            b"parent" if parents.len() == PARENTS_MAX => {
                return Err(Error::TooMuch("a commit's parents"));
            }
            b"parent" => parents.push(oid()?),
            b"author" if author.is_none() => author = Some(person(value)),
            b"committer" if committer.is_none() => committer = Some(person(value)),
            _ => {}
        }
    };
    let tree = tree.ok_or(Error::Bad("a commit with no tree"))?;
    let (author, email, authored_at) = author.unwrap_or_default();
    let mut message = text(message);
    if message.len() > MESSAGE_MAX {
        let mut at = MESSAGE_MAX;
        while !message.is_char_boundary(at) {
            at -= 1;
        }
        message.truncate(at);
    }
    Ok(Commit {
        tree,
        parents,
        author,
        email,
        authored_at,
        committed_at: committer.map_or(authored_at, |c| c.2),
        // As GitHub gives it: without the newlines at its end.
        message: message.trim_end_matches('\n').to_owned(),
    })
}

/// What a tree has at a path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Entry {
    pub mode: u32,
    pub id: Oid,
}

impl Entry {
    const TREE: u32 = 0o040000;
    const SUBMODULE: u32 = 0o160000;

    pub fn is_tree(&self) -> bool {
        self.mode == Entry::TREE
    }

    pub fn is_submodule(&self) -> bool {
        self.mode == Entry::SUBMODULE
    }
}

/// The trees of a few commits. A path is looked up folder by folder: nothing lists a whole tree,
/// since a few small trees that hold each other can have more paths than memory has room for.
#[derive(Default)]
pub struct Trees(HashMap<Oid, Bytes>);

impl Trees {
    pub fn insert(&mut self, id: Oid, data: Bytes) {
        self.0.insert(id, data);
    }

    /// What the tree `id` itself holds.
    pub fn entries(&self, id: Oid) -> Result<Vec<Entry>, Error> {
        let tree = self.0.get(&id).ok_or(Error::Missing(id))?;
        entries(tree).map(|e| Ok(e?.1)).collect()
    }

    /// What's at `path` under the tree `root`; `None` if nothing is. A tree that wasn't fetched is
    /// an error: nothing can be said of what's in it.
    pub fn find(&self, root: Oid, path: &str) -> Result<Option<Entry>, Error> {
        let mut at = Entry {
            mode: Entry::TREE,
            id: root,
        };
        for name in path.split('/') {
            if !at.is_tree() {
                return Ok(None);
            }
            let tree = self.0.get(&at.id).ok_or(Error::Missing(at.id))?;
            match entry(tree, name.as_bytes())? {
                Some(e) => at = e,
                None => return Ok(None),
            }
        }
        Ok(Some(at))
    }
}

/// The entry named `name`.
fn entry(tree: &[u8], name: &[u8]) -> Result<Option<Entry>, Error> {
    for e in entries(tree) {
        let (at, e) = e?;
        if at == name {
            return Ok(Some(e));
        }
    }
    Ok(None)
}

/// What a tree holds, by name: it's `<octal mode> <name>\0<20 bytes>`, again and again.
fn entries(mut tree: &[u8]) -> impl Iterator<Item = Result<(&[u8], Entry), Error>> {
    std::iter::from_fn(move || {
        if tree.is_empty() {
            return None;
        }
        let next = next_entry(tree);
        // Past what isn't an entry nothing can be read.
        tree = next.as_ref().map_or(&[], |(_, _, rest)| *rest);
        Some(next.map(|(name, e, _)| (name, e)))
    })
}

type Next<'a> = (&'a [u8], Entry, &'a [u8]);

fn next_entry(tree: &[u8]) -> Result<Next<'_>, Error> {
    const BAD: Error = Error::Bad("a tree");
    let space = tree.iter().take(8).position(|b| *b == b' ').ok_or(BAD)?;
    let (mode, rest) = (&tree[..space], &tree[space + 1..]);
    let end = rest.iter().position(|b| *b == 0).ok_or(BAD)?;
    let id = rest.get(end + 1..end + 21).ok_or(BAD)?;
    let mode = std::str::from_utf8(mode).ok().ok_or(BAD)?;
    let entry = Entry {
        mode: u32::from_str_radix(mode, 8).ok().ok_or(BAD)?,
        id: Oid::from_bytes(id).ok_or(BAD)?,
    };
    Ok((&rest[..end], entry, &rest[end + 21..]))
}
