-- The diffs of the files the store holds, worked out from them (`crates/diff`) and read with them:
-- line numbers, no text. Each goes with either of its blobs, and all of them when Contents is
-- withdrawn.
CREATE TABLE diffs (
  -- The two blobs. Empty: there's no such side.
  old_sha BLOB NOT NULL,
  new_sha BLOB NOT NULL,
  -- The version of what worked it out: another one is worked out again when the file is next read.
  version INTEGER NOT NULL,
  -- What the file is: 0: lines. 1: a binary after all, which `changes` says nothing of. 2: a pointer
  -- to a file in Git LFS, likewise. 3: more lines than are compared, likewise.
  kind INTEGER NOT NULL,
  -- Its changes, as the crate encodes them.
  changes BLOB NOT NULL,
  PRIMARY KEY (old_sha, new_sha)
) WITHOUT ROWID;
CREATE INDEX diffs_new ON diffs(new_sha);
