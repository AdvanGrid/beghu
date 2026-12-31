-- What the App asks for and what each installation has granted it, which differ while an update
-- waits for its owner's approval, or once a permission was taken away. A JSON object of names and
-- levels (`{"contents": "write"}`); NULL, or no row, is all of github-app/manifest.json.
CREATE TABLE fake_app (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  permissions TEXT NOT NULL
);
ALTER TABLE fake_installations ADD COLUMN permissions TEXT;
-- What a token was minted with: the installation's own, or fewer.
ALTER TABLE fake_installation_tokens ADD COLUMN permissions TEXT NOT NULL DEFAULT '{}';
