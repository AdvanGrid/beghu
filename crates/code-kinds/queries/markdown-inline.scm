; The text in a block. Started from tree-sitter-markdown-inline's queries/highlights.scm (MIT).

(code_span) @string
(strikethrough) @comment
[(link_destination) (uri_autolink) (email_autolink) (link_title)] @string
[(link_text) (link_label) (image_description)] @attr
[(backslash_escape) (hard_line_break) (entity_reference) (numeric_character_reference)] @number
(html_tag) @keyword
