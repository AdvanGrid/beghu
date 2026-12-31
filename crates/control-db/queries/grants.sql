-- What the App asks for (installation 0) and what each installation grants it.

-- name: grants :many
SELECT installation_id, owner, personal AS "personal: bool", permissions, events
FROM grants ORDER BY installation_id;

-- name: put_grants :exec
-- param: installation_id i64
-- param: owner &str
-- param: personal bool
-- param: permissions &str
-- param: events &str
INSERT INTO grants (installation_id, owner, personal, permissions, events)
VALUES (:installation_id, :owner, :personal, :permissions, :events)
ON CONFLICT (installation_id) DO UPDATE SET owner = excluded.owner, personal = excluded.personal,
  permissions = excluded.permissions, events = excluded.events;

-- name: drop_grants :exec
-- param: installation_id i64
DELETE FROM grants WHERE installation_id = :installation_id;
