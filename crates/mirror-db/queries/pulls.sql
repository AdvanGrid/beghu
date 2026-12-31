-- What the repo stores (the server's `repo_store`) need of a mirror: which PRs a repo has open,
-- and at which head.

-- Whose token reads a repo, and whether the account syncs it and has all of it.
-- name: repo_installation :opt
-- param: id i64
SELECT r.owner, r.name, r.installation_id, r.synced AS "synced: bool",
       r.importing AS "importing: bool"
FROM repos r WHERE r.id = :id;

-- Whether the account sees a repo of installation `:installation`.
-- name: sees_installation :one
-- param: installation i64
SELECT EXISTS (SELECT 1 FROM repos r WHERE r.installation_id = :installation) AS "sees!: bool";

-- The repo's open PRs, the newest-updated first.
-- name: open_pulls :many
-- param: repo_id i64
SELECT i.number, i.head_sha, i.base_ref, i.updated_at AS "updated_at!" FROM items i
WHERE i.repo_id = :repo_id AND i.kind = 'pr' AND i.state = 'open' AND i.is_stub = 0
ORDER BY i.updated_at DESC, i.id DESC;

-- A PR's head, and when it closed.
-- name: pull_head :opt
-- param: repo_id i64
-- param: number i64
SELECT i.head_sha, i.closed_at FROM items i
WHERE i.repo_id = :repo_id AND i.number = :number AND i.kind = 'pr' AND i.is_stub = 0;
