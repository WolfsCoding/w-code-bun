/** A shell someone added in Settings. `args` is one line, split the way a shell would. */
export type CustomShell = { name: string; path: string; args: string };
export const maxCustomShells = 20;

const line = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit && !/[\0-\x1f\x7f]/.test(value);
export const validShellName = (value: unknown): value is string =>
  line(value, 40) && !!value && value === value.trim();
/** A bare name would be looked up in folders that a project can write to. */
export const validShellPath = (value: unknown): value is string =>
  line(value, 1000) && /^([A-Za-z]:[\\/]|[\\/])./.test(value);

export function validShells(value: unknown): value is CustomShell[] {
  return (
    Array.isArray(value) &&
    value.length <= maxCustomShells &&
    value.every(
      (item: Partial<Record<keyof CustomShell, unknown>> | null) =>
        !!item &&
        typeof item === "object" &&
        Object.keys(item).sort().join() === "args,name,path" &&
        validShellName(item.name) &&
        validShellPath(item.path) &&
        line(item.args, 1000) &&
        !!splitArgs(item.args),
    ) &&
    new Set(value.map((item) => item.name)).size === value.length
  );
}

/** The line that `splitArgs` takes apart again. */
export const joinArgs = (args: readonly string[]) =>
  args
    .map((arg) => {
      if (arg && !/[\s"']/.test(arg)) return arg;
      if (!arg.includes('"')) return `"${arg}"`;
      if (!arg.includes("'")) return `'${arg}'`;
      return arg
        .split('"')
        .map((part) => `"${part}"`)
        .join(`'"'`);
    })
    .join(" ");

/** Splits at spaces outside of quotes. Returns nothing when a quote is not closed. */
export function splitArgs(text: string) {
  if (!/^(?:[^"']|"[^"]*"|'[^']*')*$/.test(text)) return;
  return Array.from(text.matchAll(/(?:[^\s"']|"[^"]*"|'[^']*')+/g), ([part]) =>
    part.replace(/"([^"]*)"|'([^']*)'/g, (_, double, single) => double ?? single),
  );
}
