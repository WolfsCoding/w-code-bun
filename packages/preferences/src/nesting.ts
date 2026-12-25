/** VS Code's default `explorer.fileNesting.patterns`, one parent per line. */
export const defaultNesting = `*.ts: \${capture}.js
*.js: \${capture}.js.map, \${capture}.min.js, \${capture}.d.ts
*.jsx: \${capture}.js
*.tsx: \${capture}.ts
tsconfig.json: tsconfig.*.json
package.json: package-lock.json, yarn.lock, pnpm-lock.yaml, bun.lockb, bun.lock`;

export type NestingRule = { parent: string; children: string[] };

export const nestingFiles = (text: string) =>
  text
    .split(",")
    .map((file) => file.trim())
    .filter(Boolean);

export function nestingRules(text: string): NestingRule[] {
  return text.split("\n").flatMap((line) => {
    const colon = line.indexOf(":");
    const parent = line.slice(0, colon).trim();
    const children = nestingFiles(line.slice(colon + 1));
    return colon > 0 && parent && children.length ? [{ parent, children }] : [];
  });
}

export const nestingText = (rules: NestingRule[]) =>
  rules.map(({ parent, children }) => `${parent}: ${children.join(", ")}`).join("\n");

/** What the first `*` of `pattern` stands for in `name`, or nothing when they do not match. */
function capture(pattern: string, name: string) {
  const star = pattern.indexOf("*");
  if (star < 0) return pattern === name ? "" : undefined;
  const [start, end] = [pattern.slice(0, star), pattern.slice(star + 1)];
  if (name.length < start.length + end.length || !name.startsWith(start) || !name.endsWith(end)) return;
  return name.slice(start.length, name.length - end.length);
}

/**
 * The file each name of one folder is nested under. Like in VS Code there is one level: what
 * nests under a nested file goes to the outermost one.
 */
export function nest(names: string[], rules: NestingRule[]): Map<string, string> {
  const known = new Set(names);
  const parents = new Map<string, string>();
  for (const { parent, children } of rules)
    for (const name of names) {
      const captured = capture(parent, name);
      if (captured === undefined) continue;
      const dot = name.lastIndexOf(".");
      const values: Record<string, string> = {
        capture: captured,
        basename: dot > 0 ? name.slice(0, dot) : name,
        extname: dot > 0 ? name.slice(dot + 1) : "",
      };
      for (const child of children) {
        const pattern = child.replace(/\$[({](capture|basename|extname)[)}]/g, (_, key) => values[key]);
        const found = pattern.includes("*")
          ? names.filter((other) => capture(pattern, other) !== undefined)
          : known.has(pattern)
            ? [pattern]
            : [];
        for (const other of found) if (other !== name && !parents.has(other)) parents.set(other, name);
      }
    }
  const roots = new Map<string, string>();
  for (const name of parents.keys()) {
    const seen = new Set([name]);
    let root = name;
    for (let next = parents.get(root); next !== undefined; next = parents.get(root)) {
      // Two files that nest under each other both stay where they are.
      if (seen.has(next)) {
        root = name;
        break;
      }
      seen.add(next);
      root = next;
    }
    if (root !== name) roots.set(name, root);
  }
  return roots;
}
