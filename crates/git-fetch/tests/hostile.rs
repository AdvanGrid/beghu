//! The git client against answers nobody honest sends: a pack that lies about its sizes, its count,
//! its bases or its sum, one that swells when it's inflated, one cut short, and every byte of a good
//! one spoilt in turn. Beside them, packs git itself made, which have to come out as git reads them.
//!
//! These are at the crate's own surface, not the server's (`AGENTS.md`, "The allowed exceptions"):
//! Fake GitHub serves real git, so only bytes made by hand show what a bad pack does. That the server
//! goes on after one is in `crates/server/tests/code.rs`.

use flate2::Compression;
use flate2::write::ZlibEncoder;
use git_fetch::{Answer, Error, Fetch, Git, Kind, Limits, Object, Oid, Token, Trees, parse_commit};
use ring::digest::{SHA1_FOR_LEGACY_USE_ONLY as SHA1, digest};
use std::io::{Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const COMMIT: u8 = 1;
const TREE: u8 = 2;
const BLOB: u8 = 3;
const OFS_DELTA: u8 = 6;
const REF_DELTA: u8 = 7;

fn limits() -> Limits {
    Limits {
        received: 1 << 20,
        objects: 100,
        object: 1 << 20,
        inflated: 2 << 20,
        ..Limits::default()
    }
}

fn zlib(data: &[u8]) -> Vec<u8> {
    let mut z = ZlibEncoder::new(Vec::new(), Compression::default());
    z.write_all(data).unwrap();
    z.finish().unwrap()
}

/// An object's header: its kind, and the size it says it has.
fn header(kind: u8, mut size: u64) -> Vec<u8> {
    let mut out = vec![kind << 4 | (size & 15) as u8];
    size >>= 4;
    while size > 0 {
        *out.last_mut().unwrap() |= 128;
        out.push((size & 127) as u8);
        size >>= 7;
    }
    out
}

/// An object that says it has `size` bytes, and has `data`.
fn says(kind: u8, size: u64, base: &[u8], data: &[u8]) -> Vec<u8> {
    [header(kind, size), base.to_vec(), zlib(data)].concat()
}

fn object(kind: u8, data: &[u8]) -> Vec<u8> {
    says(kind, data.len() as u64, &[], data)
}

fn delta(kind: u8, base: &[u8], data: &[u8]) -> Vec<u8> {
    says(kind, data.len() as u64, base, data)
}

/// A size as a delta gives it.
fn number(mut n: u64) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let b = (n & 127) as u8;
        n >>= 7;
        out.push(b | if n > 0 { 128 } else { 0 });
        if n == 0 {
            return out;
        }
    }
}

/// How far back a delta's base begins.
fn back(mut n: usize) -> Vec<u8> {
    let mut out = vec![(n & 127) as u8];
    while n > 127 {
        n = (n >> 7) - 1;
        out.insert(0, 128 | (n & 127) as u8);
    }
    out
}

/// A delta's bytes: the sizes it gives, and its instructions.
fn ops(from: u64, to: u64, ops: &[u8]) -> Vec<u8> {
    [number(from), number(to), ops.to_vec()].concat()
}

/// A pack of `objects` that says it has `count`.
fn pack_of(count: u32, objects: &[Vec<u8>]) -> Vec<u8> {
    let mut out = b"PACK\0\0\0\x02".to_vec();
    out.extend(count.to_be_bytes());
    out.extend(objects.concat());
    let sum = digest(&SHA1, &out);
    out.extend(sum.as_ref());
    out
}

fn pack(objects: &[Vec<u8>]) -> Vec<u8> {
    pack_of(objects.len() as u32, objects)
}

fn line(bytes: &[u8]) -> Vec<u8> {
    [format!("{:04x}", bytes.len() + 4).as_bytes(), bytes].concat()
}

/// The pack as a `fetch` is answered with it.
fn answer(pack: &[u8]) -> Vec<u8> {
    let mut out = [line(b"packfile\n"), line(b"\x02Counting objects\n")].concat();
    for chunk in pack.chunks(1_000) {
        out.extend(line(&[&[1], chunk].concat()));
    }
    out.extend(b"0000");
    out
}

