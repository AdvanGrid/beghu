-- The repo's history and its PRs' code.

-- name: put_commit :exec
-- param: sha &[u8]
-- param: parents &[u8]
-- param: committed_at i64
-- param: authored_at i64
-- param: author_name &str
-- param: message &str
INSERT OR IGNORE INTO commits (sha, parents, committed_at, authored_at, author_name, message)
VALUES (:sha, :parents, :committed_at, :authored_at, :author_name, :message);

-- The whole history's shape, for the merge bases worked out in memory.
-- name: commit_graph :many
SELECT sha, parents, committed_at FROM commits ORDER BY id;

-- name: commit :opt
-- param: sha &[u8]
SELECT authored_at, additions, deletions, author_login, author_name, message
FROM commits WHERE sha = :sha;

-- name: set_commit_lines :exec
-- param: sha &[u8]
-- param: additions i64
-- param: deletions i64
-- param: author_login Option<&str>
UPDATE commits SET additions = :additions, deletions = :deletions, author_login = :author_login
WHERE sha = :sha;

-- name: branches :many
SELECT name, sha FROM branches ORDER BY name;

-- name: put_branch :exec
-- param: name &str
-- param: sha &[u8]
INSERT INTO branches (name, sha) VALUES (:name, :sha)
ON CONFLICT (name) DO UPDATE SET sha = excluded.sha;

-- name: pull_code :opt
-- param: number i64
SELECT head, merge_base, behind, level, updated_at FROM pull_code WHERE number = :number;

-- Whether the repo's code is still being read for the first time: PR `number` isn't the only open one
-- without any, or none has any.
-- name: catching_up :one
-- param: number i64
SELECT NOT EXISTS (SELECT 1 FROM pull_code)
  OR EXISTS (SELECT 1 FROM pulls p WHERE p.closed_at IS NULL AND p.number <> :number
               AND NOT EXISTS (SELECT 1 FROM pull_code c WHERE c.number = p.number))
  AS "catching_up!: bool";

-- The open PRs, by whether anything of their code is missing: another head, commits not from the
-- history or without their lines, a file that should be here, or a binary's size. And by whether no
-- commits are listed at its head.
-- name: open_code :many
-- param: lines_of i64
SELECT p.number, p.head_sha, p.base_ref, c.merge_base AS "merge_base?", c.behind AS "behind?",
  c.updated_at AS "updated_at?", p.commits_head IS NOT p.head_sha AS "unlisted!: bool",
  c.number IS NULL OR lower(hex(c.head)) <> p.head_sha
  OR p.from_history IS NULL OR p.commits_head IS NOT p.head_sha
  OR EXISTS (SELECT 1 FROM pull_commits k WHERE k.number = p.number AND k.additions IS NULL
             AND k.position >= p.from_history - :lines_of)
  OR EXISTS (SELECT 1 FROM pull_sides s WHERE s.number = p.number AND s.kept > 0
             AND (s.old_sha IS NOT NULL AND s.old_sha NOT IN (SELECT sha FROM blobs)
                  OR s.new_sha IS NOT NULL AND s.new_sha NOT IN (SELECT sha FROM blobs)))
  -- No lines changed, two different blobs, and not submodules (mode 160000).
  OR EXISTS (SELECT 1 FROM pull_sides s JOIN pull_files f ON f.number = s.number AND f.position = s.position
             WHERE s.number = p.number AND f.additions + f.deletions = 0 AND s.old_sha IS NOT s.new_sha
             AND coalesce(s.old_mode, 0) <> 57344 AND coalesce(s.new_mode, 0) <> 57344
             AND (s.old_sha IS NOT NULL AND s.old_size IS NULL
                  OR s.new_sha IS NOT NULL AND s.new_size IS NULL))
    AS "missing!: bool"
FROM pulls p LEFT JOIN pull_code c ON c.number = p.number
WHERE p.closed_at IS NULL ORDER BY p.number;

-- What the ceiling can take away: every PR with files kept, and when it was last selected.
-- name: kept_code :many
SELECT c.number, c.level, c.updated_at, s.selected_at AS "selected_at?"
FROM pull_code c LEFT JOIN selections s ON s.number = c.number
WHERE c.level > 0 ORDER BY c.number;

-- name: put_pull_code :exec
-- param: number i64
-- param: head &[u8]
-- param: merge_base &[u8]
-- param: behind i64
-- param: level i64
-- param: updated_at i64
INSERT INTO pull_code (number, head, merge_base, behind, level, updated_at)
VALUES (:number, :head, :merge_base, :behind, :level, :updated_at)
ON CONFLICT (number) DO UPDATE SET head = excluded.head, merge_base = excluded.merge_base,
  behind = excluded.behind, level = excluded.level,
  updated_at = max(pull_code.updated_at, excluded.updated_at);

