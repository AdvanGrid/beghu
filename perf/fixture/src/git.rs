//! Git, for the fixture's code and Fake GitHub's pushes: bare repos that hold only what's new in
//! them and borrow the rest from this clone (`objects/info/alternates`), read and written with the
//! `git` binary. Nothing here writes to the clone.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// What a git call failed with, or why it couldn't run.
pub type Result<T> = std::result::Result<T, String>;

/// This clone's object directory (a worktree's is its main clone's).
pub fn clone_objects() -> Result<PathBuf> {
    let here = env!("CARGO_MANIFEST_DIR");
    let out = output(
        command()
            .args(["-C", here, "rev-parse", "--path-format=absolute"])
            .arg("--git-common-dir"),
        None,
    )?;
    Ok(PathBuf::from(text(out)?.trim()).join("objects"))
}

/// Fails, saying what to run, unless this clone holds every commit of `needed`.
pub fn check_clone(needed: &[&str]) -> Result<()> {
    let objects = clone_objects()?;
    let clone = Repo {
        dir: objects.parent().map(Path::to_owned).unwrap_or_default(),
    };
    let asked = needed.iter().map(|s| format!("{s}\n")).collect::<String>();
    let held = text(clone.git(&["cat-file", "--batch-check"], Some(asked.as_bytes()))?)?;
    match held.lines().find(|l| !l.contains(" commit ")) {
        None => Ok(()),
        Some(l) => Err(format!(
            "the fixture's PRs are made of beghu's own merged PRs, and this clone doesn't hold commit {}. \
             It needs the full history: run `git fetch --unshallow` (in CI, check out with `fetch-depth: 0`)",
            l.split(' ').next().unwrap_or(l)
        )),
    }
}

/// Git with none of the caller's environment or config: the same bytes on every machine.
fn command() -> Command {
    let mut c = Command::new("git");
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().starts_with("GIT_") {
            c.env_remove(k);
        }
    }
    c.env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("LC_ALL", "C")
        .args(["-c", "safe.directory=*", "-c", "core.quotePath=false"]);
    c
}

fn output(c: &mut Command, stdin: Option<&[u8]>) -> Result<Vec<u8>> {
    let (code, out, err) = run(c, stdin)?;
    if code != 0 {
        return Err(format!("{c:?}: {}", err.trim()));
    }
    Ok(out)
}

fn run(c: &mut Command, stdin: Option<&[u8]>) -> Result<(i32, Vec<u8>, String)> {
    c.stdin(if stdin.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let mut child = c
        .spawn()
        .map_err(|e| format!("can't run git, which the fixture's code needs: {e}"))?;
    let input = child.stdin.take();
    let out = std::thread::scope(|s| {
        if let (Some(mut pipe), Some(bytes)) = (input, stdin) {
            // A git that stops early closes its end: its exit says why.
            s.spawn(move || {
                let _ = pipe.write_all(bytes);
            });
        }
        child.wait_with_output()
    })
    .map_err(|e| format!("running git: {e}"))?;
    Ok((
        out.status.code().unwrap_or(-1),
        out.stdout,
        String::from_utf8_lossy(&out.stderr).into_owned(),
    ))
}

fn text(bytes: Vec<u8>) -> Result<String> {
    String::from_utf8(bytes).map_err(|_| "git answered bytes that aren't UTF-8".to_owned())
}

/// A bare repo.
#[derive(Debug, Clone)]
pub struct Repo {
    dir: PathBuf,
}

/// A file a PR changes, as GitHub's `/files` lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct File {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous: Option<String>,
    /// `added`, `modified`, `removed`, `renamed` or `changed` (its mode only).
    pub status: String,
    pub additions: i64,
    pub deletions: i64,
    /// Its blob at the head; the base's for a removed file.
    pub sha: String,
    /// The size of its patch and how many lines that has: what GitHub's limits count. 0 for a
    /// file with nothing to show (a binary, a pure rename).
    pub patch_bytes: i64,
    pub patch_lines: i64,
}

/// One path that differs between two trees, renames not looked for: what a commit writes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub path: String,
    /// `(mode, blob)`, or `None` when the path goes.
    pub to: Option<(String, String)>,
}

