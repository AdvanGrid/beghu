; Started from tree-sitter-python's queries/highlights.scm (MIT).

; Names
((identifier) @type (#match? @type "^[A-Z]"))
((identifier) @number (#match? @number "^[A-Z][A-Z_0-9]+$"))
(attribute attribute: (identifier) @attr)
(parameters (identifier) @attr)
(default_parameter name: (identifier) @attr)
(typed_parameter (identifier) @attr)
(typed_default_parameter name: (identifier) @attr)
(lambda_parameters (identifier) @attr)
(keyword_argument name: (identifier) @attr)
(type (identifier) @type)
(type (subscript value: (identifier) @type))
((identifier) @keyword (#any-of? @keyword "self" "cls"))

; Functions, where they're called and where they're defined
(call function: (identifier) @title)
(call function: (attribute attribute: (identifier) @title))
(call function: (identifier) @type (#match? @type "^[A-Z]"))
(call function: (attribute attribute: (identifier) @type) (#match? @type "^[A-Z]"))
(call function: (identifier) @type
  (#any-of? @type "abs" "all" "any" "bool" "bytes" "callable" "chr" "dict" "dir" "enumerate"
    "eval" "filter" "float" "format" "frozenset" "getattr" "hasattr" "hash" "id" "input" "int"
    "isinstance" "issubclass" "iter" "len" "list" "map" "max" "min" "next" "object" "open" "ord"
    "print" "range" "repr" "reversed" "round" "set" "setattr" "slice" "sorted" "str" "sum" "super"
    "tuple" "type" "vars" "zip"))
(function_definition name: (identifier) @title)
(class_definition name: (identifier) @type)
(decorator "@" @attr)
(decorator (identifier) @attr)
(decorator (attribute) @attr)
(decorator (attribute attribute: (identifier) @attr))
(decorator (call function: (identifier) @attr))
(decorator (call function: (attribute) @attr))
(decorator (call function: (attribute attribute: (identifier) @attr)))

[
  "and" "as" "assert" "async" "await" "break" "case" "class" "continue" "def" "del" "elif" "else"
  "except" "exec" "finally" "for" "from" "global" "if" "import" "in" "is" "is not" "lambda"
  "match" "nonlocal" "not" "not in" "or" "pass" "print" "raise" "return" "try" "type" "while"
  "with" "yield"
] @keyword

(comment) @comment
(string) @string
(interpolation) @plain
[(integer) (float) (none) (true) (false) (ellipsis)] @number

; Definitions
(function_definition name: (identifier) @name body: (block) @body) @function
(class_definition name: (identifier) @name body: (block) @body) @holder
