import type { Provider } from "@w-code/agents";
import * as Schema from "effect/Schema";
import { HyphenatedName, NonBlankString } from "./baseSchemas";

/**
 * A skill the user has in W Code. Every agent that takes skills gets it, by this name. One that is
 * not `automatic` runs only when the user types its command.
 */
export type Skill = { name: string; description: string; automatic: boolean };
/** A file next to the SKILL.md. Without `text` it is too large or no text, and cannot be shown. */
export type SkillFile = { path: string; text?: string };
export type SkillDetail = Skill & { body: string; files: SkillFile[] };
export type SkillWrite = { path: string; content: string; encoding: "utf8" | "base64" };
/** Files that are neither written nor removed stay as they are. */
export type SkillDraft = Skill & { body: string; written: SkillWrite[]; removed: string[] };
/** One in the agents' own folders, which W Code only reads. */
export type FoundSkill = Skill & { agents: Provider[]; folder: string };

export type SkillMethods = {
  skills: () => Skill[];
  readSkill: (name: string) => SkillDetail;
  /** Adds a skill, or changes the one called `before`. */
  saveSkill: (skill: SkillDraft, before?: string) => Skill[];
  removeSkill: (name: string) => Skill[];
  findSkills: () => FoundSkill[];
  /** Copies found skills by their folder. */
  addSkills: (folders: string[]) => Skill[];
};

/** The files W Code writes itself. The second one tells Codex whether it may start the skill. */
export const SKILL_FILE = "SKILL.md";
export const CODEX_FILE = "agents/openai.yaml";

// Typed after "/", these never reach the agent as a skill.
const taken = [
  ...["actions", "attach", "clear", "compact", "fork"],
  ...["goal", "model", "permissions", "side"],
];
const isName = Schema.is(HyphenatedName);
const isNonBlank = Schema.is(NonBlankString);

/** Why a skill cannot be saved. `names` are the other ones. */
export function skillProblem(
  { name, description, body }: Pick<SkillDraft, "name" | "description" | "body">,
  names: string[],
): { field: "name" | "description" | "body"; message: string } | undefined {
  if (!isName(name))
    return {
      field: "name",
      message: "Use up to 64 lowercase letters and digits, with single hyphens between words.",
    };
  if (taken.includes(name))
    return { field: "name", message: "W Code has a command with this name. Choose another one." };
  if (names.includes(name))
    return { field: "name", message: "There is already a skill with this name." };
  if (!isNonBlank(description))
    return { field: "description", message: "Say when agents should use this skill." };
  if (description.length > 1024) return { field: "description", message: "Use up to 1024 characters." };
  if (!isNonBlank(body)) return { field: "body", message: "Write what agents should do." };
}

/** What a file holds when it is short enough and text, so that it can be edited. */
export function fileText(bytes: Uint8Array): string | undefined {
  if (bytes.length > 512 * 1024 || bytes.includes(0)) return;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return;
  }
}

// Names that Windows cannot store would keep the skill from other computers.
const fits = (part: string) =>
  /^[^<>:"\\|?*\p{Cc}]*[^<>:"\\|?*\p{Cc}. ]$/u.test(part) &&
  !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part);
const isSkillPath = Schema.is(
  Schema.String.check(
    Schema.isMaxLength(200),
    Schema.makeFilter((path) => path.split("/").every(fits)),
  ),
);

/** Why a skill cannot hold a file at `path`, which is relative to its folder. */
export function skillFileProblem(path: unknown, others: string[]): string | undefined {
  if (!isSkillPath(path)) return "Enter a name such as scripts/check.sh.";
  const name = path.toLowerCase();
  if ([SKILL_FILE, CODEX_FILE].some((own) => own.toLowerCase() === name))
    return "W Code writes this file itself.";
  for (const other of others.map((item) => item.toLowerCase()))
    if (other === name || other.startsWith(name + "/") || name.startsWith(other + "/"))
      return "There is already a file with this name.";
}
