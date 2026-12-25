// The page follows T3 Code's ProjectsSettings, and the panel its ProjectSettingsPanel.
import { createElement, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  FolderPlus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Settings,
  Trash2,
} from "lucide-react";
import { t } from "../i18n";
import type { Project, ProjectAction } from "../../../packages/protocol";
import { Palette, type WorkbenchDialog } from "../ui/dialogs";
import { actionGlyphs } from "../projects/ActionButtons";
import { ActionEditor } from "../projects/ActionEditor";
import { IconPicker } from "../projects/IconPicker";
import { imageDialog } from "../projects/imageDialog";
import { Repositories } from "../projects/Repositories";
import { SharedActions } from "../projects/SharedActions";
import { folderName, iconSummary, keepOrder, saveAction } from "../projects/model";
import { ProjectIcon } from "../projects/ProjectIcon";
import { shortcutText } from "../ui/shortcut";
import type { ProjectActions } from "../app/workspace";
import { Group, Row, Switch, TextInput } from "./Controls";
import { scoped, type Page } from "./catalog";

type PanelProps = {
  project: Project;
  projects: ProjectActions;
  back: () => void;
  /** Archives the project, or restores it when it is archived. */
  toggleArchive: () => void;
  /** Opens a page with this project as its scope. */
  override: (page: Page) => void;
};
function ProjectPanel({ project, projects, back, toggleArchive, override }: PanelProps) {
  const [picker, pick] = useState<"icon" | WorkbenchDialog>();
  const [editing, edit] = useState<{ action?: ProjectAction }>();
  const { actions = [] } = project;
  const update = (patch: Parameters<ProjectActions["update"]>[1]) => projects.update(project.id, patch);
  function removeAction(action: ProjectAction) {
    edit(undefined);
    pick({
      title: t("Delete action “{name}”?", { name: action.name }),
      description: t("This cannot be undone. Terminals it already runs in stay open."),
      confirmLabel: t("Delete action"),
      destructive: true,
      onConfirm: () => update({ actions: actions.filter((item) => item.id !== action.id) }),
    });
  }
  return (
    <>
      <button className="pref-action pj-back" onClick={back}>
        <ArrowLeft />
        {t("All projects")}
      </button>
      <Group title={project.name} hideTitle>
        <Row
          id="project-name"
          title={t("Name")}
          reset={project.name === folderName(project.root) ? undefined : () => update({ name: "" })}
        >
          <TextInput
            label={t("Project name")}
            value={project.name}
            check={(text) =>
              !text ? t("Enter a name.") : text.length > 200 ? t("Enter a shorter name.") : undefined
            }
            save={(name) => update({ name })}
          />
        </Row>
        <Row id="project-folder" title={t("Folder")} description={project.root}>
          {!project.archived && project.id !== projects.scratch && (
            <button className="pref-action" onClick={() => projects.changeFolder(project)}>
              {t("Change folder…")}
            </button>
          )}
        </Row>
        <Row
          id="project-icon"
          title={t("Project icon")}
          description={project.icon ? iconSummary(project.icon) : t("Automatic")}
          reset={project.icon ? () => update({ icon: null }) : undefined}
        >
          <ProjectIcon project={project} className="pj-large" />
          <button className="pref-action" onClick={() => pick("icon")}>
            {t("Choose icon")}
          </button>
          {/* The files of an archived project cannot be listed. */}
          {!project.archived && (
            <button
              className="pref-action"
              onClick={() =>
                pick(imageDialog(project, (path) => update({ icon: { kind: "file", path } })))
              }
            >
              {t("Choose file")}
            </button>
          )}
        </Row>
        <Row
          id="project-pin"
          title={t("Pin")}
          description={t("Pinned projects come first in the sidebar and in project pickers.")}
        >
          <Switch
            title={t("Pin project")}
            value={!!project.pinned}
            update={(pinned) => update({ pinned })}
          />
        </Row>
        <Row
          id="project-archive"
          title={t("Archive")}
          description={
            project.archived
              ? t("This project and its threads are hidden. Restoring it brings them back.")
              : t("Hides the project and its threads. Everything is kept, and you can restore it here.")
          }
        >
          <button className="pref-action" onClick={toggleArchive}>
            {project.archived ? <ArchiveRestore /> : <Archive />}
            {project.archived ? t("Restore project") : t("Archive project")}
          </button>
        </Row>
      </Group>
      <Group title={t("Actions")}>
        {actions.map((action) => (
          <div key={action.id} id={"pref-action-" + action.id} tabIndex={-1} className="pref-row">
            <div className="pj-row">
              {createElement(actionGlyphs[action.icon])}
              <div>
                <h3>{action.name}</h3>
                <p>
                  <code>{action.command}</code>
                </p>
              </div>
            </div>
            <div className="pref-control">
              {action.shortcut && <kbd>{shortcutText(action.shortcut)}</kbd>}
              <button
                data-tip
                aria-label={t("Edit {name}", { name: action.name })}
                onClick={() => edit({ action })}
              >
                <Pencil />
              </button>
            </div>
          </div>
        ))}
        <Row
          id="project-actions"
          title={t("Add an action")}
          description={t(
            "A named command to run in a thread's terminal, from the top of the chat or with a shortcut.",
          )}
        >
          <button className="pref-action" onClick={() => edit({})}>
            <Plus />
            {t("Add action")}
          </button>
        </Row>
      </Group>
      {!project.archived && <SharedActions project={project.id} own={actions} />}
      {!project.archived && <Repositories root={project.root} />}
      {!project.archived && (
        <Group title={t("Settings")}>
          <Row
            id="project-settings"
            title={t("Project overrides")}
            description={t(
              "These pages open with this project selected. What you set there replaces the defaults for all projects.",
            )}
          >
            {Array.from(scoped, (page) => (
              <button key={page} className="pref-action" onClick={() => override(page)}>
                {t(page)}
              </button>
            ))}
          </Row>
        </Group>
      )}
      <Group title={t("Danger")}>
        <Row
          id="project-remove"
          title={t("Remove project")}
          description={t(
            "Takes it off the list. The files stay on disk, and adding the folder again brings its threads back.",
          )}
        >
          <button className="pref-action pj-danger" onClick={() => projects.remove(project.id)}>
            <Trash2 />
            {t("Remove project…")}
          </button>
        </Row>
      </Group>
      {picker === "icon" ? (
        <IconPicker project={project} save={(icon) => update({ icon })} close={() => pick(undefined)} />
      ) : (
        picker && <Palette dialog={picker} close={() => pick(undefined)} />
      )}
      {editing && (
        <ActionEditor
          action={editing.action}
          saved={actions}
          save={(action) => update({ actions: saveAction(actions, action) })}
          remove={removeAction}
          close={() => edit(undefined)}
        />
      )}
    </>
  );
}