/// Reads `bytes`, `at_once` at a time.
fn read_by(bytes: &[u8], at_once: usize, limits: Limits) -> (Vec<Object>, Result<(), Error>) {
    let mut got = Vec::new();
    let mut a = Answer::new(limits);
    for chunk in bytes.chunks(at_once) {
        if let Err(e) = a.push(chunk, &mut |o| got.push(o)) {
            return (got, Err(e));
        }
    }
    (got, a.finish())
}

fn read(bytes: &[u8]) -> (Vec<Object>, Result<(), Error>) {
    read_by(bytes, bytes.len(), limits())
}

/// Why a pack is refused.
fn refused(pack: &[u8]) -> String {
    match read(&answer(pack)).1 {
        Err(e) => e.to_string(),
        Ok(()) => panic!("a bad pack was taken"),
    }
}

fn data(objects: &[Object]) -> Vec<&[u8]> {
    objects.iter().map(|o| &*o.data).collect()
}

/// What git names a blob.
fn blob_name(data: &[u8]) -> Vec<u8> {
    let whole = [format!("blob {}\0", data.len()).as_bytes(), data].concat();
    digest(&SHA1, &whole).as_ref().to_vec()
}

#[test]
fn deltas_are_applied_whichever_side_of_their_base_they_come() {
    let base = b"one two three".as_slice();
    // Copies "one two ", then adds "four".
    let d = ops(13, 12, b"\x90\x08\x04four");
    let first = object(BLOB, base);
    let after = pack(&[first.clone(), delta(OFS_DELTA, &back(first.len()), &d)]);
    let (got, end) = read(&answer(&after));
    end.unwrap();
    assert_eq!(data(&got), [base, b"one two four"]);
    assert_eq!(got[1].kind, Kind::Blob);
    assert_eq!(got[1].id.0.to_vec(), blob_name(b"one two four"));

    let named = delta(REF_DELTA, &blob_name(base), &d);
    let before = pack(&[named.clone(), first]);
    let (got, end) = read(&answer(&before));
    end.unwrap();
    assert_eq!(data(&got), [base, b"one two four"]);

    assert!(refused(&pack(&[named])).contains("base isn't in the pack"));
}

#[test]
fn an_object_of_another_size_than_it_says_is_refused() {
    let more = refused(&pack(&[says(BLOB, 4, &[], b"five!")]));
    assert!(more.contains("larger than its header"), "{more}");
    let less = refused(&pack(&[says(BLOB, 6, &[], b"five!")]));
    assert!(less.contains("smaller than its header"), "{less}");
    let none = refused(&pack(&[says(BLOB, 0, &[], b"five!")]));
    assert!(none.contains("larger than its header"), "{none}");
}

#[test]
fn what_would_not_fit_is_refused_by_its_header() {
    // Nothing follows the header: it's refused before a byte is inflated.
    for (objects, count) in [
        (header(BLOB, (1 << 20) + 1), 1),
        (header(BLOB, 1 << 40), 1),
        (Vec::new(), 101),
        (Vec::new(), u32::MAX),
    ] {
        let mut a = Answer::new(limits());
        let head = [
            b"PACK\0\0\0\x02".as_slice(),
            &u32::to_be_bytes(count),
            &objects,
        ]
        .concat();
        let bytes = [line(b"packfile\n"), line(&[&[1], &*head].concat())].concat();
        let got = a.push(&bytes, &mut |_| {});
        assert!(matches!(got, Err(Error::TooMuch(_))), "{got:?}");
    }
    // So many of them that keeping each would take more than there's room for, whatever they hold.
    let many = Limits {
        objects: u32::MAX,
        ..limits()
    };
    let head = [b"PACK\0\0\0\x02".as_slice(), &20_000u32.to_be_bytes()].concat();
    let (_, end) = read_by(&answer(&head), 1 << 20, many);
    assert!(matches!(end, Err(Error::TooMuch(_))), "{end:?}");
    let endless = [vec![BLOB << 4 | 128], vec![255; 9], vec![1]].concat();
    assert!(refused(&pack(&[endless])).contains("an object's size"));
    // Each is small enough, together they aren't.
    let mb = object(BLOB, &vec![0; 1 << 20]);
    assert!(refused(&pack(&[mb.clone(), mb.clone(), mb])).contains("the objects of a pack"));
}

