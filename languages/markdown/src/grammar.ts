// markdown grammar — pragmatic commonmark 0.31.2 + gfm highlighter.
//
// composition model
// -----------------
// markdown is unusual among twinkleplop targets because inline constructs
// compose arbitrarily: emphasis containing code, links containing bold,
// bold containing italic containing strike, and so on. a flat token stream
// cannot carry the "what contexts are active here" information from the
// grammar alone.
//
// the grammar solves this by emitting distinct open/close marker tokens
// for every composing construct (bold, italic, strike, code, link-text,
// autolink). a downstream reclassifier (src/reclassifiers.ts) walks the
// stream tracking a stack of active styles and rewrites every token's
// type to the space-separated list of active classes. the renderer
// already splits class-list strings at whitespace, so `"bold italic"`
// produces `<span class="bold italic">` at zero runtime cost.
//
// the grammar therefore stays flat: just 5 simple emphasis body states
// and one body state each for code, link-text, autolink. the reclassifier
// handles composition uniformly at unbounded depth.
//
// scope:
//   - block constructs: atx headings, blockquote markers, fenced code blocks
//     (backtick and tilde), thematic breaks, bullet list markers (- * +),
//     indented code blocks (4-space), yaml front matter at document start
//   - inline constructs: code span (single-backtick only), emphasis / strong
//     via * and _, gfm strikethrough (~~), links `[text](url)`, images
//     `![alt](url)`, reference link shapes, angle-bracket autolinks,
//     html-style entity references, backslash escapes, hard line breaks
//   - gfm task list markers `[ ]` / `[x]` / `[X]` at the start of a list item
//
// known limitations (deliberate, per RESEARCH.md and the design plan):
//   - the commonmark algorithm is two-pass (block then inline). this grammar
//     is single-pass. emphasis rule 9/10 pathological cases, link reference
//     resolution, list tightness, and lazy blockquote continuation are all
//     parser-level concerns this grammar does not handle.
//   - reference link label resolution is NOT performed. `[text][label]` emits
//     link-shape tokens; the `[label]: url` definition emits link-definition
//     shape tokens; the two are not connected lexically.
//   - setext heading promotion (paragraph reclassified as heading by a
//     following === / --- underline) is not done. `---` alone is always
//     thematic break.
//   - emphasis flanking is NOT checked. `5*6*7` mis-tokenizes `6` as italic.
//     the intraword `_` rule is not enforced. `foo_bar_baz` mis-tokenizes.
//   - emphasis does not cross a `\n` (soft line break). unclosed emphasis
//     terminates at end of line rather than at end of paragraph.
//   - code span only recognises single backticks. multi-backtick runs like
//     ``` ``foo `bar` baz`` ``` fall back to normal inline parsing.
//   - angle-bracket raw html (`<div>`) is tokenized as autolink. no structural
//     distinction between `<http://x>` and `<div>`.
//   - leading-indent-1-3-space variants of block markers are not recognised
//     (`  - foo` is tokenized as a paragraph, not a list item).
//   - ordered list markers (`1.`, `1)`) are not recognised. treated as text.
//   - gfm tables are not specifically recognised. `|` appears as punctuation
//     inside paragraphs; no header/delimiter row promotion.
//   - html block types 1-7 are not recognised as blocks. `<div>...</div>`
//     at column 0 begins with an autolink-shaped opening.
//   - bom stripping, tab expansion, unicode flanking category checks are
//     all not performed.
//   - block-level context (heading, blockquote) is not carried in the
//     composition stack. a bold span inside a heading is tagged `"bold"`,
//     not `"heading bold"`. extending the reclassifier to pick up
//     heading-marker / blockquote-marker as style pushes is possible but
//     deferred.

import { DIGIT, LETTER, enter, fallback, goto, leave, match, on } from "@twinkleplop/core";
import type { GrammarRule, GrammarState } from "@twinkleplop/core";
import * as TOKENS from "@twinkleplop/core/tokens";
import { define_grammar } from "@twinkleplop/core/compile";

