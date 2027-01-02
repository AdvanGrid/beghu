; Started from tree-sitter-bash's queries/highlights.scm (MIT).

[(string) (raw_string) (ansi_c_string) (translated_string) (heredoc_body) (heredoc_start)
 (heredoc_end)] @string
[(command_substitution) (process_substitution) (arithmetic_expansion)] @plain
(regex) @string

(command_name) @title
(function_definition name: (word) @title)
(command_name (word) @type
  (#any-of? @type "alias" "bg" "bind" "builtin" "cd" "command" "echo" "eval" "exec" "exit" "false"
    "getopts" "hash" "kill" "popd" "printf" "pushd" "pwd" "read" "return" "set" "shift" "shopt"
    "source" "test" "trap" "true" "type" "ulimit" "umask" "wait"))

(variable_name) @attr
(special_variable_name) @attr
(simple_expansion "$" @attr)
(expansion ["${" "}"] @attr)

[
  "case" "declare" "do" "done" "elif" "else" "esac" "export" "fi" "for" "function" "if" "in"
  "local" "readonly" "select" "then" "typeset" "unset" "unsetenv" "until" "while"
] @keyword

(comment) @comment
[(file_descriptor) (number)] @number
(command argument: (word) @number (#match? @number "^[0-9]+$"))

; Definitions
(function_definition name: (word) @name body: (_) @body) @function
