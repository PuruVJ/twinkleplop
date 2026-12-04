---
"@twinkleplop/core": patch
---

`within(start, end, token, { multiline: false })` now ends at a line break, and the next line starts fresh. Before, the line break was skipped and the match carried on into the next line. This also ends an unclosed Markdown link title at its line.
