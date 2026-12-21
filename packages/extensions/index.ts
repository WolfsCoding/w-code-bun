// Data-only contributions. Installing a catalog entry never executes downloaded code.
export const catalog = [
  {
    id: "dark-2026",
    name: "Dark 2026",
    kind: "Theme",
    description: "A near-black editor and slate panels with teal accents.",
    version: "1.0.0",
    color: "#48a0c7",
    theme: "dark",
  },
  {
    id: "review",
    name: "Code Review",
    kind: "Agent",
    description: "Review an open file for bugs, regressions and missing tests.",
    version: "1.1.0",
    color: "#6ad0b6",
    command: "Review current file",
    prompt:
      "Review this file for correctness and regressions. Cite line numbers, prioritize findings and suggest missing tests.",
  },
  {
    id: "json",
    name: "JSON Tools",
    kind: "Editor",
    description: "Validate and pretty-print JSON in the active editor.",
    version: "1.0.1",
    color: "#f0bf6f",
    command: "Format JSON",
  },
  {
    id: "tests",
    name: "Test Writer",
    kind: "Agent",
    description: "Draft focused tests for the active file using the project’s conventions.",
    version: "1.0.0",
    color: "#9cc7ff",
    command: "Draft tests",
    prompt:
      "Write tests for this file using the existing test runner. Include edge cases and explain what each test protects.",
  },
  {
    id: "trim",
    name: "Clean Lines",
    kind: "Editor",
    description: "Remove trailing spaces and tabs from the active document.",
    version: "1.0.0",
    color: "#e99ab8",
    command: "Trim trailing whitespace",
  },
] as const;
export type LocalExtension = {
  id: `local.${string}`;
  kind: "Agent";
  name: string;
  version: string;
  description: string;
  command: string;
  prompt: string;
  color: "#a6adff";
};
export type Extension = (typeof catalog)[number] | LocalExtension;
export function parseExtension(raw: string): LocalExtension {
  if (raw.length > 16384) throw Error("Manifest exceeds 16 KiB");
  const manifest = JSON.parse(raw);
  if (
    !manifest ||
    manifest.kind !== "Agent" ||
    typeof manifest.id !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,40}$/.test(manifest.id)
  )
    throw Error("Expected an Agent manifest with a lowercase ID");
  function field(name: string, max = 80): string {
    const value = manifest[name];
    if (typeof value !== "string" || !value.trim() || value.length > max)
      throw Error("Invalid manifest field: " + name);
    return value.trim();
  }
  return {
    id: `local.${manifest.id}`,
    kind: "Agent",
    name: field("name"),
    description: field("description", 220),
    version: field("version", 20),
    prompt: field("prompt", 8000),
    command: field("command"),
    color: "#a6adff",
  };
}
export function available(state: { local?: LocalExtension[] }): Extension[] {
  return [...catalog, ...(state.local ?? [])];
}
