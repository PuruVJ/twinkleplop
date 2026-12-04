// seeded property tests for the grammars whose strings end at the line break.
// FUZZ_RUNS and FUZZ_SEED widen a local run, CI keeps the defaults.

import { describe, expect, test } from "vitest";
import fc from "fast-check";
import type { LanguageFactory } from "@twinkleplop/core";
import * as bash from "../../../languages/bash/src/index.ts";
import * as css from "../../../languages/css/src/index.ts";
import * as go from "../../../languages/go/src/index.ts";
import * as javascript from "../../../languages/javascript/src/index.ts";
import * as json from "../../../languages/json/src/index.ts";
import * as markdown from "../../../languages/markdown/src/index.ts";
import * as mdsvex from "../../../languages/mdsvex/src/index.ts";
import * as python from "../../../languages/python/src/index.ts";
import * as svelte from "../../../languages/svelte/src/index.ts";
import * as toml from "../../../languages/toml/src/index.ts";
import * as tsx from "../../../languages/tsx/src/index.ts";
import * as typescript from "../../../languages/typescript/src/index.ts";

const RUNS = Number(process.env.FUZZ_RUNS ?? 60);
const SEED = Number(process.env.FUZZ_SEED ?? 190);
const params = { numRuns: RUNS, seed: SEED };

interface Language {
  tokenize: LanguageFactory;
  language: (options?: any) => (input: string) => string;
}

const LANGUAGES: Record<string, Language> = {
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

// javascript line terminators, built here so no raw one sits in this file
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const LONE_HIGH = String.fromCharCode(0xd800);
const LONE_LOW = String.fromCharCode(0xdc00);

// pieces that open, close and escape things in at least one of the grammars
const PIECES: readonly string[] = [
  "'",
  '"',
  "`",
  "'''",
  '"""',
  "\\",
  "\n",
  "\r\n",
  "\r",
  "\f",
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
  "/>",
  "${",
  "$(",
  "$'",
  "//",
  "/*",
  "*/",
  "#",
  "<!--",
  "-->",
  "<script>",
  "</script>",
  "<style>",
  "&",
  "=",
  ":",
  ";",
  ",",
  "*",
  "_",
  "\\u{",
  "\\x",
  "\\N{",
  "f'",
  'r"',
  "a",
  "Z",
  "0",
  "x1",
  "é",
  "🎉",
  LONE_HIGH,
  LONE_LOW,
  LINE_SEPARATOR,
  PARAGRAPH_SEPARATOR,
];

const code = fc.oneof(
  fc.array(fc.constantFrom(...PIECES), { maxLength: 80 }).map((parts) => parts.join("")),
  fc.string({ unit: "binary", maxLength: 120 }),
  fc.string({ unit: "grapheme-ascii", maxLength: 120 }),
);

const ENTITIES: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
};