#[test]
fn what_swells_stops_at_the_size_it_gave() {
    // 100 MB of zeros in 100 KB, in an object that says it has ten bytes.
    let bomb = says(BLOB, 10, &[], &vec![0; 100 << 20]);
    assert!(refused(&pack(&[bomb])).contains("larger than its header"));

    // A delta of a few bytes that copies its base again and again.
    let base = vec![7; 1 << 16];
    let copies = |to: u64, n: usize| ops(1 << 16, to, &b"\x80".repeat(n));
    let first = object(BLOB, &base);
    let grow = |d: &[u8]| delta(OFS_DELTA, &back(first.len()), d);
    let said = refused(&pack(&[first.clone(), grow(&copies(64 << 20, 1 << 10))]));
    assert!(said.contains("too much: one object"), "{said}");
    let said = refused(&pack(&[first.clone(), grow(&copies(10, 1 << 10))]));
    assert!(said.contains("makes more than it says"), "{said}");
}

#[test]
fn a_delta_that_lies_is_refused() {
    let base = b"one two three".as_slice();
    let first = object(BLOB, base);
    let with = |d: &[u8]| {
        refused(&pack(&[
            first.clone(),
            delta(OFS_DELTA, &back(first.len()), d),
        ]))
    };
    assert!(with(&ops(12, 8, b"\x90\x08")).contains("base of another size"));
    assert!(with(&ops(13, 20, b"\x90\x08")).contains("makes less than it says"));
    // It copies from past the base's end, and it stops in the middle of an instruction.
    assert!(with(&ops(13, 8, b"\x91\x0a\x08")).contains("a delta"));
    assert!(with(&ops(13, 8, b"\x91\x0a")).contains("a delta"));
    assert!(with(&ops(13, 8, b"\x08abc")).contains("a delta"));
    assert!(with(&ops(13, 8, b"\x00")).contains("a delta"));
    assert!(with(b"").contains("a delta"));
    assert!(with(&[255; 20]).contains("a delta"));
    // Its base is where no object begins, or before the pack.
    let nowhere = pack(&[first.clone(), delta(OFS_DELTA, &back(3), &ops(13, 0, b""))]);
    assert!(refused(&nowhere).contains("base isn't in the pack"));
    let before = pack(&[delta(OFS_DELTA, &back(13), &ops(13, 0, b""))]);
    assert!(refused(&before).contains("a delta's base"));
}

#[test]
fn a_pack_that_is_cut_short_or_spoilt_is_refused() {
    let good = pack(&[object(BLOB, b"one"), object(BLOB, b"two")]);
    let mut spoilt = good.clone();
    *spoilt.last_mut().unwrap() ^= 1;
    assert!(refused(&spoilt).contains("sum doesn't match"));
    assert!(refused(&good[..good.len() - 5]).contains("stopped short"));
    assert!(refused(&pack_of(3, &[object(BLOB, b"one")])).contains("a bad answer"));
    assert!(refused(&[&*good, b"more"].concat()).contains("more after"));
    assert!(refused(b"").contains("stopped short"));
    assert!(refused(b"JUNKJUNKJUNK").contains("not a pack"));
    let cut = answer(&good);
    let (_, end) = read(&cut[..cut.len() - 4]);
    assert!(end.unwrap_err().to_string().contains("stopped short"));
}

#[test]
fn gits_own_refusals_say_what_they_are() {
    let id = "00000000000000000000000000000000000000aa";
    let words = format!("ERR upload-pack: not our ref {id}");
    let (_, end) = read(&line(words.as_bytes()));
    assert!(matches!(end, Err(Error::Missing(o)) if o.to_string() == id));
    let late = [line(b"packfile\n"), line(b"\x03out of\x1b[31m memory\n")].concat();
    let (_, end) = read(&late);
    assert_eq!(end.unwrap_err().to_string(), "git said: out of[31m memory");
    for junk in [b"zzzz".as_slice(), b"0002", b"+123"] {
        assert!(read(junk).1.is_err());
    }
    let (_, end) = read_by(
        &answer(&pack(&[])),
        1,
        Limits {
            received: 20,
            ..limits()
        },
    );
    assert!(matches!(end, Err(Error::TooMuch(_))));
}