// custom token names. these are the base types — the reclassifier
// rewrites most of these into compound class lists. names that start
// with `open-` or `close-` are recognised by the reclassifier as style
// markers (push/pop on the active-style stack).
// backslash-escapes of any ascii punctuation (31 characters per commonmark §6.1).
// encoded as 2-char patterns so match() can pick them up atomically.
const ESCAPE_CHARS = [
  "\\!",
  '\\"',
  "\\#",
  "\\$",
  "\\%",
  "\\&",
  "\\'",
  "\\(",
  "\\)",
  "\\*",
  "\\+",
  "\\,",
  "\\-",
  "\\.",
  "\\/",
  "\\:",
  "\\;",
  "\\<",
  "\\=",
  "\\>",
  "\\?",
  "\\@",
  "\\[",
  "\\\\",
  "\\]",
  "\\^",
  "\\_",
  "\\`",
  "\\{",
  "\\|",
  "\\}",
  "\\~",
];

const ESCAPE_RULE = match(ESCAPE_CHARS, TOKENS.escape);

// hard line break via `\<newline>`. must come before the escape rule so
// the `\` + `\n` pair wins over the literal escape patterns.
const HARD_BREAK_BACKSLASH = match("\\\n", TOKENS.hard_break, goto("block_start"));

// a tokenless pop never consumes, so a nested body unwinds and the line state emits the break
const HARD_BREAK_UNWIND = on("\\\n", leave());

// opener rules shared across every state that accepts arbitrary inline
// content (inline_content, heading_body, link_text, every emphasis body
// state). ordering matters within the array — longer patterns first.
//
// emphasis delimiters emit *-open markers that the reclassifier picks up;
// the body states close with matching *-close markers. the same delimiter
// string appears as both open and close, but they're in DIFFERENT rules
// and DIFFERENT states, so they can carry different types.
const LINK_OPENERS = [
  match("![", TOKENS.link_text_open, enter("link_text")),
  match("[", TOKENS.link_text_open, enter("link_text")),
  match("<", TOKENS.autolink_open, enter("autolink_body")),
  match("&", TOKENS.entity, enter("entity_body")),
  match("`", TOKENS.code_open, enter("code_body")),
];

const EMPH_OPENERS = [
  match("**", TOKENS.bold_open, enter("bold_star_body")),
  match("__", TOKENS.bold_open, enter("bold_under_body")),
  match("~~", TOKENS.strike_open, enter("strike_body")),
  match("*", TOKENS.italic_open, enter("italic_star_body")),
  match("_", TOKENS.italic_open, enter("italic_under_body")),
];

// ---------------------------------------------------------------------------
// link title line ends.
//
// commonmark lets a link title run over line breaks until its paragraph
// ends, so at each line break in a title a probe reads the next line and
// decides. the paragraph ends at a blank line, or at a line that starts a
// block that can interrupt a paragraph (commonmark 0.31.2, with at most 3
// spaces of indent): an atx heading, a block quote, a code fence, a
// thematic break, a setext underline, a list item that is not empty (an
// ordered one only when it starts at 1), and an html block of types 1 to 6.
//
// each probe state resolves to title_end (the paragraph ends: the title
// leaves without taking the line break) or title_break (the title takes
// the line break and goes on). a probe left open at the end of the input
// takes its state's `fallback` with the same meaning; title_eof_end then
// hands the last line to block_start.
// ---------------------------------------------------------------------------

const LINE_BREAKS = ["\r\n", "\n", "\r"];
const EOL = ["\n", "\r"];
const BLANK = [" ", "\t"];
const ASCII_LETTERS = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const ENDS = goto("title_end");
const GOES_ON = enter("title_break");

// a probe state that reads a line: `ends_at_eof` is the verdict when the
// input stops inside it, `other` the verdict for an unlisted char
function title_probe(
  ends_at_eof: boolean,
  rules: GrammarRule[],
  other: Partial<GrammarRule> = GOES_ON,
): GrammarState {
  return {
    mode: "probe",
    fallback: ends_at_eof ? "title_eof_end" : "title_break",
    rules: [...rules, fallback(other)],
  };
}

// html block start conditions 1 (an open tag only) and 6 (open or close)
const HTML_RAW_TAGS = ["pre", "script", "style", "textarea"];
const HTML_BLOCK_TAGS = [
  "address",
  "article",
  "aside",
  "base",
  "basefont",
  "blockquote",
  "body",
  "caption",
  "center",
  "col",
  "colgroup",
  "dd",
  "details",
  "dialog",
  "dir",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "frame",
  "frameset",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "header",
  "hr",
  "html",
  "iframe",
  "legend",
  "li",
  "link",
  "main",
  "menu",
  "menuitem",
  "nav",
  "noframes",
  "ol",
  "optgroup",
  "option",
  "p",
  "param",
  "search",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "title",
  "tr",
  "track",
  "ul",
];

