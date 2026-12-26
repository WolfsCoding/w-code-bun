// The languages and other names of T3 Code's composer-code-languages.ts.
const languages = `
Plain text||plaintext text txt
Assembly|asm|assembly
Bash|bash|sh shell zsh
C|c
C++|cpp|c++
C#|csharp|c# cs
CSS|css
Dart|dart
Diff|diff
Dockerfile|dockerfile|docker
Elixir|elixir|ex exs
Go|go|golang
GraphQL|graphql|gql
Haskell|haskell|hs
HTML|html
Java|java
JavaScript|javascript|js
JSON|json
JSX|jsx
Kotlin|kotlin|kt
Lua|lua
Markdown|markdown|md
PHP|php
PowerShell|powershell|ps1 pwsh
Python|python|py
R|r
Ruby|ruby|rb
Rust|rust|rs
Scala|scala
SCSS|scss
SQL|sql
Svelte|svelte
Swift|swift
SystemVerilog|systemverilog|sv
TOML|toml
TSX|tsx
TypeScript|typescript|ts
Verilog|verilog
VHDL|vhdl
Vue|vue
XML|xml
YAML|yaml|yml
Zig|zig`
  .trim()
  .split("\n")
  .map((line) => {
    const [label, id, others = ""] = line.split("|");
    return { label, id, others: others.split(" ").filter(Boolean) };
  });

/** Languages for what is typed behind the fence of a code block. A name that fits keeps its spelling. */
export function codeLanguages(typed: string) {
  const query = typed.toLowerCase();
  const exact = languages.find(({ id, others }) => id === query || others.includes(query));
  const rest = languages.filter(
    (entry) =>
      entry !== exact && (entry.label.toLowerCase().includes(query) || entry.id.includes(query)),
  );
  return [...(exact ? [{ ...exact, id: typed }] : []), ...rest].map(({ id, label }) => ({
    name: id,
    hint: label,
  }));
}
