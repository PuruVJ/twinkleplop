---
"@twinkleplop/javascript": patch
"@twinkleplop/css": patch
"@twinkleplop/json": patch
"@twinkleplop/python": patch
"@twinkleplop/go": patch
"@twinkleplop/toml": patch
---

An escaped astral char, such as an emoji in `'\😀'`, is now one `string_escape` token. Before, the escape took only the first UTF-16 half and the second half was tokenized on its own as `string`.