type Props = {
  projects: ProjectActions;
  /** The project whose panel shows in place of the list. */
  selected?: string;
  select: (id?: string) => void;
  override: (project: string, page: Page) => void;
};
export function ProjectsPage({ projects, selected, select, override }: Props) {
  // A pin moves its row the next time the page opens, not under the pointer.
  const [order] = useState(() => projects.list.map((item) => item.id));
  const [failure, setFailure] = useState("");
  const project = [...projects.list, ...projects.archived].find((item) => item.id === selected);
  function toggleArchive({ id, archived }: Project) {
    setFailure("");
    (archived ? projects.restore(id) : projects.archive(id)).catch((error: Error) =>
      setFailure(error.message),
    );
  }
  function open(id?: string) {
    setFailure("");
    select(id);
  }
  function row(item: Project) {
    const { name } = item;
    return (
      <div key={item.id} id={"pref-project-" + item.id} tabIndex={-1} className="pref-row">
        <div className="pj-row">
          <ProjectIcon project={item} className="pj-large" />
          <div>
            <h3>{name}</h3>
            <p>{item.root}</p>
          </div>
        </div>
        <div className="pref-control pj-controls">
          {!item.archived && (
            <button
              data-tip
              aria-label={item.pinned ? t("Unpin {name}", { name }) : t("Pin {name}", { name })}
              onClick={() => projects.update(item.id, { pinned: !item.pinned })}
            >
              {item.pinned ? <PinOff /> : <Pin />}
            </button>
          )}
          <button
            data-tip={t("Project settings")}
            aria-label={t("Settings for {name}", { name })}
            onClick={() => open(item.id)}
          >
            <Settings />
          </button>
          <button
            data-tip
            aria-label={item.archived ? t("Restore {name}", { name }) : t("Archive {name}", { name })}
            onClick={() => toggleArchive(item)}
          >
            {item.archived ? <ArchiveRestore /> : <Archive />}
          </button>
          <button
            data-tip={t("Remove from the list")}
            aria-label={t("Remove {name}", { name })}
            onClick={() => projects.remove(item.id)}
          >
            <Trash2 />
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      {project ? (
        <ProjectPanel
          key={project.id}
          {...{ project, projects }}
          back={() => open()}
          toggleArchive={() => toggleArchive(project)}
          override={(page) => override(project.id, page)}
        />
      ) : (
        <>
          <Group title={t("Projects")} hideTitle>
            {keepOrder(projects.list, order).map(row)}
            <Row
              id="project"
              title={t("Add a project")}
              description={t(
                "Its folder joins the list. Every thread works in the folder of its project.",
              )}
            >
              <button className="pref-action" onClick={projects.add}>
                <FolderPlus />
                {t("Add Project…")}
              </button>
            </Row>
          </Group>
          {projects.archived.length > 0 && (
            <Group title={t("Archived")}>{projects.archived.map(row)}</Group>
          )}
        </>
      )}
    </>
  );
}
