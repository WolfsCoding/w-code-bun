// Copies the projects and threads of T3 Code on this computer into a W Code profile. T3 Code keeps
// everything. Close W Code first:
//   bun apps/server/scripts/import-t3/index.ts [--from <T3 userdata>] [--profile <W Code profile>]
// A second run brings over what is new in T3 Code. Threads that went on in W Code stay as they are.
import { Database } from "bun:sqlite";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { Attachment, Thread } from "@w-code/contracts";
import { fileName } from "@w-code/contracts/attachments";
import { parseProjectActions, parseProjectIcon } from "@w-code/contracts/project";
import { lockDatabase, openDatabase } from "../../src/index";
import { frameStore } from "../../src/pages/frames";
import { ensureFolder } from "../../src/projects/newProject";
import { projectStore } from "../../src/projects/projects";
import { forgetTurns } from "../../src/threads/history";
import { stepStore } from "../../src/threads/threadRows";
import { idOf, ownRuns, providerOf, threadOf, turnOf } from "./convert";
import type { Item, Run, ThreadRecord } from "./convert";

const { values } = parseArgs({
  options: {
    from: { type: "string", default: join(homedir(), ".t3", "userdata") },
    profile: { type: "string", default: join(homedir(), ".w-code-bun") },
    claude: { type: "string", default: join(homedir(), ".claude") },
    codex: { type: "string", default: join(homedir(), ".codex") },
  },
});
const { from, profile } = values;
const database = join(profile, "state.sqlite");
const unlock = lockDatabase(database);
const t3 = new Database(join(from, "statev2.sqlite"), { readonly: true });
// T3 Code may be running. All of this reads one moment of it.
t3.run("BEGIN");
const payloads = <T>(sql: string, ...values: string[]) =>
  t3
    .query<{ payload: string }, string[]>(sql)
    .all(...values)
    .map(({ payload }): T => JSON.parse(payload));

const db = openDatabase(database);
const backup = join(profile, `state.before-t3-import-${Date.now()}.sqlite`);
db.run("VACUUM INTO ?", [backup]);
const store = projectStore(db);
const steps = stepStore(db);
frameStore(db);

const records = payloads<ThreadRecord & { projectId: string; worktreePath: string | null }>(
  "SELECT payload_json AS payload FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL",
);
const titles = new Map(records.map(({ id, title }) => [id, title]));
const scratch = join(profile, "scratch");
const oldScratch = join(dirname(from), "scratch");

/** W Code's project for each one of T3 Code's. */
const projects = new Map<string, string>();
const missing: string[] = [];
for (const row of t3
  .query<
    {
      id: string;
      title: string;
      root: string;
      scripts: string;
      icon: string | null;
      pinned: string | null;
      archived: string | null;
    },
    []
  >(
    `SELECT project_id AS id,title,workspace_root AS root,scripts_json AS scripts,project_icon_json AS icon,
      pinned_at AS pinned,archived_at AS archived FROM projection_projects ORDER BY created_at`,
  )
  .all()) {
  if (!records.some(({ projectId }) => projectId === row.id)) continue;
  if (row.root === oldScratch) {
    const known = store.find(scratch);
    const { id } = known ?? store.add(ensureFolder(scratch));
    if (!known)
      store.update(id, {
        name: "No project",
        icon: { kind: "glyph", name: "message-square", color: "gray" },
      });
    projects.set(row.id, id);
    continue;
  }
  if (!existsSync(row.root)) {
    missing.push(row.root);
    continue;
  }
  const { id, icon, actions } = store.add(row.root);
  const scripts: Record<string, unknown>[] = JSON.parse(row.scripts);
  store.update(id, {
    name: row.title,
    ...(!icon && { icon: parseProjectIcon(JSON.parse(row.icon ?? "null")) }),
    ...(!actions && scripts.length && { actions: parseProjectActions(scripts) }),
    ...(row.pinned && { pinned: true }),
    ...(row.archived && { archived: true }),
  });
  projects.set(row.id, id);
}

const files = new Map(
  readdirSync(join(from, "attachments")).map((name) => [name.replace(/\.[^.]+$/, ""), name]),
);
const attached = new Map<string, Attachment>();
for (const { attachments = [] } of payloads<Item>(
  `SELECT payload_json AS payload FROM orchestration_v2_projection_turn_items
    WHERE type='user_message' AND json_array_length(payload_json,'$.attachments')>0`,
))
  for (const { id, name, mimeType } of attachments) {
    const source = files.get(id);
    if (!source || attached.has(id)) continue;
    const folder = join(profile, "attachments", idOf("file:" + id));
    const file = join(folder, fileName(name));
    mkdirSync(folder, { recursive: true });
    copyFileSync(join(from, "attachments", source), file);
    const picture = mimeType.startsWith("image/")
      ? await new Bun.Image(file)
          .resize(160, 160, { fit: "inside", withoutEnlargement: true })
          .webp({ quality: 90 })
          .dataurl()
          .catch(() => undefined)
      : undefined;
    attached.set(id, { name, file, size: statSync(file).size, ...(picture && { image: picture }) });
  }

