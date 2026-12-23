import { discoverModels } from "../agents/catalog";
import { createReplies } from "./agentReplies";
import { Database } from "bun:sqlite";
import { createConnect, type WindowDirectory } from "../connect";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import { Workspace } from "../workspace";
import { fetchRemote, resolveWorktree, worktrees } from "../workspace/worktrees";
import { issueMethods } from "../issues";
import { terminalServer, profiles } from "./terminal";
import { keepAwake } from "./awake";
import { preferenceStore } from "./preferences";
import { resolvePreferences } from "../preferences";
import { existingFolder, projectStore } from "./projects";
import { browseFolders, cloneRepository, createRepository, ensureFolder, fullPath } from "./newProject";
import { findFavicon, imageUrl } from "./projectImage";
import { parseProjectActions, parseProjectIcon } from "../protocol/project";
import { findRepository, github, publishRepository, sourceControl } from "../github";
import { createPull, pulls, pull, pullDraft, pullFiles } from "../pulls";
import { availableProviders, runAgent } from "../agents";
import { cachedLimits, readLimits, redeemReset } from "../agents/limits";
import { modelPrices } from "./prices";
import { generateText, TextError } from "../agents/textGeneration";
import { cleanCommit, cleanTitle, commitPrompt, PATCH_LIMIT, titlePrompt } from "../agents/textPrompts";
import { textWriter } from "./texts";
import { usageLedger } from "./usage";
import { mcpStore, noSecrets, type McpSecrets } from "./mcp";
import { lastEvent, scheduledTasks, type TaskClock } from "./tasks";
import { isRunAccess } from "../agents/access";
import type {
  ActiveTurn,
  AddedProject,
  Job,
  Methods,
  Project,
  SteerMessage,
  Thread,
  WireEvent,
  WorkspaceMethods,
} from "../protocol";
import { secretFiles } from "./secrets";
import { forgetTurns, history } from "./history";
import { changes, snapshot } from "./checkpoints";
import { liveSockets } from "./live";
import { stateSync, UnknownPage } from "./sync";
import { threadMoves } from "../remote/move";
import { createRemote, type RemoteOptions } from "../remote";
import type { AlertEvent } from "../remote/alerts";
import { announceHost } from "../remote/control";
import { protocolHeader, socketToken, type SocketData } from "../remote/gateway";
import { localOnly } from "../remote/policy";
import type { Device } from "../remote/types";

export type HostOptions = {
  connect?: {
    directory?: WindowDirectory;
    ports?: string;
    account?: import("../connect/account").AccountSource;
  };
  terminal?: boolean;
  /** Lets paired devices in, once the user turns that on. Only for the built-in workbench. */
  remote?: RemoteOptions;
  /** A folder to add to the project list and report as the project to start in. */
  root?: string;
  assets: string;
  database: string;
  /** Whether the page draws the window controls. Read again on each load. */
  windows?: boolean;
  revealEntry?: (absolutePath: string) => void;
  /** Names a custom frontend. It keeps its own project list, threads and preferences. */
  frontend?: string;
  /**
   * The native folder dialog. With one, a custom frontend cannot add a folder by typing its path,
   * and no frontend can attach one that way.
   * startIn is the folder it begins in, or empty for the default.
   */
  chooseFolder?: (startIn: string) => Promise<string | undefined>;
  openFrontend?: (root: string) => Promise<boolean>;
  openBuiltin?: () => boolean;
  /**
   * A build folder the shell can show in place of `assets`, on the same projects, threads and
   * agents. The shell asks for trust before `current` changes and then loads the window again.
   */
  customFrontend?: {
    readonly saved?: string;
    readonly current?: string;
    choose: () => Promise<boolean>;
    restore: () => void;
  };
  setTitle?: (title: string) => void;
  run?: typeof runAgent;
  /** Reads provider limits. A host with its own `run` reads none unless it passes this. */
  limits?: typeof readLimits;
  /** Uses a banked reset. A host with its own `run` uses none unless it passes this. */
  redeem?: typeof redeemReset;
  /** Reads model prices. A host with its own `run` knows none unless it passes this. */
  prices?: ReturnType<typeof modelPrices>;
  /** Where the secrets of MCP servers are kept. Without it none can be saved. */
  mcpSecrets?: McpSecrets;
  /** Writes titles and commit messages. A host with its own `run` calls no model for them unless it passes this. */
  generate?: typeof generateText;
  /** The clock scheduled tasks run by. The system clock unless a test passes its own. */
  clock?: TaskClock;
};

/** Who made a call: the page, when it told, and the device when it came through the gateway. */
type Caller = { page?: string; device?: Device };
const pageOf = (req: Request) => (new URL(req.url).searchParams.get("page") ?? "").slice(0, 64);

export function assetPath(dir: string, path: string) {
  const resolved = realpathSync(join(dir, path));
  const rel = relative(dir, resolved);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || !statSync(resolved).isFile())
    throw Error("Invalid asset");
  return resolved;
}

// Adapted from unavailableHtml in T3 Code. The window's own menu restores the bundled workbench.
function unavailableFrontend(directory: string) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Custom frontend unavailable</title>
<style>
  :root { color-scheme: light dark; font: 14px/1.5 "Segoe UI", system-ui, sans-serif }
  body { min-height: 100vh; margin: 0; display: grid; place-items: center }
  main { max-width: 480px; padding: 24px }
  h1 { margin: 0; font-size: 18px; font-weight: 600 }
  code { overflow-wrap: anywhere }
</style>
<main>
  <h1>Custom frontend unavailable</h1>
  <p>There is no index.html in this folder. The window reloads when a build puts one there.</p>
  <p><code>${Bun.escapeHTML(directory)}</code></p>
  <p>To go back, choose <b>View → Restore Bundled Frontend</b>.</p>
  <a href="/">Try again</a>
