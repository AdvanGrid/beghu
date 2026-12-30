-- One repo's store: what beghu reads of its PRs with the installation's token, for every account
-- that syncs the repo. Times are Unix seconds.

-- Each PR read: every open one, and a closed one until a day after it closed (or was selected).
CREATE TABLE pulls (
  number INTEGER PRIMARY KEY,
  -- The head its files and commits were read at, and the base branch they are against. The
  -- account's mirror says where the PR is now: a different head there means this is behind a push.
  head_sha TEXT NOT NULL,
  base_ref TEXT NOT NULL,
  -- GitHub's own totals. The lists may be shorter: GitHub lists 3,000 files and 250 commits.
  file_count INTEGER NOT NULL,
  additions INTEGER NOT NULL,
  deletions INTEGER NOT NULL,
  commit_count INTEGER NOT NULL,
  -- Names the file list as the browser gets it: its address there, so a new list is a new one.
  files_digest TEXT NOT NULL,
  -- The commits' too: a base branch that moves can give the same head other commits.
  commits_digest TEXT NOT NULL,
  -- When GitHub says it closed; NULL while it's open.
  closed_at INTEGER,
  read_at INTEGER NOT NULL
);
CREATE INDEX pulls_closed ON pulls(closed_at) WHERE closed_at IS NOT NULL;

-- Each PR's changed files, in GitHub's order.
CREATE TABLE pull_files (
  number INTEGER NOT NULL REFERENCES pulls(number) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  path TEXT NOT NULL,
  -- Where a renamed or copied file was.
  previous_path TEXT,
  -- GitHub's word: added, removed, modified, renamed, copied, changed or unchanged.
  status TEXT NOT NULL,
  additions INTEGER NOT NULL,
  deletions INTEGER NOT NULL,
  -- The file's blob at the head (a removed file's, at the base).
  blob_sha TEXT NOT NULL,
  PRIMARY KEY (number, position)
) WITHOUT ROWID;

-- Each PR's commits, oldest first: the newest 250 GitHub lists.
CREATE TABLE pull_commits (
  number INTEGER NOT NULL REFERENCES pulls(number) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  sha TEXT NOT NULL,
  message TEXT NOT NULL,
  -- The name the commit carries, and the GitHub account its email belongs to, if any.
  author_name TEXT NOT NULL,
  author_login TEXT,
  authored_at INTEGER NOT NULL,
  PRIMARY KEY (number, position)
) WITHOUT ROWID;

-- When anyone last selected a PR, read or not.
CREATE TABLE selections (
  number INTEGER PRIMARY KEY,
  selected_at INTEGER NOT NULL
);
