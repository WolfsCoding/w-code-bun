// Adapted from T3 Code's packages/shared/src/keybindings.ts, with W Code's && || ! and parentheses.
export type When =
  | { type: "identifier"; name: string }
  | { type: "not"; node: When }
  | { type: "and" | "or"; left: When; right: When };

const maxDepth = 64;
const tokens = /\s*(&&|\|\||[!()]|[A-Za-z_][\w.-]*)/y;

/** The condition `text` writes, or undefined when it is not one. An empty text is not one either. */
export function parseWhen(text: string): When | undefined {
  const list: string[] = [];
  const source = text.trimEnd();
  tokens.lastIndex = 0;
  while (tokens.lastIndex < source.length) {
    const match = tokens.exec(source);
    if (!match) return;
    list.push(match[1]);
  }
  let at = 0;
  function unary(depth: number): When | undefined {
    if (depth > maxDepth) return;
    const token = list[at++];
    if (token === "!") {
      const node = unary(depth + 1);
      return node && { type: "not", node };
    }
    if (token === "(") {
      const node = either(depth + 1);
      return list[at++] === ")" ? node : undefined;
    }
    return token && /^\w/.test(token) ? { type: "identifier", name: token } : undefined;
  }
  function chain(type: "and" | "or", next: (depth: number) => When | undefined, depth: number) {
    let left = next(depth);
    while (left && list[at] === (type === "and" ? "&&" : "||")) {
      at++;
      const right = next(depth);
      left = right && { type, left, right };
    }
    return left;
  }
  const both = (depth: number) => chain("and", unary, depth);
  const either = (depth: number) => chain("or", both, depth);
  const node = either(0);
  return at === list.length ? node : undefined;
}

export function whenText(node: When): string {
  if (node.type === "identifier") return node.name;
  const wrap = (child: When, group: boolean) => (group ? `(${whenText(child)})` : whenText(child));
  if (node.type === "not")
    return "!" + wrap(node.node, node.node.type === "and" || node.node.type === "or");
  const { type, left, right } = node;
  const part = (child: When) => wrap(child, type === "and" && child.type === "or");
  return part(left) + (type === "and" ? " && " : " || ") + part(right);
}

export function holds(node: When, context: Readonly<Record<string, boolean>>): boolean {
  switch (node.type) {
    case "identifier":
      return node.name === "true" || (Object.hasOwn(context, node.name) && !!context[node.name]);
    case "not":
      return !holds(node.node, context);
    case "and":
      return holds(node.left, context) && holds(node.right, context);
    case "or":
      return holds(node.left, context) || holds(node.right, context);
  }
}
