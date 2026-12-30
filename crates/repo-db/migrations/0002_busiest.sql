-- The folders a PR changes most (JSON), worked out when its files are read, so its detail needn't
-- read them all. NULL for a PR of few files and one read before this: they're worked out from its
-- files when it's asked for, as they are for one written under older rules.
ALTER TABLE pulls ADD COLUMN busiest TEXT;