-- name: set_behind :exec
-- param: number i64
-- param: behind i64
UPDATE pull_code SET behind = :behind WHERE number = :number AND behind <> :behind;

-- name: set_level :exec
-- param: number i64
-- param: level i64
UPDATE pull_code SET level = :level WHERE number = :number;

-- name: sides :many
-- param: number i64
SELECT position, old_sha, new_sha, old_mode, new_mode, old_size, new_size, kept
FROM pull_sides WHERE number = :number ORDER BY position;

-- name: clear_sides :exec
-- param: number i64
DELETE FROM pull_sides WHERE number = :number;

-- name: add_side :exec
-- param: number i64
-- param: position i64
-- param: old_sha Option<&[u8]>
-- param: new_sha Option<&[u8]>
-- param: old_mode Option<i64>
-- param: new_mode Option<i64>
-- param: old_size Option<i64>
-- param: new_size Option<i64>
-- param: kept i64
INSERT INTO pull_sides (number, position, old_sha, new_sha, old_mode, new_mode, old_size, new_size, kept)
VALUES (:number, :position, :old_sha, :new_sha, :old_mode, :new_mode, :old_size, :new_size, :kept);

-- name: set_side_sizes :exec
-- param: number i64
-- param: position i64
-- param: old_size Option<i64>
-- param: new_size Option<i64>
UPDATE pull_sides SET old_size = :old_size, new_size = :new_size
WHERE number = :number AND position = :position;

-- The PR's files kept for more than `:level` needs aren't kept for it any more.
-- name: keep_less :exec
-- param: number i64
-- param: level i64
UPDATE pull_sides SET kept = 0 WHERE number = :number AND kept > :level;

-- Whether a PR here needs the blob.
-- name: blob_needed :one
-- param: sha &[u8]
SELECT EXISTS (SELECT 1 FROM pull_sides WHERE old_sha = :sha AND kept > 0)
    OR EXISTS (SELECT 1 FROM pull_sides WHERE new_sha = :sha AND kept > 0) AS "needed!: bool";

-- name: blob :opt
-- param: sha &[u8]
SELECT size, packed, data FROM blobs WHERE sha = :sha;

-- Whether the blob is in a file of its own; none if it isn't held.
-- name: blob_outside :opt
-- param: sha &[u8]
SELECT data IS NULL AS "outside!: bool" FROM blobs WHERE sha = :sha;

-- name: put_blob :exec
-- param: sha &[u8]
-- param: size i64
-- param: packed i64
-- param: unused_since Option<i64>
-- param: data Option<&[u8]>
INSERT INTO blobs (sha, size, packed, unused_since, data)
VALUES (:sha, :size, :packed, :unused_since, :data)
ON CONFLICT (sha) DO UPDATE SET unused_since = excluded.unused_since, data = excluded.data,
  packed = excluded.packed;

-- Since when nothing needs the blob; NULL when something does. One unused already keeps its hour.
-- name: set_blob_unused :exec
-- param: sha &[u8]
-- param: since Option<i64>
UPDATE blobs SET unused_since = CASE WHEN :since IS NULL THEN NULL ELSE coalesce(unused_since, :since) END
WHERE sha = :sha;

-- The blobs nothing has needed since `:before`.
-- name: blobs_unused :many
-- param: before i64
SELECT sha, packed, data IS NULL AS "outside!: bool" FROM blobs WHERE unused_since <= :before;

-- Since when the blob that has been unused the longest is.
-- name: oldest_unused :one
SELECT min(unused_since) AS "since?: i64" FROM blobs WHERE unused_since IS NOT NULL;

-- name: drop_blob :exec
-- param: sha &[u8]
DELETE FROM blobs WHERE sha = :sha;

-- name: diff :opt
-- param: old_sha &[u8]
-- param: new_sha &[u8]
SELECT version, kind, changes FROM diffs WHERE old_sha = :old_sha AND new_sha = :new_sha;

-- Nothing, if either file has gone.
-- name: put_diff :exec
-- param: old_sha &[u8]
-- param: new_sha &[u8]
-- param: version i64
-- param: kind i64
-- param: changes &[u8]
INSERT OR REPLACE INTO diffs (old_sha, new_sha, version, kind, changes)
SELECT :old_sha, :new_sha, :version, :kind, :changes
WHERE (:old_sha = x'' OR EXISTS (SELECT 1 FROM blobs WHERE sha = :old_sha))
  AND (:new_sha = x'' OR EXISTS (SELECT 1 FROM blobs WHERE sha = :new_sha));

