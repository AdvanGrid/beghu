; Started from tree-sitter-css's queries/highlights.scm (MIT).

[(tag_name) (nesting_selector) (universal_selector)] @keyword
[(class_name) (id_name) (namespace_name) (attribute_name)] @attr
(class_selector "." @attr)
(id_selector "#" @attr)
(pseudo_class_selector (class_name) @type)
(pseudo_element_selector (tag_name) @type)
[(property_name) (feature_name)] @attr
((plain_value) @attr (#match? @attr "^--"))
(attribute_selector (plain_value) @string)
(function_name) @title
(keyframes_name) @title

[
  "@media" "@import" "@charset" "@namespace" "@supports" "@keyframes" "and" "or" "not" "only"
  (at_keyword) (to) (from) (important)
] @keyword

(string_value) @string
[(color_value) (integer_value) (float_value)] @number
[(comment) (js_comment)] @comment
