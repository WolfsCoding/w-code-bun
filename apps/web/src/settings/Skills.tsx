import { useEffect, useState } from "react";
import { X } from "@w-code/icons";
import { providerNames } from "@w-code/agents/providers";
import { resolvePreferences, type Scope } from "@w-code/preferences";
import type { Skill } from "@w-code/contracts";
import { t } from "../i18n";
import { call } from "../app/api";
import type { ProjectActions } from "../app/workspace";
import { Switch } from "../ui/Switch";
import { Group, Row, TextInput } from "./Controls";
import type { SettingsController } from "./preferences";

export function Skills({
  controller,
  projects,
  scope,
}: {
  controller: SettingsController;
  projects: ProjectActions;
  scope: Scope;
}) {
  const [skills, setSkills] = useState<Skill[]>();
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let active = true;
    call("skills")
      .then((found) => active && setSkills(found))
      .catch((error: Error) => active && setFailure(error.message));
    return () => {
      active = false;
    };
  }, []);
  const { disabledSkills: hidden } = resolvePreferences(controller.stored, scope);
  const save = (names: string[]) => controller.write(scope, { disabledSkills: names });
  const overridden = scope === "project" && controller.stored.project.disabledSkills !== undefined;
  const shown = skills?.filter(
    ({ project }) => project === undefined || scope === "device" || project === controller.edited,
  );
  const known = new Set(shown?.flatMap(({ names }) => names));
  const others = skills ? hidden.filter((name) => !known.has(name)) : [];
  // Hiding goes by name, so skills that share theirs share a row.
  const rows = Object.values(Object.groupBy(shown ?? [], ({ names }) => names.join("\n")));
  const place = ({ agent, project }: Skill) =>
    providerNames[agent] +
    " · " +
    (project === undefined
      ? t("Your skills")
      : (projects.list.find((item) => item.id === project)?.name ?? project));
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <Group title={t("Skills")}>
        <Row
          id="disabledSkills"
          title={t("Hide a skill")}
          description={t(
            "Agents don't see a hidden skill and can't start it by themselves. Its files stay as they are. For one that isn't listed here, such as a plugin's, enter its exact name.",
          )}
          reset={overridden ? () => controller.write("project", { disabledSkills: null }) : undefined}
        >
          <TextInput
            key={hidden.length}
            label={t("Name of a skill to hide")}
            value=""
            placeholder="plugin:skill"
            check={(name) => (hidden.includes(name) ? t("This skill is already hidden.") : undefined)}
            save={(name) => save([...hidden, name])}
          />
        </Row>
        {others.map((name) => (
          <Row key={name} id={"skill-" + name} title={name} description={t("Hidden.")}>
            <button
              data-tip
              aria-label={t("Show {name} again", { name })}
              onClick={() => save(hidden.filter((item) => item !== name))}
            >
              <X />
            </button>
          </Row>
        ))}
        {rows.map((group = []) => {
          const [{ names, description }] = group;
          const [name] = names;
          return (
            <Row
              key={names.join("\n")}
              id={"skill-" + name}
              title={name}
              description={
                <>
                  {group.map(place).join(", ")}
                  {description && <span className="skill-about">{description}</span>}
                </>
              }
            >
              <Switch
                label={t("Use {name}", { name })}
                checked={!names.some((item) => hidden.includes(item))}
                onChange={(on) =>
                  save(
                    on
                      ? hidden.filter((item) => !names.includes(item))
                      : [...new Set([...hidden, ...names])],
                  )
                }
              />
            </Row>
          );
        })}
        {shown?.length === 0 && (
          <Row
            id="skills-empty"
            title={t("No skills found")}
            description={t(
              "Skills are folders with a SKILL.md, in .agents/skills or .claude/skills of a project, or in your agents' own folders.",
            )}
          />
        )}
      </Group>
    </>
  );
}
