import * as Schema from "effect/Schema";

/** Keep the original whitespace in fields such as shortcuts and messages. */
export const NonBlankString = Schema.String.check(Schema.makeFilter((text) => !!text.trim()));

export const HyphenatedName = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(-[a-z0-9]+)*$/),
);
