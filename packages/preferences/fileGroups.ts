/** Files shown together in the Explorer, by group name. Paths start at the project's folder. */
export type FileGroups = Record<string, string[]>;

const line = (value: unknown, limit: number): value is string =>
  typeof value === "string" && !!value && value.length <= limit && !/[\0-\x1f\x7f]/.test(value);
/** The name is one part of a path in the Explorer's tree. */
export const validGroupName = (value: unknown): value is string =>
  line(value, 60) && value === value.trim() && !/^\.{1,2}$|[\\/]/.test(value) && value !== "__proto__";

export function validFileGroups(value: unknown): value is FileGroups {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const groups = Object.entries(value);
  return (
    groups.length <= 100 &&
    groups.every(
      ([name, paths]) =>
        validGroupName(name) &&
        Array.isArray(paths) &&
        paths.length <= 1000 &&
        paths.every((path) => line(path, 1000)),
    )
  );
}

export const groupOf = (groups: FileGroups, path: string) =>
  Object.keys(groups).find((name) => groups[name].includes(path));

/** Takes `paths` out of their groups. A group without files is gone. */
export function ungroup(groups: FileGroups, paths: string[]): FileGroups {
  const kept = Object.entries(groups).map(
    ([name, old]) => [name, old.filter((path) => !paths.includes(path))] as const,
  );
  return Object.fromEntries(kept.filter(([, left]) => left.length));
}

/** Moves `paths` to the group `name`, which can be new. */
export function group(groups: FileGroups, name: string, paths: string[]): FileGroups {
  const rest = ungroup(groups, paths);
  return { ...rest, [name]: [...(Object.hasOwn(rest, name) ? rest[name] : []), ...paths] };
}

/** Joins the two groups when `to` is taken. */
export function renameGroup(groups: FileGroups, from: string, to: string): FileGroups {
  return from === to ? groups : group(groups, to, groups[from] ?? []);
}
