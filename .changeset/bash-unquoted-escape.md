---
"@twinkleplop/bash": patch
---

A backslash outside quotes now escapes the next character, so `\"` and `\'` no longer open a string that runs to the end of the snippet, and `\$` is no longer a variable. The pair is tokenized as `string_escape`.
