//! The state PRs: one PR of the fixture's `AdvanGrid/beghu` for each state a PR can be in that the
//! generated ones don't promise, from #9101. Each title says its state, and `./dev-ctl fake prs`
//! lists them. They're dated 400 days back, as the rest of that repo is, so no list's top moves.
//! A later state is a new entry here, with its code in `code.rs`.

/// A state PR of `AdvanGrid/beghu`.
#[derive(Debug, Clone, Copy)]
pub struct StatePr {
    pub number: i64,
    /// Its state, which its title starts with.
    pub title: &'static str,
    pub body: &'static str,
    pub base_ref: &'static str,
    pub head_ref: &'static str,
    /// Whose fork its branch is in; `None` for the repo's own.
    pub fork: Option<&'static str>,
    pub code: Code,
}

/// What a state PR's code is made of.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    /// beghu's PR 191 as it merged: its own 289 commits and 332 files.
    Pr191,
    /// One of beghu's merged PRs (`code.rs`'s list), as `commits` commits.
    Merged { pr: u32, commits: usize },
    /// The same, from before `main` moved on.
    Old { pr: u32, commits: usize },
    /// This many small generated files, in one commit.
    Files(usize),
    /// One file of every kind (`kinds.rs`), over a base of its own.
    Kinds,
    /// A file of 17.6 MB (`kinds.rs`), over a base of its own.
    Huge,
}

/// PR 191 at its real commits: the large case of the perf gates.
pub const LARGE: i64 = 9_101;
/// The shape of PR 218: the typical case of the perf gates.
pub const TYPICAL: i64 = 9_102;
pub const ONE_COMMIT: i64 = 9_103;
/// Past the 3,000 files GitHub lists.
pub const TOO_MANY_FILES: i64 = 9_104;
/// `main` has moved on since it branched.
pub const BEHIND: i64 = 9_105;
/// Its branch is in someone's fork, so only `refs/pull/<n>/head` has it.
pub const FORK: i64 = 9_106;
/// One file of each kind the PR view's Files tells apart.
pub const KINDS: i64 = 9_107;
/// The largest file the perf gates open.
pub const HUGE: i64 = 9_108;

pub const STATE_PRS: [StatePr; 8] = [
    StatePr {
        number: LARGE,
        title: "Large: 332 files in 289 commits, beghu's PR 191 as it merged",
        body: "The PR view, at its real commits. GitHub lists the newest 250 of them.",
        base_ref: "main",
        head_ref: "state/large",
        fork: None,
        code: Code::Pr191,
    },
    StatePr {
        number: TYPICAL,
        title: "Typical: 7 files in 2 commits, the shape of beghu's PR 218",
        body: "A PR of the size most are.",
        base_ref: "open",
        head_ref: "state/typical",
        fork: None,
        code: Code::Merged {
            pr: 218,
            commits: 2,
        },
    },
    StatePr {
        number: ONE_COMMIT,
        title: "One commit: 6 files",
        body: "Every change in a single commit.",
        base_ref: "open",
        head_ref: "state/one-commit",
        fork: None,
        code: Code::Merged {
            pr: 222,
            commits: 1,
        },
    },
    StatePr {
        number: TOO_MANY_FILES,
        title: "Too many files: 3,120, past the 3,000 GitHub lists",
        body: "GitHub's file list stops at 3,000. The totals count them all.",
        base_ref: "open",
        head_ref: "state/too-many-files",
        fork: None,
        code: Code::Files(3_120),
    },
    StatePr {
        number: BEHIND,
        title: "Behind: main is 16 commits ahead of where it branched",
        body: "Nothing of main's came in since.",
        base_ref: "main",
        head_ref: "state/behind",
        fork: None,
        code: Code::Old {
            pr: 212,
            commits: 3,
        },
    },
    StatePr {
        number: FORK,
        title: "From a fork: its branch isn't in this repo",
        body: "Its commits are read through this repo all the same.",
        base_ref: "open",
        head_ref: "patch-1",
        fork: Some("mira"),
        code: Code::Merged {
            pr: 218,
            commits: 2,
        },
    },
    StatePr {
        number: KINDS,
        title: "Every kind of file: text, binary, LFS, submodule, moved, mode only, too long",
        body: "Text in Latin-1, a file over 100 KB compressed, a line of 5,000 characters, and one file with 61,000 changed lines, which is more than beghu draws.",
        base_ref: "state/kinds-base",
        head_ref: "state/kinds",
        fork: None,
        code: Code::Kinds,
    },
    StatePr {
        number: HUGE,
        title: "Huge: 100 changed lines in a file of 17.6 MB",
        body: "1,012,002 lines of JSON.",
        base_ref: "state/huge-base",
        head_ref: "state/huge",
        fork: None,
        code: Code::Huge,
    },
];
