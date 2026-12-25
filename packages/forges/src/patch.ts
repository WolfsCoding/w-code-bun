import type { PullFile } from "@w-code/pulls/model";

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

/** The numbers a line of a patch has on both sides, or undefined when it is not in there. */
export function lineIn(patch: string, side: "left" | "right", line: number) {
  let old = 0;
  let next = 0;
  for (const text of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      old = Number(hunk[1]);
      next = Number(hunk[2]);
      continue;
    }
    if ((!old && !next) || text[0] === "\\") continue;
    const at = {
      ...(text[0] !== "+" && { old: old++ }),
      ...(text[0] !== "-" && { next: next++ }),
    };
    if ((side === "left" ? at.old : at.next) === line) return at;
  }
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
      const from = named("rename from ");
      return {
        filename,
        ...count(patch),
        ...(patch !== undefined && { patch }),
        ...(from && { from: unquote(from) }),
      };
    });
}