-- The diffs the blob is a side of.
-- name: drop_diffs_of :exec
-- param: sha &[u8]
DELETE FROM diffs WHERE old_sha = :sha OR new_sha = :sha;

-- name: kinds :opt
-- param: sha &[u8]
-- param: lang &str
SELECT version, plain, kinds, definitions FROM kinds WHERE sha = :sha AND lang = :lang;

-- The size of a file the store holds, and the version of what worked its kinds out, if any did.
-- name: kinds_of :opt
-- param: sha &[u8]
-- param: lang &str
SELECT b.size, k.version AS "version?" FROM blobs b LEFT JOIN kinds k ON k.sha = b.sha AND k.lang = :lang
WHERE b.sha = :sha;

-- Nothing, if the file has gone.
-- name: put_kinds :exec
-- param: sha &[u8]
-- param: lang &str
-- param: version i64
-- param: plain i64
-- param: kinds &[u8]
-- param: definitions &[u8]
INSERT INTO kinds (sha, lang, version, plain, kinds, definitions)
SELECT :sha, :lang, :version, :plain, :kinds, :definitions
WHERE EXISTS (SELECT 1 FROM blobs WHERE sha = :sha)
ON CONFLICT (sha, lang) DO UPDATE SET version = excluded.version, plain = excluded.plain,
  kinds = excluded.kinds, definitions = excluded.definitions;

-- name: drop_kinds_of :exec
-- param: sha &[u8]
DELETE FROM kinds WHERE sha = :sha;

-- The files of PR `:number` whose sides are these two blobs, empty for none: more than one if it has
-- the same change under several names.
-- name: sides_of :many
-- param: number i64
-- param: old_sha &[u8]
-- param: new_sha &[u8]
SELECT f.path, f.previous_path, f.additions, f.deletions, s.old_sha, s.new_sha, s.old_mode, s.new_mode,
  s.old_size, s.new_size, s.kept
FROM pull_sides s JOIN pull_files f ON f.number = s.number AND f.position = s.position
WHERE s.number = :number AND coalesce(s.old_sha, x'') = :old_sha AND coalesce(s.new_sha, x'') = :new_sha;

-- The files of PR `:number` that have the blob on either side.
-- name: sides_with :many
-- param: number i64
-- param: sha &[u8]
SELECT f.path, f.previous_path, s.old_sha, s.new_sha
FROM pull_sides s JOIN pull_files f ON f.number = s.number AND f.position = s.position
WHERE s.number = :number AND (s.old_sha = :sha OR s.new_sha = :sha);

-- The blobs in files of their own.
-- name: blobs_outside :many
SELECT sha FROM blobs WHERE data IS NULL;

-- What they take.
-- name: outside_bytes :one
SELECT coalesce(sum(packed), 0) AS "bytes!: i64" FROM blobs WHERE data IS NULL;

-- Everything read with Contents, for a repo whose installation doesn't grant it any more. The
-- commits' own lists are cut down apart.
-- name: forget_blobs :exec
DELETE FROM blobs;
-- name: forget_diffs :exec
DELETE FROM diffs;
-- name: forget_kinds :exec
DELETE FROM kinds;
-- name: forget_sides :exec
DELETE FROM pull_sides;
-- name: forget_code :exec
DELETE FROM pull_code;
-- name: forget_commits :exec
DELETE FROM commits;
-- name: forget_branches :exec
DELETE FROM branches;

-- Whether anything read with Contents is here, or its bytes may be still.
-- name: holds_code :one
SELECT EXISTS (SELECT 1 FROM commits) OR EXISTS (SELECT 1 FROM pull_code)
    OR EXISTS (SELECT 1 FROM blobs) OR EXISTS (SELECT 1 FROM code_state WHERE erasing = 1) AS "held!: bool";

-- name: set_erasing :exec
-- param: erasing bool
UPDATE code_state SET erasing = :erasing, too_long = NULL;

-- name: set_too_long :exec
-- param: most i64
UPDATE code_state SET too_long = :most;

-- Whether the repo's history has more commits than `:most`, as far as is known.
-- name: too_long :one
-- param: most i64
SELECT EXISTS (SELECT 1 FROM code_state WHERE too_long >= :most) AS "too_long!: bool";

-- The PRs whose commits are the history's.
-- name: pulls_from_history :many
SELECT number, commits_head FROM pulls WHERE from_history IS NOT NULL;

-- The PR's commits as `add_commit` just listed them.
-- name: set_commits_list :exec
-- param: number i64
-- param: commits_head &str
-- param: commits_digest &str
-- param: from_history Option<i64>
UPDATE pulls SET commits_head = :commits_head, commits_digest = :commits_digest,
  from_history = :from_history
WHERE number = :number;
