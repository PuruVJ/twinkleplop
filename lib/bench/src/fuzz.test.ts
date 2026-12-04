// seeded property tests for the grammars whose quoted text ends at the line
// break. FUZZ_RUNS and FUZZ_SEED widen a local run, CI keeps the defaults.

import { describe, expect, test } from "vitest";
import fc from "fast-check";
import type { LanguageFn } from "@twinkleplop/core";
import { tokenize as bash } from "@twinkleplop/bash";
import { tokenize as css } from "@twinkleplop/css";
import { tokenize as go } from "@twinkleplop/go";
import { tokenize as javascript } from "@twinkleplop/javascript";
import { tokenize as json } from "@twinkleplop/json";
import { tokenize as markdown } from "@twinkleplop/markdown";
import { tokenize as mdsvex } from "@twinkleplop/mdsvex";
import { tokenize as python } from "@twinkleplop/python";
import { tokenize as svelte } from "@twinkleplop/svelte";
import { tokenize as toml } from "@twinkleplop/toml";
import { tokenize as typescript } from "@twinkleplop/typescript";

const RUNS = Number(process.env.FUZZ_RUNS ?? 60);
const SEED = Number(process.env.FUZZ_SEED ?? 190);
const params = { numRuns: RUNS, seed: SEED };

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
  "f'",
  "a",
  "Z",
  "0",
  "é",
  "<script>",
  "</script>",
  "<p>",
  "[a](",
];
const code = fc.oneof(
  fc.array(fc.constantFrom(...PIECES), { maxLength: 40 }).map((parts) => parts.join("")),
  fc.string({ unit: "grapheme-ascii", maxLength: 60 }),
);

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
const PARAGRAPH_ENDS = ["\n\n", "\r\n\r\n"];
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
  javascript: code_line(javascript(), opens(JS, QUOTES)),
  typescript: code_line(typescript(), opens(JS, QUOTES)),
  "svelte script": code_line(
    svelte(),
    opens(
      JS.map((js) => `<script>\n${js}`),
      QUOTES,
    ),
  ),
  "svelte template": code_line(svelte(), TEMPLATE),
  "mdsvex template": code_line(mdsvex(), TEMPLATE),
  css: code_line(css(), opens(["a { content: ", "@import ", "a[title="], QUOTES)),
  json: code_line(json(), opens(['{ "a": ', "[1, ", "{ "], ['"'])),
  python: code_line(python(), opens(["a = ", "f(", "a = r", "a = b", "a = f", "a = rf"], QUOTES)),
  go: { ...code_line(go(), opens(["a := ", "f("], QUOTES)), continues: false },
  toml: {
    run: toml(),
    opens: opens(["a = ", "a = [1, ", "", "a.", "t = { k = "], QUOTES),
    types: [...STRING, "property"],
    ends: ["\n", "\r\n"],
    continues: false,
  },
  markdown: {
    run: markdown(),
    opens: opens(["[a](http://x ", "![a](b.png "], QUOTES),
    types: ["url_title"],
    ends: PARAGRAPH_ENDS,
    continues: false,
  },
  mdsvex: {
    run: mdsvex(),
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
  const run = bash();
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

// time for 8x the input over time for 1x: about 8 when linear, 64 when
// quadratic. the 1x input grows until it takes 5 ms, so timer noise is small
function growth(run: LanguageFn, make: (n: number) => string) {
  const time = (input: string) => {
    let best = Infinity;
    for (let rep = 0; rep < 3; rep++) {
      const start = performance.now();
      run(input);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  let n = 256;
  while (time(make(n)) < 5 && n < 32768) n *= 2;
  return time(make(n * 8)) / time(make(n));
}

describe("time grows linearly with unclosed quotes", () => {
  const shapes: [string, LanguageFn, string][] = [
    ["javascript", javascript(), "let a = 'x;\n"],
    ["typescript", typescript(), "let a: string = 'x;\n"],
    ["svelte", svelte(), "<p>{f('x\n)}</p>\n"],
    ["css", css(), "a { content: 'x; }\n"],
    ["json", json(), '{ "a": "x,\n'],
    ["python", python(), "a = f'x\n"],
    ["go", go(), 'a := "x\n'],
    ["toml", toml(), "a = 'x\r\n"],
    ["bash", bash(), 'echo it\\"s \\\r\n'],
    ["markdown", markdown(), '[a](http://x "t\nu\n\n'],
    ["mdsvex", mdsvex(), '[a](http://x "t\nu\n\n'],
  ];
  for (const [name, run, line] of shapes) {
    test(name, () => {
      expect(growth(run, (n) => line.repeat(n))).toBeLessThan(24);
    });
  }
});
