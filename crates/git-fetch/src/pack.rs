//! A pack taken apart as its bytes arrive (gitformat-pack(5)): `PACK`, a version, a count, the
//! objects, and the SHA-1 of all that. An object is its kind and size, for a delta its base, and a
//! zlib stream. Each is handed over the moment it's whole.

use crate::{EACH, Error, Kind, Limits, Object, Oid};
use bytes::Bytes;
use flate2::{Decompress, FlushDecompress, Status};
use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY as SHA1, digest};
use std::collections::HashMap;

/// How much is inflated at a time.
const CHUNK: usize = 32 << 10;

/// What a delta is made from.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Base {
    /// The object that begins at this byte of the pack.
    At(u64),
    Named(Oid),
}

#[derive(Clone, Copy)]
enum What {
    Whole(Kind),
    Delta(Base),
}

enum State {
    Header,
    /// Between two objects.
    Next,
    Inflating {
        at: u64,
        what: What,
        size: usize,
        out: Vec<u8>,
        zlib: Box<Decompress>,
    },
    Trailer,
    Done,
}

/// The pack read so far, and every object in it: any may be a later one's base.
pub(crate) struct Pack {
    limits: Limits,
    state: State,
    /// Bytes that came and aren't read yet: at most a header's worth stays between two pushes.
    buf: Vec<u8>,
    /// How far into the pack the next byte of `buf` is.
    at: u64,
    sum: Context,
    left: u32,
    inflated: u64,
    objects: Vec<Object>,
    by_place: HashMap<u64, usize>,
    by_name: HashMap<Oid, usize>,
    /// Deltas whose base hasn't come, by that base.
    waiting: HashMap<Base, Vec<(u64, Vec<u8>)>>,
    scratch: Box<[u8]>,
    /// The last object's, for the next: its tables are larger than most objects.
    spare: Option<Box<Decompress>>,
}

impl Pack {
    pub fn new(limits: Limits) -> Pack {
        Pack {
            limits,
            state: State::Header,
            buf: Vec::new(),
            at: 0,
            sum: Context::new(&SHA1),
            left: 0,
            inflated: 0,
            objects: Vec::new(),
            by_place: HashMap::new(),
            by_name: HashMap::new(),
            waiting: HashMap::new(),
            scratch: vec![0; CHUNK].into(),
            spare: None,
        }
    }

    /// Takes the next bytes of the pack, and hands each object they complete to `sink`.
    pub fn push(&mut self, bytes: &[u8], sink: &mut dyn FnMut(Object)) -> Result<(), Error> {
        let mut buf = std::mem::take(&mut self.buf);
        buf.extend_from_slice(bytes);
        let mut used = 0;
        while let Some(n) = self.step(&buf[used..], sink)? {
            used += n;
        }
        buf.drain(..used);
        self.buf = buf;
        Ok(())
    }

    /// The pack's end: everything it promised came, and matched its sum.
    pub fn finish(&self) -> Result<(), Error> {
        match self.state {
            State::Done => Ok(()),
            _ => Err(Error::Bad("the pack stopped short")),
        }
    }

