-- The code tables: the repo's history, and the code of its PRs, read over git (`crates/git-fetch`)
-- with an installation that grants Contents. All of it goes at once when that's withdrawn. Objects'
-- names (SHA-1) are 20 bytes here.

-- Every commit a base branch or a PR's head reaches. A long history comes in parts, the newest first:
-- until the last is here some parents aren't, and nothing is worked out from a commit that comes after
-- such a hole. Of the others the merge base of two, and what's between, is known without asking.
CREATE TABLE commits (
  id INTEGER PRIMARY KEY,
  sha BLOB NOT NULL UNIQUE,
  -- One after the other, 20 bytes each.
  parents BLOB NOT NULL,
  committed_at INTEGER NOT NULL,
  authored_at INTEGER NOT NULL,
  -- From GraphQL, asked once for a commit of a PR: NULL until then. The login is the GitHub account
  -- its author's email belongs to, if any.
  additions INTEGER,
  deletions INTEGER,
  author_login TEXT,
  author_name TEXT NOT NULL,
  message TEXT NOT NULL
);

-- Where each base branch was when the history last reached it.
CREATE TABLE branches (
  name TEXT PRIMARY KEY,
  sha BLOB NOT NULL
) WITHOUT ROWID;

-- What's held of each PR's code.
CREATE TABLE pull_code (
  number INTEGER PRIMARY KEY REFERENCES pulls(number) ON DELETE CASCADE,
  -- The head and the merge base its diff is between: another head in `pulls` means the code is
  -- behind the file list.
  head BLOB NOT NULL,
  merge_base BLOB NOT NULL,
  -- How many commits its base branch has that it doesn't.
  behind INTEGER NOT NULL,
  -- 2: every file. 1: the files of its first screen. 0: none, to keep the stores under their ceiling.
  level INTEGER NOT NULL,
  -- When the PR was last updated on GitHub: under the ceiling, the longest ago goes first.
  updated_at INTEGER NOT NULL
);

-- Each changed file's two sides, by its place in `pull_files`. A side that isn't there is NULL.
CREATE TABLE pull_sides (
  number INTEGER NOT NULL REFERENCES pulls(number) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  old_sha BLOB,
  new_sha BLOB,
  old_mode INTEGER,
  new_mode INTEGER,
  -- For a file with no lines to show, a binary: its sizes in bytes, from GraphQL.
  old_size INTEGER,
  new_size INTEGER,
  -- Why the store holds its blobs: 1 for the first screen, 2 for the whole PR. 0: it needn't.
  -- -1: one of them is too large to fetch.
  kept INTEGER NOT NULL,
  PRIMARY KEY (number, position)
) WITHOUT ROWID;
CREATE INDEX pull_sides_old ON pull_sides(old_sha) WHERE kept > 0;
CREATE INDEX pull_sides_new ON pull_sides(new_sha) WHERE kept > 0;

-- The files themselves, zstd-compressed, one per blob whatever uses it.
CREATE TABLE blobs (
  id INTEGER PRIMARY KEY,
  sha BLOB NOT NULL UNIQUE,
  -- Its bytes, and what they compress to.
  size INTEGER NOT NULL,
  packed INTEGER NOT NULL,
  -- Since when no PR here needs it: it goes an hour later. NULL while one does.
  unused_since INTEGER,
  -- NULL: in a file of its own, `<repo id>/blobs/<sha>.zst`.
  data BLOB
);
CREATE INDEX blobs_unused ON blobs(unused_since) WHERE unused_since IS NOT NULL;
-- Few are outside: found without reading past every file that's in a row.
CREATE INDEX blobs_outside ON blobs(sha, packed) WHERE data IS NULL;

-- What's true of all of the repo's code, in one row.
CREATE TABLE code_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- 1 from when its code is deleted for good until no byte of it is left in this file, its log and the
  -- folder beside it: a crash in between leaves it, and the next look goes on.
  erasing INTEGER NOT NULL DEFAULT 0,
  -- The most commits a history may have, once this one turned out to have more: its PRs go without
  -- their code. NULL: it's here, or on its way.
  too_long INTEGER
);
INSERT INTO code_state (id) VALUES (1);

-- Each commit's lines, once known.
ALTER TABLE pull_commits ADD COLUMN additions INTEGER;
ALTER TABLE pull_commits ADD COLUMN deletions INTEGER;
-- The head the PR's commits were listed at: they come apart from its files, which may be a push
-- ahead. NULL: none were yet.
ALTER TABLE pulls ADD COLUMN commits_head TEXT;
UPDATE pulls SET commits_head = head_sha;
-- Where its base branch was when the PR last changed: what a closed PR is held against, whose
-- branch may be gone, or have its commits by now. NULL: read before this was kept.
ALTER TABLE pulls ADD COLUMN base_sha TEXT;
-- How many commits the PR has by the repo's history, all of them listed. NULL: the list is GitHub's
-- own, its newest 250.
ALTER TABLE pulls ADD COLUMN from_history INTEGER;
