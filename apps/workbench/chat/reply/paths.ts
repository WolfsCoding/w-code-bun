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
