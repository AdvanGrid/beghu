//! What's generated: the files a PR changes that nobody wrote by hand. They count in a PR's
//! totals, and are left out where its folders are ranked by changed lines. This table is the only
//! place that says so; a change to it is a new [`super::folders::RULES`].

/// Whole file names: the lockfiles `*.lock` misses.
const NAMES: [&str; 4] = [
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "go.sum",
];

/// Ends of file names.
const ENDS: [&str; 9] = [
    ".lock", ".min.js", ".min.css", ".map", ".snap", ".pb.go", "_pb2.py", ".g.dart", ".g.cs",
];

/// Folders whose every file is generated or somebody else's, wherever they are in a path.
const FOLDERS: [&str; 8] = [
    "generated",
    "__generated__",
    "bindings",
    "vendor",
    "third_party",
    "node_modules",
    "dist",
    // Recorded by tools: JSON only, since a fixtures folder also holds what's written by hand.
    "fixtures",
];

/// Whether the file at `path` is generated.
pub fn is_generated(path: &str) -> bool {
    let (folders, name) = path.rsplit_once('/').unwrap_or(("", path));
    NAMES.contains(&name)
        || ENDS.iter().any(|end| name.ends_with(end))
        || folders
            .split('/')
            .any(|f| FOLDERS.contains(&f) && (f != "fixtures" || name.ends_with(".json")))
}
