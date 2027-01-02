-- Commits' checks (`checks.rs`).

-- name: is_checked :one
-- param: repo_id i64
-- param: sha &str
SELECT EXISTS (SELECT 1 FROM fake_checked WHERE repo_id = :repo_id AND sha = :sha) AS "checked!: bool";

-- name: set_checked :exec
-- param: repo_id i64
-- param: sha &str
INSERT OR IGNORE INTO fake_checked (repo_id, sha) VALUES (:repo_id, :sha);

-- name: commit_checks :many
-- param: repo_id i64
-- param: sha &str
SELECT id, sha, kind, name, app, suite, run, workflow, event, status, conclusion, started_at,
       completed_at, title, url, starts_ms, ends_ms, ends
FROM fake_checks WHERE repo_id = :repo_id AND sha = :sha ORDER BY id;

-- name: put_check :exec
-- param: id i64
-- param: repo_id i64
-- param: sha &str
-- param: kind i64
-- param: name &str
-- param: app Option<&str>
-- param: suite Option<i64>
-- param: run Option<i64>
-- param: workflow Option<&str>
-- param: event Option<&str>
-- param: status &str
-- param: conclusion Option<&str>
-- param: started_at Option<i64>
-- param: completed_at Option<i64>
-- param: title Option<&str>
-- param: url Option<&str>
-- param: starts_ms Option<i64>
-- param: ends_ms Option<i64>
-- param: ends Option<&str>
INSERT OR REPLACE INTO fake_checks (id, repo_id, sha, kind, name, app, suite, run, workflow, event,
  status, conclusion, started_at, completed_at, title, url, starts_ms, ends_ms, ends)
VALUES (:id, :repo_id, :sha, :kind, :name, :app, :suite, :run, :workflow, :event,
  :status, :conclusion, :started_at, :completed_at, :title, :url, :starts_ms, :ends_ms, :ends);

-- The highest id a check has, or a suite, or a run.
-- name: last_check_id :one
SELECT coalesce(max(max(id), max(coalesce(suite, 0)), max(coalesce(run, 0))), 0) AS "id!: i64" FROM fake_checks;

-- The checks that start or end by `now`, in that order.
-- name: checks_due :many
-- param: now i64
SELECT id, repo_id, sha, kind, name, app, suite, run, workflow, event, status, conclusion, started_at,
       completed_at, title, url, starts_ms, ends_ms, ends
FROM fake_checks WHERE ends_ms IS NOT NULL AND (starts_ms <= :now OR ends_ms <= :now)
ORDER BY coalesce(starts_ms, ends_ms), id;

-- Everything that moves by itself moves `by` later.
-- name: delay_checks :exec
-- param: by i64
UPDATE fake_checks SET starts_ms = starts_ms + :by, ends_ms = ends_ms + :by WHERE ends_ms IS NOT NULL;

-- The PR of a repo that has this commit, and its place there: the newest PR, if several do.
-- name: pull_of_commit :opt
-- param: repo_id i64
-- param: sha &str
SELECT c.issue_id, c.k, c.at, (SELECT max(d.k) FROM fake_pull_commits d WHERE d.issue_id = c.issue_id) AS "last!: i64"
FROM fake_pull_commits c JOIN items i ON i.id = c.issue_id
WHERE c.sha = :sha AND i.repo_id = :repo_id ORDER BY c.issue_id DESC LIMIT 1;

-- A page of a repo's open PRs, the oldest first.
-- name: open_pulls_page :many
-- param: repo_id i64
-- param: after i64
-- param: limit i64
SELECT i.id, i.number FROM items i
WHERE i.repo_id = :repo_id AND i.kind = 'pr' AND i.state = 'open' AND i.number > :after
ORDER BY i.number LIMIT :limit;
