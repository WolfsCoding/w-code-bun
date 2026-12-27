import { expect, test } from "bun:test";
import { MAX_EXPLORER_FOLDERS, type ExplorerEntry } from "@w-code/contracts";
import type { Workspace } from "../app/workspace";
import { folderReader } from "./readFolders";

test("folder reads keep their own results across batches that finish out of order", async () => {
  const first = Promise.withResolvers<(ExplorerEntry[] | { error: string })[]>();
  const calls: string[][] = [];
  const read = folderReader({
    call(method: string, paths: string[] | string) {
      if (method === "exploreMany") {
        calls.push(paths as string[]);
        return first.promise;
      }
      calls.push([paths as string]);
      return Promise.resolve([]);
    },
  } as Workspace);
  const paths = Array.from({ length: MAX_EXPLORER_FOLDERS }, (_, i) => "dir" + i);
  const batch = Promise.allSettled(paths.map(read));
  expect(await read("last")).toEqual([]);
  expect(calls).toEqual([paths, ["last"]]);
  first.resolve(
    paths.map((path, i) =>
      i === 1 ? { error: "Missing folder" } : [{ path: path + "/a", name: "a", directory: false }],
    ),
  );
  const results = await batch;
  expect(results[0]).toEqual({
    status: "fulfilled",
    value: [{ path: "dir0/a", name: "a", directory: false }],
  });
  expect(results[1]).toEqual({ status: "rejected", reason: Error("Missing folder") });
  expect(results[2]).toEqual({
    status: "fulfilled",
    value: [{ path: "dir2/a", name: "a", directory: false }],
  });
});
