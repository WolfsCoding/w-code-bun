// The page follows T3 Code's ProjectsSettings, and the panel its ProjectSettingsPanel and
// ProjectDefaultsSettings.
import { useState, type ReactNode } from "react";
import { ChevronRight, FolderOpen, FolderPlus, Info, Trash2 } from "@w-code/icons";
import { isDecided } from "@w-code/policy";
import {
  baseline,
  defaults,
  groupingRules,
  resolvePreferences,
  sameValue,
  type GroupingRule,
  type PreferencePatch,
  type Preferences,
} from "@w-code/preferences";
import type { Project, ProjectAction } from "@w-code/contracts";
import type { ProjectActions } from "../app/workspace";
import { useLiveModels } from "../chat/useModels";
import { Held, ManagedBy, usePolicy } from "../policy/Managed";
import { IconPicker } from "../projects/IconPicker";
import { imageDialog } from "../projects/imageDialog";
import { checkoutNames, iconSummary } from "../projects/model";
import { isPinnedGroup, type ProjectGroup } from "../projects/order";
import { ProjectIcon } from "../projects/ProjectIcon";
import { Repositories } from "../projects/Repositories";
import { SharedActions } from "../projects/SharedActions";
import { useProjectConfig } from "../projects/useProjectConfigs";
import { Palette, type WorkbenchDialog } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { Choice, Group, Row, TextInput } from "./Controls";
import { DefaultModel, defaultModelName, defaultModelKeys as modelKeys } from "./DefaultModel";
import { Inheritance } from "./Inheritance";
import type { SettingsController } from "./preferences";
import { Actions, actionCount } from "./ProjectActions";

const SCRATCH_NAME = "No project";
const startKeys = ["threadStart"] as const;

type Setting = {
  id: string;
  title: string;
  description: string;
  keys: readonly (keyof Preferences)[];
  /** The value in words. */
  show: (prefs: Preferences) => string;
  /** Whether a `w.json` can set it. */
  shared?: boolean;
  control: (prefs: Preferences, mixed: boolean) => ReactNode;
};
/** What the threads of a project start with, and where each of these values comes from. */
function NewThreads({ controller, places }: { controller: SettingsController; places?: string[] }) {
  const policy = usePolicy();
  const live = useLiveModels();
  const update = (patch: PreferencePatch) => controller.write("project", patch);
  const checkouts = controller.members.map((id) => {
    const stored = controller.storedOf(id);
    return { id, stored, prefs: resolvePreferences(stored) };
  });
  const starts = { checkout: "Current checkout", worktree: "New worktree" };
  const settings: Setting[] = [
    {
      id: "project-model",
      title: "Model",
      description: "Model for new threads in this project.",
      keys: modelKeys,
      show: (prefs) => defaultModelName(prefs, live),
      control: (prefs, mixed) => (
        <DefaultModel
          {...{ prefs, mixed, update }}
          setFavorites={(favoriteModels) => controller.write("device", { favoriteModels })}
        />
      ),
    },
    {
      id: "project-workspace",
      title: "Workspace",
      description: "Where new threads in this project start.",
      keys: startKeys,
      show: (prefs) => starts[prefs.threadStart],
      shared: true,
      control: (prefs, mixed) => (
        <Held when={isDecided(policy, "threadStart")}>
          <Choice
            title="Default workspace"
            options={starts}
            value={mixed ? "" : prefs.threadStart}
            shown={mixed ? "Mixed" : undefined}
            select={(value) => update({ threadStart: value as Preferences["threadStart"] })}
          />
        </Held>
      ),
    },
  ];
  return (
    <Group title="New threads">
      {settings.map(({ id, title, description, keys, show, shared, control }) => {
        const [first] = checkouts;
        if (!first) return null;
        const decided = keys.filter((key) => isDecided(policy, key));
        const own = keys.filter((key) => !decided.includes(key));
        const setIn = (values: object | undefined) =>
          own.some((key) => Object.hasOwn(values ?? {}, key));
        const mixed = checkouts.some(({ prefs }) =>
          keys.some((key) => !sameValue(prefs[key], first.prefs[key])),
        );
        const overridden = checkouts.some(({ stored }) => setIn(stored.project));
        const sources = checkouts.map(({ id, stored, prefs }, i) => ({
          id,
          place: places?.[i],
          layers: {
            project: { value: setIn(stored.project) ? show(prefs) : undefined },
            environment: setIn(stored.device) ? show(resolvePreferences(stored, "device")) : undefined,
            file: shared
              ? {
                  value: setIn(stored.shared) ? show({ ...defaults, ...stored.shared }) : undefined,
                }
              : undefined,
            builtIn: show(baseline(policy)),
          },
        }));
        return (
          <Row
            key={id}
            {...{ id, title }}
            description={
              <>
                {description}
                {mixed &&
                  keys === modelKeys &&
                  " " + "Defaults differ. Select one checkout or choose a shared model to edit effort."}
                {policy && decided.length > 0 && <ManagedBy policy={policy} />}
              </>
            }
            reset={
              overridden ? () => update(Object.fromEntries(own.map((key) => [key, null]))) : undefined
            }
            resetTip="Reset to inherited value"
            mark={
              own.length > 0 && (
                <Inheritance
                  {...{ title, sources, mixed }}
                  applyToAll={(id) => {
                    const prefs = checkouts.find((item) => item.id === id)?.prefs;
                    if (prefs) update(Object.fromEntries(own.map((key) => [key, prefs[key]])));
                  }}
                />
              )
            }
          >
            {control(first.prefs, mixed)}
          </Row>
        );
      })}
    </Group>
  );
}

