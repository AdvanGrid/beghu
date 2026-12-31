//! A repo's history in memory: which commit comes after which, for the merge base of two of them,
//! what's between, and how far behind one is. Nothing but SHAs, parents and dates: a repo of ten
//! thousand commits is about a megabyte.

use git_fetch::Oid;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};

/// The most commits a fetch says it has: git needs only the tips, newest first.
const HAVES: usize = 256;

#[derive(Default)]
pub(super) struct Graph {
    nodes: Vec<Node>,
    at: HashMap<Oid, u32>,
}

struct Node {
    id: Oid,
    parents: Vec<u32>,
    /// When it was committed.
    date: i64,
}

/// A commit to add: its name, its parents, and when it was committed.
pub(super) type Dated = (Oid, Vec<Oid>, i64);

/// How a PR's head stands to its base branch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Compared {
    pub merge_base: Oid,
    /// How many commits the base branch has that the head doesn't.
    pub behind: i64,
    /// The PR's own commits, oldest first: none before one it came from.
    pub commits: Vec<Oid>,
}

/// Which commits a base branch has. Working that out reads the whole history: once is enough for
/// every PR that goes to it.
pub(super) struct Base(Vec<bool>);

impl Graph {
    pub fn has(&self, id: &Oid) -> bool {
        self.at.contains_key(id)
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// Adds the commits, in any order, that have everything before them here or among them, and gives
    /// back the others.
    pub fn add(&mut self, commits: Vec<Dated>) -> Vec<Dated> {
        let new: Vec<Dated> = commits.into_iter().filter(|c| !self.has(&c.0)).collect();
        let (new, others) = self.rooted(new);
        for (id, _, date) in &new {
            self.at.entry(*id).or_insert_with(|| {
                self.nodes.push(Node {
                    id: *id,
                    parents: Vec::new(),
                    date: *date,
                });
                self.nodes.len() as u32 - 1
            });
        }
        for (id, parents, _) in &new {
            let parents = parents.iter().map(|p| self.at[p]).collect();
            self.nodes[self.at[id] as usize].parents = parents;
        }
        others
    }

    /// `new` in two: the ones with everything before them here or among them, and the others.
    fn rooted(&self, new: Vec<Dated>) -> (Vec<Dated>, Vec<Dated>) {
        let coming: HashSet<Oid> = new.iter().map(|c| c.0).collect();
        let lacks = |c: &Dated| c.1.iter().any(|p| !coming.contains(p) && !self.has(p));
        let mut next: Vec<Oid> = new.iter().filter(|c| lacks(c)).map(|c| c.0).collect();
        if next.is_empty() {
            return (new, Vec::new());
        }
        // Whatever comes after one that lacks something lacks it too.
        let mut after: HashMap<Oid, Vec<Oid>> = HashMap::new();
        for (id, parents, _) in &new {
            for p in parents {
                after.entry(*p).or_default().push(*id);
            }
        }
        let mut out: HashSet<Oid> = next.iter().copied().collect();
        while let Some(id) = next.pop() {
            for c in after.get(&id).into_iter().flatten() {
                if out.insert(*c) {
                    next.push(*c);
                }
            }
        }
        new.into_iter().partition(|c| !out.contains(&c.0))
    }

    /// The commits nothing here comes after, the newest first: everything else is before one.
    pub fn tips(&self) -> Vec<Oid> {
        let mut inner = vec![false; self.nodes.len()];
        for n in &self.nodes {
            for p in &n.parents {
                inner[*p as usize] = true;
            }
        }
        let mut tips: Vec<&Node> = self
            .nodes
            .iter()
            .zip(inner)
            .filter(|(_, inner)| !inner)
            .map(|(n, _)| n)
            .collect();
        tips.sort_by_key(|n| Reverse(n.date));
        tips.iter().take(HAVES).map(|n| n.id).collect()
    }

    /// Which commits `from` comes after, itself among them.
    fn before(&self, from: u32) -> Vec<bool> {
        let mut seen = vec![false; self.nodes.len()];
        let mut next = vec![from];
        seen[from as usize] = true;
        while let Some(n) = next.pop() {
            for &p in &self.nodes[n as usize].parents {
                if !std::mem::replace(&mut seen[p as usize], true) {
                    next.push(p);
                }
            }
        }
        seen
    }

    /// A base branch that's at `id`, to compare heads against; `None` if it isn't here.
    pub fn base(&self, id: &Oid) -> Option<Base> {
        Some(Base(self.before(*self.at.get(id)?)))
    }

    /// `head` against its base branch; `None` if it isn't here, or if they have nothing in common.
    pub fn compare(&self, base: &Base, head: &Oid) -> Option<Compared> {
        let head = *self.at.get(head)?;
        let has_base = &base.0;
        let has_head = self.before(head);
        let both: Vec<u32> = (0..self.nodes.len() as u32)
            .filter(|n| has_base[*n as usize] && has_head[*n as usize])
            .collect();
        // The best of what they share: one no other of them comes after. Of several, the newest,
        // as git picks.
        let mut later = vec![false; self.nodes.len()];
        for n in &both {
            for p in &self.nodes[*n as usize].parents {
                later[*p as usize] = true;
            }
        }
        let best = both
            .iter()
            .filter(|n| !later[**n as usize])
            .max_by_key(|n| (self.nodes[**n as usize].date, Reverse(**n)))?;
        let own = |n: u32| has_head[n as usize] && !has_base[n as usize];
        let behind = (0..self.nodes.len())
            .filter(|n| has_base[*n] && !has_head[*n])
            .count();
        Some(Compared {
            merge_base: self.nodes[*best as usize].id,
            behind: behind as i64,
            commits: self.oldest_first(own),
        })
    }

    /// The commits `of` picks: by date, but none before one it comes after.
    fn oldest_first(&self, of: impl Fn(u32) -> bool) -> Vec<Oid> {
        let picked: Vec<u32> = (0..self.nodes.len() as u32).filter(|n| of(*n)).collect();
        let mut after: HashMap<u32, usize> = picked.iter().map(|n| (*n, 0)).collect();
        for n in &picked {
            for p in &self.nodes[*n as usize].parents {
                if let Some(count) = after.get_mut(p) {
                    *count += 1;
                }
            }
        }
        // Newest first, a commit once all that come after it are out. Git sends the newest first,
        // so of two of one second, the one it sent first.
        let by_date = |n: u32| (self.nodes[n as usize].date, Reverse(n));
        let ready = picked.iter().filter(|n| after[n] == 0);
        let mut ready: BinaryHeap<_> = ready.map(|n| by_date(*n)).collect();
        let mut out = Vec::with_capacity(picked.len());
        while let Some((_, Reverse(n))) = ready.pop() {
            out.push(self.nodes[n as usize].id);
            for p in &self.nodes[n as usize].parents {
                if let Some(count) = after.get_mut(p) {
                    *count -= 1;
                    if *count == 0 {
                        ready.push(by_date(*p));
                    }
                }
            }
        }
        out.reverse();
        out
    }
}
