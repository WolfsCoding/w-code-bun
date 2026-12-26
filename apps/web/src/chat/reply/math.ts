import type {} from "remark-parse";
import type { Processor } from "unified";
import type { Code, Construct, State, TokenizeContext } from "micromark-util-types";
import { math } from "micromark-extension-llm-math";
import { mathFromMarkdown } from "mdast-util-math";

const dollar = 36;
const backslash = 92;
const isSpace = (code: Code) => code === null || code < 0 || code === 32;
// Micromark's codes for line endings, below the ones for a tab and its virtual spaces.
const isLineEnd = (code: Code) => code !== null && code < -2;
const isDigit = (code: Code) => code !== null && code >= 48 && code <= 57;

/**
 * `$x$` by Pandoc's rule, so that prices stay text: no space inside either dollar, and no digit
 * after the second one.
 */
const inlineDollars: Construct = {
  name: "mathText",
  previous: (code) => code !== dollar,
  tokenize(effects, ok, nok) {
    let before: Code = null;
    const sequence = (code: Code) => {
      effects.enter("mathTextSequence");
      effects.consume(code);
      effects.exit("mathTextSequence");
    };
    const open: State = (code) => {
      if (code === dollar || isSpace(code)) return nok(code);
      effects.enter("mathTextData");
      return data(code);
    };
    const data: State = (code) => {
      if (code === null || isLineEnd(code)) return nok(code);
      if (code === dollar) {
        if (isSpace(before)) return nok(code);
        effects.exit("mathTextData");
        sequence(code);
        effects.exit("mathText");
        return close;
      }
      effects.consume(code);
      before = code;
      return code === backslash ? escaped : data;
    };
    const escaped: State = (code) => {
      if (code !== dollar && code !== backslash) return data(code);
      effects.consume(code);
      before = code;
      return data;
    };
    const close: State = (code) => (code === dollar || isDigit(code) ? nok(code) : ok(code));
    return (code) => {
      effects.enter("mathText");
      sequence(code);
      return open;
    };
  },
};

const extension = math({ singleDollarTextMath: false });
const tex = extension.text![backslash] as Construct;
const unclosed = new WeakMap<TokenizeContext, Set<Code>>();
/**
 * `\(x\)` and `\[x\]`. When one runs to the end of its text without the other half, every later one
 * would too, so those are not tried. Each would read the rest of the text again.
 */
const inlineTex: Construct = {
  ...tex,
  tokenize(effects, ok, nok) {
    const open = unclosed.get(this) ?? new Set();
    unclosed.set(this, open);
    let bracket: Code = null;
    const start = tex.tokenize.call(this, effects, ok, (code) => {
      if (code === null && bracket !== null) open.add(bracket);
      return nok(code);
    });
    return (code) => {
      const next = start(code)!;
      return (code) => {
        if (open.has(code)) return nok(code);
        bracket = code;
        return next(code);
      };
    };
  },
};

/**
 * Reads `$x$`, `$$x$$`, `\(x\)` and `\[x\]` as math. Without `brackets` the last two are escaped
 * brackets, as they are on GitHub.
 */
export function remarkMath(this: Processor, { brackets = true } = {}) {
  const data = this.data();
  const { [backslash]: _flow, ...flow } = extension.flow!;
  const { [backslash]: _text, ...text } = extension.text!;
  (data.micromarkExtensions ??= []).push(
    brackets ? { ...extension, text: { ...text, [backslash]: inlineTex } } : { flow, text },
    { text: { [dollar]: inlineDollars } },
  );
  (data.fromMarkdownExtensions ??= []).push(mathFromMarkdown());
}
