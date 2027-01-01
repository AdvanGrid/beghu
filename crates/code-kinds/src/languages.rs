//! The languages: which files are in them, their grammars and their queries.

use crate::Kind;
use std::sync::OnceLock;
use tree_sitter::{Language, Query};

macro_rules! languages {
    ($($lang:ident $name:literal $grammar:expr, [$($query:literal),+];)+) => {
        /// A language with a grammar and a query file.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub enum Lang { $($lang),+ }

        impl Lang {
            pub const ALL: &[Lang] = &[$(Lang::$lang),+];

            /// Its name where it's stored and sent.
            pub fn name(self) -> &'static str {
                match self { $(Lang::$lang => $name),+ }
            }

            fn grammar(self) -> Language {
                match self { $(Lang::$lang => $grammar.into()),+ }
            }

            fn query(self) -> &'static str {
                match self { $(Lang::$lang => concat!($(include_str!(concat!("../queries/", $query, ".scm")), "\n"),+)),+ }
            }
        }
    };
}

// C++ adds to C's queries, and TypeScript and JSX to JavaScript's.
languages! {
    Bash "bash" tree_sitter_bash::LANGUAGE, ["bash"];
    C "c" tree_sitter_c::LANGUAGE, ["c"];
    Cpp "cpp" tree_sitter_cpp::LANGUAGE, ["c", "cpp"];
    Css "css" tree_sitter_css::LANGUAGE, ["css"];
    Go "go" tree_sitter_go::LANGUAGE, ["go"];
    Html "html" tree_sitter_html::LANGUAGE, ["html"];
    JavaScript "javascript" tree_sitter_javascript::LANGUAGE, ["javascript", "jsx"];
    Json "json" tree_sitter_json::LANGUAGE, ["json"];
    Lua "lua" tree_sitter_lua::LANGUAGE, ["lua"];
    Markdown "markdown" tree_sitter_md::LANGUAGE, ["markdown"];
    MarkdownInline "markdown-inline" tree_sitter_markdown_inline::LANGUAGE, ["markdown-inline"];
    Php "php" tree_sitter_php::LANGUAGE_PHP, ["php"];
    Python "python" tree_sitter_python::LANGUAGE, ["python"];
    Rust "rust" tree_sitter_rust::LANGUAGE, ["rust"];
    Sql "sql" tree_sitter_sequel::LANGUAGE, ["sql"];
    Toml "toml" tree_sitter_toml_ng::LANGUAGE, ["toml"];
    Tsx "tsx" tree_sitter_tsx::LANGUAGE, ["javascript", "jsx", "typescript"];
    TypeScript "typescript" tree_sitter_typescript::LANGUAGE_TYPESCRIPT, ["javascript", "typescript"];
    Xml "xml" tree_sitter_xml::LANGUAGE_XML, ["xml"];
    Yaml "yaml" tree_sitter_yaml::LANGUAGE, ["yaml"];
}

impl Lang {
    /// The language of the file at `path`, by its name.
    pub fn of_path(path: &str) -> Option<Lang> {
        let file = path.rsplit('/').next().unwrap_or(path);
        if let Some(lang) = by_file_name(file) {
            return Some(lang);
        }
        let (_, extension) = file.rsplit_once('.')?;
        Lang::of_label(&extension.to_ascii_lowercase()).filter(|_| extension != "text")
    }

    /// The language with this [`Lang::name`].
    pub fn named(name: &str) -> Option<Lang> {
        Lang::ALL.iter().copied().find(|lang| lang.name() == name)
    }

    /// The language a fenced code block's label names, in lower case: a name or an extension.
    pub(crate) fn of_label(label: &str) -> Option<Lang> {
        Some(match label {
            "sh" | "bash" | "zsh" | "ksh" | "shell" => Lang::Bash,
            "c" | "h" => Lang::C,
            "cc" | "cpp" | "cxx" | "c++" | "hpp" | "hh" | "hxx" => Lang::Cpp,
            "css" => Lang::Css,
            "go" | "golang" => Lang::Go,
            "html" | "htm" | "xhtml" => Lang::Html,
            "js" | "mjs" | "cjs" | "jsx" | "javascript" => Lang::JavaScript,
            "json" | "jsonc" | "json5" | "jsonl" | "ndjson" | "geojson" | "webmanifest"
            | "ipynb" => Lang::Json,
            "lua" => Lang::Lua,
            "md" | "markdown" => Lang::Markdown,
            "php" | "phtml" => Lang::Php,
            "py" | "pyi" | "pyw" | "python" => Lang::Python,
            "rs" | "rust" => Lang::Rust,
            "sql" | "psql" | "pgsql" | "mysql" => Lang::Sql,
            "toml" => Lang::Toml,
            "tsx" => Lang::Tsx,
            "ts" | "mts" | "cts" | "typescript" => Lang::TypeScript,
            "xml" | "svg" | "xsd" | "xsl" | "xslt" | "plist" | "rss" | "atom" | "csproj" => {
                Lang::Xml
            }
            "yaml" | "yml" => Lang::Yaml,
            _ => return None,
        })
    }