/// However a good answer is spoilt, it ends in an error or in objects that are what their names say.
#[test]
fn a_spoilt_byte_never_gets_through() {
    let base: Vec<u8> = (0..600u32).flat_map(|n| n.to_le_bytes()).collect();
    let first = object(BLOB, &base);
    let d = ops(2_400, 1_005, b"\xb1\x10\xe8\x03\x05fives");
    let good = pack(&[
        first.clone(),
        delta(OFS_DELTA, &back(first.len()), &d),
        object(TREE, b""),
    ]);
    let good = answer(&good);
    let (want, end) = read(&good);
    end.unwrap();
    assert_eq!(want.len(), 3);
    for at in 0..good.len() {
        for bit in [1, 16, 128] {
            let mut bad = good.clone();
            bad[at] ^= bit;
            let (got, end) = read_by(&bad, 97, limits());
            if end.is_ok() {
                assert_eq!(data(&got), data(&want), "byte {at}, bit {bit}");
            }
        }
    }
}

#[test]
fn trees_that_hold_each_other_cost_no_more_than_the_path_asked_for() {
    // Each tree has the one before it 50 times: 50^30 paths in 30 small trees.
    let mut trees = Trees::default();
    let mut pack_objects = Vec::new();
    let mut inside: Vec<u8> = [b"100644 file\0".as_slice(), &[9; 20]].concat();
    for _ in 0..30 {
        let whole = [format!("tree {}\0", inside.len()).as_bytes(), &inside].concat();
        let id = digest(&SHA1, &whole).as_ref().to_vec();
        pack_objects.push(object(TREE, &inside));
        inside = (0..50)
            .flat_map(|k| [format!("40000 d{k:02}\0").as_bytes(), &id].concat())
            .collect();
    }
    let (got, end) = read(&answer(&pack(&pack_objects)));
    end.unwrap();
    let root = got.last().unwrap().id;
    for o in got {
        trees.insert(o.id, o.data);
    }
    let deep = format!("{}file", "d49/".repeat(29));
    assert_eq!(trees.find(root, &deep).unwrap().unwrap().id, Oid([9; 20]));
    assert_eq!(trees.find(root, "d49/none").unwrap(), None);
    assert_eq!(trees.find(root, &format!("{deep}/x")).unwrap(), None);

    let mut bad = Trees::default();
    for (k, tree) in [
        b"100644".as_slice(),
        b"100644 x",
        b"100644 x\0abc",
        b"9 x\0",
    ]
    .into_iter()
    .enumerate()
    {
        let id = Oid([k as u8; 20]);
        bad.insert(id, tree.to_vec().into());
        assert!(bad.find(id, "x").is_err());
    }
    assert!(bad.find(Oid([99; 20]), "x").is_err(), "a tree nobody sent");
}

#[test]
fn a_commit_is_read_whatever_it_holds() {
    let id = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    let c = parse_commit(
        format!(
            "tree {id}\nparent {id}\nparent {id}\nauthor Ann <a@x> 12 +0200\ncommitter Bo <b@x> 34 \
             +0000\ngpgsig -----BEGIN\n parent nonsense\n -----END\n\nA title\n\nMore\n"
        )
        .as_bytes(),
    )
    .unwrap();
    assert_eq!(c.parents.len(), 2);
    assert_eq!((c.author.as_str(), c.email.as_str()), ("Ann", "a@x"));
    assert_eq!((c.authored_at, c.committed_at), (12, 34));
    assert_eq!(c.message, "A title\n\nMore");

    let latin = [format!("tree {id}\nauthor J\n\n").as_bytes(), b"Jos\xe9"].concat();
    assert_eq!(parse_commit(&latin).unwrap().message, "José");
    let odd = parse_commit(format!("tree {id}\nauthor >< x\n\n").as_bytes()).unwrap();
    assert_eq!(odd.authored_at, 0);
    let long = [
        format!("tree {id}\n\n").as_bytes(),
        "é".repeat(100_000).as_bytes(),
    ]
    .concat();
    assert_eq!(parse_commit(&long).unwrap().message.len(), 64 << 10);

    assert!(parse_commit(b"").is_err());
    assert!(parse_commit(b"tree nonsense\n\n").is_err());
    let parents = format!("parent {id}\n").repeat(1_001);
    let many = format!("tree {id}\n{parents}\n");
    assert!(matches!(
        parse_commit(many.as_bytes()),
        Err(Error::TooMuch(_))
    ));
}

