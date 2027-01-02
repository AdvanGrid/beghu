-- The checks of commits (`checks.rs`). A fixture PR's follow from its id until something changes
-- them: then its commit has a row in `fake_checked`, and its checks are the ones here.
CREATE TABLE fake_checked (
  repo_id INTEGER NOT NULL,
  sha TEXT NOT NULL,
  PRIMARY KEY (repo_id, sha)
) WITHOUT ROWID;

CREATE TABLE fake_checks (
  -- A check run's id, or a commit status's.
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL,
  sha TEXT NOT NULL,
  -- 0: a check run. 1: a commit status.
  kind INTEGER NOT NULL,
  -- Its name, or the status's context.
  name TEXT NOT NULL,
  -- The slug of the App that made it, its suite, and, for Actions, the workflow run.
  app TEXT,
  suite INTEGER,
  run INTEGER,
  workflow TEXT,
  event TEXT,
  -- As webhooks write them. A status has only the first.
  status TEXT NOT NULL,
  conclusion TEXT,
  started_at INTEGER,
  completed_at INTEGER,
  title TEXT,
  -- Where a status links, if it was told; otherwise to a page made up from its id.
  url TEXT,
  -- When a check that moves by itself starts and ends (Unix ms, the real clock), and how.
  starts_ms INTEGER,
  ends_ms INTEGER,
  ends TEXT
);
CREATE INDEX fake_checks_commit ON fake_checks(repo_id, sha);
CREATE INDEX fake_checks_moving ON fake_checks(ends_ms) WHERE ends_ms IS NOT NULL;
-- A commit's PR.
CREATE INDEX fake_pull_commits_sha ON fake_pull_commits(sha);