// tag names match without regard to case, one char per probe state. the
// states form the smallest automaton for the names: two prefixes share a
// state when the same rest of the line completes both. a name of type 1
// ends with a space, a tab, `>` or the line end; one of type 6 also with `/>`
function html_tag_states(): { states: Record<string, GrammarState>; open: string; close: string } {
  const states: Record<string, GrammarState> = {};
  const names = new Map<string, string>();
  // completions are `rest:type` pairs, the key is their sorted list
  const state_for = (completions: string[]): string => {
    const key = [...completions].sort().join(",");
    let name = names.get(key);
    if (name !== undefined) return name;
    name = `title_html_${names.size}`;
    names.set(key, name);
    const rules: GrammarRule[] = [];
    let complete = false;
    if (completions.includes(":1") || completions.includes(":6")) {
      complete = true;
      rules.push(on([...BLANK, ...EOL, ">"], ENDS));
      if (completions.includes(":6")) rules.push(on("/>", ENDS));
    }
    const next = new Map<string, string[]>();
    for (const completion of completions) {
      if (completion.startsWith(":")) continue;
      const list = next.get(completion[0]) ?? [];
      list.push(completion.slice(1));
      next.set(completion[0], list);
    }
    for (const [char, rest] of next) {
      const cases = char === char.toUpperCase() ? [char] : [char, char.toUpperCase()];
      rules.push(on(cases, enter(state_for(rest))));
    }
    states[name] = title_probe(complete, rules);
    return name;
  };
  const block = HTML_BLOCK_TAGS.map((tag) => `${tag}:6`);
  const open = state_for([...HTML_RAW_TAGS.map((tag) => `${tag}:1`), ...block]);
  const close = state_for(block);
  return { states, open, close };
}

const HTML_TAGS = html_tag_states();

// the start of a line in a title after `indent` spaces
function title_line_start(indent: number): GrammarState {
  return title_probe(true, [
    on(EOL, ENDS),
    on(" ", enter(indent < 3 ? `title_line_${indent + 1}` : "title_blank")),
    on("\t", enter("title_blank")),
    on(
      [..."123456"].flatMap((n) => [" ", "\t", ...EOL].map((after) => "#".repeat(+n) + after)),
      ENDS,
    ),
    on(["######", "#####", "####", "###", "##", "#"], enter("title_atx")),
    on([">", "~~~"], ENDS),
    on("```", enter("title_fence")),
    on("-", enter("title_dash")),
    on("*", enter("title_star")),
    on("_", enter("title_under")),
    on("+", enter("title_bullet")),
    on("=", enter("title_setext")),
    on(
      Array.from({ length: 9 }, (_, zeros) => "0".repeat(zeros) + "1").flatMap((n) => [
        `${n}.`,
        `${n})`,
      ]),
      enter("title_bullet"),
    ),
    on(["<!--", "<?", "<![CDATA[", ...ASCII_LETTERS.map((letter) => `<!${letter}`)], ENDS),
    on("</", enter(HTML_TAGS.close)),
    on("<", enter(HTML_TAGS.open)),
  ]);
}

// a thematic break of `char`, `count` of them seen so far
function title_thematic(char: string, count: number, name: string): GrammarState {
  if (count >= 3) return title_probe(true, [on([char, ...BLANK]), on(EOL, ENDS)]);
  return title_probe(false, [on(BLANK), on(char, enter(`${name}_${count + 1}`))]);
}

