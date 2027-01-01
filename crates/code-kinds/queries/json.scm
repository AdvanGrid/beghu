; Started from tree-sitter-json's queries/highlights.scm (MIT).

(string) @string
(number) @number
[(true) (false) (null)] @number
(comment) @comment
(pair key: (_) @attr)
