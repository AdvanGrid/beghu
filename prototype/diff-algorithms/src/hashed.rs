//! GitHub's rows (gix-imara-diff's Myers) without either file's text in memory: each line is read
//! once, hashed to 128 bits and given an id with its indent. The hunk list is line numbers, so the
//! rows are read back from the stored files when they're served.
use crate::algo::Hunk;
use gix_imara_diff::{Algorithm, Diff, IndentHeuristic, IndentLevel, Token};
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher, RandomState};
use std::io::BufRead;

pub struct Lines { ids: HashMap<u128, u32>, indent: Vec<IndentLevel>, a: RandomState, b: RandomState }

impl Lines {
    pub fn new() -> Self { Self { ids: HashMap::new(), indent: vec![], a: RandomState::new(), b: RandomState::new() } }

    /// A line longer than the reader's buffer is hashed in pieces, so a 20 MB line costs no memory.
    pub fn read(&mut self, mut r: impl BufRead) -> std::io::Result<Vec<Token>> {
        let mut out = vec![];
        let (mut a, mut b) = (self.a.build_hasher(), self.b.build_hasher());
        let (mut head, mut any) = ([0u8; 256], 0usize);
        loop {
            let buf = r.fill_buf()?;
            if buf.is_empty() { break }
            let (part, end) = match buf.iter().position(|&c| c == b'\n') { Some(i) => (&buf[..=i], true), None => (buf, false) };
            a.write(part); b.write(part);
            if any < 256 { let n = part.len().min(256 - any); head[any..any + n].copy_from_slice(&part[..n]) }
            any += part.len();
            let n = part.len();
            r.consume(n);
            if end { out.push(self.id(&a, &b, any, &head)); a = self.a.build_hasher(); b = self.b.build_hasher(); any = 0 }
        }
        if any > 0 { out.push(self.id(&a, &b, any, &head)) }
        Ok(out)
    }

    fn id(&mut self, a: &impl Hasher, b: &impl Hasher, len: usize, head: &[u8; 256]) -> Token {
        let k = self.ids.len() as u32;
        let id = *self.ids.entry((a.finish() as u128) << 64 | b.finish() as u128).or_insert(k);
        if id == k { self.indent.push(IndentLevel::for_ascii_line(head[..len.min(256)].iter().copied(), 8)) }
        Token(id)
    }

    pub fn diff(&self, old: &[Token], new: &[Token]) -> Vec<Hunk> {
        let mut d = Diff::default();
        d.compute_with(Algorithm::Myers, old, new, self.ids.len() as u32);
        d.postprocess_with(old, new, IndentHeuristic::new(|t: Token| self.indent[t.0 as usize]));
        d.hunks().map(|h| (h.before, h.after)).collect()
    }
}
