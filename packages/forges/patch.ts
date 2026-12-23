import type { PullFile } from "../pulls/model";

/** The added and removed lines of a patch that starts at its first `@@`. */
export function count(patch = "") {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line[0] === "+") additions++;
    else if (line[0] === "-") deletions++;
  }
  return { additions, deletions };
}

const unquote = (name: string) =>
  name.startsWith('"')
    ? new TextDecoder().decode(
        Uint8Array.from(
          name
            .slice(1, -1)
            .matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)
            .flatMap(([, octal, escaped, text]) =>
              octal
                ? [parseInt(octal, 8)]
                : new TextEncoder().encode(
                    text ??
                      ({ t: "\t", n: "\n", r: "\r" } as Record<string, string>)[escaped] ??
                      escaped,
                  ),
            ),
        ),
      )
    : name;

/** Splits the output of `git diff` into its files. */
export function splitPatch(diff: string): PullFile[] {
  return diff
    .split(/^(?=diff --git )/m)
    .filter((part) => part.startsWith("diff --git "))
    .map((part) => {
      const start = part.search(/^@@/m);
      const header = start < 0 ? part : part.slice(0, start);
      const patch = start < 0 ? undefined : part.slice(start).replace(/\n$/, "");
      const named = (prefix: string) =>
        new RegExp("^" + prefix + '(".*"|.*?)\\t?\\r?$', "m").exec(header)?.[1];
      const side = [named("\\+\\+\\+ "), named("--- ")].find((name) => name && name !== "/dev/null");
      // A rename without changes, a mode change and a binary file have no `+++` line.
      const filename = side
        ? unquote(side).replace(/^[ab]\//, "")
        : unquote(
            named("rename to ") ?? /^diff --git (?:"?a\/.*?"?) ("?b\/.*"?)$/m.exec(header)?.[1] ?? "",
          ).replace(/^b\//, "");
      return { filename, ...count(patch), ...(patch !== undefined && { patch }) };
    });
}
