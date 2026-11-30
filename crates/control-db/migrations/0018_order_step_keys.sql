-- The PR view's order of actions lens's keys (web/src/keys.ts, the `canvas` area): select the
-- scenario's next or previous step, NULL (the preset's) for every account until it sets one, as
-- 0017's columns are.
ALTER TABLE preferences ADD COLUMN key_next_step TEXT;
ALTER TABLE preferences ADD COLUMN key_previous_step TEXT;
