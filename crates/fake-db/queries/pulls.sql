-- PRs' code: heads, commits and files (`pulls.rs`).

-- name: pull_code :opt
-- param: issue_id i64
SELECT head_sha, base_sha, merge_base, diff_id, before_sha, named AS "named: bool",
       (SELECT count(*) FROM fake_pull_commits c WHERE c.issue_id = p.issue_id) AS "commits!: i64"
FROM fake_pulls p WHERE p.issue_id = :issue_id;

-- name: set_pull_code :exec
-- param: issue_id i64
-- param: head_sha &str
-- param: base_sha &str
-- param: merge_base &str
-- param: diff_id i64
-- param: before_sha Option<&str>
-- param: named bool
INSERT INTO fake_pulls (issue_id, head_sha, base_sha, merge_base, diff_id, before_sha, named)
VALUES (:issue_id, :head_sha, :base_sha, :merge_base, :diff_id, :before_sha, :named)
ON CONFLICT (issue_id) DO UPDATE SET head_sha = excluded.head_sha, base_sha = excluded.base_sha,
  merge_base = excluded.merge_base, diff_id = excluded.diff_id, before_sha = excluded.before_sha,
  named = excluded.named;

-- A page of the PR's commits, in order.
-- name: pull_commits :many
-- param: issue_id i64
-- param: limit i64
-- param: offset i64
SELECT k, sha, message, author_id, at FROM fake_pull_commits WHERE issue_id = :issue_id
ORDER BY k LIMIT :limit OFFSET :offset;

-- name: add_pull_commit :exec
-- param: issue_id i64
-- param: k i64
-- param: sha &str
-- param: message &str
-- param: author_id Option<i64>
-- param: at i64
INSERT INTO fake_pull_commits (issue_id, k, sha, message, author_id, at)
VALUES (:issue_id, :k, :sha, :message, :author_id, :at);

-- name: clear_pull_commits :exec
-- param: issue_id i64
DELETE FROM fake_pull_commits WHERE issue_id = :issue_id;

-- A push bumps the PR's `updated_at`, as GitHub's does, never back (a push dated by the fixture
-- may be older).
-- name: touch_pull :exec
-- param: issue_id i64
-- param: at i64
UPDATE items SET updated_at = max(coalesce(updated_at, :at), :at) WHERE id = :issue_id;

-- name: set_base_ref :exec
-- param: issue_id i64
-- param: base_ref &str
UPDATE items SET base_ref = :base_ref WHERE id = :issue_id;

-- name: next_diff_id :one
SELECT coalesce(max(f.diff_id), -1) + 1 AS "id!: i64" FROM fake_diff_files f;

-- name: add_diff_file :exec
-- param: diff_id i64
-- param: position i64
-- param: filename &str
-- param: previous_filename Option<&str>
-- param: status &str
-- param: additions i64
-- param: deletions i64
-- param: sha &str
-- param: patch_bytes i64
-- param: patch_lines i64
INSERT INTO fake_diff_files (diff_id, position, filename, previous_filename, status, additions,
  deletions, sha, patch_bytes, patch_lines)
VALUES (:diff_id, :position, :filename, :previous_filename, :status, :additions, :deletions, :sha,
  :patch_bytes, :patch_lines);

-- A page of a file list, in order.
-- name: diff_files :many
-- param: diff_id i64
-- param: limit i64
-- param: offset i64
SELECT filename, previous_filename, status, additions, deletions, sha, patch_bytes, patch_lines
FROM fake_diff_files WHERE diff_id = :diff_id ORDER BY position LIMIT :limit OFFSET :offset;

-- name: diff_totals :one
-- param: diff_id i64
SELECT count(*) AS "files!: i64", coalesce(sum(f.additions), 0) AS "additions!: i64",
       coalesce(sum(f.deletions), 0) AS "deletions!: i64"
FROM fake_diff_files f WHERE f.diff_id = :diff_id;
