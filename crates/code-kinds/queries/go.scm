; Started from tree-sitter-go's queries/highlights.scm (MIT), whose first match wins: here the last
; does.

; Names
(type_identifier) @type
(package_identifier) @type
(field_identifier) @attr
(parameter_declaration name: (identifier) @attr)
(variadic_parameter_declaration name: (identifier) @attr)
(literal_element (identifier) @attr)
(label_name) @attr

; Functions, where they're called and where they're defined
(call_expression function: (identifier) @title)
(call_expression function: (selector_expression field: (field_identifier) @title))
(function_declaration name: (identifier) @title)
(method_declaration name: (field_identifier) @title)
(method_elem name: (field_identifier) @title)
(call_expression function: (identifier) @type
  (#any-of? @type "append" "cap" "clear" "close" "complex" "copy" "delete" "imag" "len" "make"
    "max" "min" "new" "panic" "print" "println" "real" "recover"))

[
  "break" "case" "chan" "const" "continue" "default" "defer" "else" "fallthrough" "for" "func" "go"
  "goto" "if" "import" "interface" "map" "package" "range" "return" "select" "struct" "switch"
  "type" "var"
] @keyword

[(interpreted_string_literal) (raw_string_literal) (rune_literal)] @string
[(int_literal) (float_literal) (imaginary_literal) (true) (false) (nil) (iota)] @number
(comment) @comment

; Definitions
(function_declaration name: (identifier) @name body: (block) @body) @function
(method_declaration name: (field_identifier) @name body: (block) @body) @function
; `t.Run("…", func(t *testing.T) {…})`
(call_expression
  function: (selector_expression field: (field_identifier) @_run)
  arguments: (argument_list . (_) @name (func_literal body: (block) @body))
  (#eq? @_run "Run")) @function
(var_spec name: (identifier) @name value: (expression_list . (func_literal body: (block) @body) .))
  @function
(short_var_declaration
  left: (expression_list . (identifier) @name .)
  right: (expression_list . (func_literal body: (block) @body) .)) @function
