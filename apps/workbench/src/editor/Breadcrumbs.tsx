import { Fragment } from "react";
import { ChevronRight } from "@w-code/icons";
import { FileIcon } from "../panels";
import { ProjectIcon } from "../projects/ProjectIcon";
import type { Workspace } from "../app/workspace";

/** The project and the folders down to `path`. Without `reveal` the path is plain text. */
export function Breadcrumbs({
  ws,
  path,
  explore,
  reveal,
}: {
  ws: Workspace;
  path?: string;
  explore?: () => void;
  reveal?: () => void;
}) {
  const names = path?.split("/") ?? [];
  const Crumb = reveal ? "button" : "span";
  return (
    <nav className="row fill crumbs" aria-label="Breadcrumbs">
      <button data-tip={ws.root} disabled={!explore} onClick={explore}>
        <ProjectIcon project={{ id: ws.project, name: ws.name, icon: ws.icon }} />
        {ws.name}
      </button>
      {names.map((name, i) => {
        const file = i === names.length - 1;
        return (
          <Fragment key={i}>
            <ChevronRight />
            <Crumb className={file ? "crumb file" : "crumb"} onClick={reveal}>
              {file && <FileIcon path={name} />}
              <span className="clip">{name}</span>
            </Crumb>
          </Fragment>
        );
      })}
    </nav>
  );
}
