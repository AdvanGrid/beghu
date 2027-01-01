-- The PR view's key on every PR (web/src/keys.ts), and the keys of its Files: the next and the
-- previous file, the whole file, and a folder's fold. Each NULL (the preset's) for every account
-- until it sets one, as 0006's columns are.
ALTER TABLE preferences ADD COLUMN key_pr_view TEXT;
ALTER TABLE preferences ADD COLUMN key_next_file TEXT;
ALTER TABLE preferences ADD COLUMN key_previous_file TEXT;
ALTER TABLE preferences ADD COLUMN key_whole_file TEXT;
ALTER TABLE preferences ADD COLUMN key_fold_group TEXT;
