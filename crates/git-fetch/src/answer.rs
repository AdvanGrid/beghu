//! An answer of protocol v2, as it arrives: packet lines (gitprotocol-common(5)), each four hex
//! digits of length and that many bytes, in sections with a line naming each. In the `packfile`
//! section the first byte of a line says whose it is: the pack's, a progress message's, or a last
//! word on what went wrong.

use crate::pack::Pack;
use crate::{Error, Limits, Object, Oid};

/// Past [`Limits::received`].
pub(crate) const RECEIVED: Error = Error::TooMuch("bytes received");
/// The longest message git gives that's kept.
const SAID_MAX: usize = 300;

/// The answer to one `fetch`.
pub struct Answer {
    lines: Lines,
    pack: Pack,
    in_pack: bool,
    ended: bool,
}

impl Answer {
    pub fn new(limits: Limits) -> Answer {
        Answer {
            lines: Lines::new(limits.received),
            pack: Pack::new(limits),
            in_pack: false,
            ended: false,
        }
    }

    /// Takes the answer's next bytes, and hands each object they complete to `sink`.
    pub fn push(&mut self, bytes: &[u8], sink: &mut dyn FnMut(Object)) -> Result<(), Error> {
        let Answer {
            lines,
            pack,
            in_pack,
            ended,
        } = self;
        lines.push(bytes, &mut |line| {
            if *ended {
                return Err(Error::Bad("more after the answer's end"));
            }
            match line {
                Line::Flush => *ended = true,
                Line::Between => {}
                Line::Text(line) if !*in_pack => {
                    // Before it, the sections on what's shared, which beghu doesn't ask for, and on
                    // where a history was cut, which the commits themselves show.
                    *in_pack = line.trim_ascii_end() == b"packfile";
                }
                Line::Text(line) => match line.split_first() {
                    Some((1, bytes)) => pack.push(bytes, sink)?,
                    Some((2, _)) => {}
                    Some((3, bytes)) => return Err(said(bytes)),
                    _ => return Err(Error::Bad("a line of no band")),
                },
            }
            Ok(())
        })
    }

    pub fn finish(self) -> Result<(), Error> {
        if !self.ended {
            return Err(Error::Bad("the answer stopped short"));
        }
        self.pack.finish()
    }
}

/// Git's own words for what went wrong.
fn said(words: &[u8]) -> Error {
    let words = String::from_utf8_lossy(words);
    let words = words.trim();
    if let Some((_, id)) = words.rsplit_once("not our ref ")
        && let Ok(id) = id.trim().parse::<Oid>()
    {
        return Error::Missing(id);
    }
    let plain = words.chars().filter(|c| !c.is_control());
    Error::Git(plain.take(SAID_MAX).collect())
}

pub(crate) enum Line<'a> {
    Text(&'a [u8]),
    /// Between two sections.
    Between,
    Flush,
}

/// Bytes cut into packet lines.
pub(crate) struct Lines {
    buf: Vec<u8>,
    left: u64,
}

impl Lines {
    pub fn new(most: u64) -> Lines {
        Lines {
            buf: Vec::new(),
            left: most,
        }
    }

    pub fn push(
        &mut self,
        bytes: &[u8],
        each: &mut dyn FnMut(Line<'_>) -> Result<(), Error>,
    ) -> Result<(), Error> {
        self.left = self.left.checked_sub(bytes.len() as u64).ok_or(RECEIVED)?;
        self.buf.extend_from_slice(bytes);
        let mut at = 0;
        while let Some(len) = self.buf.get(at..at + 4) {
            let len = std::str::from_utf8(len)
                .ok()
                .filter(|s| !s.starts_with('+'))
                .and_then(|s| usize::from_str_radix(s, 16).ok())
                .ok_or(Error::Bad("not a packet line"))?;
            match len {
                0 => each(Line::Flush)?,
                1 => each(Line::Between)?,
                2 | 3 => return Err(Error::Bad("not a packet line")),
                _ => {
                    let Some(line) = self.buf.get(at + 4..at + len) else {
                        break;
                    };
                    match line.strip_prefix(b"ERR ") {
                        Some(words) => return Err(said(words)),
                        None => each(Line::Text(line))?,
                    }
                }
            }
            at += len.max(4);
        }
        self.buf.drain(..at);
        Ok(())
    }

    /// Whether nothing is left half read.
    pub fn whole(&self) -> bool {
        self.buf.is_empty()
    }
}

/// Where a ref is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ref {
    pub name: String,
    pub id: Oid,
    /// The ref it stands for: `HEAD`'s is the default branch.
    pub target: Option<String>,
}

/// The answer to `ls-refs`: `<id> <name>` a line, and perhaps ` symref-target:<name>`.
pub(crate) struct Refs {
    lines: Lines,
    pub refs: Vec<Ref>,
    ended: bool,
}

impl Refs {
    pub fn new(most: u64) -> Refs {
        Refs {
            lines: Lines::new(most),
            refs: Vec::new(),
            ended: false,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<(), Error> {
        let Refs { lines, refs, ended } = self;
        lines.push(bytes, &mut |line| {
            match line {
                Line::Flush => *ended = true,
                Line::Between => {}
                Line::Text(line) => {
                    let line = String::from_utf8_lossy(line);
                    let mut words = line.trim_end_matches('\n').split(' ');
                    let id = words.next().unwrap_or_default().parse()?;
                    let name = words.next().ok_or(Error::Bad("a ref with no name"))?;
                    let target = words.find_map(|w| w.strip_prefix("symref-target:"));
                    refs.push(Ref {
                        name: name.to_owned(),
                        id,
                        target: target.map(str::to_owned),
                    });
                }
            }
            Ok(())
        })
    }

    pub fn finish(self) -> Result<Vec<Ref>, Error> {
        match self.ended && self.lines.whole() {
            true => Ok(self.refs),
            false => Err(Error::Bad("the answer stopped short")),
        }
    }
}
