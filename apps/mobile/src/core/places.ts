import type { Open } from "./phone";
import type { Session } from "./session";

/** A project of one of the computers. */
export type Place = { key: string; session: Session; project: string; root: string; title: string };
export const placeKey = (host: string, project: string) => host + "/" + project;

/** The projects of all computers, the one that was used last first. */
export function placesOf(open: Open[]): Place[] {
  const places = open.flatMap(({ session, view: { projects, threads } }) => {
    const used = new Map<string, number>();
    for (const { project, updated } of threads)
      used.set(project, Math.max(updated, used.get(project) ?? 0));
    const { id: host, label } = session.computer;
    return projects.map(({ id, name, root }) => ({
      ...{ key: placeKey(host, id), session, project: id, root },
      title: open.length > 1 ? name + " · " + label : name,
      used: used.get(id) ?? 0,
    }));
  });
  return places.sort((a, b) => b.used - a.used).map(({ used: _, ...place }) => place);
}
