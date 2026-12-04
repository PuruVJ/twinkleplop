// seeded property tests for the grammars whose quoted text ends at the line
// break. FUZZ_RUNS and FUZZ_SEED widen a local run, CI keeps the defaults.

import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { fromMarkdown } from "mdast-util-from-markdown";
import { make_token_view, tokenize as run_grammar } from "@twinkleplop/core";
import type { CompiledGrammar, LanguageFn } from "@twinkleplop/core";
import * as bash from "@twinkleplop/bash";
import * as css from "@twinkleplop/css";
import * as go from "@twinkleplop/go";
import * as javascript from "@twinkleplop/javascript";
import * as json from "@twinkleplop/json";
import * as markdown from "@twinkleplop/markdown";
import * as mdsvex from "@twinkleplop/mdsvex";
import * as python from "@twinkleplop/python";
import * as svelte from "@twinkleplop/svelte";
import * as toml from "@twinkleplop/toml";
import * as tsx from "@twinkleplop/tsx";
import * as typescript from "@twinkleplop/typescript";

const RUNS = Number(process.env.FUZZ_RUNS ?? 40);
const SEED = Number(process.env.FUZZ_SEED ?? 190);
const params = { numRuns: RUNS, seed: SEED };
// long inputs cost more per run
const few = { numRuns: Math.max(4, Math.ceil(RUNS / 8)), seed: SEED };

interface Package {
  tokenize: () => LanguageFn;
  language: () => (input: string) => string;
  grammar: CompiledGrammar;
}

const PACKAGES: Readonly<Record<string, Package>> = {
  bash,
  css,
  go,
  javascript,
  json,
  markdown,
  mdsvex,
  python,
  svelte,
  toml,
  tsx,
  typescript,
};

interface Token {
  type: string;
  text: string;
  start: number;
  end: number;
}

// the tokens that start at or after `cut`
function tokens(run: LanguageFn, input: string, cut = 0): Token[] {
  const result = run(input);
  const out: Token[] = [];
  for (let i = 0; i < result.tokens.length; i += 3) {
    const start = result.tokens[i + 1];
    const end = result.tokens[i + 2];
    if (start < cut) continue;
    out.push({
      type: result.token_types[result.tokens[i]],
      text: input.slice(start, end),
      start,
      end,
    });
  }
  return out;
}

// positions differ between the inputs compared, so compare type and text
const read = (list: Token[]) => list.map((token) => [token.type, token.text]);