const codexSessions = new Set(
  [...new Bun.Glob("**/*.{jsonl,jsonl.zst}").scanSync(join(values.codex, "sessions"))].map((path) =>
    path.replace(/\.jsonl(\.zst)?$/, "").slice(-36),
  ),
);
const claudeSession = (folder: string, id: string) =>
  join(values.claude, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"), id + ".jsonl");
/** The conversation the CLI still has for a thread that works in `folder`. It goes along to `moved`. */
function sessionOf(record: ThreadRecord, folder: string, moved: string) {
  const [native] = payloads<{
    driver: string;
    nativeThreadRef: { nativeId: string } | null;
    contextUsage: { usedTokens: number; maxTokens?: number } | null;
  }>(
    `SELECT p.payload_json AS payload FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id=t.active_provider_thread_id
      WHERE t.thread_id=?`,
    record.id,
  );
  const usage = native?.contextUsage;
  const context = usage
    ? { used: usage.usedTokens, ...(usage.maxTokens && { window: usage.maxTokens }) }
    : undefined;
  const id = native?.nativeThreadRef?.nativeId;
  if (!id || native.driver !== record.modelSelection.instanceId) return { context };
  if (providerOf(record.modelSelection) === "codex")
    return { context, sessionId: codexSessions.has(id) ? id : undefined };
  const saved = claudeSession(folder, id);
  if (!existsSync(saved)) return { context };
  const wanted = claudeSession(moved, id);
  if (!existsSync(wanted)) {
    mkdirSync(dirname(wanted), { recursive: true });
    copyFileSync(saved, wanted);
  }
  return { context, sessionId: id };
}

const known = new Map(store.read().threads.map((thread) => [thread.id, thread]));
const saveTurn = db.query(`INSERT INTO turns(scope,thread,id,provider,access,userText,started,status,
  session,coverage,pending) VALUES(?,?,?,?,?,?,?,?,?,?,0)`);
const savePatches = db.query("INSERT OR REPLACE INTO turnPatches VALUES(?,?,?,?,?)");
const saveFrame = db.query("INSERT OR REPLACE INTO frames VALUES(?,?,?,NULL)");
const coverage = "Imported from T3 Code. It has the agent's edits and nothing to restore.";
const count = { imported: 0, turns: 0, steps: 0, sessions: 0, kept: 0, unplaced: 0 };
const imported: Thread[] = [];

db.transaction(() => {
  for (const record of records) {
    const project = projects.get(record.projectId);
    if (!project) {
      count.unplaced++;
      continue;
    }
    const root = store.find(project)!.root;
    const { worktreePath } = record;
    let worktree = worktreePath ?? undefined;
    if (worktreePath && dirname(worktreePath) === oldScratch) {
      worktree = join(scratch, basename(worktreePath));
      if (existsSync(worktreePath)) cpSync(worktreePath, worktree, { recursive: true, force: false });
    }

    const byRun = Map.groupBy(
      payloads<Item>(
        `SELECT payload_json AS payload FROM orchestration_v2_projection_turn_items
          WHERE thread_id=? ORDER BY ordinal`,
        record.id,
      ),
      ({ runId }) => runId,
    );
    const runs = payloads<Run>(
      `SELECT payload_json AS payload FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal`,
      record.id,
    ).map((run): [Run, Item[]] => [run, byRun.get(run.id) ?? []]);
    const turns = [...ownRuns(record, byRun.get(null) ?? []), ...runs].flatMap(
      ([run, items]) =>
        turnOf(run, items, {
          titleOf: (id) => titles.get(id),
          attach: ({ id }) => attached.get(id),
        }) ?? [],
    );

    const id = idOf(record.id);
    const mine = new Set(turns.map((turn) => turn.id));
    if (known.get(id)?.messages.some(({ turnId }) => turnId && !mine.has(turnId))) {
      count.kept++;
      continue;
    }
    const session = sessionOf(record, worktreePath ?? root, worktree ?? root);
    const thread = threadOf(record, turns, { project, ...(worktree && { worktree }) }, session);
    const scope = store.scope(worktree ?? root);
    forgetTurns(db, scope, id);
    for (const { patches, frames, messages, ...turn } of turns) {
      saveTurn.run(
        ...[scope, id, turn.id, thread.provider, thread.access, turn.userText, turn.started],
        ...[turn.status, session.sessionId ?? null, coverage],
      );
      for (const { step, files } of patches)
        savePatches.run(scope, id, turn.id, step, JSON.stringify(files));
      for (const frame of frames) saveFrame.run(frame.id, id, frame.html);
      for (const message of messages) count.steps += message.steps?.length ?? 0;
    }
    imported.push(steps.setApart(thread));
    count.imported++;
    count.turns += turns.length;
    if (session.sessionId) count.sessions++;
  }
  const own = new Set(imported.map(({ id }) => id));
  const state = store.read();
  imported.sort((a, b) => b.updated - a.updated);
  state.threads = [...imported, ...state.threads.filter(({ id }) => !own.has(id))];
  store.write(state, [...new Set(projects.values())]);
})();
db.run("PRAGMA wal_checkpoint(TRUNCATE)");
db.close();
t3.close();
unlock();

console.log(
  `Imported ${count.imported} threads with ${count.turns} turns and ${count.steps} tool calls into ${projects.size} projects.`,
);
console.log(
  `${count.sessions} of them go on in their Claude or Codex session. The others send their history along.`,
);
if (count.kept) console.log(`${count.kept} threads went on in W Code and were left as they are.`);
if (count.unplaced)
  console.log(`${count.unplaced} threads have no project folder: ${missing.join(", ")}`);
console.log("The profile as it was before: " + backup);
