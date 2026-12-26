import { useEffect, useState } from "react";
import { Check, Pencil, Plus, Trash2 } from "@w-code/icons";
import { providerNames } from "@w-code/agents/providers";
import type { FoundSkill, Skill, SkillDetail } from "@w-code/contracts/skill";
import { t } from "../i18n";
import { call } from "../app/api";
import { Logo } from "../chat/Controls";
import { ConfirmDialog } from "../ui/dialogs";
import { Group, Row } from "./Controls";
import type { SettingsController } from "./preferences";
import { SkillDialog } from "./SkillDialog";

const about = (text: string) => text && <span className="skill-about">{text}</span>;

export function Skills({ controller }: { controller: SettingsController }) {
  const [skills, setSkills] = useState<Skill[]>();
  const [found, setFound] = useState<FoundSkill[]>([]);
  const [failure, setFailure] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, edit] = useState<{ skill?: SkillDetail }>();
  const [removing, remove] = useState<string>();
  const fail = (error: Error) => setFailure(error.message);
  useEffect(() => {
    let active = true;
    Promise.all([call("skills"), call("findSkills")]).then(
      ([own, others]) => {
        if (!active) return;
        setSkills(own);
        setFound(others);
      },
      (error: Error) => active && fail(error),
    );
    return () => {
      active = false;
    };
  }, []);
  const names = skills?.map(({ name }) => name) ?? [];
  const fresh = found.filter(({ name }) => !names.includes(name));
  async function add(items: FoundSkill[]) {
    setFailure("");
    setAdding(true);
    try {
      setSkills(
        await call(
          "addSkills",
          items.map(({ folder }) => folder),
        ),
      );
    } catch (error) {
      fail(error as Error);
    } finally {
      setAdding(false);
    }
  }
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <Group
        title={t("Skills")}
        description={t(
          "Instructions for certain kinds of tasks. Codex and Claude Code get every skill in this list, and the ones a project keeps in its own folder.",
        )}
        action={
          <button
            id="pref-skill-add"
            className="pref-action"
            disabled={!skills}
            onClick={() => edit({})}
          >
            <Plus />
            {t("New skill…")}
          </button>
        }
      >
        {skills?.map(({ name, description }) => (
          <Row key={name} id={"skill-" + name} title={name} description={about(description)}>
            <button
              data-tip
              aria-label={t("Edit {name}", { name })}
              onClick={() => {
                setFailure("");
                call("readSkill", name).then((skill) => edit({ skill }), fail);
              }}
            >
              <Pencil />
            </button>
            <button data-tip aria-label={t("Remove {name}", { name })} onClick={() => remove(name)}>
              <Trash2 />
            </button>
          </Row>
        ))}
        {!skills?.length && (
          <Row
            id="skills-empty"
            title={t("No skills")}
            description={t("Write one, or add one of those your agents have.")}
          />
        )}
      </Group>
      {found.length > 0 && (
        <Group
          title={t("Found in your agents")}
          description={t(
            "Skills in your agents' own folders. W Code's agents only get the ones you add. Adding makes a copy, and their files stay as they are.",
          )}
          action={
            fresh.length > 1 && (
              <button className="pref-action" disabled={adding} onClick={() => void add(fresh)}>
                <Plus />
                {t("Add all")}
              </button>
            )
          }
        >
          {found.map((skill) => {
            const { name, description, agents, folder } = skill;
            return (
              <Row
                key={folder}
                id={"found-skill-" + name}
                title={name}
                mark={
                  <span
                    className="skill-from"
                    data-tip={agents.map((id) => providerNames[id]).join(", ")}
                  >
                    {agents.map((id) => (
                      <Logo key={id} id={id} />
                    ))}
                  </span>
                }
                description={about(description)}
              >
                {names.includes(name) ? (
                  <small className="mcp-added">
                    <Check />
                    {t("Added")}
                  </small>
                ) : (
                  <button
                    className="pref-action"
                    aria-label={t("Add {name}", { name })}
                    disabled={adding}
                    onClick={() => void add([skill])}
                  >
                    <Plus />
                    {t("Add")}
                  </button>
                )}
              </Row>
            );
          })}
        </Group>
      )}
      {editing && (
        <SkillDialog
          controller={controller}
          skill={editing.skill}
          taken={names.filter((name) => name !== editing.skill?.name)}
          save={async (draft) => {
            setSkills(await call("saveSkill", draft, editing.skill?.name));
          }}
          close={() => edit(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          dialog={{
            title: t("Remove {name}?", { name: removing }),
            description: t("Agents stop getting it, and its files in W Code are deleted."),
            confirmLabel: t("Remove skill"),
            destructive: true,
            onConfirm: async () => setSkills(await call("removeSkill", removing)),
          }}
          close={() => remove(undefined)}
        />
      )}
    </>
  );
}
