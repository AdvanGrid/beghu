//! Query plans, for the checks that a hot query reads through an index (perf/fixture's plan
//! test). The SQL comes from a generated query's own run, caught by SQLite's trace hook, so this
//! composes nothing new: it asks SQLite how it would run a statement the app already runs.

use rusqlite::Connection;

/// `EXPLAIN QUERY PLAN` for `sql` (a statement with its parameters bound in, as
/// `Statement::expanded_sql` gives it): one line per step, SQLite's `detail` text, in order.
/// The plan is for that expanded SQL, so each bound parameter is a constant in it: SQLite may
/// plan a constant differently from a `?` (a LIKE prefix, a partial index's WHERE), though the
/// detail text still shows `?` for each index constraint.
pub fn explain(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<String>> {
    let mut st = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
    st.query_map([], |r| r.get::<_, String>(3))?.collect()
}

/// Gives `conn` the planner's statistics of a database `times` as large, until it's closed: how many
/// rows each index has, and how many share its leading columns, which the limited analysis
/// (`stats.rs`) counts no more than 2,001 of. What few rows share stays as it is. A plan the
/// planner takes in a small file says little of the one it takes in a large one.
pub fn as_if_larger(conn: &Connection, times: i64) -> rusqlite::Result<()> {
    conn.execute_batch("BEGIN")?;
    let mut st = conn.prepare("SELECT idx, stat FROM sqlite_stat1 WHERE idx IS NOT NULL")?;
    let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    for (idx, stat) in rows.collect::<rusqlite::Result<Vec<(String, String)>>>()? {
        let larger = stat.split(' ').enumerate().map(|(i, n)| match n.parse() {
            Ok(n) if i == 0 => (times * n).to_string(),
            Ok(n @ 10i64..) => (times * n).min(2_001).to_string(),
            _ => n.to_owned(),
        });
        let larger: Vec<String> = larger.collect();
        conn.execute(
            "UPDATE sqlite_stat1 SET stat = ?1 WHERE idx = ?2",
            (larger.join(" "), idx),
        )?;
    }
    conn.execute_batch("ANALYZE sqlite_schema")
}
