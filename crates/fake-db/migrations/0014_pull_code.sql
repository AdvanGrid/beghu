-- A PR's code is real now (`fixture::code`): every PR has a row, its commits and its files, made by
-- git, at the seed and at each push (`POST /push`). It replaces the commits and files that derived
-- from a PR's id. (A truth from an older build is copied from the fixture again, so nothing here
-- needs carrying over.)
DROP TABLE fake_pull_heads;
DROP TABLE fake_pull_files;
DROP TABLE fake_pull_commits;

CREATE TABLE fake_pulls (
  issue_id INTEGER PRIMARY KEY,
  head_sha TEXT NOT NULL,
  -- Its base branch's tip as GitHub reports it (`base.sha`): where it was when the PR last changed.
  base_sha TEXT NOT NULL,
  -- The commit its own commits start from, which its files are compared with.
  merge_base TEXT NOT NULL,
  -- Its files (`fake_diff_files`).
  diff_id INTEGER NOT NULL,
  -- The head before its last push, which an undo goes back to.
  before_sha TEXT,
  -- 1 when a push named a head no repo here holds (a tiled analysis's, or a test's): the PR's
  -- commits and files are then only what the pushes said, with no code behind them.
  named INTEGER NOT NULL DEFAULT 0
);

-- File lists, each shared by the PRs made of one merged PR at one point.
CREATE TABLE fake_diff_files (
  diff_id INTEGER NOT NULL,
  position INTEGER NOT NULL,
  filename TEXT NOT NULL,
  previous_filename TEXT,
  status TEXT NOT NULL,
  additions INTEGER NOT NULL,
  deletions INTEGER NOT NULL,
  sha TEXT NOT NULL,
  -- The size of the file's patch, which GitHub's limits per response count.
  patch_bytes INTEGER NOT NULL,
  patch_lines INTEGER NOT NULL,
  PRIMARY KEY (diff_id, position)
) WITHOUT ROWID;

-- Each PR's commits, oldest first (`k` from 1).
CREATE TABLE fake_pull_commits (
  issue_id INTEGER NOT NULL,
  k INTEGER NOT NULL,
  sha TEXT NOT NULL,
  message TEXT NOT NULL,
  author_id INTEGER,
  at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, k)
) WITHOUT ROWID;
