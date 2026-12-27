import { MAX_EXPLORER_FOLDERS, type ExplorerEntry, type WorkspaceMethods } from "@w-code/contracts";
import type { Workspace } from "../app/workspace";

/** Share one host call for folders requested together by a reveal, restore or refresh. */
export function folderReader(ws: Workspace) {
  let pending:
    { paths: string[]; result: Promise<ReturnType<WorkspaceMethods["exploreMany"]>> } | undefined;
  function batch() {
    const paths: string[] = [];
    const result = Promise.resolve().then(async () => {
      if (pending?.paths === paths) pending = undefined;
      if (paths.length === 1) return [await ws.call("explore", paths[0])];
      return ws.call("exploreMany", paths);
    });
    return { paths, result };
  }
  return async (path: string): Promise<ExplorerEntry[]> => {
    if (!pending || pending.paths.length === MAX_EXPLORER_FOLDERS) pending = batch();
    const index = pending.paths.push(path) - 1;
    const listing = (await pending.result)[index];
    if ("error" in listing) throw Error(listing.error);
    return listing;
  };
}
