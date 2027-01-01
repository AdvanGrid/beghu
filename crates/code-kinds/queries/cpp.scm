; Started from tree-sitter-cpp's queries/highlights.scm (MIT).

(namespace_identifier) @type
(auto) @type
(call_expression function: (qualified_identifier name: (identifier) @title))
(template_function name: (identifier) @title)
(template_method name: (field_identifier) @title)
(function_declarator declarator: (qualified_identifier name: (identifier) @title))
(function_declarator declarator: (qualified_identifier
  name: (qualified_identifier name: (identifier) @title)))
(function_declarator declarator: (field_identifier) @title)
(function_declarator declarator: (destructor_name) @title)
(destructor_name (identifier) @title)
(operator_name) @title

[
  "catch" "class" "co_await" "co_return" "co_yield" "concept" "consteval" "constexpr" "constinit"
  "delete" "explicit" "final" "friend" "mutable" "namespace" "new" "noexcept" "operator"
  "override" "private" "protected" "public" "requires" "static_assert" "template" "throw" "try"
  "typename" "using" "virtual"
  (this)
] @keyword

(raw_string_literal) @string

; Definitions
(class_specifier name: (_) @name body: (field_declaration_list) @body) @holder
(struct_specifier name: (_) @name body: (field_declaration_list) @body) @holder
(namespace_definition name: (_) @name body: (declaration_list) @body) @holder
(init_declarator
  declarator: (identifier) @name
  value: (lambda_expression body: (compound_statement) @body)) @function
; GoogleTest: `TEST(Suite, Name) {…}`
(function_definition
  declarator: (function_declarator
    declarator: (identifier) @_call
    parameters: (parameter_list . (_) @name (_) @name .))
  body: (compound_statement) @body
  (#any-of? @_call "TEST" "TEST_F" "TEST_P" "TYPED_TEST")) @function
