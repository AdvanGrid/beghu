; Started from tree-sitter-rust's queries/highlights.scm (MIT).

; Names
(type_identifier) @type
(primitive_type) @type
(field_identifier) @attr
(shorthand_field_identifier) @attr
(shorthand_field_initializer (identifier) @attr)
(parameter pattern: (identifier) @attr)
(closure_parameters (identifier) @attr)
(lifetime) @attr
(label) @attr

; Names in capitals are constants, other capitalised ones types and variants.
((identifier) @type (#match? @type "^[A-Z]"))
((identifier) @number (#match? @number "^[A-Z][A-Z\\d_]+$"))

; Functions, where they're called and where they're defined
(call_expression function: (identifier) @title)
(call_expression function: (field_expression field: (field_identifier) @title))
(call_expression function: (scoped_identifier name: (identifier) @title))
(generic_function function: (identifier) @title)
(generic_function function: (scoped_identifier name: (identifier) @title))
(generic_function function: (field_expression field: (field_identifier) @title))
(macro_invocation macro: (identifier) @title "!" @title)
(macro_invocation macro: (scoped_identifier name: (identifier) @title) "!" @title)
(macro_definition name: (identifier) @title)
(function_item name: (identifier) @title)
(function_signature_item name: (identifier) @title)
; `Some(…)` is a call to the parser.
(call_expression function: (identifier) @type (#match? @type "^[A-Z]"))
(call_expression function: (scoped_identifier name: (identifier) @type) (#match? @type "^[A-Z]"))

[
  "as" "async" "await" "break" "const" "continue" "default" "dyn" "else" "enum" "extern" "fn" "for"
  "gen" "if" "impl" "in" "let" "loop" "macro_rules!" "match" "mod" "move" "pub" "raw" "ref"
  "return" "static" "struct" "trait" "type" "union" "unsafe" "use" "where" "while" "yield"
  (crate) (mutable_specifier) (super) (self)
] @keyword

(attribute_item) @attr
(inner_attribute_item) @attr

[(line_comment) (block_comment)] @comment
[(char_literal) (string_literal) (raw_string_literal)] @string
[(boolean_literal) (integer_literal) (float_literal)] @number

; Definitions
(function_item name: (identifier) @name body: (block) @body) @function
(impl_item type: (_) @name body: (declaration_list) @body) @holder
(impl_item trait: (_) @name type: (_) @name body: (declaration_list) @body) @holder
(trait_item name: (type_identifier) @name body: (declaration_list) @body) @holder
(mod_item name: (identifier) @name body: (declaration_list) @body) @holder
(macro_definition name: (identifier) @name) @function
