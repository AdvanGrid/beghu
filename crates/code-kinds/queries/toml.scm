; Started from tree-sitter-toml-ng's queries/highlights.scm (MIT).

(pair [(bare_key) (quoted_key) (dotted_key)] @attr)
(table [(bare_key) (quoted_key) (dotted_key)] @title)
(table_array_element [(bare_key) (quoted_key) (dotted_key)] @title)

(comment) @comment
(string) @string
[(integer) (float) (boolean)] @number
[(offset_date_time) (local_date_time) (local_date) (local_time)] @number
