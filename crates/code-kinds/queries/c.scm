; Started from tree-sitter-c's queries/highlights.scm (MIT). C++ has these too, and adds its own.

; Names
((identifier) @number (#match? @number "^[A-Z][A-Z\\d_]+$"))
(field_identifier) @attr
(statement_identifier) @attr
(parameter_declaration declarator: (identifier) @attr)
(parameter_declaration declarator: (pointer_declarator declarator: (identifier) @attr))
[(type_identifier) (primitive_type) (sized_type_specifier)] @type

; Functions, where they're called and where they're defined
(call_expression function: (identifier) @title)
(call_expression function: (field_expression field: (field_identifier) @title))
(function_declarator declarator: (identifier) @title)
(preproc_function_def name: (identifier) @title)
(preproc_def name: (identifier) @title)

[
  "break" "case" "const" "continue" "default" "do" "else" "enum" "extern" "for" "goto" "if"
  "inline" "register" "return" "sizeof" "static" "struct" "switch" "typedef" "union" "volatile"
  "while"
  "#define" "#elif" "#else" "#endif" "#if" "#ifdef" "#ifndef" "#include" "defined"
  (preproc_directive)
] @keyword

[(string_literal) (system_lib_string) (char_literal)] @string
[(number_literal) (true) (false) (null)] @number
(comment) @comment

; Definitions: `int main(…) {…}`, `static char *name(…) {…}`
(function_definition
  declarator: (function_declarator declarator: (_) @name)
  body: (compound_statement) @body) @function
(function_definition
  declarator: (_ declarator: (function_declarator declarator: (_) @name))
  body: (compound_statement) @body) @function
(function_definition
  declarator: (_ declarator: (_ declarator: (function_declarator declarator: (_) @name)))
  body: (compound_statement) @body) @function
