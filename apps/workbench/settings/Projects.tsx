// The page follows T3 Code's ProjectsSettings, and the panel its ProjectSettingsPanel.
import { useState } from "react";
import { ArrowLeft, FolderPlus, Settings2, Trash2 } from "lucide-react";
import type { Project } from "../../../packages/protocol";
import { Palette, type Dialog } from "../dialogs";
import { IconPicker } from "../projects/IconPicker";
import { imageDialog } from "../projects/imageDialog";
import { folderName, iconSummary } from "../projects/model";
import { ProjectIcon } from "../projects/ProjectIcon";
import type { ProjectActions } from "../workspace";
import { Group, Row, Switch, TextInput } from "./Controls";
import type { Page } from "./catalog";

function ProjectPanel({
  project,
  projects,
  back,
}: {
  project: Project;
  projects: ProjectActions;
  back: () => void;
}) {
  const [picker, pick] = useState<"icon" | Dialog>();
  const update = (patch: Parameters<ProjectActions["update"]>[1]) => projects.update(project.id, patch);
  return (
    <>
      <button className="pref-action pj-back" onClick={back}>
        <ArrowLeft />
        All projects
      </button>
      <Group title={project.name} hideTitle>
        <Row
          id="project-name"
          title="Name"
          description="The name in the sidebar, the project pickers and thread lists."
          reset={project.name === folderName(project.root) ? undefined : () => update({ name: "" })}
        >
          <TextInput
            label="Project name"
            value={project.name}
            check={(text) =>
              !text ? "Enter a name." : text.length > 200 ? "Enter a shorter name." : undefined
            }
            save={(name) => update({ name })}
          />
        </Row>
        <Row
          id="project-icon"
          title="Project icon"
          description={iconSummary(project.icon)}
          reset={project.icon ? () => update({ icon: null }) : undefined}
        >
          <ProjectIcon project={project} className="pj-large" />
          <button className="pref-action" onClick={() => pick("icon")}>
            Choose icon
          </button>
          <button
            className="pref-action"
            onClick={() =>
              pick(imageDialog(project, (path) => update({ icon: { kind: "file", path } })))
            }
          >
            Choose file
          </button>
        </Row>
        <Row
          id="project-pin"
          title="Pin"
          description="Pinned projects come first in the sidebar and in project pickers."
        >
          <Switch title="Pin project" value={!!project.pinned} update={(pinned) => update({ pinned })} />
        </Row>
      </Group>
      {picker === "icon" ? (
        <IconPicker project={project} save={(icon) => update({ icon })} close={() => pick(undefined)} />
      ) : (
        picker && <Palette dialog={picker} close={() => pick(undefined)} />
      )}
    </>
  );
}

type Props = {
  projects: ProjectActions;
  /** The project whose panel shows in place of the list. */
  selected?: string;
  select: (id?: string) => void;
  go: (page: Page) => void;
};
export function ProjectsPage({ projects, selected, select, go }: Props) {
  const project = projects.list.find((item) => item.id === selected);
  if (project)
    return <ProjectPanel project={project} projects={projects} back={() => select(undefined)} />;
  return (
    <Group title="Projects" hideTitle>
      {projects.list.map((item) => (
        <div key={item.id} id={"pref-project-" + item.id} tabIndex={-1} className="pref-row">
          <div className="pj-row">
            <ProjectIcon project={item} className="pj-large" />
            <div>
              <h3>{item.name}</h3>
              <p>{item.root}</p>
            </div>
          </div>
          <div className="pref-control">
            <button
              data-tip="Project settings"
              aria-label={"Settings for " + item.name}
              onClick={() => select(item.id)}
            >
              <Settings2 />
            </button>
            <button
              data-tip="Remove from the list"
              aria-label={"Remove " + item.name}
              onClick={() => projects.remove(item.id)}
            >
              <Trash2 />
            </button>
          </div>
        </div>
      ))}
      <Row
        id="project"
        title="Add a project"
        description="Its folder joins the list. Every thread works in the folder of its project."
      >
        <button className="pref-action" onClick={projects.add}>
          <FolderPlus />
          Add Project…
        </button>
      </Row>
      <Row
        id="project-settings"
        title="Project overrides"
        description="Select this project in Providers, Threads, Worktrees or Keybindings to override the defaults for all projects."
      >
        <button className="pref-action" onClick={() => go("Providers")}>
          Providers
        </button>
      </Row>
    </Group>
  );
}
