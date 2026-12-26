import { useEffect, useState } from "react";
import type { Project } from "@w-code/contracts";
import type { ProjectRemote } from "@w-code/contracts/project";
import { call } from "../app/api";

/** Where the repository of each of these projects comes from, by project id. */
export function useRemotes(projects: readonly Project[]) {
  const [remotes, set] = useState<Record<string, ProjectRemote>>({});
  const listed = projects.map(({ id }) => id).join("\n");
  useEffect(() => {
    if (!listed) return;
    let active = true;
    // Without an answer every project stays on its own.
    call("projectRemotes").then(
      (next) => active && set(next),
      () => {},
    );
    return () => {
      active = false;
    };
  }, [listed]);
  return remotes;
}
