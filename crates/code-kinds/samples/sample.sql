-- Accounts and what they own.
CREATE TABLE IF NOT EXISTS accounts (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL DEFAULT 'none',
  balance NUMERIC(12, 2) CHECK (balance >= 0.5),
  owner_id INT REFERENCES public.users (id) ON DELETE CASCADE
);

/* The totals,
   a row per owner. */
CREATE INDEX accounts_owner ON accounts (owner_id DESC);

WITH totals AS (
  SELECT a.owner_id, count(*) AS n, sum(a.balance) total
  FROM accounts AS a
  LEFT JOIN users u ON u.id = a.owner_id
  WHERE a.name LIKE 'x%' AND u.active IS TRUE AND a.id IN (1, 2)
  GROUP BY a.owner_id
  HAVING count(*) > 3
)
SELECT t.*, CASE WHEN t.n > 10 THEN 'many
lines' ELSE NULL END
FROM totals t
ORDER BY t.total DESC
LIMIT 20;

INSERT INTO accounts (name, balance) VALUES ('it''s', -12), ('b', 1.5);
UPDATE accounts SET balance = balance + $1 WHERE id = 7;
ALTER TABLE accounts ADD COLUMN created_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION add_one(n INTEGER) RETURNS INTEGER AS $$
  SELECT n + 1;
$$ LANGUAGE sql;

BEGIN;
DELETE FROM accounts WHERE id = 1;
COMMIT;