const ruleNames = {
  repository: "Group by repository",
  repository_path: "Group by repository path",
  separate: "Keep separate",
} satisfies Record<GroupingRule, string>;
type CheckoutsProps = {
  members: Project[];
  shared: Preferences;
  write: SettingsController["write"];
  remove: ProjectActions["remove"];
};
function Checkouts({ members, shared, write, remove }: CheckoutsProps) {
  const { projectGrouping, projectGroupingRules } = shared;
  const usual = ruleNames[projectGrouping ? "repository" : "separate"];
  return (
    <Group title="Checkouts">
      <p className="pref-row pj-line">
        Grouping rule decides how each checkout joins project groups in the sidebar. Changing it can move
        a checkout to a different project.
      </p>
      {members.map(({ id, root }) => {
        const { [id]: rule, ...others } = projectGroupingRules;
        return (
          <div key={id} className="pref-row">
            <div>
              <h3>Local</h3>
              <p>{root}</p>
            </div>
            <div className="pref-control">
              <Select
                className="pj-rule"
                label={`Grouping rule for ${root} on ${"Local"}`}
                value={rule ?? "inherit"}
                shown={rule ? undefined : `Default (${usual})`}
                options={[
                  ["inherit", "Use global default"],
                  ...groupingRules.map((mode) => [mode, ruleNames[mode]] as const),
                ]}
                onChange={(next) =>
                  write("device", {
                    projectGroupingRules: next === "inherit" ? others : { ...others, [id]: next },
                  })
                }
              />
              {members.length > 1 && (
                <button
                  className="pref-action"
                  aria-label={`Remove checkout ${root}`}
                  onClick={() => remove(id)}
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        );
      })}
    </Group>
  );
}

type PageProps = {
  controller: SettingsController;
  projects: ProjectActions;
  /** The project picked above the page. Without one the page lists them. */
  group?: ProjectGroup;
  /** The checkouts of `group` that are edited: all of them, or the one that is picked. */
  members: Project[];
  choose: (id: string) => void;
  openImport: () => void;
};
type PanelProps = Pick<PageProps, "controller" | "projects" | "members"> & {
  group: ProjectGroup;
  /** Stands for the project in its name, icon and files. */
  lead: Project;
  /** The settings of all projects. */
  shared: Preferences;
};
function ProjectPanel({ group, members, lead, projects, controller, shared }: PanelProps) {
  const [picker, pick] = useState<"icon" | WorkbenchDialog>();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const { config } = useProjectConfig(lead.archived ? undefined : lead.id);
  const { scratch } = projects;
  const { defaultActions } = shared;
  const several = members.length > 1;
  const partial = members.length < group.length;
  const places = several ? checkoutNames(members.map(({ root }) => root)) : undefined;
  // Pin and archive belong to the whole project, even when one checkout is picked.
  const archived = group.every((item) => item.archived);
  const ownActions = (project: Project) => project.actions ?? defaultActions;
  const actions = ownActions(lead);
  const mixedActions = members.some((item) => !sameValue(ownActions(item), actions));
  type Patch = Parameters<ProjectActions["update"]>[1];
  async function updateEach(targets: readonly Project[], patch: (project: Project) => Patch) {
    setBusy(true);
    for (const project of targets) await projects.update(project.id, patch(project));
    setBusy(false);
  }
  const update = (patch: Patch) => void updateEach(members, () => patch);
  async function toggleArchive() {
    setFailure("");
    setBusy(true);
    try {
      for (const { id, archived: hidden } of group)
        if (archived) await projects.restore(id);
        else if (!hidden) await projects.archive(id);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    }
    setBusy(false);
  }
  const removal = partial
    ? {
        title: "Remove checkout",
        description:
          "Takes the selected checkout and its threads off the list. Other checkouts and files on disk are not touched, and adding the folder again brings its threads back.",
        action: "Remove checkout",
      }
    : several
      ? {
          title: "Remove this project everywhere",
          description:
            members.length === 1
              ? `Takes ${members.length} checkout and its threads off the list. Files on disk are not touched, and adding a folder again brings its threads back.`
              : `Takes all ${members.length} checkouts and their threads off the list. Files on disk are not touched, and adding a folder again brings its threads back.`,
          action: "Remove all entries",
        }
      : {
          title: "Remove project",
          description:
            "Takes the project and its threads off the list. Files on disk are not touched, and adding the folder again brings the threads back.",
          action: "Remove project",
        };
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <p className="pj-hint" role="note">
        <Info aria-hidden="true" />
        Can’t find a setting? Keep this project picked above and hop to any other settings page.
      </p>
      <Group title="Project" hideTitle>
        <Row
          id="project-name"
          title="Name"
          description="The shared name for this project group in the sidebar and thread lists."
          reset={
            lead.id === scratch && lead.name !== SCRATCH_NAME
              ? () => update({ name: SCRATCH_NAME })
              : undefined
          }
        >
          <TextInput
            label="Project name"
            value={lead.name}
            width={256}
            check={(text) =>
              !text
                ? "Project title cannot be empty"
                : text.length > 200
                  ? "Enter a shorter name."
                  : undefined
            }
            save={(name) => update({ name })}
          />
        </Row>
        <Row
          id="project-icon"
          title="Project icon"
          description={
            lead.icon?.kind === "glyph"
              ? lead.icon.name + " · " + lead.icon.color
              : lead.icon
                ? iconSummary(lead.icon)
                : "Automatic"
          }
          reset={members.some(({ icon }) => icon) ? () => update({ icon: null }) : undefined}
        >
          <ProjectIcon project={lead} className="pj-large" />
          <button
            className="pref-action"
            aria-label="Choose a project icon"
            disabled={busy}
            onClick={() => pick("icon")}
          >
            Choose icon
          </button>
          <button
            className="pref-action"
            aria-label="Choose a project icon file"
            // The files of an archived project cannot be listed.
            disabled={busy || lead.archived}
            onClick={() => pick(imageDialog(lead, (path) => update({ icon: { kind: "file", path } })))}
          >
            Choose file
          </button>
        </Row>
        <Row id="project-pin" title="Pin" description="Pinned projects come first in project pickers.">
          <Switch
            label="Pin project"
            checked={isPinnedGroup(group)}
            disabled={busy}
            onChange={(pinned) => void updateEach(group, () => ({ pinned }))}
          />
        </Row>
        <Row
          id="project-archive"
          title="Archive"
          description={
            archived
              ? "Hidden from project pickers. Threads and files are kept."
              : "Hides the project from project pickers. Threads and files are kept."
          }
        >
          <button className="pref-action" disabled={busy} onClick={() => void toggleArchive()}>
            {archived ? "Unarchive" : "Archive"}
          </button>
        </Row>
      </Group>
      <NewThreads controller={controller} places={places} />
      <Actions
        title="Actions"
        hint="Runs in this checkout or its worktree, with an optional shortcut."
        actions={actions}
        mixed={mixedActions}
        config={config}
        change={(edit) =>
          void updateEach(members, (project) => {
            const next: ProjectAction[] = edit(ownActions(project));
            // Without defaults an empty list stands for nothing, and later defaults should show.
            return { actions: next.length || defaultActions.length ? next : null };
          })
        }
        reset={members.some((item) => item.actions) ? () => update({ actions: null }) : undefined}
        mark={
          <Inheritance
            title="Actions"
            mixed={mixedActions}
            sources={members.map((item, i) => ({
              id: item.id,
              place: places?.[i],
              layers: {
                project: { value: item.actions && actionCount(item.actions) },
                environment: defaultActions.length ? actionCount(defaultActions) : undefined,
                builtIn: actionCount([]),
              },
            }))}
          />
        }
      />
      <Repositories members={members.filter(({ id }) => id !== scratch)} update={projects.update} />
      {members.map(
        (project) =>
          !project.archived && (
            <SharedActions
              key={project.id}
              project={project}
              own={ownActions(project)}
              showRoot={several}
            />
          ),
      )}
      <Checkouts {...{ members, shared }} write={controller.write} remove={projects.remove} />
      <Group title="Danger">
        <Row id="project-remove" title={removal.title} description={removal.description}>
          <button
            className="pref-action pj-danger"
            onClick={() => projects.remove(...members.map(({ id }) => id))}
          >
            <Trash2 />
            {removal.action}
          </button>
        </Row>
      </Group>
      {picker === "icon" ? (
        <IconPicker project={lead} save={(icon) => update({ icon })} close={() => pick(undefined)} />
      ) : (
        picker && <Palette dialog={picker} close={() => pick(undefined)} />
      )}
    </>
  );
}

export function ProjectsPage({ controller, projects, group, members, choose, openImport }: PageProps) {
  const shared = resolvePreferences(controller.stored, "device");
  if (group) {
    const lead = members.length === group.length ? group[0] : (members[0] ?? group[0]);
    return (
      <ProjectPanel
        key={members.length + lead.id}
        {...{ group, members, lead, projects, controller, shared }}
      />
    );
  }
  const { defaultActions } = shared;
  const overrides = projects.every
    .flat()
    .flatMap(({ id, name, actions }) => (actions ? [{ id, name, value: actionCount(actions) }] : []));
  return (
    <div className="pj-start">
      <div id="pref-project" tabIndex={-1} className="pref-empty pj-choose">
        <span className="pj-stack">
          <i />
          <i />
          <span>
            <FolderOpen />
          </span>
        </span>
        <h3>Choose a project</h3>
        <p>Choose a project to manage its name, icon, checkouts and actions.</p>
        <button className="pref-action" onClick={projects.add}>
          <FolderPlus />
          Add project
        </button>
      </div>
      <Group title="Import projects and their threads" hideTitle>
        <Row id="project-import" title="Import projects and their threads" description="Local">
          <button className="pref-action" onClick={openImport}>
            Open
          </button>
        </Row>
      </Group>
      {projects.every.length > 0 && (
        <Group title="Your projects">
          {projects.every.map((item) => {
            const [lead] = item;
            return (
              <div key={lead.id} className="pj-pick">
                <button onClick={() => choose(lead.id)}>
                  <ProjectIcon project={lead} />
                  <span>
                    <strong className="clip">{lead.name}</strong>
                    <small className="clip">
                      {item.every(({ archived }) => archived) && "Archived" + " · "}
                      {lead.root}
                    </small>
                  </span>
                  <ChevronRight />
                </button>
                <button
                  data-tip="Remove project"
                  aria-label={`Remove ${lead.name}`}
                  onClick={() => projects.remove(...item.map(({ id }) => id))}
                >
                  <Trash2 />
                </button>
              </div>
            );
          })}
        </Group>
      )}
      <Actions
        title="Default actions"
        description="Inherited by every project on this environment unless overridden."
        hint="Runs in each project’s checkout or worktree, with an optional shortcut."
        actions={defaultActions}
        change={(edit) => controller.write("device", { defaultActions: edit(defaultActions) })}
        mark={
          <Inheritance
            title="Default actions"
            sources={[
              {
                id: "device",
                layers: {
                  environment: defaultActions.length ? actionCount(defaultActions) : undefined,
                  builtIn: actionCount([]),
                },
              },
            ]}
            overrides={overrides}
            open={choose}
            clear={(ids) => {
              for (const id of ids) void projects.update(id, { actions: null });
            }}
          />
        }
      />
    </div>
  );
}
