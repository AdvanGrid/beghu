; Started from tree-sitter-lua's queries/highlights.scm (MIT).

; Names
((identifier) @number (#match? @number "^[A-Z][A-Z_0-9]+$"))
((identifier) @keyword (#eq? @keyword "self"))
(variable_list (attribute (identifier) @keyword))
(field name: (identifier) @attr)
(dot_index_expression field: (identifier) @attr)
(parameters (identifier) @attr)
(label_statement (identifier) @attr)

; Functions, where they're defined and where they're called
(function_declaration
  name: [(identifier) @title (dot_index_expression field: (identifier) @title)
         (method_index_expression method: (identifier) @title)])
(field name: (identifier) @title value: (function_definition))
(function_call
  name: [(identifier) @title (dot_index_expression field: (identifier) @title)
         (method_index_expression method: (identifier) @title)])
(function_call name: (identifier) @type
  (#any-of? @type "assert" "collectgarbage" "dofile" "error" "getmetatable" "ipairs" "load"
    "loadfile" "next" "pairs" "pcall" "print" "rawequal" "rawget" "rawlen" "rawset" "require"
    "select" "setmetatable" "tonumber" "tostring" "type" "unpack" "xpcall"))

[
  "and" "do" "else" "elseif" "end" "for" "function" "goto" "if" "in" "local" "not" "or" "repeat"
  "return" "then" "until" "while"
  (break_statement)
] @keyword

[(comment) (hash_bang_line)] @comment
(string) @string
[(number) (nil) (true) (false) (vararg_expression)] @number

; Definitions
(function_declaration name: (_) @name body: (block) @body) @function
(assignment_statement
  (variable_list . name: (_) @name .)
  (expression_list . value: (function_definition body: (block) @body) .)) @function
(field name: (_) @name value: (function_definition body: (block) @body)) @function
; busted: `describe("…", function() … end)`
(function_call
  name: (identifier) @_call
  arguments: (arguments . (string) @name (function_definition body: (block) @body))
  (#any-of? @_call "it" "test")) @function
(function_call
  name: (identifier) @_call
  arguments: (arguments . (string) @name (function_definition body: (block) @body))
  (#eq? @_call "describe")) @holder
