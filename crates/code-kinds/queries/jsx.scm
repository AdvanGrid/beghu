; Started from tree-sitter-javascript's queries/highlights-jsx.scm (MIT).

(jsx_opening_element name: (identifier) @keyword (#match? @keyword "^[a-z]"))
(jsx_closing_element name: (identifier) @keyword (#match? @keyword "^[a-z]"))
(jsx_self_closing_element name: (identifier) @keyword (#match? @keyword "^[a-z]"))

; A component is a function.
(jsx_opening_element name: (identifier) @title (#match? @title "^[A-Z]"))
(jsx_closing_element name: (identifier) @title (#match? @title "^[A-Z]"))
(jsx_self_closing_element name: (identifier) @title (#match? @title "^[A-Z]"))
(jsx_opening_element name: (member_expression property: (property_identifier) @title))
(jsx_closing_element name: (member_expression property: (property_identifier) @title))
(jsx_self_closing_element name: (member_expression property: (property_identifier) @title))

(jsx_attribute (property_identifier) @attr)
(html_character_reference) @number
