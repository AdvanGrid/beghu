; Started from tree-sitter-javascript's queries/highlights.scm (MIT). TypeScript and TSX have these
; too, and add their own.

; Names
(property_identifier) @attr
(shorthand_property_identifier) @attr
(shorthand_property_identifier_pattern) @attr
(private_property_identifier) @attr
(statement_identifier) @attr

; Capitalised names are classes and components, names in capitals constants.
((identifier) @type (#match? @type "^[A-Z]"))
([(identifier) (shorthand_property_identifier) (shorthand_property_identifier_pattern)] @number
  (#match? @number "^[A-Z_][A-Z\\d_]+$"))

; Functions, where they're defined and where they're called
(function_expression name: (identifier) @title)
(function_declaration name: (identifier) @title)
(generator_function_declaration name: (identifier) @title)
(method_definition name: [(property_identifier) (private_property_identifier)] @title)
(pair key: (property_identifier) @title value: [(function_expression) (arrow_function)])
(assignment_expression
  left: (member_expression property: (property_identifier) @title)
  right: [(function_expression) (arrow_function)])
(variable_declarator name: (identifier) @title value: [(function_expression) (arrow_function)])
(call_expression function: (identifier) @title)
(call_expression function: (member_expression
  property: [(property_identifier) (private_property_identifier)] @title))
(new_expression constructor: (identifier) @type)

[
  "as" "async" "await" "break" "case" "catch" "class" "const" "continue" "debugger" "default"
  "delete" "do" "else" "export" "extends" "finally" "for" "from" "function" "get" "if" "import"
  "in" "instanceof" "let" "new" "of" "return" "set" "static" "switch" "target" "throw" "try"
  "typeof" "var" "void" "while" "with" "yield"
  (this) (super)
] @keyword

[(comment) (hash_bang_line)] @comment
[(string) (template_string) (regex)] @string
(template_substitution) @plain
[(number) (true) (false) (null) (undefined)] @number

; Definitions
(function_declaration name: (identifier) @name body: (statement_block) @body) @function
(generator_function_declaration
  name: (identifier) @name body: (statement_block) @body) @function
(method_definition name: (_) @name body: (statement_block) @body) @function
(variable_declarator
  name: (identifier) @name
  value: [
    (arrow_function body: (_) @body)
    (function_expression body: (statement_block) @body)
  ]) @function
(pair
  key: (_) @name
  value: [
    (arrow_function body: (statement_block) @body)
    (function_expression body: (statement_block) @body)
  ]) @function
(assignment_expression
  left: [(identifier) (member_expression)] @name
  right: [
    (arrow_function body: (statement_block) @body)
    (function_expression body: (statement_block) @body)
  ]) @function
(class_declaration name: (_) @name body: (class_body) @body) @holder

; Tests: `describe("…", () => {…})`, `test.only("…", …)`, `it.each(…)("…", …)`
(call_expression
  function: [
    (identifier) @_call
    (member_expression object: (identifier) @_call)
    (call_expression function: (member_expression object: (identifier) @_call))
  ]
  arguments: (arguments . [(string) (template_string)] @name
    [(arrow_function body: (_) @body) (function_expression body: (_) @body)])
  (#any-of? @_call "it" "test")) @function
(call_expression
  function: [
    (identifier) @_call
    (member_expression object: (identifier) @_call)
    (call_expression function: (member_expression object: (identifier) @_call))
  ]
  arguments: (arguments . [(string) (template_string)] @name
    [(arrow_function body: (_) @body) (function_expression body: (_) @body)])
  (#any-of? @_call "describe" "suite" "context")) @holder
(call_expression
  function: (member_expression
    object: (identifier) @_call
    property: (property_identifier) @_part)
  arguments: (arguments . [(string) (template_string)] @name
    [(arrow_function body: (_) @body) (function_expression body: (_) @body)])
  (#eq? @_call "test") (#eq? @_part "describe")) @holder