// every state here starts with `title_`, mdsvex takes them by that prefix
const TITLE_STATES: Record<string, GrammarState> = {
  // the end is not taken: the destination state reads the line break and
  // closes the link there
  title_double: {
    rules: [
      match('"', TOKENS.url_title, leave()),
      match("\\", TOKENS.url_title, enter("title_escape")),
      on(LINE_BREAKS, enter("title_line")),
      fallback({ token: TOKENS.url_title }),
    ],
  },
  title_single: {
    rules: [
      match("'", TOKENS.url_title, leave()),
      match("\\", TOKENS.url_title, enter("title_escape")),
      on(LINE_BREAKS, enter("title_line")),
      fallback({ token: TOKENS.url_title }),
    ],
  },
  // a backslash takes the next char, but never a line break, so a blank
  // line after it still ends the title
  title_escape: {
    rules: [on(EOL, leave()), fallback({ token: TOKENS.url_title, exit: true })],
  },

  // the line break when the title goes on, taken as part of it
  // (one char at a time, so it joins the title token around it)
  title_break: {
    rules: [
      match("\n", TOKENS.url_title, leave()),
      match("\r", TOKENS.url_title, goto("title_break_cr")),
      fallback(leave()),
    ],
  },
  title_break_cr: {
    rules: [match("\n", TOKENS.url_title, leave()), fallback(leave())],
  },
  // the paragraph ended: the title leaves at the line break, untaken
  title_end: { rules: [fallback(leave())] },
  // the last line of the input starts a block, nothing follows it
  title_eof_end: { rules: [fallback(goto("block_start"))] },

  title_line: title_line_start(0),
  title_line_1: title_line_start(1),
  title_line_2: title_line_start(2),
  title_line_3: title_line_start(3),
  // indented 4 columns or more: only a blank line ends the paragraph
  title_blank: title_probe(true, [on(BLANK), on(EOL, ENDS)]),
  // after 1 to 6 `#` that are not followed by a space, a tab or the line end
  title_atx: title_probe(true, []),
  // a backtick fence: its info string may not hold a backtick
  title_fence: title_probe(true, [on("`"), on(EOL, ENDS)], enter("title_fence_info")),
  title_fence_info: title_probe(true, [on("`", GOES_ON), on(EOL, ENDS)], {}),
  // `-`: a list item or a setext underline when a blank follows, else a
  // run of `-` (a setext underline) or a thematic break
  title_dash: title_probe(true, [on([...BLANK, ...EOL], ENDS), on("-", enter("title_dash_2"))]),
  title_dash_2: title_probe(true, [
    on("-", enter("title_dash_3")),
    on(BLANK, enter("title_dash_2_blank")),
    on(EOL, ENDS),
  ]),
  title_dash_2_blank: title_probe(true, [on(BLANK), on("-", enter("title_dash_3")), on(EOL, ENDS)]),
  title_dash_3: title_thematic("-", 3, "title_dash"),
  // `*`: a list item when text follows its blank, or a thematic break
  title_star: title_probe(false, [
    on(BLANK, enter("title_bullet_blank")),
    on("*", enter("title_star_2")),
  ]),
  title_star_2: title_thematic("*", 2, "title_star"),
  title_star_3: title_thematic("*", 3, "title_star"),
  title_under: title_thematic("_", 1, "title_under"),
  title_under_2: title_thematic("_", 2, "title_under"),
  title_under_3: title_thematic("_", 3, "title_under"),
  // `+`, `1.` or `1)`: a list item when text follows its blank
  title_bullet: title_probe(false, [on(BLANK, enter("title_bullet_blank"))]),
  title_bullet_blank: title_probe(false, [on(BLANK), on(EOL, GOES_ON)], ENDS),
  // a run of `=` then only blanks
  title_setext: title_probe(true, [on("="), on(BLANK, enter("title_blank")), on(EOL, ENDS)]),
  ...HTML_TAGS.states,
};

const LINE_SUB_RULES = [HARD_BREAK_BACKSLASH, ESCAPE_RULE];

const NESTED_SUB_RULES = [HARD_BREAK_UNWIND, ESCAPE_RULE];

