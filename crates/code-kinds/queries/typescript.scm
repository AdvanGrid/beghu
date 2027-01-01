; Started from tree-sitter-typescript's queries/highlights.scm (MIT).

(type_identifier) @type
(predefined_type) @type
(nested_type_identifier module: (identifier) @type)

(required_parameter pattern: (identifier) @attr)
(optional_parameter pattern: (identifier) @attr)

(decorator "@" @attr)
(decorator (identifier) @attr)
(decorator (call_expression function: (identifier) @attr))

(function_signature name: (identifier) @title)
(method_signature name: (property_identifier) @title)
(abstract_method_signature name: (property_identifier) @title)
(public_field_definition
  name: (property_identifier) @title value: [(function_expression) (arrow_function)])

[
  "abstract" "asserts" "declare" "enum" "global" "implements" "infer" "interface" "is" "keyof"
  "module" "namespace" "override" "private" "protected" "public" "readonly" "require" "satisfies"
  "type"
] @keyword

(template_literal_type) @string
(template_type) @plain

; Definitions
(interface_declaration name: (type_identifier) @name body: (interface_body) @body) @holder
(abstract_class_declaration name: (type_identifier) @name body: (class_body) @body) @holder
(internal_module name: (_) @name body: (statement_block) @body) @holder
(module name: (_) @name body: (statement_block) @body) @holder
(public_field_definition
  name: (_) @name
  value: [
    (arrow_function body: (statement_block) @body)
    (function_expression body: (statement_block) @body)
  ]) @function
