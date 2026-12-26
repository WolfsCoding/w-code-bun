import { mkdirSync, realpathSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { Provider } from "@w-code/agents";
import { SKILL_PLUGIN } from "@w-code/agents/claudeSetup";
import {
  CODEX_FILE,
  fileText,
  SKILL_FILE,
  skillFileProblem,
  skillProblem,
  type FoundSkill,
  type Skill,
  type SkillDetail,
  type SkillDraft,
} from "@w-code/contracts/skill";
import type { AgentConfigs } from "./agentConfigs";

type Header = Record<string, unknown>;
/** The parts of a skill file. Agents accept a header that is no valid YAML, so its lines count then. */
export function parseSkill(text: string) {
  const [all = "", top = ""] = /^---\r?\n([\s\S]*?)\r?\n---[^\S\n]*(?:\r?\n|$)/.exec(text) ?? [];
  let header: Header = {};
  try {
    const parsed: unknown = Bun.YAML.parse(top);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) header = parsed as Header;
  } catch {
    for (const [, key, , value] of top.matchAll(/^([\w-]+):[^\S\n]*(["']?)(.*?)\2[^\S\n]*$/gm))
      header[key] = value;
  }
  const word = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  return {
    name: word(header.name),
    description: word(header.description),
    header,
    body: text.slice(all.length).replace(/^\r?\n/, ""),
  };
}
/** Keeps Claude from starting a skill by itself. */
const MANUAL = "disable-model-invocation";
function formatSkill(
  { name, description, automatic, body }: Skill & { body: string },
  { [MANUAL]: _, ...rest }: Header,
) {
  const header = { ...rest, name, description, ...(automatic ? {} : { [MANUAL]: true }) };
  return `---\n${Bun.YAML.stringify(header, null, 2).trim()}\n---\n\n${body.trim()}\n`;
}

const record = (value: unknown): Header =>
  value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
/** What Codex reads about a skill besides its SKILL.md. */
async function codexSetup(folder: string) {
  try {
    const setup = record(Bun.YAML.parse(await readFile(join(folder, CODEX_FILE), "utf8")));
    return { setup, policy: record(setup.policy) };
  } catch {
    return { setup: {}, policy: {} as Header };
  }
}
const allows = (policy: Header) => policy.allow_implicit_invocation !== false;
async function setAutomatic(folder: string, automatic: boolean) {
  const { setup, policy } = await codexSetup(folder);
  if (allows(policy) === automatic) return;
  const file = join(folder, CODEX_FILE);
  if (automatic) delete policy.allow_implicit_invocation;
  else policy.allow_implicit_invocation = false;
  const next: Header = { ...setup, policy };
  if (!Object.keys(policy).length) delete next.policy;
  if (Object.keys(next).length) await Bun.write(file, Bun.YAML.stringify(next, null, 2).trim() + "\n");
  else await removeFile(folder, CODEX_FILE);
}
/** Folders go with their last file. */
async function removeFile(folder: string, path: string) {
  await rm(join(folder, path), { force: true });
  for (let up = dirname(path); up !== "."; up = dirname(up)) {
    if ((await readdir(join(folder, up))).length) return;
    await rmdir(join(folder, up));
  }
}

const slug = (name: string) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
const folders = (path: string) =>
  readdir(path)
    // Codex keeps the skills it comes with in a hidden folder.
    .then((names) => names.filter((name) => !name.startsWith(".")).sort())
    .catch((): string[] => []);
const fileOf = (folder: string) => join(folder, SKILL_FILE);
/** The skill in a folder, or nothing when it holds none. */
async function skillIn(folder: string) {
  const text = await readFile(fileOf(folder), "utf8").catch(() => undefined);
  if (text === undefined) return;
  const { description, header, body } = parseSkill(text);
  const automatic = String(header[MANUAL]) !== "true" && allows((await codexSetup(folder)).policy);
  return { text, description, header, body, automatic };
}
/** The files the user keeps next to a SKILL.md, by their path in the folder. */
async function filesIn(folder: string) {
  const own = [SKILL_FILE, CODEX_FILE].map((path) => path.toLowerCase());
  const files = await readdir(folder, { recursive: true, withFileTypes: true });
  return files
    .filter((file) => file.isFile())
    .map((file) => relative(folder, join(file.parentPath, file.name)).replaceAll("\\", "/"))
    .filter((path) => !own.includes(path.toLowerCase()))
    .sort();
}

/**
 * The skills the user has in W Code. `root` is laid out as a plugin of Claude's, and Codex reads the
 * `skills` folder in it. The agents' own folders are only read.
 */
export function skillStore(root: string, configs: AgentConfigs | undefined) {
  mkdirSync(join(root, "skills"), { recursive: true });
  // Codex tells where a skill is without links in the path.
  const plugin = realpathSync.native(root);
  const own = (name: string) => join(plugin, "skills", name);

  async function list(): Promise<Skill[]> {
    const found = await Promise.all(
      (await folders(join(plugin, "skills"))).map(async (name) => {
        const skill = await skillIn(own(name));
        return skill ? [{ name, description: skill.description, automatic: skill.automatic }] : [];
      }),
    );
    return found.flat();
  }
  async function existing(name: unknown) {
    const skill = (await list()).find((item) => item.name === name);
    if (!skill) throw Error("This skill is gone.");
    return own(skill.name);
  }

  async function found() {
    const skills = new Map<string, FoundSkill>();
    for (const agent of ["claude", "codex"] as const satisfies Provider[])
      for (const parent of configs?.[agent].skills ?? [])
        for (const entry of await folders(parent)) {
          const skill = await skillIn(join(parent, entry));
          const name = slug(entry);
          if (!skill || !name) continue;
          // Many keep one skill in the folders of both agents.
          const key = name + "\n" + skill.text;
          const other = skills.get(key);
          if (other) other.agents = [...new Set([...other.agents, agent])];
          else
            skills.set(key, {
              name,
              description: skill.description,
              automatic: skill.automatic,
              agents: [agent],
              folder: join(parent, entry),
            });
        }
    return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  return {
    /** The folder to start an agent with. */
    async folder() {
      await Bun.write(
        join(plugin, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: SKILL_PLUGIN, description: "Skills from W Code" }),
      );
      return plugin;
    },
    list,
    found,
    async read(name: unknown): Promise<SkillDetail> {
      const folder = await existing(name);
      const { description = "", automatic = true, body = "" } = (await skillIn(folder)) ?? {};
      const files = (await filesIn(folder)).map(async (path) => {
        const file = Bun.file(join(folder, path));
        // Read no further than what tells whether it can be shown.
        return { path, text: fileText(await file.slice(0, 512 * 1024 + 1).bytes()) };
      });
      return { name: name as string, description, automatic, body, files: await Promise.all(files) };
    },
    /** Saves a new skill, or the one called `before`. What else its header and folder hold stays. */
    async save(draft: SkillDraft, before?: unknown) {
      const names = (await list()).map(({ name }) => name).filter((name) => name !== before);
      const problem = skillProblem(draft, names);
      if (problem) throw Error(problem.message);
      const { name, description, body, written, removed } = draft;
      const automatic = draft.automatic !== false;
      const from = before === undefined ? undefined : await existing(before);
      const header = from === undefined ? undefined : (await skillIn(from))?.header;
      const files = from === undefined ? [] : await filesIn(from);
      const gone = files.filter((path) => removed.includes(path));
      const kept = files.filter((path) => !gone.includes(path));
      const fresh = written.filter(({ path }) => !kept.includes(path));
      fresh.forEach(({ path }, i) => {
        const others = [...kept, ...fresh.slice(0, i).map((file) => file.path)];
        const problem = skillFileProblem(path, others);
        if (problem) throw Error(`${path}: ${problem}`);
      });

      const folder = own(name);
      if (from && from !== folder) await rename(from, folder);
      for (const path of gone) await removeFile(folder, path);
      for (const { path, content, encoding } of written) {
        const file = join(folder, path);
        await mkdir(dirname(file), { recursive: true });
        const mode = encoding === "utf8" && content.startsWith("#!") ? 0o755 : 0o644;
        await writeFile(file, content, { encoding, mode });
      }
      await setAutomatic(folder, automatic);
      const skill = { name, description: description.trim(), automatic, body };
      await Bun.write(fileOf(folder), formatSkill(skill, header ?? {}));
      return list();
    },
    async remove(name: unknown) {
      await rm(await existing(name), { recursive: true, force: true, maxRetries: 5 });
      return list();
    },
    /** Copies skills the agents have. Only what `found` names, and never over one that is here. */
    async add(wanted: unknown) {
      if (!Array.isArray(wanted)) throw Error("Invalid skills");
      for (const { name, folder } of await found()) {
        if (!wanted.includes(folder)) continue;
        const target = own(name);
        if (await stat(target).catch(() => undefined)) continue;
        const skill = await skillIn(folder);
        if (!skill) continue;
        // A copy that fails halfway must not count as a skill, so its last step names it.
        const draft = own("." + name);
        await rm(draft, { recursive: true, force: true });
        await mkdir(draft);
        await cp(folder, draft, {
          recursive: true,
          dereference: true,
          filter: (path) => !/[\\/]\.git$/.test(path),
        });
        // Codex goes by the name in the file, and Claude by the folder.
        await Bun.write(fileOf(draft), formatSkill({ ...skill, name }, skill.header));
        await setAutomatic(draft, skill.automatic);
        await rename(draft, target);
      }
      return list();
    },
  };
}