    /// Compiles its query, if the process hasn't yet.
    pub(crate) fn set_up(self) -> &'static Compiled {
        static COMPILED: [OnceLock<Compiled>; Lang::ALL.len()] =
            [const { OnceLock::new() }; Lang::ALL.len()];
        COMPILED[self as usize].get_or_init(|| Compiled::new(self))
    }
}

/// Files whose whole name says what they are.
fn by_file_name(file: &str) -> Option<Lang> {
    Some(match file {
        ".bashrc" | ".bash_profile" | ".bash_aliases" | ".zshrc" | ".zshenv" | ".zprofile"
        | ".profile" | ".envrc" | "PKGBUILD" => Lang::Bash,
        ".babelrc" | ".eslintrc" | ".prettierrc" | ".swcrc" | "composer.lock" | "flake.lock"
        | "deno.lock" | "bun.lock" | "Pipfile.lock" => Lang::Json,
        "Cargo.lock" | "poetry.lock" | "uv.lock" | "Pipfile" => Lang::Toml,
        ".clang-format" | ".clang-tidy" | "pubspec.lock" => Lang::Yaml,
        _ => return None,
    })
}

/// What a query's capture is for.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Use {
    /// `@attr`, `@comment`…: the node is of this kind, except where a node inside it is captured too.
    /// `@plain`: of none. Of several patterns on one node, the last in the file wins.
    Kind(Option<Kind>),
    /// `@function`, `@holder`: a definition. In the same pattern, its name is from the first `@name`
    /// to the last, and what it folds away is its `@body`.
    Definition {
        holds: bool,
    },
    Name,
    Body,
    /// `@inject.<language>`: code in another language, each node on its own.
    Inject(Lang),
    /// `@together.<language>`: the same, but all such nodes are one text.
    Together(Lang),
    /// `@inject`: code in the language that the pattern's `@label` names.
    InjectLabelled,
    Label,
    /// `@_…`: only for the pattern's own predicates.
    Nothing,
}

pub(crate) struct Compiled {
    pub language: Language,
    pub query: Query,
    /// What each of the query's captures is for.
    pub uses: Vec<Use>,
}

impl Compiled {
    /// Panics if the query doesn't fit the grammar: every language's sample test would.
    fn new(lang: Lang) -> Compiled {
        let language = lang.grammar();
        let query = Query::new(&language, lang.query())
            .unwrap_or_else(|e| panic!("{}'s query: {e}", lang.name()));
        let uses = query.capture_names().into_iter().map(use_of).collect();
        Compiled {
            language,
            query,
            uses,
        }
    }
}

fn use_of(capture: &str) -> Use {
    let injected = |name| Lang::named(name).unwrap_or_else(|| panic!("no language {name}"));
    match capture {
        "attr" => Use::Kind(Some(Kind::Attr)),
        "comment" => Use::Kind(Some(Kind::Comment)),
        "keyword" => Use::Kind(Some(Kind::Keyword)),
        "number" => Use::Kind(Some(Kind::Number)),
        "string" => Use::Kind(Some(Kind::String)),
        "title" => Use::Kind(Some(Kind::Title)),
        "type" => Use::Kind(Some(Kind::Type)),
        "plain" => Use::Kind(None),
        "function" => Use::Definition { holds: false },
        "holder" => Use::Definition { holds: true },
        "name" => Use::Name,
        "body" => Use::Body,
        "label" => Use::Label,
        "inject" => Use::InjectLabelled,
        _ if capture.starts_with('_') => Use::Nothing,
        _ => match capture.split_once('.') {
            Some(("inject", name)) => Use::Inject(injected(name)),
            Some(("together", name)) => Use::Together(injected(name)),
            _ => panic!("no such capture: @{capture}"),
        },
    }
}