/// What a commit made by [`Repo::commit_all`] does to its first parent's tree.
#[derive(Debug, Clone)]
pub enum Edit {
    /// The path takes a blob the repo holds, at a mode.
    Blob {
        path: String,
        mode: String,
        sha: String,
    },
    /// The path takes these bytes.
    Bytes {
        path: String,
        /// `100644`, or `100755` for one that runs.
        mode: &'static str,
        bytes: Vec<u8>,
    },
    Remove {
        path: String,
    },
    /// The path moves, as it is.
    Move {
        from: String,
        to: String,
    },
}

impl From<Change> for Edit {
    fn from(c: Change) -> Edit {
        match c.to {
            Some((mode, sha)) => Edit::Blob {
                path: c.path,
                mode,
                sha,
            },
            None => Edit::Remove { path: c.path },
        }
    }
}

/// A commit's parent: one that exists, or the `n`th (0-based) of the same [`Repo::commit_all`].
#[derive(Debug, Clone)]
pub enum Parent {
    Sha(String),
    Made(usize),
}

/// A commit to make.
#[derive(Debug, Clone)]
pub struct NewCommit {
    pub author: String,
    pub at: i64,
    pub message: String,
    /// The first one's tree is what `edits` change.
    pub parents: Vec<Parent>,
    pub edits: Vec<Edit>,
}

impl Repo {
    /// The repo at `dir`, which exists.
    pub fn at(dir: &Path) -> Repo {
        Repo {
            dir: dir.to_owned(),
        }
    }

