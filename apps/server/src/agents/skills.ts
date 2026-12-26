import { mkdirSync, realpathSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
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
import { setupMethod } from "./setupEffects";

class SkillFileError extends Schema.TaggedError<SkillFileError>()("SkillFileError", {
  operation: Schema.Literals(["list", "read", "write", "remove", "rename", "copy", "create"]),
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message() {
    return `Failed to ${this.operation} skill files at ${this.path}.`;
  }
}

class SkillProblem extends Schema.TaggedError<SkillProblem>()("SkillProblem", {
  field: Schema.Literals(["name", "description", "body", "path", "folders"]),
  message: Schema.String,
}) {}

const fileIO = <A>(operation: SkillFileError["operation"], path: string, run: () => Promise<A>) => {
  const work = Effect.tryPromise({
    try: run,
    catch: (cause) => new SkillFileError({ operation, path, cause }),
  });
  // Node's mutations cannot be cancelled. Let them settle before a draft can be removed or reused.
  return operation === "read" || operation === "list" ? work : Effect.uninterruptible(work);
};
const write = (file: string, content: () => string) =>
  fileIO("write", file, () => Bun.write(file, content()));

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
const codexSetup = Effect.fn("Skills.codexSetup")(function* (folder: string) {
  const file = join(folder, CODEX_FILE);
  const setup = yield* fileIO("read", file, () => readFile(file, "utf8")).pipe(
    Effect.flatMap((text) => Effect.try(() => record(Bun.YAML.parse(text)))),
    Effect.orElseSucceed((): Header => ({})),
  );
  return { setup, policy: record(setup.policy) };
});
const allows = (policy: Header) => policy.allow_implicit_invocation !== false;

/** Folders go with their last file. */
const removeFile = Effect.fn("Skills.removeFile")(function* (folder: string, path: string) {
  const file = join(folder, path);
  yield* fileIO("remove", file, () => rm(file, { force: true }));
  for (let up = dirname(path); up !== "."; up = dirname(up)) {
    const parent = join(folder, up);
    if ((yield* fileIO("list", parent, () => readdir(parent))).length) return;
    yield* fileIO("remove", parent, () => rmdir(parent));
  }
});

const setAutomatic = Effect.fn("Skills.setAutomatic")(function* (folder: string, automatic: boolean) {
  const { setup, policy } = yield* codexSetup(folder);
  if (allows(policy) === automatic) return;
  const file = join(folder, CODEX_FILE);
  if (automatic) delete policy.allow_implicit_invocation;
  else policy.allow_implicit_invocation = false;
  const next: Header = { ...setup, policy };
  if (!Object.keys(policy).length) delete next.policy;
  if (Object.keys(next).length)
    yield* write(file, () => Bun.YAML.stringify(next, null, 2).trim() + "\n");
  else yield* removeFile(folder, CODEX_FILE);
});

const slug = (name: string) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
const folders = Effect.fn("Skills.folders")(function* (path: string) {
  const names = yield* fileIO("list", path, () => readdir(path)).pipe(Effect.orElseSucceed(() => []));
  // Codex keeps the skills it comes with in a hidden folder.
  return names.filter((name) => !name.startsWith(".")).sort();
});
const fileOf = (folder: string) => join(folder, SKILL_FILE);
/** The skill in a folder, or nothing when it holds none. */
const skillIn = Effect.fn("Skills.skillIn")(function* (folder: string) {
  const file = fileOf(folder);
  const text = yield* fileIO("read", file, () => readFile(file, "utf8")).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (text === undefined) return;
  const { description, header, body } = parseSkill(text);
  const automatic = String(header[MANUAL]) !== "true" && allows((yield* codexSetup(folder)).policy);
  return { text, description, header, body, automatic };
});
/** The files the user keeps next to a SKILL.md, by their path in the folder. */
const filesIn = Effect.fn("Skills.filesIn")(function* (folder: string) {
  const own = [SKILL_FILE, CODEX_FILE].map((path) => path.toLowerCase());
  const files = yield* fileIO("list", folder, () =>
    readdir(folder, { recursive: true, withFileTypes: true }),
  );
  return files
    .filter((file) => file.isFile())
    .map((file) => relative(folder, join(file.parentPath, file.name)).replaceAll("\\", "/"))
    .filter((path) => !own.includes(path.toLowerCase()))
    .sort();
});

/**
 * The skills the user has in W Code. `root` is laid out as a plugin of Claude's, and Codex reads the
 * `skills` folder in it. The agents' own folders are only read.
 */
const make = Effect.fn("Skills.open")(function* (root: string, configs: AgentConfigs | undefined) {
  const plugin = yield* Effect.try({
    try: () => {
      mkdirSync(join(root, "skills"), { recursive: true });
      // Codex tells where a skill is without links in the path.
      return realpathSync.native(root);
    },
    catch: (cause) => new SkillFileError({ operation: "create", path: root, cause }),
  });
  const own = (name: string) => join(plugin, "skills", name);

  const list = Effect.fn("Skills.list")(function* () {
    const names = yield* folders(join(plugin, "skills"));
    const found = yield* Effect.forEach(
      names,
      (name) =>
        skillIn(own(name)).pipe(
          Effect.map((skill): Skill[] =>
            skill ? [{ name, description: skill.description, automatic: skill.automatic }] : [],
          ),
        ),
      { concurrency: "unbounded" },
    );
    return found.flat();
  });
  const existing = Effect.fn("Skills.existing")(function* (name: unknown) {
    const skill = (yield* list()).find((item) => item.name === name);
    if (!skill) return yield* new SkillProblem({ field: "name", message: "This skill is gone." });
    return own(skill.name);
  });

  const found = Effect.fn("Skills.found")(function* () {
    const skills = new Map<string, FoundSkill>();
    for (const agent of ["claude", "codex"] as const satisfies Provider[])
      for (const parent of configs?.[agent].skills ?? [])
        for (const entry of yield* folders(parent)) {
          const skill = yield* skillIn(join(parent, entry));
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
  });

  /** The folder to start an agent with. */
  const folder = Effect.fn("Skills.folder")(function* () {
    yield* write(join(plugin, ".claude-plugin", "plugin.json"), () =>
      JSON.stringify({ name: SKILL_PLUGIN, description: "Skills from W Code" }),
    );
    return plugin;
  });

  const read = Effect.fn("Skills.read")(function* (
    name: unknown,
  ): Effect.fn.Return<SkillDetail, SkillProblem | SkillFileError> {
    const folder = yield* existing(name);
    const { description = "", automatic = true, body = "" } = (yield* skillIn(folder)) ?? {};
    const files = yield* Effect.forEach(
      yield* filesIn(folder),
      (path) => {
        const file = join(folder, path);
        // Read no further than what tells whether it can be shown.
        return fileIO("read", file, () =>
          Bun.file(file)
            .slice(0, 512 * 1024 + 1)
            .bytes(),
        ).pipe(Effect.map((bytes) => ({ path, text: fileText(bytes) })));
      },
      { concurrency: "unbounded" },
    );
    return { name: name as string, description, automatic, body, files };
  });

  /** Saves a new skill, or the one called `before`. What else its header and folder hold stays. */
  const save = Effect.fn("Skills.save")(function* (draft: SkillDraft, before?: unknown) {
    const names = (yield* list()).map(({ name }) => name).filter((name) => name !== before);
    const problem = skillProblem(draft, names);
    if (problem) return yield* new SkillProblem(problem);
    const { name, description, body, written, removed } = draft;
    const automatic = draft.automatic !== false;
    const from = before === undefined ? undefined : yield* existing(before);
    const header = from === undefined ? undefined : (yield* skillIn(from))?.header;
    const files = from === undefined ? [] : yield* filesIn(from);
    const gone = files.filter((path) => removed.includes(path));
    const kept = files.filter((path) => !gone.includes(path));
    const fresh = written.filter(({ path }) => !kept.includes(path));
    for (const [i, { path }] of fresh.entries()) {
      const others = [...kept, ...fresh.slice(0, i).map((file) => file.path)];
      const problem = skillFileProblem(path, others);
      if (problem)
        return yield* new SkillProblem({
          field: "path",
          message: `${String(path).slice(0, 200)}: ${problem}`,
        });
    }

    const folder = own(name);
    if (from && from !== folder) yield* fileIO("rename", from, () => rename(from, folder));
    for (const path of gone) yield* removeFile(folder, path);
    for (const { path, content, encoding } of written) {
      const file = join(folder, path);
      yield* fileIO("create", dirname(file), () => mkdir(dirname(file), { recursive: true }));
      const mode = encoding === "utf8" && content.startsWith("#!") ? 0o755 : 0o644;
      yield* fileIO("write", file, () => writeFile(file, content, { encoding, mode }));
    }
    yield* setAutomatic(folder, automatic);
    const skill = { name, description: description.trim(), automatic, body };
    yield* write(fileOf(folder), () => formatSkill(skill, header ?? {}));
    return yield* list();
  });

  const remove = Effect.fn("Skills.remove")(function* (name: unknown) {
    const folder = yield* existing(name);
    yield* fileIO("remove", folder, () => rm(folder, { recursive: true, force: true, maxRetries: 5 }));
    return yield* list();
  });

  /** Copies skills the agents have. Only what `found` names, and never over one that is here. */
  const add = Effect.fn("Skills.add")(function* (wanted: unknown) {
    if (!Array.isArray(wanted))
      return yield* new SkillProblem({ field: "folders", message: "Invalid skills" });
    for (const { name, folder } of yield* found()) {
      if (!wanted.includes(folder)) continue;
      const target = own(name);
      if (yield* fileIO("read", target, () => stat(target)).pipe(Effect.orElseSucceed(() => undefined)))
        continue;
      const skill = yield* skillIn(folder);
      if (!skill) continue;
      // A copy that fails halfway must not count as a skill, so its last step names it.
      const draft = own("." + name);
      const clean = fileIO("remove", draft, () => rm(draft, { recursive: true, force: true }));
      yield* clean;
      yield* Effect.acquireUseRelease(
        fileIO("create", draft, () => mkdir(draft)),
        () =>
          Effect.gen(function* () {
            yield* fileIO("copy", folder, () =>
              cp(folder, draft, {
                recursive: true,
                dereference: true,
                filter: (path) => !/[\\/]\.git$/.test(path),
              }),
            );
            // Codex goes by the name in the file, and Claude by the folder.
            yield* write(fileOf(draft), () => formatSkill({ ...skill, name }, skill.header));
            yield* setAutomatic(draft, skill.automatic);
            yield* fileIO("rename", draft, () => rename(draft, target));
          }),
        (_, exit) => (exit._tag === "Failure" ? Effect.ignore(clean) : Effect.void),
      );
    }
    return yield* list();
  });
  return { folder, list, found, read, save, remove, add };
});

export const skillPublicError = (error: unknown) =>
  error instanceof SkillFileError ? error.cause : error;

/** Promise boundary for the server and provider callbacks. */
export function skillStore(root: string, configs: AgentConfigs | undefined) {
  const boundary = { error: skillPublicError };
  const skills = Effect.runSync(make(root, configs).pipe(Effect.mapError(boundary.error)));
  return {
    folder: setupMethod(skills.folder, boundary),
    list: setupMethod(skills.list),
    found: setupMethod(skills.found),
    read: setupMethod(skills.read, boundary),
    save: setupMethod(skills.save, boundary),
    remove: setupMethod(skills.remove, boundary),
    add: setupMethod(skills.add, boundary),
  };
}
