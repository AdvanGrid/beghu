; Started from tree-sitter-html's queries/highlights.scm and injections.scm (MIT).

[(tag_name) (erroneous_end_tag_name)] @keyword
(doctype) @keyword
(attribute_name) @attr
[(attribute_value) (quoted_attribute_value)] @string
(entity) @number
(comment) @comment

(script_element (raw_text) @inject.javascript)
(style_element (raw_text) @inject.css)
