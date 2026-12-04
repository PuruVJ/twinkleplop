---
"@twinkleplop/markdown": patch
"@twinkleplop/mdsvex": patch
---

A link title that runs over a line break is now one `url_title` with its line break in it, and an unclosed title ends where CommonMark ends its paragraph instead of running on to the end of the document: at a blank line, or at a line that starts an ATX heading, a block quote, a code fence, a thematic break, a setext underline, a list item that is not empty (an ordered one only when it starts at 1), or an HTML block of types 1 to 6, indented up to 3 spaces. In mdsvex a directive, table row or Svelte block tag line ends it too. A lone CR is a line break for links and titles, as it is in CommonMark.
