; The blocks. Started from tree-sitter-markdown's queries/highlights.scm and injections.scm (MIT).

(atx_heading) @title
(setext_heading) @title
[(indented_code_block) (link_destination) (link_title)] @string
(link_label) @attr
[(fenced_code_block_delimiter) (info_string)] @comment
[(block_quote_marker) (block_continuation)] @comment
[(list_marker_plus) (list_marker_minus) (list_marker_star) (list_marker_dot)
 (list_marker_parenthesis) (task_list_marker_checked) (task_list_marker_unchecked)] @number
(thematic_break) @comment
(pipe_table_header (pipe_table_cell) @title)
[(pipe_table_delimiter_row)] @comment
(backslash_escape) @number

(fenced_code_block (info_string (language) @label) (code_fence_content) @inject)
(html_block) @inject.html
(minus_metadata) @inject.yaml
(plus_metadata) @inject.toml
(inline) @inject.markdown-inline
(pipe_table_cell) @inject.markdown-inline
