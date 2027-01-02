; Started from tree-sitter-xml's queries/highlights.scm (MIT).

(STag (Name) @keyword)
(ETag (Name) @keyword)
(EmptyElemTag (Name) @keyword)
(Attribute (Name) @attr)
(Attribute (AttValue) @string)

"xml" @keyword
["version" "encoding" "standalone"] @attr
[(EncName) (VersionNum)] @string
["yes" "no"] @string
(PI (PITarget) @keyword)
(XmlModelPI "xml-model" @keyword)
(StyleSheetPI "xml-stylesheet" @keyword)
(PseudoAtt (Name) @attr)
(PseudoAtt (PseudoAttValue) @string)

(doctypedecl "DOCTYPE" @keyword)
(doctypedecl (Name) @type)
(elementdecl "ELEMENT" @keyword (Name) @type)
(contentspec (_ (Name) @attr))
(GEDecl "ENTITY" @keyword (Name) @title)
(GEDecl (EntityValue) @string)
(PEDecl "ENTITY" @keyword (Name) @title)
(PEDecl (EntityValue) @string)
(NotationDecl "NOTATION" @keyword (Name) @title)
(AttlistDecl "ATTLIST" @keyword (Name) @type)
(AttDef (Name) @attr)
(DefaultDecl (AttValue) @string)
["PUBLIC" "SYSTEM"] @keyword
[(PubidLiteral) (SystemLiteral)] @string

[(EntityRef) (CharRef) (PEReference)] @number
(CDSect (CDStart) @keyword "]]>" @keyword)
(Comment) @comment