export default define_grammar({
  name: "markdown",
  states: {
    // -------------------------------------------------------------------
    // main — document entry. runs exactly once at position 0.
    //
    // the only reason this state exists is to catch yaml front matter,
    // which is only valid at the very start of the document. after that
    // decision is made, we never return to main.
    // -------------------------------------------------------------------
    main: {
      rules: [
        match("---\n", TOKENS.front_matter_marker, goto("front_matter_body")),
        fallback(goto("block_start")),
      ],
    },

    // front_matter_body — yaml content between `---` markers at document
    // start. terminates on a line that is exactly `---` or `...`. since
    // we have no line-start lookahead outside probes, we match the
    // newline+marker pair atomically.
    front_matter_body: {
      rules: [
        match(["\n---\n", "\n...\n"], TOKENS.front_matter_marker, goto("block_start")),
        match(["\n---", "\n..."], TOKENS.front_matter_marker, goto("block_start")),
        fallback({ token: TOKENS.raw_front_matter }),
      ],
    },

    // -------------------------------------------------------------------
    // block_start — entered at the beginning of every line (including
    // blank lines). the state machine "resets" here between blocks.
    // block_start stays at stack depth 0, line states that pick the next state are reached with goto
    //
    // ordering matters. longer / more-specific block prefixes come first.
    // -------------------------------------------------------------------
    block_start: {
      rules: [
        // blank lines / line endings consumed without emitting.
        on(["\n", "\r"]),

        // indented code block: exactly 4 leading spaces (or tab).
        match(["    ", "\t"], TOKENS.code_block, enter("indented_code")),

        // fenced code blocks. backtick and tilde fences are separate
        // states so the close must match the open character.
        match(["``````", "`````", "````", "```"], TOKENS.code_fence, goto("fence_info_btick")),
        match(["~~~~~~", "~~~~~", "~~~~", "~~~"], TOKENS.code_fence, goto("fence_info_tilde")),

        // atx heading markers — 1 to 6 hashes followed by space/eol.
        match(
          ["######", "#####", "####", "###", "##", "#"],
          TOKENS.heading_marker,
          goto("heading_space"),
        ),

        // thematic break: ---, ***, ___. three or more chars.
        match(["---", "***", "___"], TOKENS.hr, goto("thematic_break_tail")),

        // blockquote marker. stays in block_start so `> > foo` dispatches
        // recursively: two markers, then the inner content is block-start
        // dispatched as a fresh line.
        match(">", TOKENS.blockquote_marker),

        // bullet list marker. `- `, `* `, `+ ` (marker + space).
        match(["- ", "* ", "+ "], TOKENS.list_marker, goto("list_body_probe")),

        // leading whitespace (1-3 spaces or a tab) — consume without
        // emitting so the block dispatch continues correctly for
        // indented lists and compositions like `> # heading`.
        on([" ", "\t"]),

        // fallback: anything else on this line is a paragraph.
        fallback(goto("inline_content")),
      ],
    },

    // heading_space — between the `#` prefix and the heading text.
    // commonmark requires a space (or eol) after the hashes; without
    // one, the line is a paragraph, not a heading.
    heading_space: {
      rules: [
        on("\n", goto("block_start")),
        on([" ", "\t"], goto("heading_body")),
        fallback(goto("inline_content")),
      ],
    },

    // heading_body — inline content inside an atx heading. ends at \n.
    // the reclassifier does NOT push heading onto the style stack, so
    // nested emphasis inside a heading is tagged just `"bold"` etc.,
    // not `"heading bold"`. the heading's own class comes from the
    // heading-marker token at the line start.
    heading_body: {
      rules: [
        on("\n", goto("block_start")),
        ...LINE_SUB_RULES,
        ...LINK_OPENERS,
        ...EMPH_OPENERS,
        fallback({ token: TOKENS.heading }),
      ],
    },

    // -------------------------------------------------------------------
    // inline_content — default paragraph state. ends at \n (soft break
    // terminates paragraph for tokenization purposes; multi-line
    // paragraphs re-enter inline_content via block_start + fallback).
    // -------------------------------------------------------------------
    inline_content: {
      rules: [
        on("\n", goto("block_start")),
        ...LINE_SUB_RULES,
        ...LINK_OPENERS,
        ...EMPH_OPENERS,
        // paragraph text is untokenized — the generator copies it verbatim.
        fallback({}),
      ],
    },

    // -------------------------------------------------------------------
    // emphasis body states. each closes on its own delimiter and otherwise
    // allows arbitrary inline content including other emphasis kinds.
    // the body fallback emits the construct's own class as a base type;
    // the reclassifier's stack will already contain that class from the
    // *-open marker, so the reclassifier dedups when building the
    // compound class list.
    //
    // all five bodies share the same rule shape. the only thing that
    // differs is the close delimiter pattern. sibling emphasis kinds
    // are allowed as openers because the reclassifier handles nested
    // composition without any state-machine work.
    // every body below exits with leave, at a newline it pops without consuming so open spans unwind
    // -------------------------------------------------------------------
    bold_star_body: {
      rules: [
        match("**", TOKENS.bold_close, leave()),
        on("\n", leave()),
        ...NESTED_SUB_RULES,
        ...LINK_OPENERS,
        match("__", TOKENS.bold_open, enter("bold_under_body")),
        match("~~", TOKENS.strike_open, enter("strike_body")),
        match("*", TOKENS.italic_open, enter("italic_star_body")),
        match("_", TOKENS.italic_open, enter("italic_under_body")),
        fallback({ token: TOKENS.bold }),
      ],
    },

    bold_under_body: {
      rules: [
        match("__", TOKENS.bold_close, leave()),
        on("\n", leave()),
        ...NESTED_SUB_RULES,
        ...LINK_OPENERS,
        match("**", TOKENS.bold_open, enter("bold_star_body")),
        match("~~", TOKENS.strike_open, enter("strike_body")),
        match("*", TOKENS.italic_open, enter("italic_star_body")),
        match("_", TOKENS.italic_open, enter("italic_under_body")),
        fallback({ token: TOKENS.bold }),
      ],
    },

    italic_star_body: {
      rules: [
        match("*", TOKENS.italic_close, leave()),
        on("\n", leave()),
        ...NESTED_SUB_RULES,
        ...LINK_OPENERS,
        match("**", TOKENS.bold_open, enter("bold_star_body")),
        match("__", TOKENS.bold_open, enter("bold_under_body")),
        match("~~", TOKENS.strike_open, enter("strike_body")),
        match("_", TOKENS.italic_open, enter("italic_under_body")),
        fallback({ token: TOKENS.italic }),
      ],
    },

    italic_under_body: {
      rules: [
        match("_", TOKENS.italic_close, leave()),
        on("\n", leave()),
        ...NESTED_SUB_RULES,
        ...LINK_OPENERS,
        match("**", TOKENS.bold_open, enter("bold_star_body")),
        match("__", TOKENS.bold_open, enter("bold_under_body")),
        match("~~", TOKENS.strike_open, enter("strike_body")),
        match("*", TOKENS.italic_open, enter("italic_star_body")),
        fallback({ token: TOKENS.italic }),
      ],
    },

    strike_body: {
      rules: [
        match("~~", TOKENS.strike_close, leave()),
        on("\n", leave()),
        ...NESTED_SUB_RULES,
        ...LINK_OPENERS,
        match("**", TOKENS.bold_open, enter("bold_star_body")),
        match("__", TOKENS.bold_open, enter("bold_under_body")),
        match("*", TOKENS.italic_open, enter("italic_star_body")),
        match("_", TOKENS.italic_open, enter("italic_under_body")),
        fallback({ token: TOKENS.strike }),
      ],
    },

    // -------------------------------------------------------------------
    // code span body. single-backtick runs only. newline inside an
    // unclosed code span terminates the block (unlike commonmark, which
    // allows multi-line code spans); this keeps state machine simple.
    // -------------------------------------------------------------------
    code_body: {
      rules: [
        match("`", TOKENS.code_close, leave()),
        on("\n", leave()),
        fallback({ token: TOKENS.code }),
      ],
    },

    // -------------------------------------------------------------------
    // link / image body.
    //
    // `[text]` or `![alt]` both enter link_text. on `]`, we dispatch to
    // link_after_close, which peeks the next character:
    //   `(`  -> inline link, goto link_destination
    //   `[`  -> reference link, goto link_reference_label
    //   else -> shortcut reference (or plain `[text]`), back to parent
    // -------------------------------------------------------------------
    link_text: {
      rules: [
        match("]", TOKENS.link_text_close, goto("link_after_close")),
        on("\n", leave()),
        ...NESTED_SUB_RULES,
        match("<", TOKENS.autolink_open, enter("autolink_body")),
        match("&", TOKENS.entity, enter("entity_body")),
        match("`", TOKENS.code_open, enter("code_body")),
        ...EMPH_OPENERS,
        fallback({ token: TOKENS.link_text }),
      ],
    },

    link_after_close: {
      rules: [
        match("(", TOKENS.url_link, goto("link_destination")),
        match("[", TOKENS.url_link, goto("link_reference_label")),
        fallback(leave()),
      ],
    },

    link_destination: {
      rules: [
        // leave() instead of goto("inline_content") so we pop back to
        // whatever state was wrapping the link — could be inline_content
        // at the root, or an emphasis body state if the link was inside
        // `*...*` / `**...**` / etc. using goto would replace the
        // current frame and leak the intervening emphasis frames,
        // breaking the reclassifier's style stack.
        match(")", TOKENS.url_link, leave()),
        // a lone cr is a line break too
        on(EOL, leave()),
        match('"', TOKENS.url_title, enter("title_double")),
        match("'", TOKENS.url_title, enter("title_single")),
        fallback({ token: TOKENS.url }),
      ],
    },

    // link titles, and the probe that ends one with its paragraph (above)
    ...TITLE_STATES,

    link_reference_label: {
      rules: [
        // leave() for the same reason as link_destination above.
        match("]", TOKENS.url_link, leave()),
        on("\n", leave()),
        fallback({ token: TOKENS.property }),
      ],
    },

    // -------------------------------------------------------------------
    // autolink — anything between `<` and `>` on a line. raw html in
    // angle brackets gets the same treatment.
    // -------------------------------------------------------------------
    autolink_body: {
      rules: [
        match(">", TOKENS.autolink_close, leave()),
        on("\n", leave()),
        fallback({ token: TOKENS.autolink }),
      ],
    },

    // entity_body — after `&`, scan ascii alnum / `#` / `x` until `;`.
    entity_body: {
      rules: [
        match(";", TOKENS.entity, leave()),
        match([LETTER, DIGIT, "#", "x"], TOKENS.entity),
        fallback(leave()),
      ],
    },

    // -------------------------------------------------------------------
    // list body dispatch.
    //
    // after a `- `, `* `, or `+ ` marker, we might see a gfm task marker
    // (`[ ]`, `[x]`, `[X]`) or normal inline content.
    // -------------------------------------------------------------------
    list_body_probe: {
      rules: [
        match(["[ ] ", "[x] ", "[X] "], TOKENS.task_marker, goto("inline_content")),
        fallback(goto("inline_content")),
      ],
    },

    // indented_code — 4-space-indented code line. stays on its own line;
    // the next line re-enters block_start for fresh dispatch. the \n is
    // emitted as code-block so the token span is contiguous with the
    // previous line's content if another indented_code line follows
    // (same token type = coalesced).
    indented_code: {
      rules: [match("\n", TOKENS.code_block, leave()), fallback({ token: TOKENS.code_block })],
    },

    // thematic_break_tail — consumes any trailing `-` / `*` / `_` / space
    // characters on the same line, then returns to block_start.
    thematic_break_tail: {
      rules: [
        match("\n", TOKENS.hr, goto("block_start")),
        match(["-", "*", "_", " ", "\t"], TOKENS.hr),
        fallback(goto("inline_content")),
      ],
    },

    // -------------------------------------------------------------------
    // fenced code blocks.
    //
    // fence_info_*: the info string (language + metadata) on the open
    // line. terminates at \n, then we enter the body state.
    //
    // fence_body_*: raw code body. on \n, try to match the close fence
    // (fence_maybe_close_*). if it fails, go back to body.
    // -------------------------------------------------------------------
    fence_info_btick: {
      rules: [on("\n", goto("fence_body_btick")), fallback({ token: TOKENS.code_language })],
    },

    fence_body_btick: {
      rules: [
        match("\n", TOKENS.raw_code_block, goto("fence_maybe_close_btick")),
        fallback({ token: TOKENS.raw_code_block }),
      ],
    },

    fence_maybe_close_btick: {
      rules: [
        match(["``````", "`````", "````", "```"], TOKENS.code_fence, goto("fence_close_tail")),
        fallback(goto("fence_body_btick")),
      ],
    },

    fence_info_tilde: {
      rules: [on("\n", goto("fence_body_tilde")), fallback({ token: TOKENS.code_language })],
    },

    fence_body_tilde: {
      rules: [
        match("\n", TOKENS.raw_code_block, goto("fence_maybe_close_tilde")),
        fallback({ token: TOKENS.raw_code_block }),
      ],
    },

    fence_maybe_close_tilde: {
      rules: [
        match(["~~~~~~", "~~~~~", "~~~~", "~~~"], TOKENS.code_fence, goto("fence_close_tail")),
        fallback(goto("fence_body_tilde")),
      ],
    },

    fence_close_tail: {
      rules: [
        match("\n", TOKENS.code_fence, goto("block_start")),
        fallback({ token: TOKENS.code_fence }),
      ],
    },
  },
});
