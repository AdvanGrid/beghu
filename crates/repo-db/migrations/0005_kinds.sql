-- What each piece of a file the store holds is, and where its functions are (`crates/code-kinds`),
-- worked out from the whole file. It depends on the file's language, which its name says: a blob under
-- two names may have two rows. Each goes with its blob, and all of them when Contents is withdrawn.
CREATE TABLE kinds (
  id INTEGER PRIMARY KEY,
  sha BLOB NOT NULL,
  lang TEXT NOT NULL,
  -- The version of what worked it out: another one is worked out again when the file is next read.
  version INTEGER NOT NULL,
  -- 0: it has kinds. Or why it hasn't, and `kinds` and `definitions` are empty: 1: it took too long.
  -- 2: the parser failed on it. 3: it took too much memory. One that's too large has no row.
  plain INTEGER NOT NULL,
  -- As the crate writes them, zstd-compressed.
  kinds BLOB NOT NULL,
  definitions BLOB NOT NULL,
  UNIQUE (sha, lang)
);
