/** The Markdown parser also escapes the brackets around an IPv6 host, which no browser reads. */
export const webAddress = (href: string) =>
  href.replace(/^(https?:\/\/)%5B([\da-f:.]+)%5D(?=[:/?#]|$)/i, "$1[$2]");

/** The path of a file in `root` as the workbench names it, or undefined when it is not in there. */
export function projectPath(path: string, root: string) {
  let name = path.replaceAll("\\", "/");
  const prefix = root.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  if (
    name.startsWith(prefix) ||
    (/^[a-z]:/i.test(prefix) && name.toLowerCase().startsWith(prefix.toLowerCase()))
  )
    name = name.slice(prefix.length);
  if (
    !name ||
    name.startsWith("/") ||
    name.startsWith("#") ||
    name.includes(":") ||
    name.split("/").includes("..")
  )
    return;
  return name.replace(/^\.\//, "");
}

/** A file a reply links to. */
export type FileLink = {
  /** What the reply calls it. The host finds a file outside the project by it. */
  named: string;
  /** Its path in the project, or undefined when it is outside. */
  path?: string;
  line?: number;
};

/** The file `href` names in a reply, or undefined when it names none. */
export function fileLink(href: string, root: string): FileLink | undefined {
  let raw;
  try {
    raw = decodeURIComponent(href);
  } catch {
    return;
  }
  const position = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(raw);
  const line = position ? Number(position[1] ?? position[2]) : undefined;
  const named = raw
    .slice(0, position?.index)
    // A file URL of this computer. One that names a server is no file to open.
    .replace(/^file:\/\/(?:\/(?=[a-z]:)|(?=\/(?!\/)))/i, "");
  const path = /^~[\\/]/.test(named) ? undefined : projectPath(named, root);
  if (path) return { named, path, line };
  const windows = /^(?:[a-z]:|\\\\)/i.test(root);
  const outside = windows
    ? /^(?:[a-z]:[\\/]|\/(?:mnt\/)?[a-z]\/|~[\\/]|\.\.[\\/])/i
    : /^(?:\/(?!\/)|~\/|\.\.\/)/;
  if (outside.test(named) && !/[\\/]$/.test(named)) return { named, line };
}