    /// One step through `buf`: the bytes it used, or `None` if it takes more to go on.
    fn step(&mut self, buf: &[u8], sink: &mut dyn FnMut(Object)) -> Result<Option<usize>, Error> {
        match std::mem::replace(&mut self.state, State::Done) {
            State::Header => {
                let Some(head) = buf.get(..12) else {
                    self.state = State::Header;
                    return Ok(None);
                };
                let number = |at: usize| {
                    u32::from_be_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]])
                };
                if &head[..4] != b"PACK" || number(4) != 2 {
                    return Err(Error::Bad("not a pack"));
                }
                self.left = number(8);
                // Known before the first of them came.
                if self.left > self.limits.objects
                    || u64::from(self.left) * EACH > self.limits.inflated
                {
                    return Err(Error::TooMuch("objects in a pack"));
                }
                self.took(head);
                self.state = self.between();
                Ok(Some(12))
            }
            State::Next => {
                let Some((n, what, size)) = self.header(buf)? else {
                    self.state = State::Next;
                    return Ok(None);
                };
                let at = self.at;
                self.took(&buf[..n]);
                let mut zlib = self
                    .spare
                    .take()
                    .unwrap_or_else(|| Box::new(Decompress::new(true)));
                zlib.reset(true);
                self.state = State::Inflating {
                    at,
                    what,
                    size,
                    out: Vec::with_capacity(size.min(CHUNK)),
                    zlib,
                };
                Ok(Some(n))
            }
            State::Inflating {
                at,
                what,
                size,
                mut out,
                mut zlib,
            } => {
                if buf.is_empty() {
                    self.state = State::Inflating {
                        at,
                        what,
                        size,
                        out,
                        zlib,
                    };
                    return Ok(None);
                }
                // One byte of room past its size: an object with more than it said shows there.
                let room = (size - out.len() + 1).min(CHUNK);
                let (before_in, before_out) = (zlib.total_in(), zlib.total_out());
                let status = zlib
                    .decompress(buf, &mut self.scratch[..room], FlushDecompress::None)
                    .map_err(|_| Error::Bad("an object that isn't zlib"))?;
                let used = (zlib.total_in() - before_in) as usize;
                let made = (zlib.total_out() - before_out) as usize;
                if made > size - out.len() {
                    return Err(Error::Bad("an object larger than its header says"));
                }
                if out.capacity() - out.len() < made {
                    // Twice as much as it has, and never past its size: it's kept as it is.
                    out.reserve_exact(out.len().max(made).min(size - out.len()));
                }
                out.extend_from_slice(&self.scratch[..made]);
                self.took(&buf[..used]);
                if status == Status::StreamEnd {
                    if out.len() != size {
                        return Err(Error::Bad("an object smaller than its header says"));
                    }
                    self.left -= 1;
                    self.spare = Some(zlib);
                    self.whole(at, what, out, sink)?;
                    self.state = self.between();
                    return Ok(Some(used));
                }
                if used == 0 && made == 0 {
                    return Err(Error::Bad("an object that never ends"));
                }
                self.state = State::Inflating {
                    at,
                    what,
                    size,
                    out,
                    zlib,
                };
                Ok(Some(used))
            }
            State::Trailer => {
                let Some(sum) = buf.get(..20) else {
                    self.state = State::Trailer;
                    return Ok(None);
                };
                if self.sum.clone().finish().as_ref() != sum {
                    return Err(Error::Bad("a pack whose sum doesn't match"));
                }
                if !self.waiting.is_empty() {
                    return Err(Error::Bad("a delta whose base isn't in the pack"));
                }
                Ok(Some(20))
            }
            State::Done if buf.is_empty() => Ok(None),
            State::Done => Err(Error::Bad("more after the pack's end")),
        }
    }

    fn took(&mut self, bytes: &[u8]) {
        self.sum.update(bytes);
        self.at += bytes.len() as u64;
    }

    fn between(&self) -> State {
        match self.left {
            0 => State::Trailer,
            _ => State::Next,
        }
    }

    /// An object's kind, size and base, and how many bytes said so.
    fn header(&mut self, buf: &[u8]) -> Result<Option<(usize, What, usize)>, Error> {
        let mut bytes = buf.iter().copied();
        let mut n = 1;
        let Some(first) = bytes.next() else {
            return Ok(None);
        };
        let (mut size, mut shift, mut more) = ((first & 15) as u64, 4, first & 128 != 0);
        while more {
            let Some(b) = bytes.next() else {
                return Ok(None);
            };
            if shift > 46 {
                return Err(Error::Bad("an object's size"));
            }
            size |= ((b & 127) as u64) << shift;
            (shift, more, n) = (shift + 7, b & 128 != 0, n + 1);
        }
        let what = match (first >> 4) & 7 {
            1 => What::Whole(Kind::Commit),
            2 => What::Whole(Kind::Tree),
            3 => What::Whole(Kind::Blob),
            4 => What::Whole(Kind::Tag),
            6 => {
                // How far back its base begins. A longer number than this passes any pack's length.
                let mut back = 0u64;
                for k in 0.. {
                    let Some(b) = bytes.next() else {
                        return Ok(None);
                    };
                    if k > 6 {
                        return Err(Error::Bad("a delta's base"));
                    }
                    n += 1;
                    back = back << 7 | (b & 127) as u64;
                    if b & 128 == 0 {
                        break;
                    }
                    back += 1;
                }
                let base = self.at.checked_sub(back).filter(|_| back > 0);
                What::Delta(Base::At(base.ok_or(Error::Bad("a delta's base"))?))
            }
            7 => {
                let Some(id) = buf.get(n..n + 20).and_then(Oid::from_bytes) else {
                    return Ok(None);
                };
                n += 20;
                What::Delta(Base::Named(id))
            }
            _ => return Err(Error::Bad("an object's kind")),
        };
        self.room(size)?;
        self.inflated += EACH;
        Ok(Some((n, what, size as usize)))
    }

    /// Counts `size` more bytes held, if one object and the whole pack may have them.
    fn room(&mut self, size: u64) -> Result<(), Error> {
        if size > self.limits.object {
            return Err(Error::TooMuch("one object"));
        }
        self.inflated += size;
        match self.inflated > self.limits.inflated {
            true => Err(Error::TooMuch("the objects of a pack")),
            false => Ok(()),
        }
    }

    /// An object's bytes are all in: it's handed over, and so is every delta that waited for it, or
    /// it waits for its own base.
    fn whole(
        &mut self,
        at: u64,
        what: What,
        data: Vec<u8>,
        sink: &mut dyn FnMut(Object),
    ) -> Result<(), Error> {
        let mut ready = vec![(at, what, data)];
        while let Some((at, what, data)) = ready.pop() {
            let (kind, data) = match what {
                What::Whole(kind) => (kind, data),
                What::Delta(base) => {
                    let held = match base {
                        Base::At(place) => self.by_place.get(&place),
                        Base::Named(id) => self.by_name.get(&id),
                    };
                    let Some(&held) = held else {
                        self.waiting.entry(base).or_default().push((at, data));
                        continue;
                    };
                    let base = self.objects[held].data.clone();
                    let kind = self.objects[held].kind;
                    let size = result_size(&base, &data)?;
                    self.room(size.1)?;
                    (kind, apply(&base, &data[size.0..], size.1 as usize)?)
                }
            };
            let id = name(kind, &data);
            let object = Object {
                id,
                kind,
                data: Bytes::from(data),
            };
            self.by_place.insert(at, self.objects.len());
            self.by_name.insert(id, self.objects.len());
            self.objects.push(object.clone());
            sink(object);
            for base in [Base::At(at), Base::Named(id)] {
                for (at, data) in self.waiting.remove(&base).unwrap_or_default() {
                    ready.push((at, What::Delta(base), data));
                }
            }
        }
        Ok(())
    }
}

