; Started from tree-sitter-php's queries/highlights.scm and injections.scm (MIT).

[(php_tag) (php_end_tag)] @keyword

; Names
(namespace_name (name) @type)
(namespace_use_clause [(name) @type (qualified_name (name) @type) alias: (name) @type])
(variable_name) @attr
(property_element (variable_name) @attr)
(member_access_expression name: (name) @attr)
(nullsafe_member_access_expression name: (name) @attr)
(argument name: (name) @attr)
(attribute [(name) @type (qualified_name (name) @type)])
[(class_declaration name: (name) @type) (interface_declaration name: (name) @type)
 (trait_declaration name: (name) @type) (enum_declaration name: (name) @type)]
(use_declaration (name) @type)
(base_clause (name) @type)
(class_interface_clause (name) @type)
[(primitive_type) (cast_type)] @type
(named_type [(name) @type (qualified_name (name) @type)])
(object_creation_expression [(name) @type (qualified_name (name) @type)])
(scoped_call_expression scope: [(name) @type (qualified_name (name) @type)])
(class_constant_access_expression . [(name) @type (qualified_name (name) @type)])
((name) @number (#match? @number "^_?[A-Z][A-Z\\d_]+$"))
(const_declaration (const_element (name) @number))

; Functions, where they're called and where they're defined
(function_call_expression function: [(name) @title (qualified_name (name) @title)])
(scoped_call_expression name: (name) @title)
(member_call_expression name: (name) @title)
(nullsafe_member_call_expression name: (name) @title)
(method_declaration name: (name) @title)
(function_definition name: (name) @title)

[
  "abstract" "and" "array" "as" "break" "case" "catch" "class" "clone" "const" "continue" "declare"
  "default" "do" "echo" "else" "elseif" "enddeclare" "endfor" "endforeach" "endif" "endswitch"
  "endwhile" "enum" "exit" "extends" "final" "finally" "fn" "for" "foreach" "function" "global"
  "goto" "if" "implements" "include" "include_once" "instanceof" "insteadof" "interface" "list"
  "match" "namespace" "new" "or" "print" "require" "require_once" "return" "static" "switch"
  "throw" "trait" "try" "use" "while" "xor" "yield" "yield from"
  (readonly_modifier) (static_modifier) (visibility_modifier) (relative_scope)
] @keyword
((variable_name) @keyword (#eq? @keyword "$this"))

[(string) (encapsed_string) (heredoc) (nowdoc) (shell_command_expression)] @string
(encapsed_string [(member_access_expression) (subscript_expression)] @plain)
(heredoc_body [(member_access_expression) (subscript_expression)] @plain)
[(boolean) (null) (integer) (float)] @number
(comment) @comment

; The HTML around it is one text: a tag can start before some PHP and end after it.
(text) @together.html

; Definitions
(function_definition name: (name) @name body: (compound_statement) @body) @function
(method_declaration name: (name) @name body: (compound_statement) @body) @function
(class_declaration name: (name) @name body: (declaration_list) @body) @holder
(interface_declaration name: (name) @name body: (declaration_list) @body) @holder
(trait_declaration name: (name) @name body: (declaration_list) @body) @holder
(enum_declaration name: (name) @name body: (enum_declaration_list) @body) @holder
; Pest: `it('…', function () {…})`
(function_call_expression
  function: (name) @_call
  arguments: (arguments . (argument (_) @name)
    (argument [(anonymous_function body: (_) @body) (arrow_function body: (_) @body)]))
  (#any-of? @_call "it" "test")) @function
(function_call_expression
  function: (name) @_call
  arguments: (arguments . (argument (_) @name)
    (argument [(anonymous_function body: (_) @body) (arrow_function body: (_) @body)]))
  (#eq? @_call "describe")) @holder
