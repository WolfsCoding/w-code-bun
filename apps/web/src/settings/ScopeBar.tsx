// Follows T3 Code's SettingsScopeSentence: a line that says which projects the page's settings
// are for, with a menu in place of each part that can be another one.
import { useState } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, Folder, Layers, Monitor } from "@w-code/icons";
import type { Project } from "@w-code/contracts";
import type { ProjectActions } from "../app/workspace";
import { rich, t } from "../i18n";
import { checkoutNames } from "../projects/model";
import type { ProjectGroup } from "../projects/order";
import { ProjectIcon } from "../projects/ProjectIcon";
import { matchProjects } from "../threadbar/model";
import { Picker, type Row } from "../threadbar/ProjectMenus";
import { Select } from "../ui/Select";

const ALL = "device";
/** With more projects than this the menu can be searched. */
const SHORT = 6;

export type ScopeBarProps = {
  machine?: React.ReactNode;
  projects: ProjectActions;
  groups: ProjectGroup[];
  /** The group the settings are for. Without one they are for every project. */
  group?: ProjectGroup;
  /** The one checkout picked out of `group`. */
  checkout?: Project;
  chooseProject: (id?: string) => void;
  chooseCheckout: (id?: string) => void;
};

function ProjectMenu({ projects, groups, group, chooseProject }: ScopeBarProps) {
  const [anchor, open] = useState<HTMLElement | null>(null);
  const label = t("Project scope");
  const value = group ? group[0].id : ALL;
  const select = (id: string) => chooseProject(id === ALL ? undefined : id);
  if (groups.length <= SHORT)
    return (
      <Select
        {...{ label, value }}
        options={[
          [ALL, t("All projects"), <Layers />],
          ...groups.map(([lead]) => [lead.id, lead.name, <ProjectIcon project={lead} />] as const),
        ]}
        onChange={select}
      />
    );
  const close = () => open(null);
  const row = (id: string, name: string, project?: Project): Row => ({
    id,
    project,
    selected: id === value,
    content: (
      <>
        {project ? <ProjectIcon project={project} /> : <Layers />}
        <span className="clip fill">{name}</span>
      </>
    ),
  });
  return (
    <>
      <button
        type="button"
        className="wc-select"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => open(anchor ? null : e.currentTarget)}
      >
        {group ? <ProjectIcon project={group[0]} /> : <Layers />}
        <span className="clip fill">{group ? group[0].name : t("All projects")}</span>
        <ChevronDown />
      </button>
      {anchor && (
        <Picker
          {...{ projects, anchor, label, close }}
          inSettings
          rows={(query) => [
            ...(query.trim() ? [] : [row(ALL, t("All projects"))]),
            ...groups.flatMap((members) =>
              matchProjects(members, query).length
                ? row(members[0].id, members[0].name, members[0])
                : [],
            ),
          ]}
          start={value}
          pick={(id) => {
            flushSync(close);
            select(id);
          }}
        />
      )}
    </>
  );
}

function CheckoutMenu({
  group,
  checkout,
  choose,
}: {
  group: ProjectGroup;
  checkout?: Project;
  choose: (id?: string) => void;
}) {
  const names = checkoutNames(group.map(({ root }) => root));
  return (
    <Select
      label={t("Checkout scope")}
      value={checkout?.id ?? ALL}
      options={[
        [ALL, t("All checkouts"), <Folder />],
        ...group.map(({ id }, i) => [id, names[i], <Folder />] as const),
      ]}
      onChange={(id) => choose(id === ALL ? undefined : id)}
    />
  );
}

export function ScopeBar(props: ScopeBarProps) {
  const { group, checkout, chooseCheckout } = props;
  const values = {
    project: <ProjectMenu {...props} />,
    machine: props.machine ?? (
      <span>
        <Monitor /> {t("Local")}
      </span>
    ),
  };
  return (
    <div className="pref-scope">
      {group && group.length > 1
        ? rich("Applying settings for {project} on {machine} in {checkout}", {
            ...values,
            checkout: <CheckoutMenu {...{ group, checkout }} choose={chooseCheckout} />,
          })
        : rich("Applying settings for {project} on {machine}", values)}
    </div>
  );
}
