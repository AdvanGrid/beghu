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
    pub code: Code,
}

/// What a state PR's code is made of.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    /// beghu's PR 191 as it merged: its own 289 commits and 332 files.
    Pr191,
    /// One of beghu's merged PRs (`code.rs`'s list), as `commits` commits.
    Merged { pr: u32, commits: usize },
    /// This many small generated files, in one commit.
    Files(usize),
}

/// PR 191 at its real commits: the large case of the perf gates.
pub const LARGE: i64 = 9_101;
/// The shape of PR 218: the typical case of the perf gates.
pub const TYPICAL: i64 = 9_102;
pub const ONE_COMMIT: i64 = 9_103;
/// Past the 3,000 files GitHub lists.
pub const TOO_MANY_FILES: i64 = 9_104;

pub const STATE_PRS: [StatePr; 4] = [
    StatePr {
        number: LARGE,
        title: "Large: 332 files in 289 commits, beghu's PR 191 as it merged",
        body: "The PR view, at its real commits. GitHub lists the newest 250 of them.",
        base_ref: "main",
        head_ref: "state/large",
        code: Code::Pr191,
    },
    StatePr {
        number: TYPICAL,
        title: "Typical: 7 files in 2 commits, the shape of beghu's PR 218",
        body: "A PR of the size most are.",
        base_ref: "open",
        head_ref: "state/typical",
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
        code: Code::Files(3_120),
    },
];
