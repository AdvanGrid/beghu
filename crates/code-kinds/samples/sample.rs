//! Points on a map.
#![allow(dead_code)]

use std::fmt::{self, Display};

/// How many a map holds.
const MOST_POINTS: usize = 1_000;

#[derive(Clone, Debug, Default)]
pub struct Point<'a> {
    pub x: f64,
    y: f64,
    label: &'a str,
}

/* A block comment
   over two lines. */
enum Shape {
    Dot,
    Line { from: u32, to: u32 },
}

impl<'a> Point<'a> {
    pub fn new(x: f64, label: &'a str) -> Self {
        Point { x, y: 0.5e3, label }
    }

    async fn far(&self, others: &[Point<'_>]) -> Option<f64> {
        let close = |p: &Point| p.x.abs() < 10.0 && !p.label.is_empty();
        'all: for other in others.iter().filter(|p| close(p)) {
            if other.x == self.x { break 'all; }
        }
        Some(self.y).map(f64::sqrt)
    }
}

impl Display for Point<'_> {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{}\t\"{}\"\n", self.x, self.label)
    }
}

static QUERY: &str = r#"
    select "x" -- fn not_code() {}
"#;

trait Area {
    fn area(&self) -> f64;
    fn double(&self) -> f64 { self.area() * 2.0 }
}

macro_rules! point { ($x:expr) => { Point::new($x, "m") }; }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_point_has_its_label() {
        assert_eq!(point!(1.0).label, 'm'.to_string(), "{MOST_POINTS}");
    }
}
