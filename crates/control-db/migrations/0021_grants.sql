-- What GitHub says the App asks for, and what each installation has granted it: read at startup and
-- daily (`GET /app`, `GET /app/installations`), kept in step by the `installation` webhook, and
-- kept here for a start while GitHub is down.
CREATE TABLE grants (
  -- 0: the App's own.
  installation_id INTEGER PRIMARY KEY,
  -- The account it's installed on, and whether that's a person: where its settings page is.
  owner TEXT NOT NULL,
  personal INTEGER NOT NULL,
  -- `{"contents": "write", …}`, and `["push", …]`.
  permissions TEXT NOT NULL,
  events TEXT NOT NULL
);