// type and text with every line break read as a lf, joining same-type neighbours
function read_lf(list: Token[]) {
  const out: [string, string][] = [];
  for (const token of list) {
    const text = token.text.replace(/\r\n?/g, "\n");
    if (text === "") continue;
    const last = out.at(-1);
    if (last?.[0] === token.type) last[1] += text;
    else out.push([token.type, text]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// inputs
// ---------------------------------------------------------------------------

const HIGH = "\ud83d";
const LOW = "\ude00";
const ASTRAL = "😀";

// code that opens, closes and escapes things in at least one of the grammars
const PIECES: readonly string[] = [
  "'",
  '"',
  "`",
  "'''",
  "\\",
  "\n",
  "\r\n",
  "\r",
  "\t",
  " ",
  "{",
  "}",
  "(",
  ")",
  "[",
  "]",
  "<",
  ">",
  "</",
  "${",
  "$(",
  "//",
  "/*",
  "*/",
  "#",
  "<!--",
  "=",
  ":",
  ";",
  ",",
  "*",
  "_",
  "-",
  "f'",
  "a",
  "Z",
  "0",
  "1.",
  "é",
  ASTRAL,
  "\\" + ASTRAL,
  HIGH,
  LOW,
  "&",
  "<script>",
  "</script>",
  "<p>",
  "<div>",
  "[a](",
  "const ",
];
const code = fc.oneof(
  fc.array(fc.constantFrom(...PIECES), { maxLength: 40 }).map((parts) => parts.join("")),
  fc.string({ unit: "grapheme-ascii", maxLength: 60 }),
  fc.string({ unit: "binary", maxLength: 60 }),
);

// lone halves, and astral chars cut apart by other text. fc.string never
// makes these, it only builds whole code points
const astral = fc.integer({ min: 0x10000, max: 0x10ffff }).map((cp) => String.fromCodePoint(cp));
const split = fc
  .tuple(astral, fc.constantFrom("", "'", '"', "\\", "\n", "`", "{", "<"))
  .map(([char, between]) => char[0] + between + char[1]);
const surrogates = fc
  .array(
    fc.oneof(
      astral,
      split,
      astral.map((char) => "\\" + char),
      astral.map((char) => "\\" + char[0]),
      fc.constantFrom(HIGH, LOW, LOW + HIGH, "'", '"', "`", "\\", "\n", "\r", " ", "a"),
    ),
    { maxLength: 30 },
  )
  .map((parts) => parts.join(""));

// openers that push a state in some grammar, repeated past the 256 deep stack
const OPENERS: readonly string[] = [
  "(",
  "[",
  "{",
  "${",
  "`${",
  "<a>",
  "<p>{",
  "{#if a}",
  "**",
  "*_",
  "[a](",
  '"$(',
  "$(",
  "f'{",
  "<",
  "a<",
  "[[",
  "((",
];
const deep = fc
  .tuple(fc.constantFrom(...OPENERS), fc.integer({ min: 257, max: 1200 }), code)
  .map(([opener, count, tail]) => opener.repeat(count) + tail);

// one line of LONG / 3 to LONG chars. some lines cost time quadratic in
// their length in go and mdsvex (an old cost, listed in the pull request),
// so the default stays short enough for ci; FUZZ_LONG raises it
const LONG = Number(process.env.FUZZ_LONG ?? 12_000);
const long = fc
  .tuple(
    fc.array(fc.constantFrom(...PIECES.filter((piece) => !/[\r\n]/.test(piece))), {
      minLength: 1,
      maxLength: 6,
    }),
    fc.integer({ min: Math.ceil(LONG / 3), max: LONG }),
  )
  .map(([parts, length]) => {
    const unit = parts.join("");
    return unit.repeat(Math.ceil(length / unit.length));
  });

// ---------------------------------------------------------------------------
// the bar every input has to meet
// ---------------------------------------------------------------------------

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
]);
const OPEN = '<pre class="twinkleplop"><code>';
const CLOSE = "</code></pre>";

// the text of the html, checking that it is well formed: only span tags
// with a plain class, all closed in order, and text with every special char
// escaped
function html_text(html: string): string {
  expect(html.startsWith(OPEN) && html.endsWith(CLOSE)).toBe(true);
  const body = html.slice(OPEN.length, html.length - CLOSE.length);
  const part = /<span class="([a-z0-9_ -]+)">|<\/span>|&(?:amp|lt|gt|quot|#39);|[^<>&"']+/gy;
  let depth = 0;
  let text = "";
  let at = 0;
  while (at < body.length) {
    part.lastIndex = at;
    const found = part.exec(body);
    if (found === null)
      throw new Error(`bad html at ${at}: ${JSON.stringify(body.slice(at, at + 40))}`);
    const piece = found[0];
    if (piece.startsWith("<span")) depth++;
    else if (piece === "</span>") {
      depth--;
      if (depth < 0) throw new Error(`a </span> with nothing open at ${at}`);
    } else text += ENTITIES.get(piece) ?? piece;
    at = part.lastIndex;
  }
  expect(depth).toBe(0);
  return text;
}

const render = new Map<string, (input: string) => string>();
const run = new Map<string, LanguageFn>();
for (const [name, pkg] of Object.entries(PACKAGES)) {
  render.set(name, pkg.language());
  run.set(name, pkg.tokenize());
}

function meets_the_bar(name: string, input: string) {
  const html = render.get(name)!(input);
  // the same input renders the same, again and from a new instance
  expect(render.get(name)!(input)).toBe(html);
  expect(PACKAGES[name].language()(input)).toBe(html);
  // the html holds the input exactly
  expect(html_text(html)).toBe(input);
  // tokens are in order, do not overlap, and stay inside the input
  const result = run.get(name)!(input);
  let last = 0;
  for (let i = 0; i < result.tokens.length; i += 3) {
    const start = result.tokens[i + 1];
    const end = result.tokens[i + 2];
    expect(start >= last && end > start && end <= input.length).toBe(true);
    last = end;
  }
}

describe("every input renders exact, well formed and escaped html, the same each time", () => {
  // inputs a run has failed on, kept by name
  test.each([["valueOf"], ["__proto__"], ["constructor"]])(
    "%j, a name on Object.prototype, renders as text",
    (input) => {
      for (const name of Object.keys(PACKAGES)) meets_the_bar(name, input);
    },
  );

  for (const name of Object.keys(PACKAGES)) {
    test.each([
      ["random code", code, params],
      ["lone surrogates and split astral chars", surrogates, params],
      ["nesting past 256 levels", deep, few],
      ["very long lines", long, few],
    ] as const)(`${name}: %s`, (_kind, input, options) => {
      fc.assert(
        fc.property(input, (text) => meets_the_bar(name, text)),
        options,
      );
    });
  }
});

// ---------------------------------------------------------------------------
// an escape takes a whole astral char
// ---------------------------------------------------------------------------

const ESCAPES: readonly [string, string, string][] = [
  ["bash", "echo ", " done"],
  ["javascript", "a = '", "'"],
  ["javascript", 'a = "', '"'],
  ["javascript", "a = `", "`"],
  ["typescript", "a = '", "'"],
  ["tsx", 'a = "', '"'],
  ["svelte", "<script>\na = '", "'\n</script>"],
  ["json", '{ "a": "', '" }'],
  ["css", "a { content: '", "' }"],
  ["python", "a = '", "'"],
  ["python", 'a = f"', '"'],
  ["go", 'a := "', '"'],
  ["go", "a := '", "'"],
  ["toml", 'a = "', '"'],
  ["toml", '"', '" = 1'],
];

test.each(ESCAPES)("%s: an escaped astral char is one char in %j", (name, before, after) => {
  fc.assert(
    fc.property(astral, (char) => {
      const input = `${before}\\${char}${after}`;
      const low = before.length + 2;
      for (const token of tokens(run.get(name)!, input)) {
        expect(token.start === low || token.end === low).toBe(false);
      }
    }),
    params,
  );
});

// ---------------------------------------------------------------------------
// no color bleeds past the line break
// ---------------------------------------------------------------------------

// text inside a quote: no quote, escape, line break or brace of any grammar here
const NOT_IN_BODY: ReadonlySet<string> = new Set([
  "'",
  '"',
  "`",
  "\\",
  "\n",
  "\r",
  "\f",
  "{",
  "}",
  "$",
  String.fromCharCode(0x2028),
  String.fromCharCode(0x2029),
]);
const body = fc
  .string({ unit: "binary", maxLength: 30 })
  .map((text) => [...text].filter((char) => !NOT_IN_BODY.has(char)).join(""));

interface LineCase {
  run: LanguageFn;
  // the line up to its open quote, and fixed text that starts the next line
  // (it closes the expression the quote sat in)
  opens: fc.Arbitrary<[string, string]>;
  // the types the quoted text may have
  types: readonly string[];
  // what ends the quote: a line break, or a paragraph end for markdown titles
  ends: readonly string[];
  // a backslash before the line break carries the quote on to the next line
  continues: boolean;
}

const opens = (prefixes: string[], quotes: string[], after = "") =>
  fc.constantFrom(
    ...prefixes.flatMap((prefix) =>
      quotes.map((quote): [string, string] => [prefix + quote, after]),
    ),
  );
const QUOTES = ["'", '"'];
const JS = ["const a = ", "f(", "x = [1, ", "return "];
const LINE_ENDS = ["\n", "\r\n", "\r"];
const PARAGRAPH_ENDS = ["\n\n", "\r\n\r\n", "\r\r", "\n \n", "\n# ", "\n> ", "\n---\n", "\n1. a"];
const STRING = ["string", "string_escape"];
const TEMPLATE = fc.oneof(
  opens(["<p>{", "{#if a === ", "{@html "], QUOTES, "}</p>\n"),
  opens(["<button onclick={() => f(", "<a href={x + "], QUOTES, ")}>x</a>\n"),
);
const code_line = (run: LanguageFn, opens: LineCase["opens"]): LineCase => ({
  run,
  opens,
  types: STRING,
  ends: LINE_ENDS,
  continues: true,
});

const LINE_CASES: Readonly<Record<string, LineCase>> = {
  javascript: code_line(javascript.tokenize(), opens(JS, QUOTES)),
  typescript: code_line(typescript.tokenize(), opens(JS, QUOTES)),
  tsx: code_line(tsx.tokenize(), opens(JS, QUOTES)),
  "svelte script": code_line(
    svelte.tokenize(),
    opens(
      JS.map((js) => `<script>\n${js}`),
      QUOTES,
    ),
  ),
  "svelte template": code_line(svelte.tokenize(), TEMPLATE),
  "mdsvex template": code_line(mdsvex.tokenize(), TEMPLATE),
  "mdsvex directive": code_line(mdsvex.tokenize(), opens(["::note{a=", "::note{a=1, b="], QUOTES)),
  css: code_line(css.tokenize(), opens(["a { content: ", "@import ", "a[title="], QUOTES)),
  json: code_line(json.tokenize(), opens(['{ "a": ', "[1, ", "{ "], ['"'])),
  python: code_line(
    python.tokenize(),
    opens(["a = ", "f(", "a = r", "a = b", "a = f", "a = rf"], QUOTES),
  ),
  go: { ...code_line(go.tokenize(), opens(["a := ", "f("], QUOTES)), continues: false },
  toml: {
    run: toml.tokenize(),
    opens: opens(["a = ", "a = [1, ", "", "a.", "t = { k = "], QUOTES),
    types: [...STRING, "property"],
    ends: ["\n", "\r\n"],
    continues: false,
  },
  markdown: {
    run: markdown.tokenize(),
    opens: opens(["[a](http://x ", "![a](b.png "], QUOTES),
    types: ["url_title"],
    ends: PARAGRAPH_ENDS,
    continues: false,
  },
  mdsvex: {
    run: mdsvex.tokenize(),
    opens: opens(["[a](http://x ", "[a]: /u "], QUOTES),
    types: ["url_title"],
    ends: PARAGRAPH_ENDS,
    continues: false,
  },
};

describe("an unclosed quote ends at its line break", () => {
  for (const [name, spec] of Object.entries(LINE_CASES)) {
    test(name, () => {
      const { run } = spec;
      const slash = fc.constantFrom("", "\\");
      const ends = fc.constantFrom(...spec.ends);
      fc.assert(
        fc.property(
          spec.opens,
          body,
          slash,
          ends,
          code,
          ([open, after], text, slash, end, tail) => {
            const line = open + text + slash;
            const input = line + end + after + tail;
            if (slash && spec.continues) {
              // carried on: a crlf or a cr reads the same as a lf (a cr with a
              // lf after it is a crlf, so the lf version would hold two breaks)
              fc.pre(!(end === "\r" && (after + tail).startsWith("\n")));
              expect(read_lf(tokens(run, input))).toEqual(
                read_lf(tokens(run, line + "\n" + after + tail)),
              );
              return;
            }
            // the quoted text never takes the line break
            const taking = tokens(run, input).filter(
              (token) =>
                spec.types.includes(token.type) &&
                token.start < line.length + end.length &&
                token.end > line.length,
            );
            expect(read(taking)).toEqual([]);
            // and from the break on, the input reads as if the quote were closed
            const closed = open + text + open.at(-1) + end + after + tail;
            expect(read(tokens(run, input, line.length))).toEqual(
              read(tokens(run, closed, open.length + text.length + 1)),
            );
          },
        ),
        params,
      );
    });
  }
});

test("bash: an escaped quote never opens a string, and a crlf continuation reads as a lf one", () => {
  const run = bash.tokenize();
  const word = fc
    .string({ unit: "grapheme-ascii", maxLength: 8 })
    .map((text) => text.replace(/[^A-Za-z0-9_]/g, ""));
  const escape = fc.constantFrom('\\"', "\\'", "\\`", "\\$", "\\\\", "\\\n", "\\\r\n");
  fc.assert(
    fc.property(fc.array(fc.tuple(word, escape), { maxLength: 6 }), (parts) => {
      const input = `echo ${parts.map(([text, esc]) => text + esc).join("")}\necho done`;
      const list = tokens(run, input);
      expect(read(list.filter((token) => token.type === "string"))).toEqual([]);
      expect(read_lf(list)).toEqual(read_lf(tokens(run, input.replaceAll("\\\r\n", "\\\n"))));
    }),
    params,
  );
});

// ---------------------------------------------------------------------------
// a link title ends where commonmark ends its paragraph
// ---------------------------------------------------------------------------

// a line made of block markers and the text around them, with no quote,
// backslash or line break (those would close or escape the title). no
// `01.`: its start number is 1, so the spec, commonmark.js and cmark let it
// interrupt a paragraph, while micromark takes only a lone `1` (the grammar
// test covers `01.`)
const MARKERS: readonly string[] = [
  "#",
  "##",
  "#######",
  ">",
  "```",
  "~~~",
  "`",
  "~",
  "-",
  "*",
  "+",
  "_",
  "=",
  "1.",
  "1)",
  "0000000001.",
  "2.",
  "10.",
  "<",
  "</",
  "<div",
  "<DIV",
  "<dIv",
  "<pre",
  "</pre",
  "<script",
  "<textarea",
  "<span",
  "<h1",
  "<h7",
  "<Search",
  "<!--",
  "<?",
  "<!D",
  "<!",
  "<![CDATA[",
  "/>",
  "/",
  " ",
  "  ",
  "\t",
  "x",
  "a b",
  "[x]",
];
const block_line = fc
  .array(fc.constantFrom(...MARKERS), { maxLength: 6 })
  .map((parts) => parts.join(""));

// commonmark (micromark) reads the paragraph on, so the title closes on a
// later line, exactly when there is a link
const commonmark_goes_on = (input: string) =>
  JSON.stringify(fromMarkdown(input)).includes('"type":"link"');

describe("a link title ends where commonmark ends its paragraph", () => {
  for (const name of ["markdown", "mdsvex"]) {
    test(name, () => {
      fc.assert(
        fc.property(block_line, fc.constantFrom("\n", "\r\n", "\r"), (line, eol) => {
          const input = `[a](/u "t${eol}${line}${eol}more")`;
          const title = tokens(run.get(name)!, input).find((token) => token.type === "url_title");
          expect(title?.text !== '"t').toBe(commonmark_goes_on(input));
        }),
        params,
      );
    });
  }
});

// ---------------------------------------------------------------------------
// work grows linearly
// ---------------------------------------------------------------------------

// work done for an input, counted not timed: the tokenizer's steps (one per
// char it reads, probe reads included), and every call the reclassifier
// passes make into a TokenView. a pass that walks tokens some other way, and
// the tokenizer runs of an embedded language, are not counted here; the
// step-count table in the pull request covers those
function work(name: string, input: string): number {
  let steps = 0;
  const counter = new Proxy(
    {},
    {
      get: (_target, key) =>
        key === "before_char"
          ? () => {
              steps++;
            }
          : () => {},
    },
  );
  run_grammar(input, PACKAGES[name].grammar, counter as never);
  const proto = Object.getPrototypeOf(make_token_view("", new Uint32Array(0), []));
  const names = Object.getOwnPropertyNames(proto).filter((key) => key !== "constructor");
  const saved = names.map((key) => proto[key]);
  names.forEach((key, i) => {
    proto[key] = function (this: unknown, ...args: unknown[]) {
      steps++;
      return saved[i].apply(this, args);
    };
  });
  try {
    run.get(name)!(input);
  } finally {
    names.forEach((key, i) => {
      proto[key] = saved[i];
    });
  }
  return steps;
}

describe("work grows linearly with unclosed quotes", () => {
  const shapes: [string, string][] = [
    ["javascript", "const a = 'x\n"],
    ["javascript", "let a = 'x;\n"],
    ["typescript", "const a = 'x\n"],
    ["typescript", "let a: string = 'x;\n"],
    ["tsx", "const a = 'x\n"],
    ["svelte", "<p>{f('x\n)}</p>\n"],
    ["css", "a { content: 'x; }\n"],
    ["json", '{ "a": "x,\n'],
    ["python", "a = f'x\n"],
    ["go", 'a := "x\n'],
    ["toml", "a = 'x\r\n"],
    ["bash", 'echo it\\"s \\\r\n'],
    ["markdown", '[a](http://x "t\nu\n\n'],
    ["markdown", '[a](http://x "t\n- - x\n'],
    ["mdsvex", '[a](http://x "t\nu\n\n'],
    ["mdsvex", '::note{a="x\n'],
  ];
  test.each(shapes)("%s: %j", (name, line) => {
    // about 8 when linear, 64 when quadratic
    expect(work(name, line.repeat(800)) / work(name, line.repeat(100))).toBeLessThan(12);
  });
  test('svelte script: "const a = \'x\\n"', () => {
    const make = (n: number) => `<script>\n${"const a = 'x\n".repeat(n)}</script>\n`;
    expect(work("svelte", make(800)) / work("svelte", make(100))).toBeLessThan(12);
  });
});