/// An object's name: the SHA-1 of its kind, its size and its bytes.
fn name(kind: Kind, data: &[u8]) -> Oid {
    let word = match kind {
        Kind::Commit => "commit",
        Kind::Tree => "tree",
        Kind::Blob => "blob",
        Kind::Tag => "tag",
    };
    let mut sum = Context::new(&SHA1);
    sum.update(format!("{word} {}\0", data.len()).as_bytes());
    sum.update(data);
    let sum = sum.finish();
    Oid::from_bytes(sum.as_ref()).unwrap_or_else(|| {
        // SHA-1 is 20 bytes.
        unreachable!("{} bytes of SHA-1", digest(&SHA1, b"").as_ref().len())
    })
}

const DELTA: Error = Error::Bad("a delta");

/// A size as a delta gives it, seven bits a byte, and where it ends.
fn size_at(delta: &[u8], mut at: usize) -> Result<(usize, u64), Error> {
    let (mut size, mut shift) = (0u64, 0);
    loop {
        let b = *delta.get(at).ok_or(DELTA)?;
        if shift > 49 {
            return Err(DELTA);
        }
        size |= ((b & 127) as u64) << shift;
        (at, shift) = (at + 1, shift + 7);
        if b & 128 == 0 {
            return Ok((at, size));
        }
    }
}

/// Where a delta's instructions begin, and the size of what they make, once it's known to be a
/// delta of `base`.
fn result_size(base: &[u8], delta: &[u8]) -> Result<(usize, u64), Error> {
    let (at, from) = size_at(delta, 0)?;
    if from != base.len() as u64 {
        return Err(Error::Bad("a delta of a base of another size"));
    }
    size_at(delta, at)
}

/// What the instructions `ops` make of `base`: copies out of it, and bytes of their own.
fn apply(base: &[u8], mut ops: &[u8], size: usize) -> Result<Vec<u8>, Error> {
    let mut out = Vec::with_capacity(size.min(base.len() + ops.len()));
    while let Some((&op, rest)) = ops.split_first() {
        ops = rest;
        let from: &[u8] = if op & 128 != 0 {
            let mut number = |bits: std::ops::Range<u32>| -> Result<usize, Error> {
                let mut n = 0;
                for (k, bit) in bits.enumerate() {
                    if op & (1 << bit) != 0 {
                        let (&b, rest) = ops.split_first().ok_or(DELTA)?;
                        ops = rest;
                        n |= (b as usize) << (8 * k);
                    }
                }
                Ok(n)
            };
            let at = number(0..4)?;
            let len = match number(4..7)? {
                0 => 0x10000,
                n => n,
            };
            let end = at.checked_add(len).ok_or(DELTA)?;
            base.get(at..end).ok_or(DELTA)?
        } else if op == 0 {
            return Err(DELTA);
        } else {
            let own = ops.get(..op as usize).ok_or(DELTA)?;
            ops = &ops[op as usize..];
            own
        };
        if from.len() > size - out.len() {
            return Err(Error::Bad("a delta that makes more than it says"));
        }
        out.extend_from_slice(from);
    }
    match out.len() == size {
        true => Ok(out),
        false => Err(Error::Bad("a delta that makes less than it says")),
    }
}
