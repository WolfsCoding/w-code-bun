import { useEffect, useState } from "react";
import type { Repository } from "../../../packages/protocol";
import { configFile } from "../../../packages/protocol/project";
import { callIn } from "../app/api";
import { Group } from "../settings/Controls";

/** The repositories found in a project's folder. */
export function Repositories({ root }: { root: string }) {
  const [found, setFound] = useState<Repository[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    callIn(root, "repositories").then(
      (next) => active && setFound(next),
      (reason: Error) => active && setError(reason.message),
    );
    return () => {
      active = false;
    };
  }, [root]);
  if (!found.length && !error) return null;
  return (
    <Group title="Repositories">
      {error && (
        <p role="alert" className="pref-row">
          {error}
        </p>
      )}
      {found.map(({ path, branch, changes, problem }) => (
        <div key={path} className="pref-row">
          <div>
            <h3>{path || "Project folder"}</h3>
            <p>{problem ?? `${branch} · ${changes} ${changes === 1 ? "change" : "changes"}`}</p>
          </div>
        </div>
      ))}
      <p className="pref-row">
        Found in the project's folder. To leave one out, list its folder under ignoreRepositories in{" "}
        {configFile}.
      </p>
    </Group>
  );
}
