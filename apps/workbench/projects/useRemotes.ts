import { useEffect, useState } from "react";
import type { Project } from "../../../packages/protocol";
import { call } from "../app/api";

const none = {};
/** Where each project's repository comes from, by project id, while `wanted`. */
export function useRemotes(projects: readonly Project[], wanted: boolean) {
  const [remotes, set] = useState<Record<string, string>>(none);
  const listed = projects.map(({ id }) => id).join("\n");
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    // Without an answer every project stays on its own.
    call("projectRemotes").then(
      (next) => active && set(next),
      () => {},
    );
    return () => {
      active = false;
    };
  }, [listed, wanted]);
  return wanted ? remotes : none;
}