// the text a reader sees, whether the tags around it nest, and whether any
// markup character got through unescaped
function read_html(html: string) {
  const stack: string[] = [];
  let balanced = true;
  let text = "";
  let raw_markup = false;
  const parts = html.split(/(<\/?[a-z]+(?: class="[^"<>&]*")?>)/);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i % 2 === 1) {
      const name = part.match(/^<\/?([a-z]+)/)![1];
      if (part.startsWith("</")) {
        if (stack.pop() !== name) balanced = false;
      } else {
        stack.push(name);
      }
      continue;
    }
    if (/[<>"']/.test(part) || /&(?!(lt|gt|amp|quot|#39);)/.test(part)) raw_markup = true;
    text += part.replace(/&(lt|gt|amp|quot|#39);/g, (entity) => ENTITIES[entity]);
  }
  return { text, balanced: balanced && stack.length === 0, raw_markup };
}

function token_list(result: { tokens: Uint32Array; token_types: string[] }) {
  const out: string[] = [];
  for (let i = 0; i < result.tokens.length; i += 3) {
    out.push(
      `${result.token_types[result.tokens[i]]} ${result.tokens[i + 1]} ${result.tokens[i + 2]}`,
    );
  }
  return out;
}

describe("every input renders safely", () => {
  for (const [name, mod] of Object.entries(LANGUAGES)) {
    test(name, () => {
      const render = mod.language();
      fc.assert(
        fc.property(code, (input) => {
          const html = render(input);
          const seen = read_html(html);
          expect(seen.text).toBe(input);
          expect(seen.balanced).toBe(true);
          expect(seen.raw_markup).toBe(false);
          // a fresh instance and a second call give the same bytes
          expect(mod.language()(input)).toBe(html);
          expect(render(input)).toBe(html);
          expect(token_list(mod.tokenize()(input))).toEqual(token_list(mod.tokenize()(input)));
        }),
        params,
      );
    });
  }
});

describe("long and deep inputs render safely", () => {
  // past the 256 slot state stack, and longer than any fuzzed input
  const SHAPES: readonly string[] = [
    "(".repeat(400),
    "{".repeat(400),
    "[".repeat(400),
    "${`".repeat(300),
    "<div>".repeat(300),
    "f'{".repeat(300),
    "$(".repeat(300),
    "'".repeat(1001),
    '"\\'.repeat(500),
    "x = '" + "ab ".repeat(7000),
    "/*" + "a\n".repeat(2000),
    "'a\n".repeat(2000),
    (LONE_HIGH + "'").repeat(500),
  ];
  for (const [name, mod] of Object.entries(LANGUAGES)) {
    test(name, () => {
      const render = mod.language();
      for (const input of SHAPES) {
        const seen = read_html(render(input));
        expect(seen.text).toBe(input);
        expect(seen.balanced).toBe(true);
        expect(seen.raw_markup).toBe(false);
      }
    });
  }
});

// a string body with no quote, escape or line break of any grammar here, and
// no f-string brace
const NOT_IN_BODY: ReadonlySet<string> = new Set([
  "'",
  '"',
  "`",
  "\\",
  "\n",
  "\r",
  "\f",
  LINE_SEPARATOR,
  PARAGRAPH_SEPARATOR,
  "{",
  "}",
  "$",
]);
const body = fc
  .string({ unit: "binary", maxLength: 40 })
  .map((text) => [...text].filter((char) => !NOT_IN_BODY.has(char)).join(""));

interface LineCase {
  // the first line up to the open quote
  open: fc.Arbitrary<string>;
  // a second line with no quotes in it
  next: string;
  // the token types that may not run past the line break, nor show on the
  // second line
  types: readonly string[];
  // types the second line may hold, that still may not run past the break
  cross_types?: readonly string[];
}

const one_of = (...values: string[]) => fc.constantFrom(...values);
const with_quotes = (prefixes: string[], quotes: string[]) =>
  one_of(...prefixes.flatMap((prefix) => quotes.map((quote) => prefix + quote)));

const STRING_TYPES: readonly string[] = ["string", "string_escape"];
const JS_OPEN = with_quotes(["const a = ", "f(", "x = [1, ", "return "], ["'", '"']);

const LINE_CASES: Readonly<Record<string, LineCase>> = {
  javascript: { open: JS_OPEN, next: "let z = 1;", types: STRING_TYPES },
  typescript: { open: JS_OPEN, next: "let z: number = 1;", types: STRING_TYPES },
  tsx: { open: JS_OPEN, next: "let z = <div />;", types: STRING_TYPES },
  svelte: {
    open: JS_OPEN.map((open) => `<script>\n${open}`),
    next: "let z = 1;\n</script>",
    types: STRING_TYPES,
  },
  css: {
    open: with_quotes(["a { content: ", "@import ", "a[title="], ["'", '"']),
    next: "b { color: red; }",
    types: STRING_TYPES,
  },
  json: {
    open: with_quotes(['{ "a": ', "[1, ", "{ "], ['"']),
    next: "1, 2 ]",
    types: STRING_TYPES,
  },
  python: {
    open: with_quotes(["a = ", "f(", "a = r", "a = b", "a = f", "a = rf", "a = U"], ["'", '"']),
    next: "z = 1",
    types: STRING_TYPES,
  },
  go: { open: with_quotes(["a := ", "f("], ["'", '"']), next: "z := 1", types: STRING_TYPES },
  toml: {
    open: with_quotes(["a = ", "a = [1, ", "", "a.", "t = { k = "], ["'", '"']),
    next: "z = 1",
    types: STRING_TYPES,
    cross_types: ["property"],
  },
  markdown: {
    open: with_quotes(["[a](http://x ", "![a](b.png "], ["'", '"']),
    next: "next line",
    types: ["url_title"],
  },
};

describe("an unclosed string stops at the end of its line", () => {
  for (const [name, spec] of Object.entries(LINE_CASES)) {
    test(name, () => {
      const run = LANGUAGES[name].tokenize();
      fc.assert(
        fc.property(spec.open, body, one_of("\n", "\r\n"), (open, text, eol) => {
          const input = open + text + eol + spec.next;
          const result = run(input);
          const lf = input.length - spec.next.length - 1;
          const bleeding: string[] = [];
          for (let i = 0; i < result.tokens.length; i += 3) {
            const type = result.token_types[result.tokens[i]];
            const start = result.tokens[i + 1];
            const end = result.tokens[i + 2];
            const crosses = start <= lf && end > lf;
            const on_next = start > lf;
            if (
              (spec.types.includes(type) && (crosses || on_next)) ||
              (spec.cross_types?.includes(type) && crosses)
            ) {
              bleeding.push(`${type} ${JSON.stringify(input.slice(start, end))}`);
            }
          }
          expect(bleeding).toEqual([]);
        }),
        params,
      );
    });
  }
});

describe("bash escapes outside quotes", () => {
  test("an escaped quote never opens a string", () => {
    const run = bash.tokenize();
    const word = fc
      .string({ unit: "grapheme-ascii", maxLength: 8 })
      .map((text) => text.replace(/[^A-Za-z0-9_]/g, ""));
    const escape = one_of('\\"', "\\'", "\\`", "\\$", "\\\\");
    fc.assert(
      fc.property(fc.array(fc.tuple(word, escape), { maxLength: 6 }), (parts) => {
        const input = `echo ${parts.map(([text, esc]) => text + esc).join("")}\necho done`;
        const result = run(input);
        for (let i = 0; i < result.tokens.length; i += 3) {
          expect(result.token_types[result.tokens[i]]).not.toBe("string");
        }
      }),
      params,
    );
  });
});

// 4x the input costs about 4x the time when linear, about 16x when quadratic
function growth(run: (input: string) => unknown, make: (n: number) => string, n: number) {
  const time = (input: string) => {
    let best = Infinity;
    for (let rep = 0; rep < 5; rep++) {
      const start = performance.now();
      run(input);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  time(make(n));
  return time(make(n * 4)) / Math.max(time(make(n)), 0.05);
}

describe("time grows linearly with unclosed strings", () => {
  const shapes: [string, (n: number) => string][] = [
    ["javascript", (n) => "let a = 'x;\n".repeat(n)],
    ["typescript", (n) => `const a = "${"x".repeat(n * 10)}\nlet b = 1;\n`],
    ["css", (n) => "a { content: 'x; }\n".repeat(n)],
    ["json", (n) => '{ "a": "x,\n'.repeat(n)],
    ["python", (n) => "a = f'x\n".repeat(n)],
    ["go", (n) => 'a := "x\n'.repeat(n)],
    ["toml", (n) => "a = 'x\n".repeat(n)],
    ["bash", (n) => 'echo it\\"s\n'.repeat(n)],
    ["markdown", (n) => '[a](http://x "t\n'.repeat(n)],
  ];
  for (const [name, make] of shapes) {
    test(name, () => {
      const run = LANGUAGES[name].tokenize();
      expect(growth(run, make, 2000)).toBeLessThan(9);
    });
  }
});