</main></html>`,
    {
      status: 503,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

export class ProfileInUse extends Error {
  constructor() {
    super("W Code Bun is already running with this profile. Use the window that is open.");
  }
}
// Every host loads and saves the rows of all projects, so one process works on a database at
// a time. The operating system drops the lock when that process ends, however it ends.
const locks = new Map<string, { file: Database; hosts: number }>();
export function lockDatabase(database: string) {
  let lock = locks.get(database);
  if (!lock) {
    const file = new Database(database + ".lock", { create: true });
    try {
      file.run("BEGIN EXCLUSIVE");
    } catch {
      file.close();
      throw new ProfileInUse();
    }
    locks.set(database, (lock = { file, hosts: 0 }));
  }
  const held = lock;
  held.hosts++;
  return () => {
    if (--held.hosts) return;
    locks.delete(database);
    held.file.close();
  };
}

export function startHost(options: HostOptions) {
  const assets = realpathSync(options.assets);
  assetPath(assets, "index.html");
  const unlock = lockDatabase(options.database);
  const db = new Database(options.database, { create: true });
  const store = projectStore(db, options.frontend);
  const preferences = preferenceStore(db, store.scope, options.frontend);
  const ledger = usageLedger(db, options.frontend);
  const secrets = secretFiles(join(dirname(options.database), "secrets"));
  const limitsStop = new AbortController();
  // Each read starts the CLIs. A minute covers the app start, the dialog and its tabs.
  const limits = cachedLimits(
    () => (options.limits ?? (options.run ? async () => [] : readLimits))(limitsStop.signal),
    60000,
  );
  const noReset = async () => {
    throw Error("This window cannot use a reset.");
  };
  const redeem = options.redeem ?? (options.run ? noReset : redeemReset);
  const prices = options.prices ?? (options.run ? async () => ({}) : modelPrices());
  const noText = async () => {
    throw new TextError("This window cannot write text.");
  };
  const texts = textWriter(options.generate ?? (options.run ? noText : generateText), (call, usage) => {
    if (stopping) return;
    try {
      ledger.recordText({ ...call, time: Date.now() }, usage);
    } catch (error) {
      console.error("Could not record a text's usage.", error);
    }
  });
  const builtin = options.frontend === undefined;
  // A custom frontend works in the folders it was given and cannot look for others.
  function requireBuiltin() {
    if (!builtin) throw Error("This requires the built-in workbench.");
  }
  const newProjectsFolder = resolve(dirname(options.database), "projects");
  const scratch = builtin
    ? join(realpathSync.native(resolve(dirname(options.database))), "scratch")
    : undefined;
  // A server runs a command on this computer, so only the built-in Settings can name one.
  const mcp =
    options.frontend === undefined
      ? mcpStore(db, options.mcpSecrets ?? noSecrets, (id) => !!store.find(id))
      : undefined;
  function mcpServers() {
    if (!mcp) throw Error("MCP servers require the built-in workbench.");
    return mcp;
  }
  // Worktree threads live in the built-in workbench's project list.
  const worktreeSupport = options.frontend === undefined;
  db.run(
    "CREATE TABLE IF NOT EXISTS worktreeLinks(root TEXT PRIMARY KEY, source TEXT NOT NULL, thread TEXT NOT NULL, draft TEXT)",
  );
  const worktreeOrigin = db.query<{ source: string }, [string]>(
    "SELECT source FROM worktreeLinks WHERE root=?",
  );
  const linkedCheckouts = db.query<{ root: string }, [string, string]>(
    "SELECT root FROM worktreeLinks WHERE source=? AND thread=?",
  );
  // Only offer the last saved user request. Never serialize a thread, title, provider output,
  // draft, attachment, or recovery data. Restrict eligible requests to short, plain prose.
  function worktreeContext(thread?: string) {
    if (!thread || typeof thread !== "string") return;
    const state = store.read();
    if (state.current !== thread) return;
    const source = state.threads.find((item) => item.id === thread);
    const text = source?.messages.findLast((message) => message.role === "user")?.text;
    if (
      !text ||
      text.length > 500 ||
      !/^[\p{L} ,.!?'’\-]+$/u.test(text) ||
      /[\p{L}\-]{20}|password|passphrase|passcode|secret|token|key|auth|bearer|session|credential|cookie|login|private|mnemonic|seed phrase|one.time|pin\b/iu.test(
        text,
      ) ||
      state.threads.some((item) => item.sessionId && text.includes(item.sessionId))
    )
      return;
    return { thread, text };
  }
  let stopping: Promise<void> | undefined;
  function requireOpen() {
    if (stopping) throw Error("Workspace closed");
  }

  // A checkout is one folder agents and editors work in: a project folder or one of its Git
  // worktrees. Each has its own files, turn journal and locks, so projects never wait on each other.
  function openCheckout(root: string) {
    let identity;
    try {
      if (realpathSync(root) !== root) throw Error();
      identity = statSync(root, { bigint: true });
    } catch {
      throw Error("Project folder is unavailable: " + root);
    }
    const workspace = new Workspace(root);
    const journal = history(db, store.scope(root), workspace);
    return {
      root,
      workspace,
      journal,
      recovered: journal.recoverCheckpoints(root),
      issues: issueMethods(root),
      search: undefined as AbortController | undefined,
      validate() {
        const current = statSync(root, { bigint: true });
        if (
          !current.isDirectory() ||
          current.dev !== identity.dev ||
          current.ino !== identity.ino ||
          realpathSync(root) !== root
        )
          throw Error("Workspace directory changed. Reopen the project.");
      },
    };
  }
  type Checkout = ReturnType<typeof openCheckout>;
  const checkouts = new Map<string, Checkout>();
  // Worktree roots this host has verified, with the project each belongs to.
  const worktreeOwners = new Map<string, string>();
  const owner = (root: string) =>
    store.open().some((project) => project.id === root) ? root : worktreeOwners.get(root);
  function mount(root: string) {
    let checkout = checkouts.get(root);
    if (!checkout) checkouts.set(root, (checkout = openCheckout(root)));
    return checkout;
  }
  async function checkout(root: unknown) {
    if (typeof root !== "string" || !isAbsolute(root)) throw Error("Unknown workspace");
    if (!owner(root)) {
      // A thread saved in an earlier session names its worktree. Ask Git before trusting it.
      const verified = await Promise.all(
        (worktreeSupport ? store.open() : []).map((project) =>
          resolveWorktree(project.root, { kind: "open", path: root }).then(
            (path) => path === root && project.id,
            () => false as const,
          ),
        ),
      );
      const project = verified.find(Boolean);
      requireOpen();
      if (!project) throw Error("Unknown workspace");
      worktreeOwners.set(root, project);
    }
    return mount(root);
  }
  const rootOf = (thread: Thread) => thread.worktree ?? store.find(thread.project)?.root;
  // Mounts the checkouts of these projects' threads and merges what their journals recorded
  // since the threads were last saved. A missing folder keeps its threads listed.
  async function restore(projects: Project[], threads: Thread[]) {
    // A scheduled run's thread is the host's to hand over until a saved state holds it.
    threads.unshift(...tasks.unsaved(projects));
    const owners = new Map<string, Pick<Thread, "project" | "worktree">>(
      projects.map((project) => [project.root, { project: project.id }]),
    );
    for (const thread of threads)
      if (thread.worktree)
        owners.set(thread.worktree, { project: thread.project, worktree: thread.worktree });
    const activeTurns: ActiveTurn[] = [];
    for (const [root, belongs] of owners) {
      let at: Checkout;
      try {
        at = await checkout(root);
      } catch {
        requireOpen();
        continue;
      }
      await at.recovered;
      requireOpen();
      const mine = threads.filter((thread) => rootOf(thread) === root);
      const known = new Set(mine);
      threads.unshift(...at.journal.recover(mine, belongs).filter((thread) => !known.has(thread)));
      activeTurns.push(...at.journal.activeTurns().map((turn) => ({ ...turn, workspace: root })));
    }
    return activeTurns;
  }
  let startProject = options.root === undefined ? undefined : store.add(options.root).id;

  const replies = new Map<string, ReturnType<typeof createReplies>>();
  const writers = new Set<(event: WireEvent) => void>();
  type Running = {
    stop: AbortController;
    root: string;
    /** Present while the provider reads further messages for this turn. */
    steer?: (message: SteerMessage) => boolean;
  };
  const jobs = new Map<string, Running>();
  let releaseAwake: (() => void) | undefined;
  function syncAwake() {
    const wanted = !stopping && jobs.size > 0 && resolvePreferences(preferences.read()).keepAwake;
    if (wanted) releaseAwake ??= keepAwake();
    else {
      releaseAwake?.();
      releaseAwake = undefined;
    }
  }
  // Routes were saved per project folder when each folder had its own host.
  const connectKey = options.frontend ?? "workbench";
  if (store.migrated.length && db.query("SELECT 1 FROM sqlite_master WHERE name='connect_routes'").get())
    for (const root of store.migrated)
      db.run(
        "INSERT OR IGNORE INTO connect_routes SELECT ?,route,data FROM connect_routes WHERE workspace=?",
        [connectKey, root],
      );
  const connections =
    options.connect &&
    createConnect(db, connectKey, {
      ...options.connect,
      activity: () => jobs.size,
    });
  const accountOrigin = options.connect?.account?.origin;
  const token = crypto.randomUUID();
  const catalog = new Map<string, ReturnType<typeof discoverModels>>();
  const terminals = terminalServer((root) => checkouts.has(root), token);
  // Several pages of the built-in workbench can work on its state at once.
  const sync = builtin
    ? stateSync(store, () =>
        [...checkouts.values()].flatMap((at) =>
          at.journal.activeTurns().map((turn) => ({ ...turn, workspace: at.root })),
        ),
      )
    : undefined;
  const websocket = liveSockets(sync, terminals.websocket);
  const preferenceSnapshot = () => ({
    device: preferences.read().device,
    projects: Object.fromEntries(
      store.list().map((project) => [project.id, preferences.read(project.root).project]),
    ),
  });
  const settingsAt = (at: Checkout) =>
    resolvePreferences(preferences.read(store.find(owner(at.root) ?? "")?.root));
  const scoped: {
    [M in keyof WorkspaceMethods]: (
      at: Checkout,
      ...args: Parameters<WorkspaceMethods[M]>
    ) => ReturnType<WorkspaceMethods[M]> | Promise<ReturnType<WorkspaceMethods[M]>>;
  } & ThisType<Caller> = {
    issueList: (at, ...args) => at.issues.issueList(...args),
    issueDetail: (at, ...args) => at.issues.issueDetail(...args),
    issueComments: (at, ...args) => at.issues.issueComments(...args),
    issueOptions: (at, ...args) => at.issues.issueOptions(...args),
    issueAction: (at, ...args) => at.issues.issueAction(...args),
    turns: (at, thread) => at.journal.turns(thread),
    turnEvents: (at, thread, turn, after) => at.journal.turnEvents(thread, turn, after),
    turnChanges: (at, thread, turn) => at.journal.turnChanges(thread, turn),
    previewCheckpoint(at, ...args) {
      at.validate();
      return at.journal.previewCheckpoint(...args);
    },
    forgetPendingRestore(at, ...args) {
      at.validate();
      return at.journal.forgetPendingRestore(...args);
    },
    restoreCheckpoint(at, ...args) {
      at.validate();
      return at.journal.restoreCheckpoint(...args);
    },
    async rewindThread(at, ...args) {
      await at.recovered;
      requireOpen();
      at.validate();
      return at.journal.rewindThread(...args);
    },
    list: (at, path) => at.workspace.list(path),
    explore: (at, path) => at.workspace.explore(path),
    findPaths: (at, query, showHidden) => at.workspace.findPaths(query, showHidden),
    files: (at) => at.workspace.files(),
    changeEntry: (at, operation) => at.workspace.changeEntry(operation),
    revealEntry(at, path) {
      if (!options.revealEntry) throw Error("Reveal is only available on desktop");
      options.revealEntry(at.workspace.existingEntry(path));
      return true;
    },
    async attachFolder(at, path) {
      if (!options.chooseFolder || this.device) return existingFolder(path);
      const folder = await options.chooseFolder(at.root);
      return folder === undefined ? null : existingFolder(folder);
    },
    read: (at, path) => at.workspace.read(path),
    save: (at, path, text, version) => at.workspace.save(path, text, version),
    search: (at, q) => at.workspace.search(q),
    searchContents(at, query) {
      at.search?.abort();
      at.search = new AbortController();
      return at.workspace.searchContents(query, at.search.signal);
    },
    git: (at) => at.workspace.git(),
    async worktrees(at, thread) {
      if (!worktreeSupport) throw Error("Worktrees require the built-in workbench.");
      const catalog = await worktrees(at.root);
      requireOpen();
      const source = worktreeOrigin.get(at.root)?.source;
      const linked = new Set(linkedCheckouts.all(at.root, thread ?? "").map((row) => row.root));
      for (const tree of catalog.trees) {
        if (tree.path === source) tree.link = "Source checkout";
        else if (linked.has(tree.path)) tree.link = "From this thread";
      }
      return { ...catalog, context: worktreeContext(thread) };
    },
    async openWorktree(at, request) {
      const project = owner(at.root);
      if (!worktreeSupport || !project) throw Error("Worktrees require the built-in workbench.");
      const context = request.kind === "create" ? request.context : undefined;
      const reviewed = context && worktreeContext(context.thread);
      if (context !== undefined && (!reviewed || reviewed.text !== context.text))
        throw Error("The request changed or is unavailable. Refresh and review the context again.");
      const root = await resolveWorktree(
        at.root,
        request,
        resolvePreferences(preferences.read(store.find(project)?.root)),
      );
      requireOpen();
      if (!store.find(project)) throw Error("Unknown workspace");
      if (reviewed)
        db.run("INSERT OR IGNORE INTO worktreeLinks(root,source,thread) VALUES(?,?,?)", [
          root,
          at.root,
          reviewed.thread,
        ]);
      // The main checkout can be opened from one of its worktrees. It is the project itself.
      if (root !== project) worktreeOwners.set(root, project);
      mount(root);
      return { root, draft: reviewed?.text };
    },
    diff: (at, p, scope, from) => at.workspace.diff(p, scope, from),
    indexIndentation: (at, p) => at.workspace.indexIndentation(p),
    sourceFiles: (at, request) => at.workspace.sourceFiles(request),
    gitAction: (at, action) => at.workspace.gitAction(action),
    async generateTitle(at, { thread, provider, message, previous }) {
      if (typeof message !== "string" || !message.trim()) throw Error("Nothing to title");
      const settings = settingsAt(at);
      const { title } = await texts.write({
        kind: "title",
        thread,
        provider,
        settings,
        prompt: () =>
          titlePrompt({
            message,
            previous,
            project: store.find(owner(at.root) ?? "")?.name,
            instructions: settings.titleInstructions,
          }),
        keys: ["title"],
      });
      const clean = cleanTitle(title);
      if (!clean) throw new TextError("The model gave no usable title.");
      return clean;
    },
    async generateCommitMessage(at, thread, provider) {
      const settings = settingsAt(at);
      const style = settings.commitStyle;
      let skipped: string[] = [];
      const answer = await texts.write({
        kind: "commit",
        thread,
        provider,
        settings,
        async prompt() {
          const changes = await at.workspace.commitChanges(PATCH_LIMIT);
          skipped = changes.skipped;
          if (!changes.files.length)
            throw Error(
              skipped.length
                ? "Every changed file may hold secrets, so none was sent."
                : "There are no changes to describe.",
            );
          return commitPrompt({
            ...changes,
            style,
            recent: style === "repository" ? await at.workspace.recentSubjects() : [],
            instructions: settings.commitInstructions,
          });
        },
        keys: ["subject", "body"],
      });
      const message = cleanCommit(answer);
      if (!message) throw new TextError("The model gave no usable message.");
      return { message, skipped };
    },
    cancelCommitMessage: (_, thread) => texts.cancel("commit", thread),
    pulls: async (at, filters, after) => pulls(await github(at.root), filters, after),
    pull: async (at, ref) => pull(await github(at.root), ref),
    pullFiles: async (at, ref, page) => pullFiles(await github(at.root), ref, page),
    branches: (at) => at.workspace.branches(),
    async branchAction(at, action) {
      const wait = () => {
        if ([...jobs.values()].some((job) => job.root === at.root))
          throw Error("An agent is working in this folder. Try again when it is done.");
      };
      wait();
      if (action.kind === "update") {
        await fetchRemote(at.root);
        wait();
      }
      return at.workspace.branchAction(action);
    },
    async push(at, head) {
      await at.workspace.push(head);
      return true;
    },
    pullDraft: async (at, base) => pullDraft(await github(at.root), at.workspace, base),
    createPull: async (at, input) => createPull(await github(at.root), at.workspace, input),
    async fetchRemote(at) {
      await fetchRemote(at.root);
      return at.workspace.git();
    },
    async openFrontend(at) {
      const project = store.find(owner(at.root) ?? "");
      return (project && (await options.openFrontend?.(project.root))) ?? false;
    },
  };
  /** Lets go of a project's folders once `leave` took it out. Refuses while a thread runs. */
  function unload({ id, name }: Project, leave: () => void) {
    const owned = [...checkouts.keys()].filter((root) => owner(root) === id);
    const { threads } = store.read();
    const mine = new Set(threads.filter((thread) => thread.project === id).map((thread) => thread.id));
    if ([...jobs].some(([thread, job]) => mine.has(thread) || owned.includes(job.root)))
      throw Error("Stop the running threads in " + name + " first.");
    leave();
    sync?.reload(id);
    // A worktree can be a project of its own and the workspace of another project's thread.
    const used = new Set(threads.filter((thread) => !mine.has(thread.id)).map(rootOf));
    const roots = owned.filter((root) => !used.has(root));
    terminals.close(roots);
    for (const root of roots) {
      checkouts.get(root)?.search?.abort();
      checkouts.delete(root);
      worktreeOwners.delete(root);
    }
  }
  function attach(project: Project): Promise<AddedProject> {
    sync?.reload(project.id);
    const { threads, recovery } = store.saved(project);
    return restore([project], threads).then((activeTurns) => ({
      project,
      threads,
      preferences: preferences.read(project.root).project,
      recovery: recovery && { [project.root]: recovery },
      activeTurns,
    }));
  }
  const tasks = scheduledTasks(db, {
    frontend: options.frontend,
    clock: options.clock,
    projects: store.list,
    // A host with its own `run` has no CLI to look for.
    providers: options.run ? async () => ({ codex: true, claude: true }) : availableProviders,
    start: async (job, claim) => ({ done: lastEvent(await run(job, claim)) }),
  });
  const moves = threadMoves({
    store,
    reload: (project) => sync?.reload(project),
    running: (thread) => jobs.has(thread),
    rootOf,
    scratch: async () => (await methods.openScratch()).project,
    worktreeOptions: (project) => resolvePreferences(preferences.read(project.root)),
    async ask(...request) {
      if (!remote) throw Error("Other machines are unavailable in this window.");
      return remote.askMachine(...request);
    },
    label: (machine) => remote!.machineLabel(machine),
  });
  const methods: {
    [M in Exclude<keyof Methods, keyof WorkspaceMethods>]: (
      ...args: Parameters<Methods[M]>
    ) => Promise<ReturnType<Methods[M]>>;
  } & ThisType<Caller> = {
    ...tasks.methods,
    ...moves.methods,
    async sync() {
      if (!sync || !this.page) throw Error("This page cannot follow others.");
      return sync.changes(this.page);
    },
    async access(action) {
      if (!remote) throw Error("Remote access is unavailable in this window.");
      return remote.access(action);
    },
    async phoneAlerts(action) {
      if (!remote || !this.device) throw Error("Only a paired phone can do this.");
      return remote.alerts.act(this.device, action);
    },
    async guests(action) {
      if (!remote) throw Error("Guest links are unavailable in this window.");
      return remote.guests(action);
    },
    async machines(action) {
      if (!remote) throw Error("Other machines are unavailable in this window.");
      return remote.machines(action);
    },
    async taskEvents(seen) {
      const version = await tasks.until(seen);
      requireOpen();
      const waiting = new Set(tasks.unsaved(store.open()).map((thread) => thread.project));
      const threads: Thread[] = [];
      const turns = await restore(
        store.open().filter((project) => waiting.has(project.id)),
        threads,
      );
      // The journal also rebuilds threads the workbench has open and not saved yet.
      const created = threads.filter((thread) => thread.scheduled !== undefined);
      const ids = new Set(created.map((thread) => thread.id));
      return { version, threads: created, activeTurns: turns.filter((turn) => ids.has(turn.thread)) };
    },
    async connect(action) {
      if (!connections) throw Error("W Connect is unavailable in this frontend.");
      return connections.connect(action);
    },
    async preferences(...args) {
      if (args.length) {
        const [scope, patch, id] = args;
        const project = id === undefined ? undefined : store.find(id);
        if (id !== undefined && !project) throw Error("Unknown project");
        preferences.update(scope, patch, project?.root);
        syncAwake();
      }
      return preferenceSnapshot();
    },
    checkProviders: availableProviders,
    async usage() {
      return ledger.list();
    },
    async archivedThreads() {
      return store
        .list()
        .filter((project) => project.archived)
        .flatMap((project) => store.saved(project).threads);
    },
    usageLimits(fresh) {
      return limits(fresh === true);
    },
    async redeemReset(provider, option) {
      if (provider !== "codex" && provider !== "claude") throw Error("Invalid provider");
      if (option != null && typeof option !== "string") throw Error("Invalid reset");
      const outcome = await redeem(provider, option ?? undefined, limitsStop.signal);
      // A read that began before the reset would hand its old windows to the next fresh one.
      await limits().catch(() => {});
      return outcome;
    },
    modelPrices(models) {
      if (!Array.isArray(models) || !models.every((model) => typeof model === "string"))
        throw Error("Invalid models");
      return prices(models, limitsStop.signal);
    },
    sourceControl,
    mcpServers: async () => mcpServers().entries(),
    saveMcpServer: async (server) => mcpServers().save(server),
    enableMcpServer: async (id, enabled) => mcpServers().enable(id, enabled),
    removeMcpServer: async (id) => mcpServers().remove(id),
    async windowTitle(title) {
      if (typeof title !== "string") throw Error("Invalid title");
      options.setTitle?.(title.slice(0, 300));
      return !!options.setTitle;
    },
    async models(provider) {
      if (options.run || !["codex", "claude"].includes(provider)) return [];
      if (!catalog.has(provider))
        catalog.set(
          provider,
          discoverModels(provider).catch(() => []),
        );
      return catalog.get(provider)!;
    },
    async projects() {
      return store.list();
    },
    async addProject(path, create) {
      let folder: string | undefined;
      if (options.chooseFolder && !this.device && (path == null || !builtin))
        folder = await options.chooseFolder(
          resolvePreferences(preferences.read(), "device").addProjectFolder,
        );
      else folder = create && builtin ? ensureFolder(path) : fullPath(path);
      requireOpen();
      return folder === undefined ? null : attach(store.add(folder));
    },
    async browseFolders(path) {
      requireBuiltin();
      return browseFolders(path);
    },
    async pickFolder(startIn) {
      if (!options.chooseFolder) throw Error("Choosing a folder is only available on desktop");
      if (typeof startIn !== "string") throw Error("Invalid path");
      return (await options.chooseFolder(startIn)) ?? null;
    },
    async newProject(name) {
      requireBuiltin();
      if (typeof name !== "string" || !name.trim()) throw Error("Enter a project name.");
      if (name.length > 200) throw Error("Enter a shorter project name.");
      const { root, commitError } = await createRepository(newProjectsFolder, name.trim());
      requireOpen();
      const { id } = store.add(root);
      return { ...(await attach(store.update(id, { name })!)), commitError };
    },
    async openScratch() {
      if (!scratch) throw Error("This requires the built-in workbench.");
      const known = !!store.find(scratch);
      const project = store.add(ensureFolder(scratch));
      return attach(
        known
          ? project
          : store.update(project.id, {
              name: "No project",
              icon: { kind: "glyph", name: "message-square", color: "gray" },
            })!,
      );
    },
    async publishProject(id) {
      requireBuiltin();
      const project = store.find(id);
      if (!project) throw Error("Unknown project");
      return publishRepository(project.root, basename(project.root));
    },
    async findRepository(name) {
      return findRepository(name);
    },
    async cloneProject(url, destination) {
      requireBuiltin();
      const folder = await cloneRepository(url, destination);
      requireOpen();
      return attach(store.add(folder));
    },
    async removeProject(id) {
      const project = store.find(id);
      if (!project) return false;
      unload(project, () => store.remove(id));
      return true;
    },
    async archiveProject(id) {
      const project = store.find(id);
      if (!project) throw Error("Unknown project");
      unload(project, () => store.update(id, { archived: true }));
      return store.find(id)!;
    },
    async restoreProject(id) {
      const project = store.update(id, { archived: false });
      if (!project) throw Error("Unknown project");
      return attach(project);
    },
    async updateProject(id, patch) {
      if (!patch || typeof patch !== "object") throw Error("Invalid project settings");
      const { name, icon, pinned } = patch;
      const actions = patch.actions === undefined ? undefined : parseProjectActions(patch.actions);
      if (patch.actions !== undefined && !actions) throw Error("Invalid project actions");
      if (name !== undefined && (typeof name !== "string" || name.length > 200))
        throw Error("Enter a shorter project name.");
      const parsed = icon == null ? icon : parseProjectIcon(icon);
      if (icon != null && !parsed) throw Error("Invalid project icon");
      if (pinned !== undefined && typeof pinned !== "boolean") throw Error("Invalid project pin");
      const project = store.update(id, { name, icon: parsed, pinned, actions });
      if (!project) throw Error("Unknown project");
      sync?.changed();
      return project;
    },
    // The path is read inside the project folder only, links followed.
    async projectImage(id, path) {
      const project = store.find(id);
      if (!project) throw Error("Unknown project");
      if (path !== undefined && typeof path !== "string") throw Error("Invalid path");
      const { icon } = project;
      const relative =
        path ?? (icon ? (icon.kind === "file" ? icon.path : undefined) : findFavicon(project.root));
      if (!relative) return null;
      try {
        return await imageUrl(assetPath(project.root, relative));
      } catch {
        return null;
      }
    },
    saveSecret: async (value) => secrets.save(value),
    async init() {
      const started = this.device ? undefined : startProject;
      if (!this.device) startProject = undefined;
      const providers = await availableProviders();
      requireOpen();
      if (scratch && store.find(scratch)) ensureFolder(scratch);
      const state = store.read();
      const projects = store.list();
      if (this.page) sync?.join(this.page);
      const activeTurns = await restore(store.open(), state.threads);
      // Started on a folder, the app opens on the thread that project last had selected.
      const project = projects.find((item) => item.id === started);
      const current =
        [project && store.saved(project).current, state.current].find((id) =>
          state.threads.some((thread) => thread.id === id),
        ) ?? null;
      return {
        preferences: preferenceSnapshot(),
        projects,
        startProject: started,
        providers,
        desktop: !!options.chooseFolder && !this.device,
        ...(remote ? { remote: { host: remote.label(), device: this.device?.name } } : {}),
        newProjectsFolder,
        scratch,
        worktrees: worktreeSupport,
        terminalProfiles: options.terminal ? profiles : [],
        windows: !!options.windows && !this.device,
        frontend:
          options.customFrontend && !this.device
            ? { saved: options.customFrontend.saved, active: !!options.customFrontend.current }
            : undefined,
        state: { ...state, current },
        activeTurns,
      };
    },
    async persist(state, loaded, partial) {
      if (!state || !Array.isArray(state.threads) || !Array.isArray(loaded))
        throw Error("Invalid state");
      db.transaction(() => {
        const { threads } = sync
          ? sync.write(this.page, state, loaded, partial === true)
          : (store.write(state, loaded), state);
        tasks.delivered(threads);
        for (const at of checkouts.values()) at.journal.acknowledge(threads);
      })();
      return true;
    },
    // The thread's folder can be gone, so this never opens the checkout.
    async forgetThread(root, id) {
      if (typeof root !== "string" || typeof id !== "string") throw Error("Unknown workspace");
      if (jobs.has(id)) throw Error("Stop this thread before deleting it.");
      texts.cancel("title", id);
      forgetTurns(db, store.scope(root), id);
      tasks.forget(id);
      return true;
    },
    async respond(id, requestId, reply) {
      return replies.get(id)?.respond(requestId, reply) ?? false;
    },
    async steer(id, message) {
      if (
        typeof message?.text !== "string" ||
        !message.text.trim() ||
        typeof message.prompt !== "string" ||
        !message.prompt.trim()
      )
        throw Error("Invalid message");
      return jobs.get(id)?.steer?.(message) ?? false;
    },
    async cancel(id) {
      const job = jobs.get(id);
      job?.stop.abort();
      return !!job;
    },
    async openBuiltin() {
      return options.openBuiltin?.() ?? false;
    },
    async useFrontend() {
      return (await options.customFrontend?.choose()) ?? false;
    },
    async restoreFrontend() {
      options.customFrontend?.restore();
      return !!options.customFrontend;
    },
  };
  function streamResponse(stream: ReadableStream<Uint8Array>) {
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
    });
  }
  // `claim` records what started the turn. It saves with the turn or stops it from starting.
  async function run(body: Job, claim?: () => void) {
    const { id, provider, prompt, access, model, sessionId, effort, folders } = body;
    if (
      !id ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      !["codex", "claude"].includes(provider) ||
      !isRunAccess(access) ||
      (folders && !(Array.isArray(folders) && folders.every((folder) => isAbsolute(folder))))
    )
      throw Error("Invalid job");
    const at = await checkout(body.workspace);
    const { root, workspace } = at;
    // Another page sent this queued message first, so this one joins its turn.
    if (body.turnId && at.journal.hasTurn(id, body.turnId))
      return streamResponse(at.journal.follow(id, body.turnId));
    if (jobs.has(id)) throw Error("This thread is already working");
    if (moves.isGone(id)) throw Error("This thread moved to another machine.");
    const turn = db.transaction(() => {
      claim?.();
      return at.journal.start(body);
    })();
    const job = new AbortController();
    const running: Running = { stop: job, root };
    jobs.set(id, running);
    syncAwake();
    let closed = false;
    let finish: (event: WireEvent) => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: WireEvent) => {
          if (!closed) {
            try {
              controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
            } catch {
              closed = true;
            }
          }
        };
        finish = (event) => {
          writers.delete(finish);
          send(event);
          if (!closed) controller.close();
          closed = true;
        };
        writers.add(finish);
        let messageRecorded = false;
        let session = sessionId;
        const alertPhones = (event: AlertEvent) =>
          void remote?.alerts.notify(event, id, {
            title: sync?.thread(id)?.title,
            project: store.find(body.project ?? owner(root) ?? "")?.name,
          });
        const emit = (reported: WireEvent) => {
          let event = reported;
          if (event.type === "session") session = event.value;
          if (event.type === "usage" && !stopping) {
            const codex = provider === "codex" && session ? { session, total: event.value } : undefined;
            if (codex) event = { ...event, value: ledger.spent(codex.session, codex.total) };
            try {
              ledger.record(
                {
                  thread: id,
                  turn: turn.id,
                  provider,
                  model: event.value.model ?? model ?? "",
                  time: Date.now(),
                },
                event.value,
                codex,
              );
            } catch (error) {
              console.error("Could not record a turn's usage.", error);
            }
          }
          turn.append(event);
          // Recorded for rewinds only, so a live stream still equals its replay.
          if (event.type === "cursor") messageRecorded = true;
          else send(event);
          if (event.type === "approval" || event.type === "input") alertPhones("asks");
        };
        const channel = createReplies(job.signal, emit);
        replies.set(id, channel);
        const capture = () => snapshot(root, workspace, job.signal).catch(() => null);
        async function execute() {
          let before = null;
          let result: WireEvent = { type: "end", value: "" };
          try {
            const report = (
              status: "running" | "completed" | "failed" | "interrupted",
              name: string,
              detail?: string,
            ) => {
              if (body.prepareWorkspace !== true) return;
              emit({
                type: "tool",
                value: {
                  id: "workspace-preparation:" + turn.id,
                  name,
                  status,
                  ...(detail ? { detail } : {}),
                  ...(status === "completed" ? { output: "Workspace preparation completed." } : {}),
                },
              });
            };
            const cancel = () => report("interrupted", "Workspace preparation cancelled");
            report("running", "Preparing workspace");
            job.signal.addEventListener("abort", cancel, { once: true });
            try {
              await at.recovered;
              job.signal.throwIfAborted();
              at.validate();
              if (access !== "read-only") {
                const baseline = await capture();
                job.signal.throwIfAborted();
                // Directory identity may change while reading the baseline.
                at.validate();
                if (baseline) turn.baseline(baseline);
                before = baseline;
              }
              report("completed", "Preparing workspace");
            } catch (error) {
              if (!job.signal.aborted)
                report(
                  "failed",
                  "Workspace preparation failed",
                  error instanceof Error ? error.message : String(error),
                );
              throw error;
            } finally {
              job.signal.removeEventListener("abort", cancel);
            }
            // A read-only turn could use none of their tools, so no server is started for it.
            const project = store.open().some((item) => item.id === body.project)
              ? body.project
              : owner(root);
            const servers = access === "read-only" ? undefined : await mcp?.forTurn(project, provider);
            job.signal.throwIfAborted();
            await (options.run ?? runAgent)(
              {
                ...(servers ? { mcp: servers } : {}),
                cwd: root,
                ask: channel.ask,
                images: body.images,
                folders,
                provider,
                prompt,
                access,
                effort,
                model: model || undefined,
                sessionId,
                resumeSessionAt: body.resumeSessionAt,
                signal: job.signal,
                steering(steer) {
                  running.steer =
                    steer &&
                    (({ text, prompt, images }) => {
                      if (!steer(prompt, images)) return false;
                      emit({ type: "steer", value: text });
                      return true;
                    });
                },
              },
              emit,
            );
          } catch (e) {
            result = { type: "error", value: e instanceof Error ? e.message : String(e) };
          }
          channel.close();
          const after = before
            ? await snapshot(root, workspace, AbortSignal.timeout(4500)).catch(() => null)
            : null;
          const review =
            before && after
              ? changes(before, after)
              : {
                  coverage:
                    access === "read-only"
                      ? "Read-only turn."
                      : "Checkpoint unavailable or interrupted. Only Git workspaces are supported.",
                  files: [],
                };
          if (job.signal.aborted) result = { type: "error", value: "Stopped", stoppedByUser: true };
          result = {
            ...result,
            startedAt: turn.startedAt,
            finishedAt: Date.now(),
            ...(messageRecorded ? { messageRecorded } : {}),
          };
          turn.finish(
            result,
            job.signal.aborted ? "interrupted" : result.type === "end" ? "completed" : "failed",
            review.coverage,
            review.files,
          );
          finish(result);
          if (!job.signal.aborted) alertPhones(result.type === "end" ? "finished" : "failed");
        }
        void execute()
          .catch((e) => finish({ type: "error", value: String(e) }))
          .finally(() => {
            channel.close();
            replies.delete(id);
            jobs.delete(id);
            syncAwake();
          });
      },
      cancel() {
        writers.delete(finish);
        closed = true;
        // The stream is a subscriber. Only the stop RPC or host shutdown cancels a provider.
      },
    });
    return streamResponse(stream);
  }
  /** Answers one call. The caller has been signed in, here or by the gateway. */
  async function answer(method: string, req: Request, device?: Device) {
    if (device && localOnly.has(method)) throw Error("Only W Code on that computer can do this.");
    const args = await req.json();
    requireOpen();
    const id = req.headers.get("x-w-code-page");
    const caller: Caller = { device, page: id && id.length <= 64 ? id : undefined };
    if (method === "run" || method === "follow") sync?.follows(caller.page, args.turnId);
    if (method === "run") return await run(args);
    if (method === "follow")
      return streamResponse((await checkout(args.workspace)).journal.follow(args.id, args.turnId));
    if (!Array.isArray(args)) throw Error("Unknown method");
    if (Object.hasOwn(scoped, method)) {
      const [root, ...rest] = args;
      const at = await checkout(root);
      return Response.json(
        await Reflect.apply(scoped[method as keyof typeof scoped], caller, [at, ...rest]),
      );
    }
    if (!Object.hasOwn(methods, method)) throw Error("Unknown method");
    return Response.json(await Reflect.apply(methods[method as keyof typeof methods], caller, args));
  }
  /** A file of a frontend. `sources` adds to the policy on where the page may connect. */
  function page(folder: string, path: string, sources: string) {
    return new Response(
      Bun.file(assetPath(folder, path === "/" ? "index.html" : decodeURIComponent(path.slice(1)))),
      {
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "same-origin",
          "Content-Security-Policy":
            "default-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" +
            sources,
        },
      },
    );
  }
  const live = { "sec-websocket-protocol": protocolHeader };
  const remote =
    options.remote && builtin
      ? createRemote(db, options.remote, {
          assets,
          guests: {
            thread(id) {
              const saved = sync?.thread(id);
              if (!saved || saved.archivedAt) return;
              const thread = structuredClone(saved);
              // What a running turn wrote is only in the journal so far.
              checkouts.get(rootOf(thread) ?? "")?.journal.recover([thread], thread);
              return { ...thread, running: jobs.has(id) };
            },
            title: (id) => sync?.thread(id)?.title,
            changed: () => sync?.changed(),
          },
          call: answer,
          // The bundled workbench, never a custom frontend: that one was trusted for this window.
          asset(path, host) {
            try {
              return page(
                assets,
                path === "/pair" || path === "/guest" ? path + "/index.html" : path,
                `; connect-src 'self' ws://${host} wss://${host}; img-src 'self' data: blob:`,
              );
            } catch {
              return new Response(null, { status: 404 });
            }
          },
          upgrade(req, path, device, accept) {
            if (path === "/api/live") return accept(req, { page: pageOf(req) }, live);
            return path === "/api/terminal" && !!options.terminal && accept(req, {}, live);
          },
          websocket,
        })
      : undefined;
  const server = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 32 * 1024 * 1024,
    websocket,
    async fetch(req, server): Promise<Response | undefined> {
      const url = new URL(req.url);
      const host = "127.0.0.1:" + server.port;
      if (req.headers.get("host") !== host) return new Response(null, { status: 403 });
      if (url.pathname === "/api/terminal") {
        if (
          options.terminal &&
          req.method === "GET" &&
          req.headers.get("origin") === "http://" + host &&
          server.upgrade(req, { data: {} })
        )
          return;
        return new Response(null, { status: 403 });
      }
      if (url.pathname === "/api/live") {
        const signedIn = req.headers.get("origin") === "http://" + host && socketToken(req) === token;
        if (signedIn && server.upgrade(req, { data: { page: pageOf(req) }, headers: live })) return;
        return new Response(null, { status: 403 });
      }
      if (url.pathname.startsWith("/control/"))
        return commands?.answer(req, url.pathname.slice(9)) ?? new Response(null, { status: 403 });
      if (req.method === "GET") {
        const custom = options.customFrontend?.current;
        try {
          return page(
            custom ?? assets,
            url.pathname,
            (options.terminal || sync ? `; connect-src 'self' ws://${host}` : "") +
              // The W Connect account page and the signed-in avatar. Clerk never runs here.
              (accountOrigin
                ? `; img-src 'self' data: blob: https://img.clerk.com; frame-src ${accountOrigin}`
                : "; img-src 'self' data: blob:"),
          );
        } catch {
          return custom && url.pathname === "/"
            ? unavailableFrontend(custom)
            : new Response(null, { status: 404 });
        }
      }
      // WebView2 can omit Origin on a same-origin POST. Require its Fetch Metadata then.
      const origin = req.headers.get("origin");
      const local =
        origin === "http://" + host ||
        ((origin === null || origin === "null") && req.headers.get("sec-fetch-site") === "same-origin");
      if (req.method !== "POST" || req.headers.get("authorization") !== "Bearer " + token || !local)
        return new Response(null, { status: 403 });
      try {
        server.timeout(req, 0);
        if (!url.pathname.startsWith("/api/")) throw Error("Unknown request");
        return await answer(url.pathname.slice(5), req);
      } catch (error) {
        return new Response(error instanceof Error ? error.message : "Bad request", {
          status: error instanceof UnknownPage ? 409 : 400,
        });
      }
    },
  });
  const origin = "http://127.0.0.1:" + server.port;
  // The `w-code` command reaches the running host through this.
  const commands =
    remote &&
    announceHost(options.remote!.profile, server.port!, {
      status: async () => ({
        ...(await remote.access({ type: "snapshot" })),
        pid: process.pid,
        running: jobs.size,
        kind: options.remote!.kind ?? "app",
      }),
      access: remote.access,
      window: () => ({ url: self.url, kind: options.remote!.kind ?? "app" }),
      project(folder) {
        requireOpen();
        const { id, name, root } = store.add(ensureFolder(folder));
        sync?.reload(id);
        return { name, root };
      },
      gateway: remote.gatewayPort,
      stop() {
        setTimeout(options.remote!.stop ?? self.close, 50);
        return true;
      },
    });
  const self = {
    origin,
    url: origin + "/#" + token,
    close() {
      if (stopping) return stopping;
      commands?.remove();
      void remote?.close();
      sync?.close();
      connections?.close();
      secrets.close();
      terminals.close();
      limitsStop.abort();
      texts.close();
      tasks.close();
      for (const job of jobs.values()) job.stop.abort();
      for (const at of checkouts.values()) {
        at.search?.abort();
        const interruption = at.journal.close();
        // Every journal reports the same interruption. Streams end once below.
        for (const finish of writers) finish(interruption);
      }
      db.close();
      unlock();
      // Let connected clients receive their terminal event before closing sockets.
      stopping = server.stop();
      syncAwake();
      const force = setTimeout(() => void server.stop(true), 1500);
      force.unref();
      void stopping.finally(() => clearTimeout(force));
      return stopping;
    },
  };
  return self;
}
