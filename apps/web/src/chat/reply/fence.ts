const titleAttribute =
  /(?:^|\s)(?:title|file(?:name)?)=(?:"(?!\s*")([^"]+)"|'(?!\s*')([^']+)'|([^\s"']\S*))/i;
// Routes name files such as [slug]/page.tsx and (auth)/login.tsx, so brackets come in pairs.
const fileName =
  /^(?:[a-z]:)?(?:[\p{L}\p{M}\p{N}_@.+$~\\/-]|\[{1,2}[^\s[\]]+\]{1,2}|\([^\s()]+\))*(?:\.[a-z][a-z0-9]*|(?<=^|[\\/])\.[a-z][\w.-]*)$/iu;

/** The file a code block names after its language, as in ```ts title="src/search.ts". */
export function fenceTitle(meta = "") {
  const [, double, single, bare] = titleAttribute.exec(meta) ?? [];
  return double ?? single ?? bare ?? meta.split(/\s+/).find((word) => fileName.test(word));
}

const extensions: Record<string, string> = {
  bash: "sh",
  shell: "sh",
  zsh: "sh",
  fish: "sh",
  powershell: "ps1",
  pwsh: "ps1",
  javascript: "js",
  typescript: "ts",
  python: "py",
  ruby: "rb",
  rust: "rs",
  markdown: "md",
  text: "txt",
  plaintext: "txt",
  console: "txt",
  output: "txt",
};
/** A file name whose colors in the editor suit a code block. */
export function fencePath(language: string, title?: string) {
  const name = language.toLowerCase();
  return name ? "code." + (extensions[name] ?? name) : (title ?? "code.txt");
}

/**
 * The command in a code block, when it is one line for a shell. Control and invisible characters
 * can make a line look different from what the terminal would get.
 */
export function shellCommand(language: string, text: string) {
  const command = text.trim();
  if (
    /^(?:sh|bash|zsh|fish|shell|powershell|pwsh)$/i.test(language) &&
    command &&
    !command.endsWith("\\") &&
    !/[\p{Cc}\p{Cf}]/u.test(text.replace(/\n$/, ""))
  )
    return command;
}

/** Which of the shells found on this computer reads a code block. Undefined leaves the default. */
export function fenceShell(found: string[], language: string) {
  const names = /^(?:powershell|pwsh)$/i.test(language) ? ["PowerShell 7", "PowerShell"] : ["Git Bash"];
  return names.find((name) => found.includes(name));
}
