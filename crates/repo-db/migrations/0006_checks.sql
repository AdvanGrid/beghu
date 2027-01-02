-- The checks of each PR's head, and how the checks of its other commits went.

-- Every check run and commit status GitHub has for a PR's head, older attempts too: which of them
-- count is worked out as they're read. They go when the head moves.
CREATE TABLE checks (
  number INTEGER NOT NULL REFERENCES pulls(number) ON DELETE CASCADE,
  -- 0: a check run. 1: a commit status.
  kind INTEGER NOT NULL,
  -- A check run's id. A status's, or 0 when it came from a read, which doesn't say.
  id INTEGER NOT NULL,
  -- A check run's name, or a status's context: a context has one status, its newest.
  name TEXT NOT NULL,
  -- The App that made it (its slug). A status has none.
  app TEXT,
  -- Its check suite, which is one attempt after another of one run.
  suite INTEGER,
  -- For GitHub Actions: the workflow run's id, the workflow's name and the event that started it.
  -- NULL until a read, and for good without the Actions permission.
  run INTEGER,
  workflow TEXT,
  event TEXT,
  -- GitHub's word in lower case: the conclusion once it's finished, its status until then.
  state TEXT NOT NULL,
  -- When it started, or, while it's queued, was queued; when a status was set.
  started_at INTEGER,
  completed_at INTEGER,
  -- Its output's title, or a status's description.
  title TEXT,
  url TEXT,
  -- Whether the base branch's rules require it; NULL until a read.
  required INTEGER,
  -- When a webhook last said something of it (Unix ms); 0 if none did.
  heard_at INTEGER NOT NULL,
  -- One row per check run, and per status context.
  key TEXT NOT NULL,
  PRIMARY KEY (number, key)
) WITHOUT ROWID;

-- A PR whose checks were read at its present head.
CREATE TABLE checks_read (
  number INTEGER PRIMARY KEY REFERENCES pulls(number) ON DELETE CASCADE,
  -- When (Unix ms).
  read_at INTEGER NOT NULL
);

-- How the checks of a PR's other commits went: the newest runs only, and no skipped ones.
CREATE TABLE commit_checks (
  number INTEGER NOT NULL REFERENCES pulls(number) ON DELETE CASCADE,
  sha TEXT NOT NULL,
  -- How many there are, have finished, and have failed.
  total INTEGER NOT NULL,
  run INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  -- When a webhook last said that something of them changed (Unix ms); 0 once that was read.
  changed_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (number, sha)
) WITHOUT ROWID;
CREATE INDEX commit_checks_sha ON commit_checks(sha);

-- A webhook names the commit it's about, not the PR.
CREATE INDEX pulls_head ON pulls(head_sha);