fn git(dir: &std::path::Path, args: &[&str], stdin: &[u8]) -> Vec<u8> {
    let mut child = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .envs([("GIT_AUTHOR_NAME", "A"), ("GIT_AUTHOR_EMAIL", "a@x")])
        .envs([("GIT_COMMITTER_NAME", "C"), ("GIT_COMMITTER_EMAIL", "c@x")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("git runs");
    child.stdin.take().unwrap().write_all(stdin).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "git {args:?}");
    out.stdout
}

/// Packs git made, with deltas both ways, read the same as git reads them.
#[test]
fn packs_that_git_makes_come_out_as_git_reads_them() {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path();
    git(dir, &["init", "-q"], b"");
    std::fs::create_dir(dir.join("src")).unwrap();
    for n in 0..20u32 {
        let text: String = (0..2_000u32)
            .map(|k| format!("line {} of the file\n", if k % 97 == n { k * n } else { k }))
            .collect();
        std::fs::write(dir.join("src/main.rs"), text).unwrap();
        std::fs::write(dir.join(format!("f{n}")), n.to_string().repeat(n as usize)).unwrap();
        git(dir, &["add", "-A"], b"");
        git(dir, &["commit", "-qm", &format!("Commit {n}")], b"");
    }
    let names = String::from_utf8(git(dir, &["rev-list", "--objects", "--all"], b"")).unwrap();
    let names: Vec<&str> = names.lines().map(|l| &l[..40]).collect();
    let list = names.join("\n") + "\n";
    let mut deltas = 0;
    for how in [&["--delta-base-offset"][..], &[]] {
        let args = [&["pack-objects", "--stdout", "-q", "--window=20"], how].concat();
        let pack = git(dir, &args, list.as_bytes());
        for at_once in [1, 4_093, usize::MAX >> 1] {
            let bytes = answer(&pack);
            let (got, end) = read_by(&bytes, at_once.min(bytes.len()), Limits::default());
            end.unwrap();
            assert_eq!(got.len(), names.len());
            for o in &got {
                let kind = match o.kind {
                    Kind::Commit => "commit",
                    Kind::Tree => "tree",
                    Kind::Blob => "blob",
                    Kind::Tag => "tag",
                };
                if at_once == 4_093 {
                    let held = git(dir, &["cat-file", kind, &o.id.to_string()], b"");
                    assert_eq!(held, o.data);
                }
            }
        }
        // A pack much smaller than its twenty copies of a 50 KB file has deltas.
        deltas += usize::from(pack.len() < 60_000);
    }
    assert_eq!(deltas, 2);
}

/// A commit isn't a pack's only kind: each is named by its own word.
#[test]
fn kinds_are_told_apart() {
    let (got, end) = read(&answer(&pack(&[
        object(COMMIT, b"x"),
        object(4, b"x"),
        object(TREE, b""),
    ])));
    end.unwrap();
    let kinds: Vec<Kind> = got.iter().map(|o| o.kind).collect();
    assert_eq!(kinds, [Kind::Commit, Kind::Tag, Kind::Tree]);
    // Git's own name for the empty tree.
    assert_eq!(
        got[2].id.to_string(),
        "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
    );
    assert!(refused(&pack(&[object(5, b"x")])).contains("an object's kind"));
}

/// An HTTP/2 frame (RFC 9113, 4.1).
fn frame(kind: u8, flags: u8, stream: u32, payload: &[u8]) -> Vec<u8> {
    let len = (payload.len() as u32).to_be_bytes();
    let id = stream.to_be_bytes();
    [&len[1..], &[kind, flags], &id, payload].concat()
}

/// A git host whose every answer is a 200 whose body is `part`, sent again and again with `wait`
/// between, and never ends: where it is.
fn endless(part: Vec<u8>, wait: Duration) -> String {
    const HEADERS: u8 = 1;
    const SETTINGS: u8 = 4;
    fn serve(mut io: TcpStream, part: &[u8], wait: Duration) -> std::io::Result<()> {
        // The client's preface, then its frames up to the request.
        io.read_exact(&mut [0; 24])?;
        let stream = loop {
            let mut head = [0; 9];
            io.read_exact(&mut head)?;
            let len = u32::from_be_bytes([0, head[0], head[1], head[2]]);
            io.read_exact(&mut vec![0; len as usize])?;
            if head[3] == HEADERS {
                break u32::from_be_bytes([head[5], head[6], head[7], head[8]]);
            }
        };
        io.write_all(&frame(SETTINGS, 0, 0, b""))?;
        // `:status: 200` is the eighth of HPACK's own entries.
        io.write_all(&frame(HEADERS, 4, stream, &[0x88]))?;
        loop {
            io.write_all(&frame(0, 0, stream, part))?;
            std::thread::sleep(wait);
        }
    }
    let host = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = format!("http://{}", host.local_addr().unwrap());
    std::thread::spawn(move || {
        for io in host.incoming().flatten() {
            let part = part.clone();
            // It ends when the client goes.
            std::thread::spawn(move || drop(serve(io, &part, wait)));
        }
    });
    at
}

/// How the host's answer to each kind of question ended, and how long that took.
async fn asked(host: &str, limits: Limits) -> Vec<(Error, Duration)> {
    let token = Token::installation("t");
    let mut ends = Vec::new();
    for question in 0..3 {
        // A connection each: the host answers one question on it.
        let git = Git::new(host, limits.clone()).unwrap();
        let began = Instant::now();
        let end = match question {
            0 => {
                let fetch = Fetch::blobs(vec![Oid([1; 20])]);
                git.fetch("a/b", &token, &fetch, |_| {}).await
            }
            1 => git.refs("a/b", &token, &[]).await.map(drop),
            _ => git.warm("a/b", &token).await,
        };
        ends.push((end.unwrap_err(), began.elapsed()));
    }
    ends
}

/// A line that makes nothing, and costs what it takes to receive.
fn padding() -> Vec<u8> {
    line(&[b'.'; 900])
}

#[tokio::test]
async fn an_answer_that_goes_on_is_stopped_at_the_bytes_it_may_have() {
    let few = Limits {
        received: 20_000,
        ..limits()
    };
    // A list of branches is read as one: each line is a ref.
    let refs = line(format!("{} refs/heads/a\n", "a".repeat(40)).as_bytes());
    for part in [padding(), refs] {
        let ends = asked(&endless(part.clone(), Duration::ZERO), few.clone()).await;
        let of_refs = part != padding();
        for (k, (end, _)) in ends.iter().enumerate() {
            // The padding is no list, which its first line shows.
            if k != 1 || of_refs {
                let too_much = matches!(end, Error::TooMuch(what) if *what == "bytes received");
                assert!(too_much, "{ends:?}");
            }
        }
    }
}

#[tokio::test]
async fn an_answer_that_stops_or_drips_ends_when_its_time_does() {
    let short = |time: u64, silence: u64| Limits {
        time: Duration::from_millis(time),
        silence: Duration::from_millis(silence),
        ..limits()
    };
    let timed_out = |ends: Vec<(Error, Duration)>| {
        for (k, (end, took)) in ends.iter().enumerate() {
            // Neither part is a list of branches, which ends that question at once.
            let as_it_should = match k {
                1 => matches!(end, Error::Bad(_)),
                _ => matches!(end, Error::Http(why) if why.contains("timed out")),
            };
            assert!(as_it_should && *took < Duration::from_secs(20), "{ends:?}");
        }
    };
    // Nothing comes after the first part.
    let silent = endless(padding(), Duration::from_secs(3_600));
    timed_out(asked(&silent, short(60_000, 300)).await);
    // Something always does, never long after the last, and never the end.
    let drips = endless(line(b"\x02."), Duration::from_millis(50));
    timed_out(asked(&drips, short(700, 30_000)).await);
}
