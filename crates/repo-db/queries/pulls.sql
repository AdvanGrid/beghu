-- The repo's PRs: their totals, files and commits, and when each was last selected.

-- name: pull :opt
-- param: number i64
SELECT head_sha, base_ref, file_count, additions, deletions, commit_count, files_digest,
       commits_digest, busiest, closed_at, read_at, commits_head, from_history, base_sha
FROM pulls WHERE number = :number;

-- Where every PR in the store stands, for the pass that finds what's missing or behind.
-- name: pull_heads :many
SELECT number, head_sha, base_ref, closed_at FROM pulls ORDER BY number;

-- Its commits come apart (`set_commits_list`).
-- name: put_pull :exec
-- param: number i64
-- param: head_sha &str
-- param: base_ref &str
-- param: base_sha Option<&str>
-- param: file_count i64
-- param: additions i64
-- param: deletions i64
-- param: commit_count i64
-- param: files_digest &str
-- param: busiest Option<&str>
-- param: closed_at Option<i64>
-- param: read_at i64
INSERT INTO pulls (number, head_sha, base_ref, base_sha, file_count, additions, deletions, commit_count,
  files_digest, commits_digest, busiest, closed_at, read_at)
VALUES (:number, :head_sha, :base_ref, :base_sha, :file_count, :additions, :deletions, :commit_count,
  :files_digest, '', :busiest, :closed_at, :read_at)
ON CONFLICT (number) DO UPDATE SET head_sha = excluded.head_sha, base_ref = excluded.base_ref,
  base_sha = excluded.base_sha,
  file_count = excluded.file_count, additions = excluded.additions, deletions = excluded.deletions,
  commit_count = excluded.commit_count, files_digest = excluded.files_digest,
  busiest = excluded.busiest, closed_at = excluded.closed_at, read_at = excluded.read_at,
  -- Against another branch the same head has other commits: these are no head's.
  commits_head = CASE WHEN pulls.commits_head IS NULL OR pulls.base_ref = excluded.base_ref
    THEN pulls.commits_head ELSE '' END;

-- The PR closed (or, with NULL, is open again), with nothing about its code read.
-- name: set_closed :exec
-- param: number i64
-- param: closed_at Option<i64>
-- param: base_sha Option<&str>
UPDATE pulls SET closed_at = :closed_at, base_sha = coalesce(:base_sha, base_sha)
WHERE number = :number AND closed_at IS NOT :closed_at;

-- name: files :many
-- param: number i64
SELECT path, previous_path, status, additions, deletions, blob_sha
FROM pull_files WHERE number = :number ORDER BY position;

-- name: clear_files :exec
-- param: number i64
DELETE FROM pull_files WHERE number = :number;

-- name: add_file :exec
-- param: number i64
-- param: position i64
-- param: path &str
-- param: previous_path Option<&str>
-- param: status &str
-- param: additions i64
-- param: deletions i64
-- param: blob_sha &str
INSERT INTO pull_files (number, position, path, previous_path, status, additions, deletions, blob_sha)
VALUES (:number, :position, :path, :previous_path, :status, :additions, :deletions, :blob_sha);

-- name: commits :many
-- param: number i64
SELECT sha, message, author_name, author_login, authored_at, additions, deletions
FROM pull_commits WHERE number = :number ORDER BY position;

-- The PR's last commits, newest first.
-- name: last_commits :many
-- param: number i64
-- param: many i64
SELECT sha, message, author_name, author_login, authored_at, additions, deletions
FROM pull_commits WHERE number = :number ORDER BY position DESC LIMIT :many;

-- name: clear_commits :exec
-- param: number i64
DELETE FROM pull_commits WHERE number = :number;

-- name: add_commit :exec
-- param: number i64
-- param: position i64
-- param: sha &str
-- param: message &str
-- param: author_name &str
-- param: author_login Option<&str>
-- param: authored_at i64
-- param: additions Option<i64>
-- param: deletions Option<i64>
INSERT INTO pull_commits (number, position, sha, message, author_name, author_login, authored_at,
  additions, deletions)
VALUES (:number, :position, :sha, :message, :author_name, :author_login, :authored_at,
  :additions, :deletions);

-- name: select_pull :exec
-- param: number i64
-- param: at i64
INSERT INTO selections (number, selected_at) VALUES (:number, :at)
ON CONFLICT (number) DO UPDATE SET selected_at = excluded.selected_at;

-- The PRs that closed before `:before`, and that nobody has selected since then.
-- name: prunable :many
-- param: before i64
SELECT p.number FROM pulls p LEFT JOIN selections s ON s.number = p.number
WHERE p.closed_at <= :before AND coalesce(s.selected_at, 0) <= :before;

-- name: drop_pull :exec
-- param: number i64
DELETE FROM pulls WHERE number = :number;

-- Selections older than `:before` of PRs the store doesn't hold.
-- name: drop_stale_selections :exec
-- param: before i64
DELETE FROM selections WHERE selected_at <= :before
  AND NOT EXISTS (SELECT 1 FROM pulls p WHERE p.number = selections.number);
