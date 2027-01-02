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
    Merged {
        pr: u32,
        commits: usize,
    },
    /// The same, from before `main` moved on.
    Old {
        pr: u32,
        commits: usize,
    },
    /// This many small generated files, in one commit.
    Files(usize),
    /// One file of every kind (`kinds.rs`), over a base of its own.
    Kinds,
    /// A file of 17.6 MB (`kinds.rs`), over a base of its own.
    Huge,
    /// Code in every language beghu colours (`colours.rs`), as the rest are.
    Languages,
    Sizes,
    Slow,
    ManySlow,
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

/// Code in every language beghu colours.
pub const LANGUAGES: i64 = 9_109;
/// Files as large as beghu parses, and a byte larger.
pub const SIZES: i64 = 9_110;
/// Files the parser gives up on.
pub const SLOW: i64 = 9_111;
/// Many of them.
pub const MANY_SLOW: i64 = 9_112;

/// Its checks are running (`crates/fake-github/src/checks.rs` has what each of these has).
pub const CHECKS_RUNNING: i64 = 9_113;
/// A check its base branch requires failed.
pub const REQUIRED_FAILING: i64 = 9_114;
/// One it doesn't require did.
pub const OPTIONAL_FAILING: i64 = 9_115;
pub const NO_CHECKS: i64 = 9_116;
/// Thirty jobs of one matrix, one of them failed.
pub const THIRTY_JOBS: i64 = 9_117;
/// Checks of an App that isn't GitHub Actions, and commit statuses.
pub const OTHER_CI: i64 = 9_118;

pub const STATE_PRS: [StatePr; 18] = [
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
    StatePr {
        number: LANGUAGES,
        title: "Languages: a sample of each that beghu colours, changes inside long strings, a Dockerfile",
        body: "The samples are `crates/code-kinds`'s. Nothing colours a Dockerfile.",
        base_ref: "state/languages-base",
        head_ref: "state/languages",
        fork: None,
        code: Code::Languages,
    },
    StatePr {
        number: SIZES,
        title: "Size limit: SQL of 4 MB, and of one byte more, which has no colours",
        body: "The files are the largest beghu parses, and one past that.",
        base_ref: "state/sizes-base",
        head_ref: "state/sizes",
        fork: None,
        code: Code::Sizes,
    },
    StatePr {
        number: SLOW,
        title: "Time and memory limits: files the parser gives up on, which have no colours",
        body: "1.1 MB of Lua that is HTML, brackets that never close, and a JSON file of 1.2 MB that is coloured.",
        base_ref: "state/slow-base",
        head_ref: "state/slow",
        fork: None,
        code: Code::Slow,
    },
    StatePr {
        number: MANY_SLOW,
        title: "Many files the parser gives up on: 24, each at the time limit",
        body: "Colouring them all takes its threads a while, and nobody else waits for it.",
        base_ref: "state/many-slow-base",
        head_ref: "state/many-slow",
        fork: None,
        code: Code::ManySlow,
    },
    StatePr {
        number: CHECKS_RUNNING,
        title: "Checks running: two running, two queued",
        body: "They stand still until something starts a run.",
        base_ref: "main",
        head_ref: "state/checks-running",
        fork: None,
        code: Code::Old {
            pr: 212,
            commits: 2,
        },
    },
    StatePr {
        number: REQUIRED_FAILING,
        title: "Required check failing: `server`, of 7",
        body: "Its base branch requires it.",
        base_ref: "main",
        head_ref: "state/required-failing",
        fork: None,
        code: Code::Old {
            pr: 212,
            commits: 2,
        },
    },
    StatePr {
        number: OPTIONAL_FAILING,
        title: "Optional check failing: `e2e`, of 7",
        body: "Its base branch doesn't require it.",
        base_ref: "main",
        head_ref: "state/optional-failing",
        fork: None,
        code: Code::Old {
            pr: 212,
            commits: 2,
        },
    },
    StatePr {
        number: NO_CHECKS,
        title: "No checks: no CI ran on it",
        body: "Nor on any of its commits.",
        base_ref: "open",
        head_ref: "state/no-checks",
        fork: None,
        code: Code::Merged {
            pr: 218,
            commits: 2,
        },
    },
    StatePr {
        number: THIRTY_JOBS,
        title: "Thirty checks: a matrix of 30 jobs, one failed",
        body: "More than the panel shows at once.",
        base_ref: "open",
        head_ref: "state/thirty-jobs",
        fork: None,
        code: Code::Merged {
            pr: 218,
            commits: 2,
        },
    },
    StatePr {
        number: OTHER_CI,
        title: "Checks that aren't GitHub Actions: an App's and two commit statuses",
        body: "Nothing says how far those are before they end.",
        base_ref: "open",
        head_ref: "state/other-ci",
        fork: None,
        code: Code::Merged {
            pr: 218,
            commits: 2,
        },
    },
];
