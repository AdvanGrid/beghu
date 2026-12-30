-- The keys of a PR's panel (web/src/keys.ts): its five tabs by place and three of them by letter,
-- the whole description, the PR on GitHub, and the Files tab's folders. Each NULL (the preset's)
-- for every account until it sets one, as 0006's columns are.
ALTER TABLE preferences ADD COLUMN key_pr_tab_1 TEXT;
ALTER TABLE preferences ADD COLUMN key_pr_tab_2 TEXT;
ALTER TABLE preferences ADD COLUMN key_pr_tab_3 TEXT;
ALTER TABLE preferences ADD COLUMN key_pr_tab_4 TEXT;
ALTER TABLE preferences ADD COLUMN key_pr_tab_5 TEXT;
ALTER TABLE preferences ADD COLUMN key_files_tab TEXT;
ALTER TABLE preferences ADD COLUMN key_checks_tab TEXT;
ALTER TABLE preferences ADD COLUMN key_commits_tab TEXT;
ALTER TABLE preferences ADD COLUMN key_whole_description TEXT;
ALTER TABLE preferences ADD COLUMN key_open_on_github TEXT;
ALTER TABLE preferences ADD COLUMN key_open_folder TEXT;
ALTER TABLE preferences ADD COLUMN key_all_folders TEXT;
