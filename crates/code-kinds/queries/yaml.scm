; Started from tree-sitter-yaml's queries/highlights.scm (MIT).

[(double_quote_scalar) (single_quote_scalar) (block_scalar) (string_scalar)] @string
[(integer_scalar) (float_scalar) (boolean_scalar) (null_scalar) (timestamp_scalar)] @number
(comment) @comment
[(anchor_name) (alias_name)] @title
(tag) @type
[(yaml_directive) (tag_directive) (reserved_directive)] @keyword

(block_mapping_pair key: (flow_node [(double_quote_scalar) (single_quote_scalar)] @attr))
(block_mapping_pair key: (flow_node (plain_scalar (_) @attr)))
(flow_mapping (_ key: (flow_node [(double_quote_scalar) (single_quote_scalar)] @attr)))
(flow_mapping (_ key: (flow_node (plain_scalar (_) @attr))))
