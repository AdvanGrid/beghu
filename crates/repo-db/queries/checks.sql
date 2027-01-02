-- PRs' checks.

-- The open PRs whose head is this commit.
-- name: open_pulls_at :many
-- param: sha &str
SELECT number FROM pulls WHERE head_sha = :sha AND closed_at IS NULL;

-- name: checks :many
-- param: number i64
SELECT key, kind, id, name, app, suite, run, workflow, event, state, started_at, completed_at,
       title, url, required AS "required: bool", heard_at
FROM checks WHERE number = :number ORDER BY key;

-- name: put_check :exec
-- param: number i64
-- param: key &str
-- param: kind i64
-- param: id i64
-- param: name &str
-- param: app Option<&str>
-- param: suite Option<i64>
-- param: run Option<i64>
-- param: workflow Option<&str>
-- param: event Option<&str>
-- param: state &str
-- param: started_at Option<i64>
-- param: completed_at Option<i64>
-- param: title Option<&str>
-- param: url Option<&str>
-- param: required Option<bool>
-- param: heard_at i64
INSERT OR REPLACE INTO checks (number, key, kind, id, name, app, suite, run, workflow, event, state,
  started_at, completed_at, title, url, required, heard_at)
VALUES (:number, :key, :kind, :id, :name, :app, :suite, :run, :workflow, :event, :state,
  :started_at, :completed_at, :title, :url, :required, :heard_at);

-- name: drop_check :exec
-- param: number i64
-- param: key &str
DELETE FROM checks WHERE number = :number AND key = :key;

-- name: clear_checks :exec
-- param: number i64
DELETE FROM checks WHERE number = :number;

-- When the PR's checks were read at its head; none if they weren't.
-- name: checks_read :opt
-- param: number i64
SELECT read_at FROM checks_read WHERE number = :number;

-- name: set_checks_read :exec
-- param: number i64
-- param: at i64
INSERT INTO checks_read (number, read_at) VALUES (:number, :at)
ON CONFLICT (number) DO UPDATE SET read_at = excluded.read_at;

-- name: clear_checks_read :exec
-- param: number i64
DELETE FROM checks_read WHERE number = :number;

-- The open PRs whose checks weren't read at their head.
-- name: checks_unread :many
SELECT p.number FROM pulls p LEFT JOIN checks_read r ON r.number = p.number
WHERE p.closed_at IS NULL AND r.number IS NULL;

-- name: commit_checks :many
-- param: number i64
SELECT sha, total, run, failed FROM commit_checks WHERE number = :number ORDER BY sha;

-- As asked for at `:asked` (Unix ms): what a webhook said since is still to be read.
-- name: put_commit_checks :exec
-- param: number i64
-- param: sha &str
-- param: total i64
-- param: run i64
-- param: failed i64
-- param: asked i64
INSERT INTO commit_checks (number, sha, total, run, failed) VALUES (:number, :sha, :total, :run, :failed)
ON CONFLICT (number, sha) DO UPDATE SET total = excluded.total, run = excluded.run,
  failed = excluded.failed, changed_at = iif(changed_at > :asked, changed_at, 0);

-- The commit's checks changed: the open PRs that have it as one of their older ones.
-- name: commit_checks_changed :many
-- param: sha &str
-- param: at i64
UPDATE commit_checks SET changed_at = :at
WHERE sha = :sha AND number IN (SELECT number FROM pulls WHERE closed_at IS NULL)
RETURNING number;

-- The PR's commits but its head, whose checks weren't read, or changed since; the newest first.
-- name: commits_unchecked :many
-- param: number i64
-- param: many i64
SELECT c.sha FROM pull_commits c JOIN pulls p ON p.number = c.number
LEFT JOIN commit_checks k ON k.number = c.number AND k.sha = c.sha
WHERE c.number = :number AND c.sha <> p.head_sha AND (k.sha IS NULL OR k.changed_at > 0)
ORDER BY c.position DESC LIMIT :many;

-- The open PRs with commits whose checks weren't read.
-- name: pulls_unchecked :many
SELECT DISTINCT c.number FROM pull_commits c JOIN pulls p ON p.number = c.number
WHERE p.closed_at IS NULL AND c.sha <> p.head_sha
  AND NOT EXISTS (SELECT 1 FROM commit_checks k WHERE k.number = c.number AND k.sha = c.sha);

-- Those of commits the PR doesn't have any more.
-- name: tidy_commit_checks :exec
-- param: number i64
DELETE FROM commit_checks WHERE number = :number
  AND sha NOT IN (SELECT sha FROM pull_commits WHERE number = :number);

-- name: forget_commit_checks :exec
DELETE FROM commit_checks;

-- What the installation grants changed: everything's to be read again, and what it grants no more
-- goes.
-- name: unread_checks :exec
DELETE FROM checks_read;

-- name: forget_checks :exec
-- param: kind i64
DELETE FROM checks WHERE kind = :kind;