    /// An empty bare repo at `dir`, reading objects from `alternates` too.
    pub fn create(dir: &Path, alternates: &[PathBuf]) -> Result<Repo> {
        let io = |e: std::io::Error| format!("making {}: {e}", dir.display());
        for d in ["objects/info", "objects/pack", "refs/heads"] {
            std::fs::create_dir_all(dir.join(d)).map_err(io)?;
        }
        std::fs::write(dir.join("HEAD"), "ref: refs/heads/main\n").map_err(io)?;
        std::fs::write(
            dir.join("config"),
            "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = true\n",
        )
        .map_err(io)?;
        let repo = Repo::at(dir);
        repo.set_alternates(alternates)?;
        Ok(repo)
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Where the repo's own new objects are.
    pub fn objects(&self) -> PathBuf {
        self.dir.join("objects")
    }

    /// Points the repo at the object directories it borrows from, when it isn't already.
    pub fn set_alternates(&self, alternates: &[PathBuf]) -> Result<()> {
        let path = self.dir.join("objects/info/alternates");
        let want: String = alternates
            .iter()
            .map(|a| format!("{}\n", a.display()))
            .collect();
        if std::fs::read_to_string(&path).is_ok_and(|has| has == want) {
            return Ok(());
        }
        std::fs::write(&path, want).map_err(|e| format!("writing {}: {e}", path.display()))
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut c = command();
        c.arg("--git-dir").arg(&self.dir).args(args);
        c
    }

    fn git(&self, args: &[&str], stdin: Option<&[u8]>) -> Result<Vec<u8>> {
        output(&mut self.command(args), stdin)
    }

    /// Whether the repo (or one it borrows from) holds commit `sha`.
    pub fn has_commit(&self, sha: &str) -> Result<bool> {
        let (code, _, _) = run(
            &mut self.command(&["cat-file", "-e", &format!("{sha}^{{commit}}")]),
            None,
        )?;
        Ok(code == 0)
    }

    /// What `git upload-pack` answers over HTTP, git's protocol v2: to `asked`, a command of it, or
    /// with none, which it speaks. As GitHub has it, it filters and gives any object by SHA. A
    /// refusal is in the answer.
    pub fn upload_pack(&self, asked: Option<&[u8]>) -> Result<Vec<u8>> {
        let mut c = command();
        c.env("GIT_PROTOCOL", "version=2")
            .args(["-c", "uploadpack.allowFilter=true"])
            .args(["-c", "uploadpack.allowAnySHA1InWant=true"])
            .args(["upload-pack", "--strict", "--stateless-rpc"]);
        if asked.is_none() {
            c.arg("--http-backend-info-refs");
        }
        c.arg(&self.dir);
        let (_, out, err) = run(&mut c, asked)?;
        match out.is_empty() {
            false => Ok(out),
            true => Err(format!("git upload-pack: {}", err.trim())),
        }
    }

    /// The kind and size of each of `shas`; `None` for one the repo doesn't hold.
    pub fn sizes(&self, shas: &[String]) -> Result<Vec<Option<(String, i64)>>> {
        let asked: String = shas.iter().map(|s| format!("{s}\n")).collect();
        let out = self.git(&["cat-file", "--batch-check"], Some(asked.as_bytes()))?;
        let one = |l: &str| {
            let mut words = l.split(' ').skip(1);
            let kind = words.next()?.to_owned();
            Some((kind, words.next()?.parse().ok()?))
        };
        Ok(text(out)?.lines().map(one).collect())
    }

    /// Who wrote each of the commits `shas`, and the lines it adds and takes away against its first
    /// parent.
    pub fn commit_lines(&self, shas: &[String]) -> Result<Vec<(String, i64, i64)>> {
        let asked: String = shas.iter().map(|s| format!("{s}\n")).collect();
        let args = [
            "log",
            "--no-walk=unsorted",
            "--stdin",
            "--diff-merges=first-parent",
            "-M",
            "--numstat",
            "--format=commit %H %an",
        ];
        let out = text(self.git(&args, Some(asked.as_bytes()))?)?;
        let mut found: HashMap<&str, (String, i64, i64)> = HashMap::new();
        let mut at = "";
        for line in out.lines().filter(|l| !l.is_empty()) {
            if let Some(rest) = line.strip_prefix("commit ") {
                let (sha, author) = rest.split_once(' ').unwrap_or((rest, ""));
                at = sha;
                found.insert(sha, (author.to_owned(), 0, 0));
                continue;
            }
            // A binary's are `-`.
            let mut n = line.split('\t').map(|n| n.parse::<i64>().unwrap_or(0));
            if let Some(c) = found.get_mut(at) {
                c.1 += n.next().unwrap_or(0);
                c.2 += n.next().unwrap_or(0);
            }
        }
        let missing = |s: &String| format!("git told nothing of commit {s}");
        shas.iter()
            .map(|s| found.get(s.as_str()).cloned().ok_or_else(|| missing(s)))
            .collect()
    }

    /// The commit `name` (a ref) points at; `None` when there's no such ref.
    pub fn resolve(&self, name: &str) -> Result<Option<String>> {
        let (code, out, _) = run(
            &mut self.command(&["rev-parse", "--verify", "--quiet", name]),
            None,
        )?;
        Ok((code == 0).then_some(text(out)?.trim().to_owned()))
    }

    /// The best common ancestor of two commits.
    pub fn merge_base(&self, a: &str, b: &str) -> Result<String> {
        Ok(text(self.git(&["merge-base", a, b], None)?)?
            .trim()
            .to_owned())
    }

    /// The tree a three-way merge of `ours` and `theirs` over `base` makes; `None` on a conflict.
    pub fn merge_tree(&self, base: &str, ours: &str, theirs: &str) -> Result<Option<String>> {
        let (code, out, err) = run(
            &mut self.command(&[
                "merge-tree",
                "--write-tree",
                &format!("--merge-base={base}"),
                ours,
                theirs,
            ]),
            None,
        )?;
        match code {
            0 => Ok(Some(text(out)?.trim().to_owned())),
            1 => Ok(None),
            _ => Err(format!("git merge-tree: {}", err.trim())),
        }
    }

    /// What a PR from `a` to `b` changes, as `/files` lists it: in path order, renames found.
    pub fn files(&self, a: &str, b: &str) -> Result<Vec<File>> {
        let out = self.git(
            &[
                "diff-tree",
                "-r",
                "-z",
                "-M",
                "--full-index",
                "--raw",
                "--numstat",
                a,
                b,
            ],
            None,
        )?;
        let out = String::from_utf8_lossy(&out).into_owned();
        let mut parts = out.split('\0').peekable();
        let mut files: Vec<File> = Vec::new();
        // The raw entries: `:mode mode sha sha X`, the path, and a rename's new path.
        while let Some(head) = parts.next_if(|p| p.starts_with(':')) {
            let f: Vec<&str> = head[1..].split(' ').collect();
            let [from_mode, to_mode, old, new, status] = f[..] else {
                return Err(format!("git diff-tree's line {head:?}"));
            };
            let first = parts.next().unwrap_or_default().to_owned();
            let (path, previous) = if status.starts_with(['R', 'C']) {
                (parts.next().unwrap_or_default().to_owned(), Some(first))
            } else {
                (first, None)
            };
            files.push(File {
                path,
                previous,
                status: match status.chars().next() {
                    Some('A') => "added",
                    Some('D') => "removed",
                    Some('R') => "renamed",
                    _ if old == new && from_mode != to_mode => "changed",
                    _ => "modified",
                }
                .into(),
                additions: 0,
                deletions: 0,
                sha: if status == "D" { old } else { new }.to_owned(),
                patch_bytes: 0,
                patch_lines: 0,
            });
        }
        // The counts, in the same order: `+\t-\tpath`, or `+\t-\t`, the old path, the new one.
        for f in &mut files {
            let line = parts.next().unwrap_or_default();
            let mut n = line.splitn(3, '\t');
            // A binary's are `-`: GitHub says 0 and 0.
            let mut count = || n.next().and_then(|c| c.parse().ok()).unwrap_or(0);
            (f.additions, f.deletions) = (count(), count());
            if n.next() == Some("") {
                parts.nth(1);
            }
        }
        self.measure_patches(a, b, &mut files)?;
        Ok(files)
    }

    /// Each file's patch size, from its first hunk on, as GitHub's `patch` starts.
    fn measure_patches(&self, a: &str, b: &str, files: &mut [File]) -> Result<()> {
        let out = self.git(&["diff-tree", "-r", "-p", "-M", a, b], None)?;
        let mut at = None;
        let mut next = 0;
        for line in out.split_inclusive(|b| *b == b'\n') {
            if line.starts_with(b"diff --git ") {
                (at, next) = (files.get_mut(next).map(|f| (f, false)), next + 1);
            } else if let Some((f, in_hunk)) = &mut at {
                *in_hunk |= line.starts_with(b"@@");
                if *in_hunk {
                    f.patch_bytes += line.len() as i64;
                    f.patch_lines += 1;
                }
            }
        }
        Ok(())
    }

    /// Every path that differs between two trees, in path order.
    pub fn changes(&self, a: &str, b: &str) -> Result<Vec<Change>> {
        let out = text(self.git(
            &[
                "diff-tree",
                "-r",
                "-z",
                "--no-renames",
                "--full-index",
                a,
                b,
            ],
            None,
        )?)?;
        let mut parts = out.split('\0');
        let mut changes = Vec::new();
        while let Some(head) = parts.next().filter(|h| h.starts_with(':')) {
            let f: Vec<&str> = head[1..].split(' ').collect();
            changes.push(Change {
                path: parts.next().unwrap_or_default().to_owned(),
                to: (f[4] != "D").then(|| (f[1].to_owned(), f[3].to_owned())),
            });
        }
        Ok(changes)
    }

    /// Every file of a commit or tree.
    pub fn paths(&self, at: &str) -> Result<HashSet<String>> {
        let out = self.git(&["ls-tree", "-r", "-z", "--name-only", at], None)?;
        Ok(String::from_utf8_lossy(&out)
            .split('\0')
            .map(str::to_owned)
            .collect())
    }

    /// The bytes of `path` at commit or tree `at`; `None` when there's no such file.
    pub fn read(&self, at: &str, path: &str) -> Result<Option<Vec<u8>>> {
        let (code, out, _) = run(
            &mut self.command(&["cat-file", "blob", &format!("{at}:{path}")]),
            None,
        )?;
        Ok((code == 0).then_some(out))
    }

    /// The commits after `base` up to `head`, oldest first: `(sha, unix time, message)`.
    pub fn log(&self, base: &str, head: &str) -> Result<Vec<(String, i64, String)>> {
        let out = text(self.git(
            &[
                "log",
                "-z",
                "--reverse",
                "--topo-order",
                "--format=%H%n%at%n%B",
                &format!("{base}..{head}"),
            ],
            None,
        )?)?;
        Ok(out
            .split('\0')
            .filter(|c| !c.is_empty())
            .map(|c| {
                let mut lines = c.splitn(3, '\n');
                let mut next = || lines.next().unwrap_or_default().to_owned();
                (
                    next(),
                    next().parse().unwrap_or(0),
                    next().trim_end().to_owned(),
                )
            })
            .collect())
    }

    /// Makes `commits` in one `git fast-import`, and answers their SHAs in order. The same commits
    /// always get the same SHAs.
    pub fn commit_all(&self, commits: &[NewCommit]) -> Result<Vec<String>> {
        if commits.is_empty() {
            return Ok(Vec::new());
        }
        // A name of its own, for its ref and its marks: two imports may run in one repo.
        let name = unique();
        let mut s: Vec<u8> = Vec::new();
        for (i, c) in commits.iter().enumerate() {
            let who = format!(
                "{0} <{0}@users.noreply.github.com> {1} +0000",
                c.author, c.at
            );
            s.extend(
                format!(
                    "commit refs/import/{name}\nmark :{}\nauthor {who}\ncommitter {who}\ndata {}\n{}\n",
                    i + 1,
                    c.message.len(),
                    c.message
                )
                .bytes(),
            );
            for (k, p) in c.parents.iter().enumerate() {
                let word = if k == 0 { "from" } else { "merge" };
                match p {
                    Parent::Sha(sha) => s.extend(format!("{word} {sha}\n").bytes()),
                    Parent::Made(n) => s.extend(format!("{word} :{}\n", n + 1).bytes()),
                }
            }
            for e in &c.edits {
                match e {
                    Edit::Blob { path, mode, sha } => {
                        s.extend(format!("M {mode} {sha} {}\n", quoted(path)).bytes());
                    }
                    Edit::Bytes { path, mode, bytes } => {
                        s.extend(
                            format!("M {mode} inline {}\ndata {}\n", quoted(path), bytes.len())
                                .bytes(),
                        );
                        s.extend(bytes);
                        s.push(b'\n');
                    }
                    Edit::Remove { path } => s.extend(format!("D {}\n", quoted(path)).bytes()),
                    Edit::Move { from, to } => {
                        s.extend(format!("R {} {}\n", quoted(from), quoted(to)).bytes());
                    }
                }
            }
            s.push(b'\n');
        }
        s.extend(b"done\n");
        let marks = self.dir.join(format!("marks-{name}"));
        let done = self.git(
            &[
                "-c",
                "fastimport.unpackLimit=1",
                "fast-import",
                "--quiet",
                "--done",
                "--force",
                &format!("--export-marks={}", marks.display()),
            ],
            Some(&s),
        );
        let written = std::fs::read_to_string(&marks);
        let _ = std::fs::remove_file(&marks);
        let _ = std::fs::remove_file(self.dir.join("refs/import").join(&name));
        done?;
        let written = written.map_err(|e| format!("reading git's marks: {e}"))?;
        let mut shas = vec![String::new(); commits.len()];
        for l in written.lines() {
            if let Some((n, sha)) = l.trim_start_matches(':').split_once(' ')
                && let Ok(n) = n.parse::<usize>()
                && let Some(slot) = shas.get_mut(n - 1)
            {
                *slot = sha.to_owned();
            }
        }
        match shas.iter().any(String::is_empty) {
            true => Err("git fast-import made fewer commits than asked".into()),
            false => Ok(shas),
        }
    }

    /// Replaces every ref of the repo: `(name, sha)`.
    pub fn set_refs(&self, refs: &mut Vec<(String, String)>) -> Result<()> {
        refs.sort();
        let mut s = String::from("# pack-refs with: sorted \n");
        for (name, sha) in refs {
            s.push_str(&format!("{sha} {name}\n"));
        }
        let path = self.dir.join("packed-refs");
        std::fs::write(&path, s).map_err(|e| format!("writing {}: {e}", path.display()))
    }

    /// Points one ref at `sha`.
    pub fn set_ref(&self, name: &str, sha: &str) -> Result<()> {
        self.git(&["update-ref", name, sha], None).map(drop)
    }
}

/// A path as fast-import reads it, quoted: quotes, backslashes and newlines escaped.
fn quoted(path: &str) -> String {
    let mut q = String::with_capacity(path.len() + 2);
    q.push('"');
    for c in path.chars() {
        match c {
            '"' => q.push_str("\\\""),
            '\\' => q.push_str("\\\\"),
            '\n' => q.push_str("\\n"),
            c => q.push(c),
        }
    }
    q.push('"');
    q
}

fn unique() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    format!(
        "{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    )
}
