import { Cause, Context, Deferred, Effect, Exit, Fiber, FiberSet, Layer, Scope } from "effect";
import { attempt, turnSlots, TurnFailure } from "./host/turn";
import { assetPath, HostConfig, hostLayer, HostProfile, HostStores } from "./host/profile";
import type { Model } from "@w-code/agents/catalog";
import { findModel, optionsFor } from "@w-code/agents/modelOptions";
import { firstModel, withOwnModels } from "@w-code/agents/ownModels";
import { isProvider } from "@w-code/agents/providers";
import { AgentReplies, agentRepliesLayer } from "./agents/agentReplies";
import { approvals } from "./agents/approvals";
import { lastLists } from "./projects/lastLists";
import { createConnect, type WindowDirectory } from "@w-code/connect";
import { existsSync, realpathSync, statSync } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, isAbsolute } from "node:path";
import { Workspace } from "@w-code/workspace";
import { Git } from "@w-code/workspace/git";
import { largeTurnDiff } from "@w-code/workspace/textPatch";
import { runWorkspace } from "@w-code/workspace/effects";
import { WorktreeRemovalService } from "@w-code/workspace/worktreeRemoval";
import { checkedOutBranch } from "@w-code/workspace/branch";
import {
  Worktrees,
  fetchRemote,
  fastForwardDefault,
  git,
  resolveWorktree,
  worktreeBranches,
  worktrees,
} from "@w-code/workspace/worktrees";
import { locateEffect, SavedSessions, sessionHomes, type SessionHomes } from "./threads/savedSessions";
import {
  findRepositories,
  projectFolders,
  repositories,
  requireRepository,
} from "@w-code/workspace/repositories";
import { addRepositories, joinable, restoreRepositories } from "@w-code/workspace/worktreeRepositories";
import { issueMethods } from "@w-code/issues";
import { githubIssues } from "@w-code/issues/github";
import { issueScope, type IssuePage, type IssueScope } from "@w-code/issues/types";
import { TerminalManager, terminalLayer, PtyAdapterLive } from "./terminal/terminal";
import { WorkspacePreviews, previewLayer } from "./pages/previews";
import { socketRouter } from "./system/sockets";
import { BrowserSessions, browserLayer } from "@w-code/browser";
import { ChromiumLauncherLive } from "@w-code/browser/chromium";
import { localServers } from "@w-code/browser/servers";
import { presetSize, webAddress } from "@w-code/browser/types";
import { keepAwake } from "./system/awake";
import { keybindingsFile } from "./system/keybindings";
import { PreviewProbe, PreviewProbeLive, waitForPreview } from "./pages/preview";
import { resolvePreferences, serverLabs, worktreeRules, type Preferences } from "@w-code/preferences";
import { existingFolder } from "./projects/projects";
import { scratchFolders } from "./projects/scratchFolders";
import {
  browseFoldersEffect,
  cloneRepositoryEffect,
  createRepositoryEffect,
  ensureFolder,
  fullPath,
  initRepositoryEffect,
} from "./projects/newProject";
import { checkPlace, runsWhenOpened } from "@w-code/contracts/open";
import type { Launcher } from "@w-code/launch";
import { findFavicon, imageUrl } from "./projects/projectImage";
import { replyImage } from "./pages/replyImage";
import { outsideFile, replyFile } from "./pages/replyFile";
import { mcpApps } from "./mcp/apps";
import { framePath } from "./pages/frames";
import { maxTracked, parseProjectActions, parseProjectIcon } from "@w-code/contracts/project";
import {
  findRepository,
  github,
  originRepository,
  sourceControl,
} from "@w-code/github";
import { signedUpload } from "@w-code/github/media";
import { githubChoices, githubHosts } from "@w-code/github/accounts";
import { writerSettings } from "./texts/texts";
import { githubPulls } from "@w-code/pulls";
import { publishState } from "@w-code/workspace/publish";
import {
  agentCommands,
  agents as adapters,
  createCodexPool,
  availableProviders,
  endKept,
  type runAgent,
  type RunInput,
  AgentRunner,
  agentRunnerLayer,
  type AgentEvent,
  stopKept,
  type Steer,
  type ToolStep,
} from "@w-code/agents";
import { allStopped, stopAtOnce } from "@w-code/agents/process";
import type { ToolCall } from "@w-code/agents/toolCalls";
import { manageAcp } from "@w-code/agents/acp";
import { accountId, type AccountRef } from "@w-code/agents/accounts";
import { cachedLimits, isLimitProvider, type ProviderLimits } from "@w-code/agents/limits";
import { accountLimits, accountReset, accountStore } from "./agents/accounts";
import { cliPublicError, cliTools, requireCli, useCli } from "./agents/clis";
import { prepareTriage } from "./system/triage";
import { agentRegistry, installedAgent, registryPublicError } from "./agents/registry";
import { modelPrices } from "./usage/prices";
import { generateText, TextError } from "@w-code/agents/textGeneration";
import {
  branchPrompt,
  cleanBranch,
  cleanCommit,
  cleanPull,
  cleanSuggestion,
  cleanTitle,
  commitPrompt,
  PATCH_LIMIT,
  pullPrompt,
  suggestionPrompt,
  titlePrompt,
} from "@w-code/agents/textPrompts";
import { readStatus } from "@w-code/agents/status";
import { textApis } from "./texts/textApis";
import { TextWriter, textWriterLayer } from "./texts/texts";
import { allowsAccess, allowsProvider, isDecided, refusal, type Policy } from "@w-code/policy";
import type { Updater } from "@w-code/update";
import { linkOf, type PullPage } from "@w-code/pulls/model";
import { pullGuides } from "./texts/guides";
import { SessionLogs, sessionLogsLayer } from "./usage/sessionLogs";
import { logFolders, type LogFolders } from "@w-code/agents/sessionLogs";
import { limitSources } from "./usage/limitSources";
import { openDiagnostics } from "./system/diagnostics";
import { telemetry } from "./system/telemetry";
import { endProcess } from "./system/processes";
import type { Machine } from "./system/resources";
import { storage } from "./system/storage";
import { checkedProblem, describeError } from "@w-code/diagnostics";
import { mcpStore, noSecrets, type McpSecrets } from "./mcp/mcp";
import { mcpRelay, relayPath } from "./mcp/relay";
import type { AgentConfigs } from "./agents/agentConfigs";
import { findServers } from "./mcp/mcpImport";
import { skillPublicError, skillStore } from "./agents/skills";
import { forges as forgeStore, type ForgeOptions } from "@w-code/forges";
import { publish } from "@w-code/forges/publish";
import { parseRemote } from "@w-code/forges/remote";
import { threadBusy } from "@w-code/tasks";
import { issueSource, pullSource } from "./tasks/opened";
import { runPlace } from "./tasks/runPlace";
import { lastEvent, scheduledTasks, type TaskClock } from "./tasks/tasks";
import { agentApp } from "./agents/agentApp";
import { agentTool, type AgentTool, type Caller } from "./agents/agentServer";
import { browserAgentTools } from "./agents/browserAgentTools";
import { pullTools } from "./agents/pullTools";
import { pullLinker } from "./agents/pullLinker";
import { taskTools } from "./agents/taskTools";
import { appTools } from "./agents/appTools";
import { threadTools } from "./agents/threadTools";
import { outsideServer } from "./agents/outsideTools";
import { htmlRender } from "./pages/htmlRender";
import {
  isPutAway,
  BackgroundProcesses,
  backgroundProcessesLayer,
  waitTool,
  type Kept,
} from "./agents/background";
import type { Outcome } from "./agents/delegatedTasks";
import { WorktreesAhead } from "./projects/worktreeAhead";
import { maintenanceKeys } from "@w-code/preferences/background";
import { hostPower } from "./system/power";
import { claudeCompactions } from "./agents/compaction";
import { maintenance } from "./system/maintenance";
import { agentFeedback } from "./agents/feedback";
import { enabled as worktreeRulesEnabled, within, WorktreeCleanup } from "./projects/worktreeCleanup";
import { isRunAccess, savedAccess } from "@w-code/agents/access";
import { createDevices, type Devices } from "@w-code/devices/host";
import { deviceSources } from "./deviceSources";
import { deviceTools } from "@w-code/devices/tools";
import { themeTools } from "./agents/themeTools";
import type {
  ActiveTurn,
  AddedProject,
  Methods,
  AgentStatus,
  Job,
  Project,
  SteerMessage,
  Thread,
  WireEvent,
} from "@w-code/contracts";
import { onePassword } from "./system/onePassword";
import { readReferences, type ReadReference } from "./threads/references";
import { attachmentFiles } from "./threads/attachments";
import { secretFiles } from "./agents/secrets";
import { clip, LONGEST } from "@w-code/agents/activity";
import { commandOutputs } from "./threads/commandOutput";
import {
  forgetTurns,
  historyAdapter,
  journalsAhead,
  NEW_SESSION,
  stoppedByUser,
  TurnJournal,
} from "./threads/history";
import { changes, snapshotEffect, type Snapshot } from "./threads/checkpoints";
import { canContinue } from "./threads/continuations";

/** What the window shows in place of the bundled workbench. */
export type CustomFrontend =
  | { directory: string }
  /** A trusted dev server on this device. Nothing is asked of its address unless it is `connected`. */
  | { server: string; connected: boolean };
import { liveSockets } from "./system/live";
import {
  isJob,
  makeDispatch,
  request as rpc,
  streamResponse,
  type WorkspaceCalls,
  type HostCalls,
} from "./host/dispatch";
import { triagePrompt } from "@w-code/contracts/triage";
import { archiveMethods } from "./threads/archive";
import { StateSync } from "./threads/sync";
import { ProjectStore } from "./projects/projects";
import { originalError } from "./threads/threadEffects";
import { syncResult } from "./threads/persistence";
import { threadEdits } from "./threads/threadEdits";
import { changeThread } from "./threads/changeThread";
import { threadCommands, type Sender } from "./threads/threadCommands";
import { routing, linkTool, linkedThread } from "./host/environments";
import { threadMoves } from "@w-code/remote/move";
import { RemoteAccess, type RemoteOptions } from "@w-code/remote";
import { HostRelay } from "@w-code/remote/viaRelay";
import type { AlertEvent } from "@w-code/remote/alerts";
import { sendAsset } from "@w-code/remote/assets";
import { announceHost } from "@w-code/remote/control";
import { protocolHeader, socketToken, type SocketData } from "@w-code/remote/gateway";

export type HostOptions = {
  localEnvironment?: (enabled: boolean, wsl?: string) => void;
  connect?: {
    directory?: WindowDirectory;
    ports?: string;
    account?: import("@w-code/connect/account").AccountSource;
  };
  terminal?: boolean;
  /** Turns the built-in browser on. The folder keeps its cookies and storage. */
  browser?: string;
  /** Opens a web address in the system's browser. */
  openExternal?: (url: string) => void;
  /** Lets paired devices in, once the user turns that on. Only for the built-in workbench. */
  remote?: RemoteOptions;
  /** A folder to add to the project list and report as the project to start in. */
  root?: string;
  assets: string;
  database: string;
  /** Whether the page draws the window controls. Read again on each load. */
  windows?: boolean;
  revealEntry?: (absolutePath: string) => void;
  /** Puts a file on the clipboard of this computer, to paste in a folder or a message. */
  copyFile?: (absolutePath: string) => void;
  /** Opens files and folders in other apps on this computer. */
  launcher?: Launcher;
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
  /** Ends the app, after a question while something runs. */
  quit?: () => void;
  /**
   * What the shell can show in place of `assets`, on the same projects, threads and agents. The
   * shell asks for trust before `current` changes and then loads the window again.
   */
  customFrontend?: {
    readonly saved?: string;
    readonly current?: CustomFrontend;
    choose: () => Promise<boolean>;
    restore: () => void;
  };
  setTitle?: (title: string) => void;
  /** Marks the app's taskbar button with a count, or clears it. */
  setBadge?: (count: number, png?: Uint8Array) => void;
  /** Installs new versions of the app. Without it the app never looks for one. */
  updates?: Updater;
  cliCommand?: (action: Parameters<Methods["cliCommand"]>[0]) => Promise<ReturnType<Methods["cliCommand"]>>;
  /** What the administrator of this computer decided. The shell reads it before it starts a host. */
  policy?: Policy;
  /** Asks the CLIs whether they are signed in. A host with its own `run` asks none unless it passes this. */
  agentStatus?: typeof readStatus;
  /** Present when the shell can capture windows and the screen. */
  snapShots?: import("@w-code/snapshots").SnapShotHost;
  /** Windows that each show one thread of the main window. `path` is the page's, on this host. */
  popouts?: {
    open: (thread: string, path: string) => void;
    close: (thread: string) => void;
    setTitle: (thread: string, title: string) => void;
    showMain: () => void;
  };
  /** Hands over the prompt links that arrived since the last call. */
  promptLinks?: () => string[];
  run?: typeof runAgent;
  /** Simultaneous ordinary turns. Delegated tasks have separate capacity. */
  parallelTurns?: number;
  /** Lists an agent's own commands. A host with its own `run` lists none unless it passes this. */
  commands?: typeof agentCommands;
  /** Reads provider limits. A host with its own `run` reads none unless it passes this. */
  limits?: (signal: AbortSignal) => Promise<ProviderLimits[]>;
  /** Uses a banked reset. A host with its own `run` uses none unless it passes this. */
  redeem?: ReturnType<typeof accountReset>;
  /** Reads model prices. A host with its own `run` knows none unless it passes this. */
  prices?: ReturnType<typeof modelPrices>;
  /** The session logs of the CLIs. A host with its own `run` reads none unless it passes this. */
  logs?: LogFolders;
  /** Where the secrets of MCP servers and the tokens of quota sources are kept. Without it none can be saved. */
  mcpSecrets?: McpSecrets;
  /** Redirects the addresses CLIs are installed from and their versions are read from. */
  cliSource?: (url: string) => string;
  /** The agents' own settings files, to offer the MCP servers in them. Without it none are read. */
  agentConfigs?: AgentConfigs;
  /** The command of the 1Password CLI. Tests pass a stand-in. */
  onePassword?: string[];
  /** Keeps the tokens of the services besides GitHub, and sends their requests. */
  forges?: ForgeOptions;
  /** Writes titles and commit messages. A host with its own `run` calls no model for them unless it passes this. */
  generate?: typeof generateText;
  /** Looks up the pull requests and issues a message mentions. GitHub unless a test passes its own. */
  references?: ReadReference;
  /** Where Claude Code and Codex save conversations. A host with its own `run` lists none unless it passes this. */
  sessions?: SessionHomes;
  /** The clock scheduled tasks run by. The system clock unless a test passes its own. */
  clock?: TaskClock;
  /** Further tools for the MCP server every run of the built-in workbench gets. */
  agentTools?: AgentTool[];
  /** The address themes are found at. Open VSX unless a test passes its own. */
  themeRegistry?: string;
  /** Where Triage gets W Code's source from. */
  source?: string;
  /** What memory and disks have left. The system is asked unless a test passes its own. */
  machine?: Partial<Machine>;
  /** The devices of this computer unless a test passes its own. */
  devices?: Devices;
};

const pageOf = (req: Request) => (new URL(req.url).searchParams.get("page") ?? "").slice(0, 64);

// Adapted from unavailableHtml in T3 Code. The window's own menu restores the bundled workbench.
function unavailableFrontend(custom: CustomFrontend) {
  const server = "server" in custom;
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
  <p>${
    server
      ? "Its dev server is not running. The window reloads when you start it again."
      : "There is no index.html in this folder. The window reloads when a build puts one there."
  }</p>
  <p><code>${Bun.escapeHTML(server ? custom.server : custom.directory)}</code></p>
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

export { assetPath, lockDatabase, openDatabase, ProfileInUse } from "./host/profile";

export function startHost(options: HostOptions) {
  const scope = Scope.makeUnsafe();
  const startup = Effect.gen(function* () {
    // All listeners finish draining after the synchronous host finalizers.
    const drain = yield* Scope.fork(scope, "parallel");
    const context = yield* Layer.buildWithScope(
      hostLayer(options).pipe(
        Layer.provideMerge(Git.layer),
        Layer.provideMerge(Worktrees.layer),
        Layer.provideMerge(agentRunnerLayer),
        Layer.provideMerge(PreviewProbeLive),
      ),
      scope,
    ).pipe(Effect.mapError((error) => error.cause));
    return yield* makeHost(scope, drain).pipe(Effect.provideContext(context), Scope.provide(scope));
  });
  const result = Effect.runSyncExit(startup);
  if (Exit.isSuccess(result)) return result.value;
  // startHost is synchronous. Preserve the actual startup error for the shell.
  void Effect.runPromise(Scope.close(scope, result)).catch((error) =>
    console.error("Could not release the failed host.", error),
  );
  throw Cause.squash(result.cause);
}

const makeHost = Effect.fn("Host.start")(function* (scope: Scope.Closeable, drain: Scope.Scope) {
  const options = yield* HostConfig;
  const runner = yield* AgentRunner;
  const trees = yield* Worktrees;
  const mutations = yield* Git;
  const { db, assets } = yield* HostProfile;
  const { setup, store, configs, preferences, themes, ledger, frames } = yield* HostStores;
  const { policy } = options;
  const updates = policy?.limits.updates === false ? undefined : options.updates;
  const allows = (provider: Thread["provider"]) => allowsProvider(policy, provider);
  let stopping: Promise<void> | undefined;
  function requireOpen() {
    if (stopping) throw Error("Workspace closed");
  }
  // Start releases in dependency order, then wait for all workers before checkpointing.
  // Startup failure must release the profile synchronously, before the shell retries.
  const resourceScope = (order: "sequential" | "parallel") =>
    Effect.acquireRelease(Scope.make(order), (child, exit) => {
      const close = Scope.close(child, exit);
      if (Exit.isSuccess(exit)) return close;
      // During rollback start the close now, then wait for asynchronous disposal
      // alongside the listener once synchronous profile cleanup has finished.
      return Effect.gen(function* () {
        const closing = yield* Effect.forkChild(close, {
          startImmediately: true,
          uninterruptible: true,
        });
        yield* Scope.addFinalizer(drain, Fiber.join(closing));
      });
    });
  const workers = yield* resourceScope("parallel");
  // Admitted calls and worktree preparation may wait for each other. Interrupt
  // both in parallel and join their cleanup before checkpointing the profile.
  const requests = yield* Scope.provide(FiberSet.make(), workers);
  const runRequest = yield* FiberSet.runtimePromise(requests)();
  const forkRequest = yield* FiberSet.runtime(requests)();
  const onClose = (release: () => void | Promise<void>) =>
    Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const pending = release();
        if (pending) {
          const closing = yield* Effect.forkChild(
            Effect.promise(() => pending),
            {
              startImmediately: true,
              uninterruptible: true,
            },
          );
          yield* Scope.addFinalizer(workers, Fiber.join(closing));
        }
      }),
    );
  const logs =
    options.frontend === undefined && (options.logs || !options.run)
      ? Context.get(
          yield* Layer.build(sessionLogsLayer(db, options.logs ?? (() => logFolders(accounts.homes())))),
          SessionLogs,
        )
      : undefined;
  const readsLogs = () => logs && resolvePreferences(preferences.read(), "device").outsideUsage;
  const secrets = secretFiles(join(dirname(options.database), "secrets"));
  yield* onClose(() => secrets.close());
  const vault = onePassword(
    () => resolvePreferences(preferences.read(), "device").onePasswordAccount,
    options.onePassword,
  );
  /** What the user typed as a secret, or what it stands for in 1Password. */
  const typed = async (value: unknown) =>
    typeof value === "string" ? vault.reveal(value, true) : value;
  const attachments = attachmentFiles(join(dirname(options.database), "attachments"), store.texts);
  yield* onClose(() => attachments.close());
  const limitsStop = new AbortController();
  yield* onClose(() => limitsStop.abort());
  const agentsFolder = join(resolve(dirname(options.database)), "agents");
  const accounts = accountStore(
    db,
    options.mcpSecrets ?? noSecrets,
    join(resolve(dirname(options.database)), "accounts"),
    (account) => inUse().some((job) => accountId(job.account) === accountId(account)),
    allows,
    (agent) => installedAgent(agentsFolder, agent),
  );
  // Each read starts the CLIs. A minute covers the app start, the dialog and its tabs.
  const makeLimits = () => cachedLimits(
    () =>
      options.limits?.(limitsStop.signal) ??
      (options.run ? Promise.resolve([]) : accountLimits(accounts, limitsStop.signal)),
    60000,
  );
  let limits = makeLimits();
  const noReset = async () => {
    throw Error("This window cannot use a reset.");
  };
  const redeem = options.redeem ?? (options.run ? noReset : accountReset(accounts));
  const prices = options.prices ?? (options.run ? async () => ({}) : modelPrices());
  const noText = async () => {
    throw new TextError("This window cannot write text.");
  };
  const generators =
    options.frontend === undefined
      ? textApis(db, options.mcpSecrets ?? noSecrets, limitsStop.signal)
      : undefined;
  function textGenerators() {
    if (!generators) throw Error("Text generators require the built-in workbench.");
    if (policy?.limits.providers)
      throw Error(policy.organization + " limits the agents, which turns text generators off.");
    return generators;
  }
  const texts = Context.get(
    yield* Layer.build(
      textWriterLayer(
        options.generate ?? (options.run ? noText : generateText),
        (call, usage) => {
          if (stopping) return;
          try {
            ledger.recordText({ ...call, time: Date.now() }, usage);
          } catch (error) {
            console.error("Could not record a text's usage.", error);
          }
        },
        options.generate || options.run ? undefined : accounts.launch,
        generators,
      ),
    ),
    TextWriter,
  );
  const homes = options.sessions ?? (options.run ? undefined : sessionHomes());
  const sessions = homes && Context.get(yield* Layer.build(SavedSessions.layer(homes)), SavedSessions);
  const guides = pullGuides(db, {
    ...texts,
    write: (request) => Effect.runPromise(texts.write(request)),
  });
  const builtin = options.frontend === undefined;
  // A custom frontend works in the folders it was given and cannot look for others.
  function requireBuiltin() {
    if (!builtin) throw Error("This requires the built-in workbench.");
  }
  function windows() {
    requireBuiltin();
    if (!options.popouts) throw Error("This requires the desktop app.");
    return options.popouts;
  }
  const newProjectsFolder = resolve(dirname(options.database), "projects");
  const scratch = builtin
    ? join(realpathSync.native(resolve(dirname(options.database))), "scratch")
    : undefined;
  const ownFolders = scratch === undefined ? undefined : scratchFolders(scratch);
  const ownFolder = (project: Project, thread: Pick<Thread, "id" | "title">) =>
    project.id === scratch ? ownFolders?.create(thread) : undefined;
  // A server runs a command on this computer, so only the built-in Settings can name one.
  const mcp =
    options.frontend === undefined
      ? mcpStore(db, options.mcpSecrets ?? noSecrets, (id) => !!store.find(id), vault)
      : undefined;
  yield* onClose(() => mcp?.close());
  // Their text tells every agent what to do, so they too belong to the built-in Settings.
  const skills = builtin
    ? skillStore(join(dirname(options.database), "skills"), options.agentConfigs)
    : undefined;
  // A custom frontend picks between accounts. How they are started stays with the built-in Settings.
  const shownAccounts = () =>
    builtin
      ? accounts.entries()
      : accounts.entries().map((entry) => ({ ...entry, binary: "", args: [], env: [], home: "" }));
  async function readyProviders() {
    const onPath = await availableProviders();
    requireOpen();
    return accounts.ready(onPath);
  }
  // These start programs on this computer, so a custom frontend cannot ask for them.
  const registry =
    builtin && !options.run
      ? agentRegistry({
          accounts,
          root: agentsFolder,
          allowed: () => allows("acp"),
          source: options.cliSource,
        })
      : undefined;
  yield* onClose(() => registry?.close());
  function registryAgents() {
    if (!registry) throw Error("This requires the built-in workbench.");
    return registry;
  }
  const clis =
    builtin && !options.run
      ? cliTools({
          updateChecks: () => resolvePreferences(preferences.read(),"device").providerUpdateChecks,
          accounts,
          registry,
          source: options.cliSource,
          changed: (provider) => {
            for (const account of accounts.entries())
              if (account.provider === provider) catalog.delete(account.id);
          },
        })
      : undefined;
  yield* onClose(() => clis?.close());
  function cliRuns() {
    if (!clis) throw Error("This requires the built-in workbench.");
    return clis;
  }
  const apps = mcpApps(frames, async (project) => mcp?.forTurn(project, "claude"));
  yield* onClose(() => apps.close());
  const relay = mcpRelay();
  yield* onClose(() => relay.close());
  // The token of a service belongs to the user, so a custom frontend cannot use or replace one.
  const forgeAccess = builtin ? forgeStore(db, options.forges ?? { secrets: noSecrets }) : undefined;
  function forges() {
    if (!forgeAccess) throw Error("Services besides GitHub require the built-in workbench.");
    return forgeAccess;
  }
  const githubAccounts = githubChoices(db, builtin ? options.forges : undefined);
  /** The service that hosts this checkout's origin. */
  const pullProvider = async (root: string) => (await forgeAccess?.pulls(root)) ?? githubPulls(root, resolvePreferences(preferences.read(homeOf(root))).removeAgentCreditsOnMerge);
  const issueProvider = async (root: string, scope?: IssueScope) =>
    (await forgeAccess?.issues(root, scope)) ?? githubIssues(await github(root));
  function skillFiles() {
    if (!skills) throw Error("Skills require the built-in workbench.");
    return skills;
  }
  function mcpServers() {
    if (!mcp) throw Error("MCP servers require the built-in workbench.");
    return mcp;
  }
  const quotas =
    options.frontend === undefined
      ? limitSources(db, options.mcpSecrets ?? noSecrets, limitsStop.signal)
      : undefined;
  const quotaReads = cachedLimits(async () => quotas?.read() ?? [], 60000);
  function quotaSources() {
    if (!quotas) throw Error("Quota sources require the built-in workbench.");
    return quotas;
  }
  const feedback = builtin ? agentFeedback(db, () => resolvePreferences(preferences.read(), "device").agentFeedback) : undefined;
  const metrics = telemetry(() => resolvePreferences(preferences.read(), "device").telemetryTier);
  yield* onClose(metrics.reset);
  const health =
    options.frontend === undefined
      ? yield* openDiagnostics(options.database, {
          desktop: !!options.chooseFolder,
          tools: !options.run,
          reveal: options.revealEntry,
          projects: () => store.list().map(({ root }) => root),
          machine: options.machine,
        })
      : undefined;
  function ownHealth() {
    if (!health) throw Error("Diagnostics require the built-in workbench.");
    return health;
  }
  const ownStorage = () =>
    storage({ database: options.database, db, logs, log: ownHealth(), busy: () => jobs.size > 0 });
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
    const workspace = new Workspace(root, mutations, trees);
    // Each checkout has its own journal. Its layer also covers removal before host shutdown.
    const lifetime = Effect.runSync(Scope.fork(workers));
    const service = Context.get(
      syncResult(
        Layer.buildWithScope(TurnJournal.layer(db, store.scope(root), workspace), lifetime).pipe(
          Effect.onError(() => Scope.close(lifetime, Exit.void)),
        ),
      ),
      TurnJournal,
    );
    const journal = historyAdapter(service);
    return {
      root,
      workspace,
      journal,
      journalEffects: service,
      release: () => Effect.runSync(Scope.close(lifetime, Exit.void)),
      recovered: forkRequest(service.recoverCheckpoints(root)),
      issues: issueMethods({
        provider: (scope) => issueProvider(root, scope),
        sources: async () => (await forgeAccess?.sources()) ?? [],
      }),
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
  // Repositories inside one of those folders, with the folder each was found in.
  const repositoryHolders = new Map<string, string>();
  const owner = (root: string): string | undefined => {
    const project = store.open().find((item) => item.root === root);
    if (project) return project.id;
    const holder = repositoryHolders.get(root);
    return worktreeOwners.get(root) ?? (holder && owner(holder));
  };
  /** The folder of the project a checkout belongs to. The project's id can be a folder it was in. */
  const homeOf = (root: string) => store.find(owner(root) ?? "")?.root;
  const trackedBy = (root: string) => store.find(owner(root) ?? "")?.tracked ?? [];
  async function holdsRepository(root: string) {
    const tracking = store.open().find((project) => project.tracked?.includes(root));
    if (tracking) {
      await requireRepository(root);
      requireOpen();
      repositoryHolders.set(root, tracking.root);
      return true;
    }
    for (const holder of [...store.open().map((project) => project.root), ...worktreeOwners.keys()]) {
      const home = homeOf(holder);
      if (!home || !within(holder)(root)) continue;
      const found = findRepositories(holder, configs.read(home).ignored, worktreeOwners.has(holder));
      if (!found.some((path) => join(holder, path) === root)) continue;
      await requireRepository(root);
      requireOpen();
      created?.requireKept(root);
      repositoryHolders.set(root, holder);
      return true;
    }
    return false;
  }
  function mount(root: string) {
    let checkout = checkouts.get(root);
    if (!checkout) checkouts.set(root, (checkout = openCheckout(root)));
    return checkout;
  }
  /** `likely` is the project a worktree is said to belong to. The others are asked only if it is not. */
  async function checkout(place: unknown, likely?: string) {
    if (typeof place !== "string" || !isAbsolute(place)) throw Error("Unknown workspace");
    // The id of a project whose folder moved is the path it had before.
    const root = owner(place) ? place : (store.find(place)?.root ?? place);
    created?.requireKept(root);
    if (scratch && !owner(root) && store.find(scratch) && ownFolders?.has(root))
      worktreeOwners.set(root, scratch);
    if (!owner(root) && !(await holdsRepository(root))) {
      // A thread saved in an earlier session names its worktree. Ask Git before trusting it.
      const verify = async (projects: Project[]) => {
        const verified = await Promise.all(
          projects.map((project) =>
            resolveWorktree(project.root, { kind: "open", path: root }).then(
              (path) => path === root && project.id,
              () => false as const,
            ),
          ),
        );
        return verified.find(Boolean);
      };
      const open = worktreeSupport && existsSync(root) ? store.open() : [];
      const project =
        (await verify(open.filter(({ id }) => id === likely))) ??
        (await verify(open.filter(({ id }) => id !== likely)));
      requireOpen();
      created?.requireKept(root);
      if (!project)
        throw Error(
          created?.removed().some((item) => item.root === root)
            ? "This worktree was removed."
            : "Unknown workspace",
        );
      worktreeOwners.set(root, project);
    }
    return mount(root);
  }
  const rootOf = (thread: Thread) => thread.worktree ?? store.find(thread.project)?.root;
  const isAhead = journalsAhead(db);
  // Mounts the folders of these projects and merges what the journals recorded since the threads
  // were last saved. A worktree whose journal has nothing new waits until something works in it.
  // A missing folder keeps its threads listed.
  const restoreCheckouts = Effect.fn("Host.restoreCheckouts")(function* (
    projects: Project[],
    threads: Thread[],
  ) {
    // A scheduled run's thread is the host's to hand over until a saved state holds it.
    // So is a thread an agent started.
    threads.unshift(...tasks.unsaved(projects), ...agents.unsaved(projects));
    const owners = new Map<string, Pick<Thread, "project" | "worktree">>(
      projects.map((project) => [project.root, { project: project.id }]),
    );
    for (const { project, worktree, access, provider } of threads)
      if (worktree && (isAhead(store.scope(worktree)) || savedAccess(access, provider) !== access))
        owners.set(worktree, { project, worktree });
    // Asking Git about one worktree after another would hold up the start.
    const found = new Map<string, Checkout>();
    yield* Effect.forEach(
      owners,
      ([root, { project }]) =>
        rpc(() => checkout(root, project)).pipe(
          Effect.tap((at) => Effect.sync(() => found.set(root, at))),
          Effect.ignore,
        ),
      { concurrency: 4, discard: true },
    );
    requireOpen();
    const activeTurns: ActiveTurn[] = [];
    for (const [root, belongs] of owners) {
      const at = found.get(root);
      if (!at) continue;
      yield* Fiber.join(at.recovered);
      requireOpen();
      const mine = threads.filter((thread) => rootOf(thread) === root);
      const now = new Map(
        (yield* at.journalEffects.recover(mine, belongs)).map((thread) => [thread.id, thread]),
      );
      for (const [i, { id }] of threads.entries()) {
        threads[i] = now.get(id) ?? threads[i];
        now.delete(id);
      }
      threads.unshift(...now.values());
      activeTurns.push(
        ...(yield* at.journalEffects.activeTurns()).map((turn) => ({ ...turn, workspace: root })),
      );
    }
    return activeTurns;
  });
  const restore = (projects: Project[], threads: Thread[]) =>
    runRequest(restoreCheckouts(projects, threads).pipe(Effect.mapError((error) => error.cause)));
  let startProject = options.root === undefined ? undefined : store.add(options.root).id;

  const replies = new Map<string, AgentReplies["Service"]>();
  const remembered = approvals(db);
  const lists = lastLists(db);
  const lastPulls = lists<PullPage>("pulls");
  const lastIssues = lists<IssuePage>("issues");
  /** The address itself is not kept, since it can hold a password. */
  async function listedAt(root: string, scope?: IssueScope) {
    if (scope) return JSON.stringify([root, scope.host, scope.repository]);
    const remote = parseRemote(await git(root, "remote", "get-url", "origin").catch(() => ""));
    return JSON.stringify([root, remote?.host, remote?.path]);
  }
  const writers = new Map<(event: WireEvent) => void, string>();
  type Running = {
    stop: AbortController;
    root: string;
    account: AccountRef;
    folders?: string[];
    /** Present while the provider reads further messages for this turn. */
    steer?: (message: SteerMessage) => Promise<boolean>;
  };
  const jobs = new Map<string, Running>();
  const runInSlot = turnSlots(options.parallelTurns);
  const codexPool = createCodexPool();
  yield* onClose(() => codexPool.close());
  const background = yield* Scope.fork(scope);
  const left = Context.get(
    yield* Layer.buildWithScope(
      backgroundProcessesLayer({
        wake: (settings, news) => agents.wake(settings, news),
        busy: (thread) => jobs.has(thread),
        dropped: (id) =>
          isPutAway(sync ? savedThread(id) : store.read().threads.find((thread) => thread.id === id)),
        changed: () => agents.changed(),
        use: useCli,
      }),
      background,
    ),
    BackgroundProcesses,
  );
  /** The turns that run, and the processes that stay for a command after theirs. */
  const inUse = () => [...jobs.values(), ...left.kept()];
  /** Stops the turn of a thread, or what its last turn left running. */
  function stopThread(id: string) {
    const job = jobs.get(id);
    job?.stop.abort();
    return !!job || left.close(id);
  }
  const outputs = commandOutputs();
  const repositoryAround = (folder: string): string | undefined => {
    if (existsSync(join(folder, ".git"))) return folder;
    const parent = dirname(folder);
    return parent === folder ? undefined : repositoryAround(parent);
  };
  /** Whether an agent works in a repository, or around it when it is one in a project. */
  const working = (root: string) =>
    [...jobs.values()].some(
      (job) =>
        [root, repositoryHolders.get(root)].includes(job.root) || repositoryAround(job.root) === root,
    );
  let releaseAwake: (() => void) | undefined;
  function syncAwake() {
    const wanted = !stopping && jobs.size > 0 && resolvePreferences(preferences.read()).keepAwake;
    if (wanted) releaseAwake ??= keepAwake();
    else {
      releaseAwake?.();
      releaseAwake = undefined;
    }
  }
  const devices =
    options.devices ??
    createDevices({
      log: join(dirname(options.database), "emulator.log"),
      scrcpy: join(assets, "scrcpy-server"),
      manageTools: true,
    });
  const sourceMethods = deviceSources(
    db,
    devices,
    options.mcpSecrets ?? noSecrets,
    (token) => vault.reveal(token),
    (id) => {
      const thread = sync ? savedThread(id) : store.read().threads.find((item) => item.id === id);
      return thread && rootOf(thread);
    },
    () => !builtin || isDecided(policy, "deviceMachines"),
  );
  yield* onClose(() => devices.close());
  yield* onClose(() => options.snapShots?.close());
  function configureCapture() {
    const settings = resolvePreferences(preferences.read(), "device");
    options.snapShots?.configure(settings);
    if (builtin) devices.configure(settings);
  }
  configureCapture();
  // Routes were saved per project folder when each folder had its own host.
  const connectKey = options.frontend ?? "workbench";
  if (store.migrated.length && db.query("SELECT 1 FROM sqlite_master WHERE name='connect_routes'").get())
    for (const root of store.migrated)
      db.run(
        "INSERT OR IGNORE INTO connect_routes SELECT ?,route,data FROM connect_routes WHERE workspace=?",
        [connectKey, root],
      );
  const connect = policy?.limits.connect === false ? undefined : options.connect;
  const connections =
    connect &&
    createConnect(db, connectKey, {
      ...connect,
      activity: () => jobs.size,
    });
  yield* onClose(() => connections?.close());
  const accountOrigin = options.connect?.account?.origin;
  const token = crypto.randomUUID();
  const catalog = new Map<string, Promise<Model[]>>();
  const terminals = Context.get(
    yield* Layer.buildWithScope(
      terminalLayer(
        (root) => {
          created?.requireKept(root);
          if (!checkouts.has(root)) return;
          const project = homeOf(root) ?? root;
          // A setup command can copy what Git leaves out, such as .env, from the project's own folder.
          return { WCODE_PROJECT_ROOT: project, WCODE_WORKTREE_PATH: project === root ? "" : root };
        },
        token,
        () => resolvePreferences(preferences.read(), "device").terminalShells,
      ).pipe(Layer.provide(PtyAdapterLive)),
      scope,
    ),
    TerminalManager,
  );
  const previews = Context.get(
    yield* Layer.buildWithScope(
      previewLayer(
        () => "http://127.0.0.1:" + server.port,
        (root, path) => {
          if (attachments.holds(root)) return attachments.find(join(root, path));
          const open = checkouts.get(root);
          if (!open) throw Error("This project is closed.");
          return open.workspace.existingFile(path);
        },
        (root, file) => {
          if (!checkouts.has(root)) throw Error("This project is closed.");
          return outsideFile(file);
        },
      ),
      drain,
    ),
    WorkspacePreviews,
  );
  const probe = yield* PreviewProbe;
  const ownPorts = (): number[] => [server.port!, ...(remote?.port() ? [remote.port()] : [])];
  const browser = options.browser
    ? Context.get(
        yield* Layer.buildWithScope(
          browserLayer({
            db,
            folder: options.browser,
            token,
            ports: ownPorts,
            defaults() {
              const settings = resolvePreferences(preferences.read(), "device");
              const { browserSize, browserZoom, browserScheme: scheme } = settings;
              return {
                viewport: presetSize(browserSize),
                zoom: browserZoom / 100,
                scheme,
                profile: settings.browserDefaultProfile,
              };
            },
            profileRemoved(id) {
              if (!isDecided(policy, "browserDefaultProfile") && preferences.read().device.browserDefaultProfile === id) {
                preferences.update("device", { browserDefaultProfile: null });
                changed();
              }
            },
            reveal: options.revealEntry,
          }).pipe(Layer.provide(ChromiumLauncherLive)),
          workers,
        ),
        BrowserSessions,
      )
    : undefined;
  // Several pages of the built-in workbench can work on its state at once.
  const sync = builtin
    ? Context.get(
        yield* Layer.buildWithScope(
          StateSync.layer(() =>
            [...checkouts.values()].flatMap((at) =>
              at.journal.activeTurns().map((turn) => ({ ...turn, workspace: at.root })),
            ),
          ).pipe(Layer.provide(Layer.succeed(ProjectStore, store.effects))),
          scope,
        ),
        StateSync,
      )
    : undefined;
  const changed = () => {
    if (sync) syncResult(sync.changed());
  };
  const savedThread = (id: string) => sync && syncResult(sync.thread(id));
  const keybindings = options.frontend === undefined && options.database !== ":memory:"
    ? keybindingsFile(options.database, preferences, changed) : undefined;
  if (keybindings) {
    yield* onClose(keybindings.close);
    keybindings.start();
  }
  const preferenceSnapshot = () => ({
    keybindingsProblem: keybindings?.problem,
    device: preferences.read().device,
    projects: Object.fromEntries(
      store.list().map((project) => [project.id, preferences.read(project.root).project]),
    ),
    shared: Object.fromEntries(
      store.list().map((project) => [project.id, configs.settings(project.root)]),
    ),
  });
  const settingsAt = (at: Checkout) => resolvePreferences(preferences.read(homeOf(at.root)));
  const location = (settings: Preferences) =>
    settings.worktreeFolder || resolve(dirname(options.database), "worktrees");
  /** What new worktrees of a checkout's project follow. */
  const checkoutCache = resolve(dirname(options.database), ".w-code-checkout-cache");
  function worktreeSettings(at: Checkout, fromRemote?: boolean) {
    const settings = settingsAt(at);
    return {
      ...settings,
      worktreeFolder: location(settings),
      checkoutCache: settings.fastWorktreeCheckout ? checkoutCache : undefined,
      worktreeFromRemote: fromRemote ?? settings.worktreeFromRemote,
      sparsePatterns: configs.sparsePatterns(homeOf(at.root) ?? at.root),
    };
  }
  // Worktrees live in the built-in workbench, so only its host may remove them.
  const created = worktreeSupport
    ? Context.get(
        yield* Layer.buildWithScope(
          WorktreeCleanup.layer(db, {
            onResult: (report) => cleanup?.worktreeResult(report),
            clock: options.clock,
            find: store.find,
            open: store.open,
            state: store.read,
            preferences: preferences.read,
            restoreRepositories: (home, folder, branch) =>
              restoreRepositories(home, folder, branch, configs.read(home).ignored),
            busy(folder) {
              if (
                [...jobs.values()].some((job) => [job.root, ...(job.folders ?? [])].some(within(folder)))
              )
                return "An agent is working in it. Stop it or wait until it is done.";
              if (left.kept().some((kept) => [kept.root, ...(kept.folders ?? [])].some(within(folder))))
                return "A command that an agent started is running in it. Stop it first.";
              if (terminals.folders().some(within(folder)))
                return "A terminal is open in it. Close the terminal first.";
            },
            release(folder) {
              for (const root of [...checkouts.keys(), ...worktreeOwners.keys()].filter(
                within(folder),
              )) {
                checkouts.get(root)?.search?.abort();
                checkouts.get(root)?.release();
                checkouts.delete(root);
                worktreeOwners.delete(root);
              }
            },
          }).pipe(Layer.provide(WorktreeRemovalService.layer)),
          workers,
        ).pipe(Effect.mapError((error) => error.cause)),
        WorktreeCleanup,
      )
    : undefined;
  const ahead = worktreeSupport
    ? Context.get(
        yield* Layer.buildWithScope(WorktreesAhead.layer(db, options.clock), workers).pipe(
          Effect.mapError((error) => error.cause),
        ),
        WorktreesAhead,
      )
    : undefined;
  function createdWorktrees() {
    if (!created) throw Error("Worktrees require the built-in workbench.");
    return created;
  }
  const cleanup: ReturnType<typeof maintenance> | undefined = builtin ? maintenance({
    db,
    database: options.database,
    browser: options.browser,
    recording: path => !!browser?.recording(path),
    settings: () => resolvePreferences(preferences.read(), "device"),
    worktreesEnabled: () => !!created && (worktreeRulesEnabled(resolvePreferences(preferences.read())) ||
      store.list().some(({root}) => worktreeRulesEnabled(resolvePreferences(preferences.read(root))))),
    worktrees: () => runRequest(createdWorktrees().run()),
  }) : undefined;
  yield* onClose(() => cleanup?.close());
  const scoped = {
    issueList(at, filters, after, scope) {
      return Effect.gen(function* () {
        if (after || filters.q) return yield* rpc(() => at.issues.issueList(filters, after, scope));
        const [place, page] = yield* Effect.all(
          [rpc(() => listedAt(at.root, scope)), rpc(() => at.issues.issueList(filters, after, scope))],
          { concurrency: 2 },
        );
        return lastIssues.keep(place, filters, page);
      });
    },
    lastIssues: async (at, filters, scope) => lastIssues.read(await listedAt(at.root, scope), filters),
    issueDetail: (at, ...args) => at.issues.issueDetail(...args),
    issueComments: (at, ...args) => at.issues.issueComments(...args),
    issueOptions: (at, ...args) => at.issues.issueOptions(...args),
    issueAction: (at, ...args) => at.issues.issueAction(...args),
    issueSources: (at) => at.issues.issueSources(),
    createIssue: (at, ...args) => at.issues.createIssue(...args),
    turns: (at, thread) => at.journalEffects.turns(thread),
    turnEvents: (at, thread, turn, after) => at.journalEffects.turnEvents(thread, turn, after),
    turnChanges: (at, thread, turn) => at.journalEffects.turnChanges(thread, turn),
    largeTurnDiff: (at, thread, turn) =>
      Effect.map(at.journalEffects.turnChanges(thread, turn), largeTurnDiff),
    turnPatches: (at, thread, turn) => at.journalEffects.turnPatches(thread, turn),
    previewCheckpoint(at, ...args) {
      at.validate();
      return at.journalEffects.previewCheckpoint(...args);
    },
    forgetPendingRestore(at, ...args) {
      at.validate();
      return at.journalEffects.forgetPendingRestore(...args);
    },
    restoreCheckpoint(at, ...args) {
      at.validate();
      return at.journalEffects.restoreCheckpoint(...args);
    },
    rewindThread(at, ...args) {
      return Effect.gen(function* () {
        yield* Fiber.join(at.recovered);
        requireOpen();
        at.validate();
        return yield* at.journalEffects.rewindThread(...args);
      });
    },
    agentCommands(at, provider, access, account) {
      return Effect.gen(function* () {
        if (!isProvider(provider) || !isRunAccess(access)) throw Error("Invalid agent");
        const signal = AbortSignal.any([limitsStop.signal, AbortSignal.timeout(20000)]);
        const scope = {
          cwd: at.root,
          access,
          signal,
          skills: skills
            ? yield* skills.folder.effect().pipe(Effect.mapError(skillPublicError))
            : undefined,
        };
        if (options.commands) return yield* rpc(() => options.commands!(provider, scope));
        if (options.run) return [];
        const ref = { provider, account };
        const override = settingsAt(at).providerOverrides[accountId(ref)];
        const launch = yield* rpc(() => accounts.launch(ref, override));
        return yield* rpc(() => agentCommands(provider, scope, launch));
      });
    },
    list: (at, path) => at.workspace.effects.list(path),
    explore: (at, path) => at.workspace.explore(path),
    exploreMany: (at, paths) => at.workspace.exploreMany(paths),
    findPaths: (at, query, showHidden) => at.workspace.findPaths(query, showHidden),
    files: (at) => at.workspace.files(),
    changeEntry: (at, operation) => at.workspace.changeEntry(operation),
    revealEntry(at, path) {
      if (!options.revealEntry) throw Error("Reveal is only available on desktop");
      options.revealEntry(at.workspace.existingEntry(path));
      return true;
    },
    async openIn(at, path, target, place) {
      if (!options.launcher) throw Error("Only the desktop app can open other apps.");
      const entry = path ? at.workspace.existingEntry(path) : at.root;
      if (target !== "default") await options.launcher.open(target, entry, at.root, checkPlace(place));
      else if (runsWhenOpened(entry)) throw Error("Opening this file would run it.");
      else if (!options.launcher.openDefault(entry)) throw Error("No app could open this.");
      return true;
    },
    async attachFolder(at, path) {
      if (!options.chooseFolder || this.device) return existingFolder(path);
      const folder = await options.chooseFolder(at.root);
      return folder === undefined ? null : existingFolder(folder);
    },
    replyImage: (at, path) => replyImage(at.root, path, builtin),
    locateFiles: (at, ...args) => at.workspace.locateFiles(...args),
    previewFile(at, path) {
      // They come from an address of their own, which only this computer reaches.
      if (this.device) throw Error("Previews open only in W Code on the computer itself.");
      return previews.file(at.root, path);
    },
    replyFile(at, named) {
      const caller = this;
      return Effect.gen(function* () {
        if (caller.device) throw Error("This file opens only in W Code on the computer itself.");
        const { file, path } = replyFile(at.root, named, builtin);
        return {
          file,
          ...(yield* path !== undefined
            ? previews.file(at.root, path)
            : previews.outside(at.root, file)),
        };
      });
    },
    revealReplyFile(at, named) {
      if (!options.revealEntry) throw Error("Reveal is only available on desktop");
      const { file, path } = replyFile(at.root, named, builtin);
      options.revealEntry(path !== undefined ? at.workspace.existingEntry(path) : file);
      return true;
    },
    copyFile(at, named) {
      if (!options.copyFile) throw Error("Only the desktop app can copy files.");
      const { file, path } = replyFile(at.root, named, builtin);
      options.copyFile(path !== undefined ? at.workspace.existingFile(path) : file);
      return true;
    },
    read: (at, path) => at.workspace.effects.read(path),
    save: (at, path, text, version) => at.workspace.effects.save(path, text, version),
    search: (at, q) => at.workspace.search(q),
    searchContents(at, query) {
      at.search?.abort();
      at.search = new AbortController();
      return at.workspace.searchContents(query, at.search.signal);
    },
    git: (at) => at.workspace.checkout.status(),
    worktreeBranches: (at) => worktreeBranches(at.root),
    worktrees(at, thread) {
      return Effect.gen(function* () {
        if (!worktreeSupport) throw Error("Worktrees require the built-in workbench.");
        const catalog = yield* trees.list(at.root);
        requireOpen();
        const source = worktreeOrigin.get(at.root)?.source;
        const linked = new Set(linkedCheckouts.all(at.root, thread ?? "").map((row) => row.root));
        for (const tree of catalog.trees) {
          if (tree.path === source) tree.link = "Source checkout";
          else if (linked.has(tree.path)) tree.link = "From this thread";
          if (created?.made(tree.path)) tree.created = true;
        }
        return { ...catalog, context: worktreeContext(thread) };
      });
    },
    worktreeStart(at) {
      return Effect.gen(function* () {
        const home = homeOf(at.root);
        const start = worktreeSupport ? yield* trees.start(at.root) : null;
        if (!start || !home) return start;
        const repositories = yield* rpc(() => joinable(home, configs.read(home).ignored));
        return { ...start, ...(repositories.length && { repositories }) };
      });
    },
    prepareWorktree(at, ref, fromRemote) {
      const home = homeOf(at.root);
      if (typeof ref !== "string") throw Error("Unknown branch");
      return home && ahead
        ? Effect.as(ahead.prepare(home, ref, worktreeSettings(at, fromRemote)), null)
        : null;
    },
    openWorktree(at, request) {
      return Effect.gen(function* () {
        const project = owner(at.root);
        const home = homeOf(at.root);
        if (!worktreeSupport || !project || !home)
          throw Error("Worktrees require the built-in workbench.");
        const context = request.kind === "create" ? request.context : undefined;
        const reviewed = context && worktreeContext(context.thread);
        if (context !== undefined && (!reviewed || reviewed.text !== context.text))
          throw Error("The request changed or is unavailable. Refresh and review the context again.");
        const options = request.kind === "create" ? worktreeSettings(at, request.fromRemote) : undefined;
        const root = yield* trees.resolveWorktree(
          at.root,
          request,
          options,
          (root, commit) => {
            requireOpen();
            if (request.kind === "create") created?.record(root, project, request.branch, commit);
          },
          // resolveWorktree owns the claim until publication or rollback.
          async (commit) => {
            if (request.kind === "create" && options && ahead)
              return runWorkspace(ahead.take(home, request, options, request.branch, commit));
          },
        );
        if (request.kind === "create" && request.repositories?.length) {
          const { branch, ref, repositories } = request;
          yield* rpc(() =>
            addRepositories(home, root, repositories, {
              branch,
              ref,
              ignored: configs.read(home).ignored,
              options,
            }),
          ).pipe(
            Effect.onError(() => Effect.ignore(trees.dropWorktree(home, root, branch))),
            Effect.uninterruptible,
          );
        }
        requireOpen();
        created?.requireKept(root);
        if (!store.find(project)) throw Error("Unknown workspace");
        if (reviewed)
          db.run("INSERT OR IGNORE INTO worktreeLinks(root,source,thread) VALUES(?,?,?)", [
            root,
            at.root,
            reviewed.thread,
          ]);
        // The main checkout can be opened from one of its worktrees. It is the project itself.
        if (root !== home) worktreeOwners.set(root, project);
        mount(root);
        return { root, draft: reviewed?.text };
      });
    },
    worktreeLoss: (at, path) => createdWorktrees().inspect(owner(at.root), path),
    worktreeLosses: (at) => createdWorktrees().losses(owner(at.root)),
    removeWorktree: (at, path, removal) => createdWorktrees().remove(owner(at.root), path, removal),
    restoreWorktree: (at, path) =>
      Effect.map(createdWorktrees().restore(owner(at.root), path), (root) => ({ root })),
    diff: (at, p, scope, from) => at.workspace.checkout.diff(p, scope, from),
    indexIndentation: (at, p) => at.workspace.checkout.indexIndentation(p),
    sourceFiles: (at, request) => at.workspace.sourceFiles(request),
    gitAction: (at, action) => at.workspace.checkout.gitAction(action),
    generateTitle(at, { thread, provider, account, message, previous }) {
      return Effect.gen(function* () {
        if (typeof message !== "string" || !message.trim()) throw Error("Nothing to title");
        const settings = settingsAt(at);
        const { title } = yield* texts.write({
          kind: "title",
          thread,
          provider,
          account,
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
        if (!clean) return yield* Effect.fail(new TextError("The model gave no usable title."));
        return clean;
      });
    },
    generateBranchName(at, { thread, provider, account, message }) {
      return Effect.gen(function* () {
        if (typeof message !== "string" || !message.trim()) throw Error("Nothing to name it after");
        const settings = writerSettings(settingsAt(at));
        const { branchNaming: naming, branchInstructions, branchPrefix } = settings;
        const { branch } = yield* texts.write({
          ...{ kind: "branch", thread, provider, account, settings },
          prompt: () => branchPrompt({ message, naming, instructions: branchInstructions }),
          keys: ["branch"],
        });
        const name = cleanBranch(branch, naming, branchPrefix);
        if (!name) return yield* Effect.fail(new TextError("The model gave no usable name."));
        return name;
      });
    },
    suggestPrompt(at, { thread, provider, account, conversation }) {
      return Effect.gen(function* () {
        if (typeof conversation !== "string" || !conversation.trim()) throw Error("Nothing to go by");
        const settings = settingsAt(at);
        if (!settings.suggestPrompts) return "";
        const { suggestion } = yield* texts.write({
          kind: "suggestion",
          thread,
          provider,
          account,
          settings,
          prompt: () => suggestionPrompt(conversation),
          keys: ["suggestion"],
        });
        return cleanSuggestion(suggestion);
      });
    },
    generateCommitMessage(at, thread, provider, account) {
      return Effect.gen(function* () {
        const settings = writerSettings(settingsAt(at));
        const style = settings.commitStyle;
        let skipped: string[] = [];
        const answer = yield* texts.write({
          kind: "commit",
          thread,
          provider,
          account,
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
        if (!message) return yield* Effect.fail(new TextError("The model gave no usable message."));
        return { message, skipped };
      });
    },
    cancelCommitMessage: (_, thread) => texts.cancel("commit", thread),
    generatePullText(at, thread, provider, base, account) {
      return Effect.gen(function* () {
        const settings = writerSettings(settingsAt(at));
        let skipped: string[] = [];
        const answer = yield* texts.write({
          kind: "pull",
          thread,
          provider,
          account,
          settings,
          async prompt() {
            const changes = await at.workspace.branchChanges(base, PATCH_LIMIT);
            skipped = changes.skipped;
            if (!changes.commits.length) throw Error("There are no commits to describe.");
            return pullPrompt({
              ...changes,
              base,
              template: settings.followChangeRequestTemplates ? changes.template : undefined,
              instructions:
                settings.commitStyle === "custom"
                  ? settings.commitInstructions || settings.pullInstructions
                  : settings.pullInstructions ||
                    (settings.commitStyle === "conventional"
                      ? "Use a Conventional Commit prefix and keep the title and description short."
                      : "Follow the repository's writing conventions as shown in the commits."),
            });
          },
          keys: ["title", "body"],
        });
        const written = cleanPull(answer);
        if (!written) return yield* Effect.fail(new TextError("The model gave no usable title."));
        return { ...written, skipped };
      });
    },
    cancelPullText: (_, thread) => texts.cancel("pull", thread),
    pulls(at, filters, after) {
      return Effect.gen(function* () {
        const provider = yield* rpc(() => pullProvider(at.root));
        if (after || filters.search) return yield* rpc(() => provider.list(filters, after));
        const [place, page] = yield* Effect.all(
          [rpc(() => listedAt(at.root)), rpc(() => provider.list(filters, after))],
          { concurrency: 2 },
        );
        return lastPulls.keep(place, filters, page);
      });
    },
    lastPulls: async (at, filters) => lastPulls.read(await listedAt(at.root), filters),
    pull: async (at, ref) => (await pullProvider(at.root)).detail(ref),
    pullLinks: async (at, refs) => (await pullProvider(at.root)).links(refs),
    pullFiles: async (at, ref, page, commit) => (await pullProvider(at.root)).files(ref, page, commit),
    pullCommits: async (at, ref) => (await (await pullProvider(at.root)).commits?.(ref)) ?? [],
    pullViewed: async (at, ref) => (await pullProvider(at.root)).viewed(ref),
    pullOptions: async (at, search) => (await pullProvider(at.root)).options(search),
    async pullAction(at, ref, action) {
      return (await (await pullProvider(at.root)).act(ref, action)) ?? null;
    },
    checkoutPull(at, ref, place) {
      return Effect.gen(function* () {
        const project = owner(at.root);
        if (place !== "worktree" && place !== "checkout") throw Error("Unknown place");
        if (place === "worktree" && (!worktreeSupport || !project))
          throw Error("Worktrees require the built-in workbench.");
        const { scope, detail } = yield* rpc(() => pullProvider(at.root));
        const pull = yield* rpc(() => detail(typeof ref === "number" ? { ...scope, number: ref } : ref));
        const done = yield* at.workspace.checkout.checkoutPull({
          ...{ pull, place, busy: working },
          options: place === "worktree" ? worktreeSettings(at) : undefined,
          created(root, branch, commit) {
            requireOpen();
            created?.record(root, project!, branch, commit);
          },
        });
        requireOpen();
        if (place === "worktree") {
          created?.requireKept(done.root);
          if (!store.find(project!)) throw Error("Unknown workspace");
          if (done.root !== homeOf(at.root)) worktreeOwners.set(done.root, project!);
          mount(done.root);
        }
        return { ...done, link: linkOf(pull) };
      });
    },
    pullReactions: async (at, ref, ids) => (await pullProvider(at.root)).reactions(ref, ids),
    signedUpload: async (at, url) => signedUpload((await originRepository(at.root)) ?? "", url),
    pullGuide: async (_, url) => guides.read(url),
    writePullGuide: async (at, thread, provider, pull, account) =>
      guides.write(await pullProvider(at.root), pull, {
        ...{ thread, provider, account },
        settings: settingsAt(at),
      }),
    cancelPullGuide: async (_, url) => guides.cancel(url),
    branches: (at) => at.workspace.checkout.branches(),
    repositories: (at) =>
      repositories(
        at.root,
        configs.read(homeOf(at.root) ?? at.root).ignored,
        worktreeOwners.has(at.root),
        trackedBy(at.root),
      ),
    branchAction(at, action) {
      return Effect.gen(function* () {
        const wait = () => {
          if (working(at.root))
            throw Error("An agent is working in this folder. Try again when it is done.");
        };
        wait();
        if (action.kind === "update") {
          yield* rpc(() => fetchRemote(at.root));
          wait();
        }
        return yield* at.workspace.checkout.branchAction(action);
      });
    },
    push(at, head) {
      return Effect.gen(function* () {
        yield* at.workspace.checkout.push(head);
        return true;
      });
    },
    cancelPush: (at) => at.workspace.checkout.cancelPush(),
    async publishState(at) {
      const pulls = await pullProvider(at.root).then(
        () => true,
        () => false,
      );
      return { ...(await publishState(at.root)), pulls };
    },
    initGit(at) {
      return Effect.gen(function* () {
        if ((yield* at.workspace.checkout.status()).checkout)
          throw Error("This folder is in a Git repository already.");
        yield* initRepositoryEffect(at.root).pipe(Effect.provideService(Git, mutations));
        return true;
      });
    },
    publishRepository(at, name, visibility, account = "github") {
      return Effect.gen(function* () {
        requireBuiltin();
        if (typeof name !== "string") throw Error("Enter the repository as owner/name.");
        if ((yield* rpc(() => publishState(at.root))).origin)
          throw Error("This repository has a remote named origin already.");
        return yield* rpc(() =>
          publish(at.root, name.trim(), visibility, account, forges().accounts, options.forges?.origin),
        );
      });
    },
    pullDraft: async (at, base) => (await pullProvider(at.root)).draft(at.workspace, base),
    createPull: async (at, input) => (await pullProvider(at.root)).create(at.workspace, input),
    fetchRemote(at, allowAutoPull) {
      return Effect.gen(function* () {
        yield* rpc(() => fetchRemote(at.root));
        if (allowAutoPull === true && builtin && settingsAt(at).defaultAutoPull)
          yield* rpc(() => fastForwardDefault(at.root, () => working(at.root)));
        return yield* at.workspace.checkout.status();
      });
    },
    async openFrontend(at) {
      const project = store.find(owner(at.root) ?? "");
      return (project && (await options.openFrontend?.(project.root))) ?? false;
    },
  } satisfies WorkspaceCalls<Checkout>;
  /** Lets go of a project's folders once `leave` took it out. Refuses while a thread runs. */
  function unload({ id, name }: Project, leave: () => void) {
    const owned = [...checkouts.keys()].filter((root) => owner(root) === id);
    const { threads } = store.read();
    const mine = new Set(threads.filter((thread) => thread.project === id).map((thread) => thread.id));
    if ([...jobs].some(([thread, job]) => mine.has(thread) || owned.includes(job.root)))
      throw Error("Stop the running threads in " + name + " first.");
    leave();
    for (const thread of mine) left.close(thread);
    changed();
    // A worktree can be a project of its own and the workspace of another project's thread.
    const used = new Set(threads.filter((thread) => !mine.has(thread.id)).map(rootOf));
    const roots = owned.filter((root) => !used.has(root));
    terminals.close(roots);
    for (const root of roots) {
      checkouts.get(root)?.search?.abort();
      checkouts.get(root)?.release();
      checkouts.delete(root);
      worktreeOwners.delete(root);
    }
  }
  const attachProject = Effect.fn("Host.attachProject")(function* (project: Project) {
    changed();
    const { threads, recovery } = yield* store.effects.saved(project);
    const activeTurns = yield* restoreCheckouts([project], threads);
    return {
      project,
      threads,
      preferences: preferences.read(project.root).project,
      shared: configs.settings(project.root),
      recovery: recovery && { [project.root]: recovery },
      activeTurns,
    } satisfies AddedProject;
  });
  const attach = (project: Project) =>
    runRequest(attachProject(project).pipe(Effect.mapError((error) => error.cause)));
  // A host with its own `run` has no CLI to look for.
  const found = async () =>
    options.run
      ? { codex: allows("codex"), claude: allows("claude") }
      : accounts.found(await availableProviders());
  function projectRoot(id: string) {
    const project = store.find(id);
    if (!project || project.archived) throw Error("Unknown project");
    return project.root;
  }
  const labs = () => resolvePreferences(preferences.read(), "device");
  const compactions = claudeCompactions();
  yield* onClose(() => compactions.close());
  const guestLinksEnabled = () => policy?.limits.connect !== false && labs().guestSharingEnabled;
  const tasks = scheduledTasks(db, {
    workflows: labs(),
    workflowFolder: resolve(dirname(options.database), "workflows"),
    frontend: options.frontend,
    clock: options.clock,
    projects: store.list,
    providers: found,
    start: async (job, claim) => ({ done: lastEvent(await run(job, claim)) }),
    async thread(id) {
      const listed = [...store.read().threads, ...tasks.unsaved(store.open())];
      const owner = listed.find((thread) => thread.id === id)?.project;
      const project = store.open().find((item) => item.id === owner);
      if (!project) return;
      const { threads } = store.saved(project);
      await restore([project], threads);
      const thread = threads.find((item) => item.id === id);
      const workspace = thread && rootOf(thread);
      if (!workspace) return;
      // The model and level the composer would send.
      const models = await methods.models(thread.provider, thread.account);
      const model = thread.model || firstModel(models)?.id || "";
      const known = findModel(models, model);
      const levels = known?.efforts;
      const offered = !levels || levels.some((level) => level.id === thread.effort);
      const effort = offered ? thread.effort : undefined;
      return {
        thread: { ...store.whole(thread), model, effort, ...optionsFor(known, thread) },
        workspace,
      };
    },
    busy: (thread) => jobs.has(thread),
    steer: (thread, prompt) => methods.steer(thread, { text: prompt, prompt }),
    stop: stopThread,
    goesOn: (thread) => !!cutShort([thread])?.length,
    secrets: options.mcpSecrets ?? noSecrets,
    async source({ id, root }, kind) {
      if (kind === "pulls") return pullSource(await pullProvider(root));
      // The team or project the user picked on the Issues page, if any.
      const picked = store.read().issuePreferences?.sources?.[id];
      return issueSource(await issueProvider(root, picked && issueScope(picked)));
    },
    place: (project, options, signal) =>
      runPlace(project, options, signal, {
        open: async (project, request) =>
          (await runRequest(scoped.openWorktree(await checkout(project.root), request))).root,
        prefix: (project) => resolvePreferences(preferences.read(project.root)).branchPrefix,
        actions: (project) => [
          ...(project.actions ?? resolvePreferences(preferences.read()).defaultActions),
          ...configs.read(project.root).actions.filter((action) => action.allowed),
        ],
      }),
  });
  // Fence the scheduler before an interrupted turn can look like a failed run.
  // Its asynchronous cleanup joins the other workers before SQLite is released.
  const scheduler = yield* Scope.fork(scope);
  yield* Scope.provide(
    onClose(() => tasks.close()),
    scheduler,
  );
  const forThreads = {
    cancel: stopThread,
    // A host with its own `run` has no CLI to look for.
    accounts: () =>
      accounts
        .entries()
        .map((entry) => (options.run ? { ...entry, installed: allows(entry.provider) } : entry)),
    models: async ({ provider, account }: AccountRef) =>
      (await methods.models(provider, account)).filter((model) => !model.hidden),
    activity: (id: string) =>
      !jobs.has(id) ? "idle" : replies.get(id)?.waiting() ? "waiting for the user" : "working",
    async read() {
      const { threads } = store.read();
      await restore(store.open(), threads);
      return threads;
    },
    whole: store.whole,
    /** `base` is the branch to start from. Without one it is the branch checked out in `root`. */
    async createWorktree(root: string, branch: string, base?: string) {
      const { trees, bases } = await worktrees(root);
      const from = base ?? trees.find((tree) => tree.current)?.branch;
      const found = bases.find((item) => item.ref === from);
      if (!found && base) throw Error("There is no branch " + base + ".");
      if (!found) throw Error("Check out a branch first. The new worktree starts from it.");
      const request = { kind: "create" as const, branch, ...found };
      return (await runRequest(scoped.openWorktree(await checkout(root), request))).root;
    },
  } satisfies Partial<Parameters<typeof agentApp>[1]>;
  const edits = threadEdits({
    store,
    reload: changed,
    unsaved: (projects) => [...tasks.unsaved(projects), ...agents.unsaved(projects)],
    delivered(threads) {
      tasks.delivered(threads);
      agents.delivered(threads);
    },
  });
  const linkCreated = pullLinker(pullProvider, edits);
  const forTools = {
    read: forThreads.read,
    projects: store.list,
    rootOf,
    running: (thread: string) => jobs.has(thread),
    edits,
  };
  const environments = {
    projects:store.open,
    origin:(root:string)=>git(root,"remote","get-url","origin"),
    machines:()=>policy?.limits.connect===false?[]:remote?.listed()??[],
    local:()=>remote?.preferences("")??{},
    ask:(id:string,method:string,args:unknown[])=>{
      if(!remote) throw Error("Other machines are unavailable.");
      return runRemote(remote.askMachine(id,method,args));
    }
  };
  const agents = agentApp(
    db,
    {
      ...forThreads,
      ownFolder,
      async groupForChild(id) {
        if (!labs().threadGroupsEnabled) return;
        const parent = await edits.edit(id, (thread) => thread.group ? {} : {
          group: { id: crypto.randomUUID(), name: thread.title.trim().slice(0, 80) || "Threads" },
        });
        return parent.group;
      },
      run,
      rootOf,
      secrets: secrets.values,
      projects: store.list,
      addProject: (path) => store.add(fullPath(path)),
      updateProject: (id, patch) => store.update(id, patch)!,
      steer: async (id, message) => (await jobs.get(id)?.steer?.(message)) ?? false,
      workspace: async (root) => (await checkout(root)).workspace,
      pulls: pullProvider,
      issues: issueProvider,
      issueBindings: root => resolvePreferences(preferences.read()).issueBindings[owner(root) ?? ""] ?? [],
    },
    [
      ...themeTools({ ...preferences, changed }),
      agentTool(htmlRender(frames)),
      linkTool(environments,turn=>!!agents.senderOf(turn)?.startsWith("Linked environment · ")),
      waitTool(left),
      ...(browser
        ? browserAgentTools(browser, (project) =>
            resolvePreferences(preferences.read(store.find(project ?? "")?.root)).agentBrowser,
          )
        : []),
      ...deviceTools(
        devices,
        (project) =>
          resolvePreferences(preferences.read(store.find(project ?? "")?.root)).agentDevices,
      ),
      ...pullTools({ ...forTools, pulls: pullProvider }),
      ...threadTools({
        groupsEnabled: () => labs().threadGroupsEnabled,
        ...forTools,
        scope,
        providers: found,
        models: (provider, account) => methods.models(provider, account),
        cancel: (id) => jobs.get(id)?.stop.abort(),
        createWorktree: forThreads.createWorktree,
        get start() {
          return agents.start;
        },
      }),
      ...taskTools({ ...forTools, providers: found, tasks: tasks.methods }),
      ...(feedback ? [feedback.tool] : []),
      ...appTools({
        edits,
        issues: issueProvider,
        servers: () => mcpServers().entries(),
        preferences: (project) => resolvePreferences(preferences.read(store.find(project ?? "")?.root)),
      }),
      ...(options.agentTools ?? []),
    ],
  );
  yield* onClose(() => agents.close());
  /** The saved state holds these threads now. */
  function delivered(threads: Thread[]) {
    tasks.delivered(threads);
    agents.delivered(threads);
    for (const at of checkouts.values()) at.journal.acknowledge(threads);
  }
  /** The threads for someone outside the app: the `w-code thread` command, or an agent that signed in. */
  const threadsFor = (sender: Sender) =>
    threadCommands(
      {
        ...forThreads,
        limits,
        projects: store.list,
        start: agents.start,
        steer: agents.steer,
        senderOf: agents.senderOf,
        asks: (id) => replies.get(id)?.pending() ?? [],
        respond: (id, request, reply) => replies.get(id)?.respond(request, reply) ?? false,
        turnOf: ({ id }) =>
          checkouts
            .get(jobs.get(id)?.root ?? "")
            ?.journal.activeTurns()
            .find((turn) => turn.thread === id)?.id,
        follow: (thread, turn) => mount(rootOf(thread) ?? "").journal.follow(thread.id, turn),
        preferences: (project) => resolvePreferences(preferences.read(project.root)),
        change: db.transaction((thread: Thread, patch: Partial<Thread>) =>
          changeThread({ store, delivered, reload: changed }, thread, patch),
        ),
      },
      sender,
    );
  const moves = threadMoves({
    store,
    reload: changed,
    running: (id) => jobs.has(id) || left.list().some(({ thread }) => thread === id),
    rootOf,
    scratch: async () => (await methods.openScratch()).project,
    ownFolder,
    worktreeOptions: (project) => {
      const settings = resolvePreferences(preferences.read(project.root));
      return { ...settings, worktreeFolder: location(settings) };
    },
    async ask(...request) {
      if (!remote) throw Error("Other machines are unavailable in this window.");
      return runRemote(remote.askMachine(...request));
    },
    label: (machine) => remote!.machineLabel(machine),
  });
  // The thread's folder can be gone, so this never opens the checkout.
  function forgetThread(root: string, id: string, retained: Thread[] = []) {
    if (typeof root !== "string" || typeof id !== "string") throw Error("Unknown workspace");
    if (jobs.has(id)) throw Error("Stop this thread before deleting it.");
    left.close(id);
    texts.cancel("title", id);
    forgetTurns(db, store.scope(root), id);
    frames.forget(id, [...store.read().threads.filter((thread) => thread.id !== id), ...retained]);
    store.forgetSteps(id, retained);
    tasks.forget(id);
    agents.forget(id);
    remembered.forget(id);
    browser?.forget(id);
    void devices.closeDevice(id);
    endKept(id);
  }
  const methods = {
    ...tasks.methods,
    async taskWebhook(id, replace) {
      const hook = await tasks.methods.taskWebhook(id, replace);
      const url = remote?.webhookUrl(hook.url);
      return url
        ? {
            url,
            note: "The relay can read this webhook. It keeps requests in memory for up to 24 hours.",
          }
        : hook;
    },
    async taskIndex(): Promise<import("@w-code/contracts").TaskIndex> {
      const list = await tasks.methods.tasks();
      const projects = store
        .list()
        .map(({ id, root, name, pinned, archived }) => ({ id, root, name, pinned, archived }));
      const threads = [...store.read().threads, ...tasks.unsaved(store.open())]
        .filter((t) => t.messages.length || t.scheduled)
        .map(
          ({
            id,
            title,
            updated,
            project,
            provider,
            account,
            model,
            access,
            effort,
            speed,
            ultracode,
            side,
            archivedAt,
          }) => ({
            id,
            title,
            updated,
            project,
            provider,
            account,
            model,
            access,
            effort,
            speed,
            ultracode,
            side,
            archivedAt,
          }),
        );
      const writable = !this.device?.scopes || this.device.scopes.includes("settings");
      const entries = writable
        ? shownAccounts().map((entry) => ({ ...entry, binary: "", args: [], env: [], home: "" }))
        : [];
      return { list, projects, threads, writable, accounts: entries, policy };
    },
    async linkedTask(machine, method, args): Promise<unknown> {
      if (this.device || !remote || policy?.limits.connect === false)
        throw Error("Linked tasks are unavailable.");
      const target = environments.machines().find((item) => item.id === machine);
      if (!target?.link || target.link === "off" || target.disabled)
        throw Error("Link this environment before viewing its scheduled tasks.");
      if (method !== "taskIndex") {
        if (target.link !== "full") throw Error("This environment is read-only for scheduled tasks.");
        if (
          ![
            "runTask",
            "saveTask",
            "stopTask",
            "removeTask",
            "pauseTasks",
            "taskWebhook",
            "webhookDeliveries",
            "webhookDelivery",
            "worktreeStart",
            "models",
          ].includes(method)
        )
          throw Error("Unknown scheduled task operation.");
      }
      if (!Array.isArray(args)) throw Error("Invalid task request.");
      const result = await environments.ask(machine, method, args);
      if (method === "taskIndex" && target.link !== "full")
        return { ...(result as import("@w-code/contracts").TaskIndex), writable: false, accounts: [] };
      return result;
    },
    async linkedDevice(machine, method, args): Promise<unknown> {
      if (this.device || !remote || policy?.limits.connect === false)
        throw Error("Linked devices are unavailable.");
      const target = environments.machines().find((item) => item.id === machine);
      if (!target?.link || target.link === "off" || target.disabled)
        throw Error("Link this environment before viewing its devices.");
      if (
        !Array.isArray(args) ||
        ![
          "deviceSettings",
          "deviceSources",
          "checkDeviceMachine",
          "checkDeviceSource",
          "saveDeviceSource",
          "removeDeviceSource",
          "refreshDevices",
          "deviceVersions",
        ].includes(method)
      )
        throw Error("Unknown device settings operation.");
      if (
        target.link !== "full" &&
        !(["deviceSources", "deviceSettings", "deviceVersions"].includes(method) && !args.length)
      )
        throw Error("This environment is read-only.");
      return environments.ask(machine, method, args);
    },
    async deviceSettings(patch, project, reset) {
      const keys = ["devices", "agentDevices", "deviceMachines"] as const;
      if (patch) {
        if (
          !builtin ||
          typeof patch !== "object" ||
          Object.keys(patch).some(
            (k) => !keys.some((key) => key === k) || (project && k !== "agentDevices"),
          )
        )
          throw Error("Invalid device settings.");
        const root = project ? store.find(project)?.root : undefined;
        if (project && !root) throw Error("Unknown project.");
        preferences.update(
          root ? "project" : "device",
          root && reset ? { agentDevices: null } : patch,
          root,
        );
        configureCapture();
      }
      const {
        devices: enabled,
        agentDevices,
        deviceMachines,
      } = resolvePreferences(preferences.read(), "device");
      const state = devices.state();
      return {
        settings: { devices: enabled, agentDevices, deviceMachines },
        state: { ...state, devices: [], open: {} },
        sources: await sourceMethods.deviceSources(),
        locked: keys.filter((key) => isDecided(policy, key)),
        projects: store.list().map(({ id, name, root }) => ({
          id,
          name,
          agentDevices: preferences.read(root).project.agentDevices,
        })),
      };
    },
    ...devices.methods,
    ...sourceMethods,
    ...moves.methods,
    sync() {
      if (!sync || !this.page) throw Error("This page cannot follow others.");
      return sync.changes(this.page);
    },
    sharing(action, machine) {
      if (!remote) throw Error("Remote access is unavailable in this window.");
      if (machine !== undefined) {
        if (this.device) throw Error("Only this computer can contact its other machines.");
        return remoteRequest(
          remote
            .askMachine(machine, "sharing", [action])
            .pipe(Effect.map((reply) => reply as import("@w-code/remote/types").AccessReply)),
        );
      }
      return remoteRequest(remote.access(action, this.device));
    },
    access(action) {
      if (!remote) throw Error("Remote access is unavailable in this window.");
      return remoteRequest(remote.access(action));
    },
    async phoneAlerts(action) {
      if (!remote || !this.device) throw Error("Only a paired phone can do this.");
      return remote.alerts.act(this.device, action);
    },
    guests(action) {
      if (!remote) throw Error("Guest links are unavailable in this window.");
      return remoteRequest(remote.guests(action));
    },
    outsideAgents(action) {
      if (!remote) throw Error("Outside agents are unavailable in this window.");
      if (action?.type === "turn" && action.on && policy?.limits.connect === false)
        throw Error(policy.organization + " does not allow connections to W Code.");
      return remoteRequest(remote.outside(action));
    },
    linkedThreads(id, machine) {
      if (!remote || policy?.limits.connect === false) throw Error("Linked threads are unavailable.");
      if (machine !== undefined) {
        if (this.device) throw Error("Only this computer can contact its other machines.");
        const target = environments.machines().find((item) => item.id === machine);
        if (!target?.link || target.link === "off" || target.disabled)
          throw Error("Link this environment before opening its threads.");
        return remoteRequest(
          remote
            .askMachine(machine, "linkedThreads", [id ?? null])
            .pipe(Effect.map((reply) => reply as import("@w-code/contracts").LinkedThread[])),
        );
      }
      if (
        this.device?.kind !== "machine" ||
        (this.device.scopes && !this.device.scopes.includes("threads"))
      )
        throw Error("This device cannot read threads.");
      if (id == null)
        return store
          .read()
          .threads.filter((thread) => !thread.archivedAt && !thread.side && thread.messages.length)
          .sort((a, b) => b.updated - a.updated)
          .map(({ id, title, updated }) => ({ id, title, updated }));
      const saved = savedThread(id);
      if (!saved || saved.archivedAt || saved.side) return [];
      const journal = checkouts.get(rootOf(saved) ?? "")?.journal;
      const thread = journal?.recover([saved], saved).find((item) => item.id === id) ?? saved;
      return [
        {
          id,
          title: thread.title,
          updated: thread.updated,
          running: jobs.has(id),
          messages: thread.messages.map(({ role, text }) => ({ role, text })),
        },
      ];
    },
    ...routing(environments),
    async peerLinks(source, change) {
      if (!remote || policy?.limits.connect === false)
        throw Error("Linked environments are unavailable.");
      if (source) {
        if (this.device) throw Error("A link stops at one machine.");
        return (await environments.ask(source, "peerLinks", [
          null,
          change,
        ])) as import("@w-code/remote/types").Peer[];
      }
      // This method is deliberately absent from the restricted-client allowlist.
      // No new address or credential may be supplied by another machine.
      if (this.device?.kind !== "machine" || !this.device.scopes?.includes("manageAccess"))
        throw Error("Only a machine paired with full administration can manage links.");
      if (change) {
        const { id, access } = change;
        if (!id || !access || !remote.listed().some((m) => m.id === id && !m.disabled))
          throw Error("Pair that environment on this machine first.");
        await runRemote(remote.machines({ type: "settings", id, patch: { link: access } }));
      }
      return remote
        .listed()
        .filter((m) => !m.disabled)
        .map(({ id, label, connected, link }) => ({ id, label, connected, access: link ?? "off" }));
    },
    linkedThread(request): Promise<unknown> {
      if (policy?.limits.connect === false) throw Error("Linked environments are unavailable.");
      return linkedThread(request, this.device, store.open(), threadsFor);
    },
    localEnvironment(enabled, wsl) {
      if (!options.localEnvironment || typeof enabled !== "boolean")
        throw Error("The desktop app manages this setting.");
      if (
        wsl !== undefined &&
        (enabled ||
          !remote
            ?.listed()
            .some((item) => item.id === wsl && item.kind === "wsl" && item.connected && !item.disabled))
      )
        throw Error("Connect the WSL environment before restarting.");
      options.localEnvironment(enabled, wsl);
      return true;
    },
    machines(action) {
      if (!remote) throw Error("Other machines are unavailable in this window.");
      return remoteRequest(remote.machines(action));
    },
    async devServers() {
      return this.device && !remote?.devServers ? null : localServers(ownPorts());
    },
    taskEvents(seen) {
      return Effect.gen(function* () {
        const version = yield* rpc(() => tasks.until(seen));
        requireOpen();
        const waiting = new Set(
          tasks.unsaved(yield* store.effects.open()).map((thread) => thread.project),
        );
        const threads: Thread[] = [];
        const turns = yield* restoreCheckouts(
          (yield* store.effects.open()).filter((project) => waiting.has(project.id)),
          threads,
        );
        // The journal also rebuilds threads the workbench has open and not saved yet.
        const created = threads.filter((thread) => thread.scheduled !== undefined);
        const ids = new Set(created.map((thread) => thread.id));
        return {
          version,
          threads: created,
          activeTurns: turns.filter((turn) => ids.has(turn.thread)),
          continued: tasks.continued(),
        };
      });
    },
    agentEvents(seen) {
      return Effect.gen(function* () {
        const events = yield* rpc(() => agents.events(seen));
        requireOpen();
        const ids = new Set(agents.unsaved(yield* store.effects.open()).map((thread) => thread.id));
        const threads: Thread[] = [];
        const active = ids.size ? yield* restoreCheckouts(yield* store.effects.open(), threads) : [];
        return {
          ...events,
          commands: left.list(),
          threads: threads.filter((thread) => ids.has(thread.id)),
          activeTurns: active.filter((turn) => ids.has(turn.thread)),
        };
      });
    },
    async connect(action) {
      if (policy?.limits.connect === false)
        throw Error(policy.organization + " does not allow W Connect.");
      if (!connections) throw Error("W Connect is unavailable in this frontend.");
      return connections.connect(action);
    },
    async preferences(...args) {
      if (args.length) {
        const [scope, patch, id] = args;
        const project = id === undefined ? undefined : store.find(id);
        if (id !== undefined && !project) throw Error("Unknown project");
        const changesTelemetry = patch && Object.hasOwn(patch, "telemetryTier");
        if (changesTelemetry && (this.device || metrics.config.locked))
          throw Error("Telemetry is locked on this device.");
        if (patch?.guestSharingEnabled && policy?.limits.connect === false)
          throw Error(policy.organization + " does not allow connections to W Code.");
        const wasFast =
          builtin &&
          process.platform === "darwin" &&
          patch &&
          "fastWorktreeCheckout" in patch &&
          labs().fastWorktreeCheckout;
        preferences.update(scope, patch, project?.root, keybindings?.write);
        if ("providerOverrides" in patch) catalog.clear();
        if ("bindings" in patch) changed();
        if ("worktreeCleanup" in patch || worktreeRules.some((key) => key in patch))
          created?.requestSweep();
        if (wasFast && !labs().fastWorktreeCheckout)
          await rm(checkoutCache, { recursive: true, force: true });
        if ("guestSharingEnabled" in patch && !guestLinksEnabled()) remote?.stopGuestLinks();
        if ("backgroundCompactionEnabled" in patch && !labs().backgroundCompactionEnabled)
          compactions.clear();
        if ("workflowsEnabled" in patch || "workflowSkippedRunsKept" in patch)
          tasks.configureWorkflows(labs());
        if (changesTelemetry) metrics.reset();
        if ("logsAfterDays" in patch || "browserArtifactsAfterDays" in patch) cleanup?.schedule();
        syncAwake();
        configureCapture();
      }
      return preferenceSnapshot();
    },
    searchThemes: themes.search,
    extensionThemes: themes.themes,
    async checkProviders(refresh) {
      if (clis && (refresh === "background" || refresh === "manual")) {
        if (refresh === "manual") await clis.refresh();
        const prefs = resolvePreferences(preferences.read(), "device");
        if (
          refresh === "background" &&
          prefs.providerUpdateChecks &&
          prefs.autoUpdateProviders &&
          prefs.providerCheckSeconds
        )
          await clis.maintain();
        if (prefs.providerUpdateChecks) catalog.clear();
      }
      return readyProviders();
    },
    async agentStatus() {
      if (!options.run || options.agentStatus) return (options.agentStatus ?? readStatus)(allows);
      return { codex: { installed: allows("codex") }, claude: { installed: allows("claude") } };
    },
    async finishSetup() {
      setup?.finish();
      return !!setup;
    },
    async updateState() {
      return updates?.state() ?? null;
    },
    async cliCommand(action) {
      if (!options.cliCommand) throw Error("The desktop command is unavailable.");
      return options.cliCommand(action);
    },
    async updateTrack(track, confirm, reviewedVersion) {
      if (!updates) throw Error("Updates are unavailable.");
      if (track !== "stable" && track !== "nightly") throw Error("Unknown update track.");
      if (track === "nightly" && policy?.limits.allowNightly === false)
        throw Error("Nightly builds are disabled by policy.");
      return updates.track(track, confirm === true, reviewedVersion);
    },
    async checkForUpdate() {
      await updates?.inspect();
      return updates?.state() ?? null;
    },
    async downloadUpdate() {
      await updates?.check();
      return updates?.state() ?? null;
    },
    async installUpdate(expectedVersion) {
      if (expectedVersion && updates?.state().next !== expectedVersion)
        throw Error("The update changed. Review the new version before restarting.");
      await updates?.install();
      return !!updates;
    },
    accounts: async () => shownAccounts(),
    saveAccount(account) {
      return Effect.gen(function* () {
        requireBuiltin();
        // The account store may write SQLite after the credential store returns.
        yield* Effect.uninterruptible(rpc(() => accounts.save(account)));
        requireOpen();
        limits = makeLimits();
        if (account.id !== undefined) catalog.delete(account.id);
        return shownAccounts();
      });
    },
    removeAccount(id) {
      return Effect.gen(function* () {
        requireBuiltin();
        yield* Effect.uninterruptible(rpc(() => accounts.remove(id)));
        requireOpen();
        for (const thread of (yield* store.effects.read()).threads)
          if (accountId(thread) === id) endKept(thread.id);
        if (registry) yield* FiberSet.run(requests, Effect.ignore(registry.prune.effect()));
        limits = makeLimits();
        catalog.delete(id);
        return shownAccounts();
      });
    },
    registryAgents: () => registryAgents().list.effect().pipe(Effect.mapError(registryPublicError)),
    async manageAcp(account, projectId, action) {
      registryAgents();
      const entry = accounts.byId(account);
      if (entry.provider !== "acp" || !entry.registry) throw Error("Choose an ACP Registry agent.");
      const project = store.open().find(({ id }) => id === projectId);
      if (!project && action.kind !== "probe" && action.kind !== "logout")
        throw Error("Choose an open project.");
      const mutating = ["delete", "set", "disable", "logout"].includes(action.kind);
      if (mutating && inUse().some((job) => accountId(job.account) === account))
        throw Error("Stop the agent's running threads first.");
      const override =
        project && resolvePreferences(preferences.read(project.root)).providerOverrides[account];
      const launch = await accounts.launch({ provider: "acp", account }, override);
      const result = await manageAcp(launch, project?.root, action, limitsStop.signal);
      if (mutating) catalog.delete(account);
      return result;
    },
    addRegistryAgent(id, requestedId) {
      return Effect.gen(function* () {
        yield* registryAgents().add.effect(id, requestedId).pipe(Effect.mapError(registryPublicError));
        requireOpen();
        return shownAccounts();
      });
    },
    cliInfo: (account) => cliRuns().info.effect(account).pipe(Effect.mapError(cliPublicError)),
    runCli: (account, command) =>
      cliRuns().start.effect(account, command).pipe(Effect.mapError(cliPublicError), Effect.as(true)),
    cliRun: (seen) => cliRuns().watch.effect(seen),
    async answerCli(line) {
      cliRuns().answer(line);
      return true;
    },
    async stopCli() {
      cliRuns().stop();
      return true;
    },
    projectConfig: async (id) => configs.read(projectRoot(id)),
    async allowActions(id, actions) {
      configs.allow(projectRoot(id), actions);
      return true;
    },
    refuseAction: async (id, name) => configs.refuse(projectRoot(id), name),
    previewReady: (address) =>
      waitForPreview(address, limitsStop.signal).pipe(Effect.provideService(PreviewProbe, probe)),
    removedWorktrees: async () => created?.removed() ?? [],
    cleanWorktrees: (run) => (run === true ? createdWorktrees().run() : (created?.last() ?? null)),
    async usage() {
      return ledger.list();
    },
    async loggedUsage() {
      return readsLogs() ? logs!.usage() : { sessions: [], rows: [] };
    },
    async readSessionLogs() {
      return readsLogs() ? logs!.read(1000) : { read: 0, total: 0, failed: 0, done: true };
    },
    ...archiveMethods({
      store,
      changed,
      machines: () => (policy?.limits.connect === false ? [] : environments.machines()),
      ask: environments.ask,
      running: (id) => jobs.has(id),
      forget(thread, root, kept) {
        for (const from of thread.moved?.from ?? []) forgetTurns(db, store.scope(from), thread.id);
        forgetThread(root, thread.id, kept);
      },
      stopped: allStopped,
    }),
    archivedThreads() {
      return Effect.gen(function* () {
        const archived = (yield* store.effects.list()).filter((project) => project.archived);
        const saved = yield* Effect.forEach(archived, (project) => store.effects.saved(project));
        return saved.flatMap((item) => item.threads);
      });
    },
    usageLimits(fresh) {
      return limits(fresh === true);
    },
    redeemReset(provider, option, account) {
      return Effect.gen(function* () {
        if (!isLimitProvider(provider) || !allows(provider)) throw Error("Invalid provider");
        if (option != null && typeof option !== "string") throw Error("Invalid reset");
        if (!options.redeem && accounts.byId(account ?? provider).usageAccess === false)
          throw Error("Show this account in Usage before using a reset.");
        const outcome = yield* rpc(() =>
          redeem(provider, option ?? undefined, limitsStop.signal, account ?? undefined),
        );
        // A read that began before the reset would hand its old windows to the next fresh one.
        yield* Effect.ignore(rpc(() => limits()));
        return outcome;
      });
    },
    limitSources: async () => quotaSources().list(),
    saveLimitSource: async (source, id) => quotaSources().save(source, id),
    removeLimitSource: async (id) => quotaSources().remove(id),
    sourceLimits: (fresh) => quotaReads(fresh === true),
    textApis: async () => textGenerators().list(),
    textApiModels: (from) => textGenerators().models(from),
    addTextApi: async (api, model) => textGenerators().add(api, model),
    setTextApiModel: async (id, model) => textGenerators().setModel(id, model),
    testTextApi: async (id) => textGenerators().test(id),
    removeTextApi: async (id) => textGenerators().remove(id),
    diagnostics: async () => ownHealth().read(),
    async labsSettings(machine, patch): Promise<ReturnType<Methods["labsSettings"]>> {
      if (machine != null) {
        if (this.device || !remote || policy?.limits.connect === false)
          throw Error("Linked Labs settings are unavailable.");
        const target = environments.machines().find((item) => item.id === machine);
        if (!target?.link || target.link === "off" || target.disabled)
          throw Error("Link this environment before viewing its Labs settings.");
        const readOnly =
          target.link !== "full" || (!!target.scopes && !target.scopes.includes("settings"));
        if (patch && readOnly) throw Error("This environment is read-only.");
        const status = (await environments.ask(
          machine,
          "labsSettings",
          patch ? [null, patch] : [],
        )) as ReturnType<Methods["labsSettings"]>;
        return readOnly ? { ...status, locked: [...serverLabs] } : status;
      }
      const locked = serverLabs.filter(
        (key) =>
          isDecided(policy, key) ||
          (key === "guestSharingEnabled" && policy?.limits.connect === false) ||
          !!(this.device?.scopes && !this.device.scopes.includes("settings")),
      );
      if (patch) {
        if (
          typeof patch !== "object" ||
          Array.isArray(patch) ||
          Object.keys(patch).some((key) => !serverLabs.some((id) => id === key && !locked.includes(id)))
        )
          throw Error("Unknown or locked Labs setting.");
        await methods.preferences.call(this, "device", patch);
      }
      const prefs = labs();
      const settings = Object.fromEntries(serverLabs.map((key) => [key, prefs[key]])) as ReturnType<
        Methods["labsSettings"]
      >["settings"];
      return { settings, locked, fastCheckout: !!worktreeSupport && process.platform === "darwin" };
    },
    async telemetrySettings(machine, change) {
      if (machine != null) {
        if (this.device || !remote || policy?.limits.connect === false)
          throw Error("Linked telemetry settings are unavailable.");
        const target = environments.machines().find((item) => item.id === machine);
        if (!target?.link || target.link === "off" || target.disabled)
          throw Error("Link this environment before viewing its telemetry settings.");
        const readOnly = target.link !== "full";
        if (change && readOnly) throw Error("This environment is read-only for telemetry.");
        const status = (await environments.ask(
          machine,
          "telemetrySettings",
          change ? [null, change] : [],
        )) as ReturnType<Methods["telemetrySettings"]>;
        return { ...status, locked: readOnly || status.locked };
      }
      const { destination, locked } = metrics.config;
      const status = {
        tier: locked ? ("off" as const) : resolvePreferences(preferences.read(), "device").telemetryTier,
        destination,
        locked:
          locked ||
          isDecided(policy, "telemetryTier") ||
          !!(this.device?.scopes && !this.device.scopes.includes("settings")),
      };
      if (!change) return status;
      if (
        status.locked ||
        change.destination !== destination ||
        change.from !== status.tier ||
        !["off", "minimal", "full"].includes(change.tier)
      )
        throw Error("Telemetry settings changed or are locked. Review this host again.");
      preferences.update("device", { telemetryTier: change.tier });
      metrics.reset();
      changed();
      return { ...status, tier: change.tier };
    },
    telemetrySummary: async () => metrics.summary(),
    saveDiagnostics: async () => ownHealth().save(),
    resourceHistory: async () => ownHealth().history(),
    lowResources: async () => ownHealth().low(),
    async endProcess(pid, started) {
      ownHealth();
      await endProcess(pid, started);
      return true;
    },
    async pageError(problem) {
      health?.pageError(problem);
      metrics.error("page", checkedProblem(problem).name);
      return true;
    },
    async linkedMaintenance(machine, method, args): Promise<unknown> {
      if (this.device || !remote || policy?.limits.connect === false)
        throw Error("Linked maintenance is unavailable.");
      const target = environments.machines().find((item) => item.id === machine);
      if (!target?.link || target.link === "off" || target.disabled)
        throw Error("Link this environment before viewing maintenance.");
      if (
        !Array.isArray(args) ||
        !["maintenanceSettings", "maintenance", "diagnostics", "resourceHistory"].includes(method)
      )
        throw Error("Unknown maintenance operation.");
      if (args.length && target.link !== "full") throw Error("This environment is read-only.");
      return environments.ask(machine, method, args);
    },
    async maintenanceSettings(patch) {
      requireBuiltin();
      if (patch !== undefined) {
        if (
          !patch ||
          typeof patch !== "object" ||
          Array.isArray(patch) ||
          Object.keys(patch).some((k) => !maintenanceKeys.some((key) => key === k))
        )
          throw Error("Invalid maintenance settings.");
        preferences.update("device", patch);
        if ("logsAfterDays" in patch || "browserArtifactsAfterDays" in patch) cleanup?.schedule();
        syncAwake();
      }
      const { device } = preferences.read();
      const values = Object.fromEntries(
        maintenanceKeys.filter((k) => k in device).map((k) => [k, device[k]]),
      );
      return {
        stored: { device: values, project: {}, policy },
        agentFeedback: feedback && { destination: feedback.destination },
      };
    },
    hostPower,
    maintenance: async (run) => {
      requireBuiltin();
      return cleanup!.read(run === true);
    },
    agentReports: async () => {
      requireBuiltin();
      return feedback!.list();
    },
    storage: async () => ownStorage().read(),
    clearStorage: async (part) => ownStorage().clear(part),
    modelPrices(models) {
      if (!Array.isArray(models) || !models.every((model) => typeof model === "string"))
        throw Error("Invalid models");
      return prices(models, limitsStop.signal);
    },
    sourceControl() {
      return Effect.gen(function* () {
        const [status, origin] = yield* Effect.all(
          [
            rpc(sourceControl),
            forgeAccess ? rpc(() => forgeAccess.originStatus()) : Effect.succeed(undefined),
          ],
          { concurrency: 2 },
        );
        return { ...status, origin, ...(githubAccounts.appEnabled() && { githubApp: true }) };
      });
    },
    githubHosts,
    startGithubSignIn: () => {
      requireBuiltin();
      return githubAccounts.start();
    },
    pollGithubSignIn: (id) => {
      requireBuiltin();
      return githubAccounts.poll(id);
    },
    cancelGithubSignIn: async (id) => {
      requireBuiltin();
      githubAccounts.cancel(id);
    },
    githubToken: (...args) => {
      requireBuiltin();
      return githubAccounts.token(...args);
    },
    configureGithub: (...args) => {
      requireBuiltin();
      return githubAccounts.configure(...args);
    },
    async useGithubAccount(host, login) {
      requireBuiltin();
      return githubAccounts.choose(host, login);
    },
    trackerSources: (id) => forges().sourcesFor(id),
    forgeAccounts: async () => forges().accounts.discover(),
    signInForge: async (input) => forges().accounts.signIn(input),
    signOutForge: async (id) => forges().accounts.signOut(id),
    mcpServers: async () => mcpServers().entries(),
    saveMcpServer: async (server) => mcpServers().save(server),
    enableMcpServer: async (id, enabled) => mcpServers().enable(id, enabled),
    removeMcpServer: async (id) => mcpServers().remove(id),
    signInMcpServer: async (id) => mcpServers().signIn(id),
    mcpServerSignedIn: async (id) => mcpServers().signedIn(id),
    cancelMcpSignIn: async (id) => mcpServers().cancelSignIn(id),
    signOutMcpServer: async (id) => mcpServers().signOut(id),
    toolApprovals: async () => remembered.list(),
    revokeToolApproval: async (approval) => remembered.revoke(approval),
    async findMcpServers() {
      mcpServers();
      return findServers(
        options.agentConfigs,
        store.open().map((item) => item.root),
      );
    },
    skills: () => skillFiles().list.effect().pipe(Effect.mapError(skillPublicError)),
    readSkill: (name) => skillFiles().read.effect(name).pipe(Effect.mapError(skillPublicError)),
    // A name that is left out arrives as null.
    saveSkill: (skill, before) =>
      skillFiles()
        .save.effect(skill, before ?? undefined)
        .pipe(Effect.mapError(skillPublicError)),
    removeSkill: (name) => skillFiles().remove.effect(name).pipe(Effect.mapError(skillPublicError)),
    findSkills: () => skillFiles().found.effect().pipe(Effect.mapError(skillPublicError)),
    addSkills: (folders) => skillFiles().add.effect(folders).pipe(Effect.mapError(skillPublicError)),
    openApp: apps.openApp,
    callAppTool: apps.callAppTool,
    readAppResource: apps.readAppResource,
    async windowTitle(title, thread) {
      if (typeof title !== "string") throw Error("Invalid title");
      if (thread) windows().setTitle(thread, title.slice(0, 300));
      else options.setTitle?.(title.slice(0, 300));
      return !!options.setTitle;
    },
    async windowBadge(count, picture) {
      if (!Number.isSafeInteger(count) || (picture && picture.length > 40_000))
        throw Error("Invalid badge");
      options.setBadge?.(count, picture ? Buffer.from(picture, "base64") : undefined);
      return !!options.setBadge;
    },
    async models(provider, account) {
      if (options.run || !isProvider(provider)) return [];
      const ref = { provider, account: account ?? undefined };
      const id = accountId(ref);
      let models = catalog.get(id);
      if (!models) {
        // An account has one catalog shared by all projects. Ask its CLI only
        // when enabled on this device or explicitly enabled in an open project.
        const enabledHere =
          !accounts.byId(id).enabled &&
          store
            .open()
            .some(
              ({ root }) => resolvePreferences(preferences.read(root)).providerOverrides[id] === true,
            );
        models = accounts
          .launch(ref, enabledHere || undefined)
          .then(adapters[provider].models)
          .catch(() => []);
        catalog.set(id, models);
      }
      return withOwnModels(await models, ref, resolvePreferences(preferences.read()));
    },
    async snapShots(seen) {
      if (!options.snapShots) throw Error("SnapShots are unavailable here.");
      return options.snapShots.next(Number(seen));
    },
    async pauseSnapShots(on) {
      options.snapShots?.pause(on === true);
      return !!options.snapShots;
    },
    async popOut(thread, part) {
      if (typeof thread !== "string" || !thread) throw Error("Unknown thread");
      const [name, query] = part === "browser" ? ["browser:" + thread, "browser"] : [thread, "thread"];
      windows().open(name, `/?${query}=${encodeURIComponent(thread)}#${token}`);
      return true;
    },
    async popIn(thread) {
      windows().close(thread);
      windows().showMain();
      return true;
    },
    async showMainWindow() {
      windows().showMain();
      return true;
    },
    savedSessions() {
      return Effect.gen(function* () {
        requireBuiltin();
        if (!sessions) return [];
        // A profile without a project has no journal yet.
        const known = db.query("SELECT 1 FROM sqlite_master WHERE name='turns'").get()
          ? db
              .query<{ session: string }, []>(
                "SELECT DISTINCT session FROM turns WHERE session IS NOT NULL",
              )
              .all()
          : [];
        const found = yield* sessions.list(new Set(known.map((row) => row.session)));
        return yield* locateEffect(found, yield* store.effects.open()).pipe(
          Effect.provideService(Worktrees, trees),
        );
      });
    },
    readSession(provider, id) {
      return Effect.gen(function* () {
        requireBuiltin();
        if (!sessions || (provider !== "codex" && provider !== "claude"))
          throw Error("Unknown conversation");
        const { total, ...conversation } = yield* sessions.read(provider, id);
        requireOpen();
        if (total) ledger.start(id, total);
        return conversation;
      });
    },
    projects: () => store.effects.list(),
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
    browseFolders(path) {
      requireBuiltin();
      return browseFoldersEffect(path);
    },
    async pickFolder(startIn) {
      if (!options.chooseFolder) throw Error("Choosing a folder is only available on desktop");
      if (typeof startIn !== "string") throw Error("Invalid path");
      return (await options.chooseFolder(startIn)) ?? null;
    },
    newProject(name) {
      return Effect.gen(function* () {
        requireBuiltin();
        if (typeof name !== "string" || !name.trim()) throw Error("Enter a project name.");
        if (name.length > 200) throw Error("Enter a shorter project name.");
        const { root, commitError } = yield* createRepositoryEffect(newProjectsFolder, name.trim()).pipe(
          Effect.provideService(Git, mutations),
        );
        requireOpen();
        const { id } = yield* store.effects.add(root);
        const project = yield* store.effects.update(id, { name });
        return { ...(yield* attachProject(project!)), commitError };
      });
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
    async triage() {
      requireBuiltin();
      const { file } = await prepareTriage({
        database: resolve(options.database),
        host: `runs as process ${process.pid}, ${options.chooseFolder ? "in its window" : "without a window"}`,
        inside: true,
        repository: options.source,
      });
      return triagePrompt(file);
    },
    async ownFolder(id, title) {
      if (!ownFolders || typeof id !== "string" || typeof title !== "string")
        throw Error("Invalid thread");
      return ownFolders.create({ id, title });
    },
    async publishProject(id) {
      requireBuiltin();
      const project = store.find(id);
      if (!project) throw Error("Unknown project");
      return publish(
        project.root,
        basename(project.root).replace(/[^\w.-]+/g, "-"),
        "private",
        "github",
        forges().accounts,
      );
    },
    async findRepository(name) {
      return findRepository(name);
    },
    async takePromptLinks() {
      requireBuiltin();
      return options.promptLinks?.() ?? [];
    },
    checkedOut() {
      return Effect.gen(function* () {
        requireBuiltin();
        const roots = new Set([
          ...checkouts.keys(),
          ...(yield* store.effects.read()).threads.flatMap(({ worktree }) =>
            worktree && existsSync(worktree) ? worktree : [],
          ),
        ]);
        const found = yield* Effect.forEach(
          roots,
          (root) =>
            rpc(() => checkedOutBranch(root)).pipe(Effect.map((branch) => [root, branch] as const)),
          { concurrency: "unbounded" },
        );
        return Object.fromEntries(found.filter((entry): entry is [string, string] => !!entry[1]));
      });
    },
    projectRepositories() {
      return Effect.gen(function* () {
        requireBuiltin();
        const found = yield* Effect.forEach(
          yield* store.effects.open(),
          ({ id, root }) =>
            rpc(() => originRepository(root)).pipe(
              Effect.orElseSucceed(() => null),
              Effect.map((name) => [id, name] as const),
            ),
          { concurrency: "unbounded" },
        );
        return Object.fromEntries(found.flatMap(([id, name]) => (name ? [[id, name]] : [])));
      });
    },
    projectRemotes() {
      return Effect.gen(function* () {
        requireBuiltin();
        const found = yield* Effect.forEach(
          yield* store.effects.list(),
          ({ id, root }) =>
            Effect.gen(function* () {
              const ask = (...args: string[]) =>
                trees.git(root, ...args).pipe(Effect.orElseSucceed(() => ""));
              const [url, prefix] = yield* Effect.all(
                [ask("remote", "get-url", "origin"), ask("rev-parse", "--show-prefix")],
                { concurrency: 2 },
              );
              const remote = parseRemote(url);
              if (!remote) return [];
              const address = (remote.host + "/" + remote.path).toLowerCase();
              return [[id, { address, path: prefix.trim().replace(/\/$/, "") }]];
            }),
          { concurrency: "unbounded" },
        );
        return Object.fromEntries(found.flat());
      });
    },
    async projectFolders(id) {
      requireBuiltin();
      const project = store.find(id);
      if (!project) throw Error("Unknown project");
      return projectFolders(project.root, project.tracked ?? [], configs.read(project.root).ignored);
    },
    cloneProject(url, destination) {
      return Effect.gen(function* () {
        requireBuiltin();
        const folder = yield* cloneRepositoryEffect(url, destination).pipe(
          Effect.provideService(Git, mutations),
        );
        requireOpen();
        return yield* attachProject(yield* store.effects.add(folder));
      });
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
    async folderMissing(path) {
      requireBuiltin();
      if (typeof path !== "string" || !isAbsolute(path)) throw Error("Invalid path");
      return !(await stat(path).catch(() => undefined))?.isDirectory();
    },
    async changeProjectFolder(id, folder) {
      requireBuiltin();
      const project = store.find(id);
      if (!project || project.archived || id === scratch) throw Error("Unknown project");
      const root = existingFolder(fullPath(folder));
      const gone = !statSync(project.root, { throwIfNoEntry: false });
      unload(project, () => store.move(id, root));
      // The worktrees of a repository name the folder it was in. Those of a copy are not touched.
      if (gone) await git(root, "worktree", "repair").catch(() => {});
      db.run("UPDATE OR IGNORE worktreeLinks SET source=? WHERE source=?", [root, project.root]);
      changed();
      return attach(store.find(id)!);
    },
    async restoreProject(id) {
      const project = store.update(id, { archived: false });
      if (!project) throw Error("Unknown project");
      return attach(project);
    },
    async updateProject(id, patch) {
      if (!patch || typeof patch !== "object") throw Error("Invalid project settings");
      const { name, icon, pinned } = patch;
      const actions = patch.actions == null ? patch.actions : parseProjectActions(patch.actions);
      if (patch.actions != null && !actions) throw Error("Invalid project actions");
      if (name !== undefined && (typeof name !== "string" || name.length > 200))
        throw Error("Enter a shorter project name.");
      const parsed = icon == null ? icon : parseProjectIcon(icon);
      if (icon != null && !parsed) throw Error("Invalid project icon");
      if (pinned !== undefined && typeof pinned !== "boolean") throw Error("Invalid project pin");
      const { track, untrack } = patch;
      let tracked = store.find(id)?.tracked ?? [];
      if (track !== undefined) {
        requireBuiltin();
        const folder = existingFolder(fullPath(track));
        if (folder === store.find(id)?.root) throw Error("This is the project's own folder.");
        tracked = [...tracked.filter((path) => path !== folder), folder];
        if (tracked.length > maxTracked)
          throw Error(`A project can have up to ${maxTracked} more folders.`);
      }
      if (untrack !== undefined) {
        tracked = tracked.filter((path) => path !== untrack);
        repositoryHolders.delete(untrack);
      }
      const project = store.update(id, { name, icon: parsed, pinned, actions, tracked });
      if (!project) throw Error("Unknown project");
      changed();
      return project;
    },
    // The path is read inside the project folder only, links followed.
    async projectImage(id, path) {
      const project = store.find(id);
      if (!project) throw Error("Unknown project");
      if (path !== undefined && typeof path !== "string") throw Error("Invalid path");
      const { icon } = project;
      const image = async (relative?: string) => {
        if (!relative) return null;
        try {
          return await imageUrl(assetPath(project.root, relative));
        } catch {
          return null;
        }
      };
      if (path !== undefined || icon)
        return image(path ?? (icon?.kind === "file" ? icon.path : undefined));
      return (await image(configs.read(project.root).icon)) ?? image(findFavicon(project.root));
    },
    saveSecret: async (value) => secrets.save(await typed(value)),
    openTargets: async () => options.launcher?.editors() ?? [],
    async openKeybindings() {
      if (!keybindings || !options.launcher) return false;
      await keybindings.open(options.launcher);
      return true;
    },
    init() {
      const caller = this;
      return Effect.gen(function* () {
        yield* Fiber.await(recovered);
        requireOpen();
        const started = caller.device ? undefined : startProject;
        if (!caller.device) startProject = undefined;
        const providers = yield* rpc(readyProviders);
        if (scratch && store.find(scratch)) ensureFolder(scratch);
        const state = yield* store.effects.read();
        const projects = yield* store.effects.list();
        // Started on a folder, a new profile is in use and has nothing left to set up.
        if (projects.length) setup?.finish();
        if (caller.page && sync) yield* sync.join(caller.page);
        const saved = new Set(state.threads);
        const activeTurns = yield* restoreCheckouts(yield* store.effects.open(), state.threads);
        const cutShort = goesOn(state.threads) ?? [];
        // Started on a folder, the app opens on the thread that project last had selected.
        const project = projects.find((item) => item.id === started);
        const scopes = caller.device?.scopes;
        const canRead = !scopes || scopes.includes("threads");
        const terminal = options.terminal && (!scopes || scopes.includes("terminal"));
        const current =
          [project && (yield* store.effects.saved(project)).current, state.current].find((id) =>
            state.threads.some((thread) => thread.id === id),
          ) ?? null;
        return {
          preferences: preferenceSnapshot(),
          projects,
          startProject: started,
          providers,
          accounts: shownAccounts(),
          // Both are about this computer, where a paired device cannot sign in or restart anything.
          setup: !!setup?.pending && !caller.device,
          cliCommand: !!options.cliCommand && !caller.device,
          updates: !!updates && !caller.device,
          policy,
          desktop: !!options.chooseFolder && !caller.device,
          connectAvailable: !!connections && !caller.device,
          canRestartLocal: !!options.localEnvironment && !caller.device,
          balanceEnvironments: !caller.device && !!remote?.preferences("").balance,
          agentFeedback: feedback && { destination: feedback.destination },
          telemetry: metrics.config,
          ...(remote
            ? {
                remote: {
                  host: remote.label(),
                  device: caller.device?.name,
                  scopes: caller.device?.scopes,
                },
              }
            : {}),
          copyFiles: !!options.copyFile && !caller.device,
          popouts: builtin && !!options.popouts && !caller.device,
          fastWorktreeCheckout: worktreeSupport && process.platform === "darwin",
          newProjectsFolder,
          scratch,
          worktrees: worktreeSupport,
          terminalProfiles: terminal ? terminals.profiles() : [],
          terminals: terminal ? terminals.state() : undefined,
          browser:
            !!browser &&
            (!caller.device || (!!remote?.devServers && (!scopes || scopes.includes("preview")))),
          snapShots: !!options.snapShots && !caller.device,
          windows: !!options.windows && !caller.device,
          frontend:
            options.customFrontend && !caller.device
              ? { saved: options.customFrontend.saved, active: !!options.customFrontend.current }
              : undefined,
          state: canRead
            ? {
                ...state,
                current,
                recovery: scopes && !scopes.includes("files") ? undefined : state.recovery,
              }
            : {
                threads: [],
                current: null,
                theme: state.theme,
                fontSize: state.fontSize,
                wordWrap: state.wordWrap,
                installed: [],
              },
          activeTurns: canRead ? activeTurns : [],
          cutShort: canRead ? cutShort : [],
          unsaved: canRead
            ? state.threads.flatMap((thread) => (saved.has(thread) ? [] : [thread.id]))
            : [],
        };
      });
    },
    async arrangeTerminals(thread, layout) {
      return !!options.terminal && terminals.arrange(thread, layout);
    },
    async endTerminal(id) {
      return terminals.end(id);
    },
    async turnSteps(turns) {
      if (!Array.isArray(turns) || !turns.every((turn) => typeof turn === "string"))
        throw Error("Invalid turns");
      return Object.fromEntries(
        turns.flatMap((turn) => {
          const steps = store.steps(turn);
          return steps ? [[turn, steps]] : [];
        }),
      );
    },
    persist(state, loaded, partial, removed = []) {
      const { page } = this;
      return Effect.gen(function* () {
        if (!state || !Array.isArray(state.threads) || !Array.isArray(loaded) || !Array.isArray(removed))
          throw Error("Invalid state");
        const before =
          created && (!partial || removed.length)
            ? store.read().threads.filter((thread) => thread.worktree && loaded.includes(thread.project))
            : [];
        let deletedWorktreeThread = false;
        try {
          db.transaction(() => {
            const { threads } = sync
              ? syncResult(sync.write(page, state, loaded, partial === true, removed))
              : (store.write(state, loaded), state);
            delivered(threads);
            if (before.length && created) deletedWorktreeThread = created.deleted(before, threads);
          })();
        } catch (error) {
          if (sync) syncResult(sync.revert(page));
          else store.reset();
          throw error;
        }
        if (deletedWorktreeThread) created?.requestSweep();
        for (const thread of state.threads.filter(isPutAway)) {
          if (!jobs.has(thread.id)) left.close(thread.id);
          endKept(thread.id);
        }
        edits.persisted();
        tasks.resume(state.threads.flatMap((thread) => (thread.queue?.length ? [] : [thread.id])));
        yield* Effect.promise(allStopped);
        return true;
      });
    },
    async forgetThread(root, id) {
      forgetThread(root, id);
      await allStopped();
      return true;
    },
    async openLink(url) {
      const address = webAddress(url);
      if (!address || !options.openExternal) return false;
      options.openExternal(address);
      return true;
    },
    async respond(id, requestId, reply) {
      return replies.get(id)?.respond(requestId, reply) ?? false;
    },
    async respondSecret(id, requestId, values) {
      const found: Record<string, unknown> = {};
      // One after the other, as each can ask the user to unlock 1Password.
      for (const [name, value] of Object.entries(values ?? {})) found[name] = await typed(value);
      return replies.get(id)?.respondSecret(requestId, found, secrets.save) ?? false;
    },
    attachmentFile(path) {
      if (this.device) throw Error("Files open only in W Code on the computer itself.");
      const file = attachments.find(path);
      return previews.file(dirname(file), basename(file));
    },
    async revealAttachment(path) {
      if (!options.revealEntry) throw Error("Reveal is only available on desktop");
      options.revealEntry(attachments.find(path));
      return true;
    },
    async steer(id, message) {
      if (
        typeof message?.text !== "string" ||
        (!message.text.trim() && !message.attachments?.length) ||
        typeof message.prompt !== "string" ||
        !message.prompt.trim()
      )
        throw Error("Invalid message");
      const job = jobs.get(id);
      if (!job?.steer) return false;
      attachments.check(message.images);
      const { text, prompt } = message;
      const context = await readReferences(text, readerAt(job.root), job.stop.signal, () => {});
      return job.steer?.({ ...message, prompt: prompt + context }) ?? false;
    },
    cancel: async (id) => stopThread(id),
    stopCommand: async (id, command) => left.stop(id, command),
    leftOutput: (id, command) => left.output(id, command),
    async openBuiltin() {
      return options.openBuiltin?.() ?? false;
    },
    async quit() {
      options.quit?.();
      return !!options.quit;
    },
    async useFrontend() {
      return (await options.customFrontend?.choose()) ?? false;
    },
    async restoreFrontend() {
      options.customFrontend?.restore();
      return !!options.customFrontend;
    },
  } satisfies HostCalls;
  /** A workflow goes on by itself with the turns of its own threads. */
  const goesOn = (threads: Thread[]) => cutShort(threads)?.filter((id) => !tasks.holds(id));
  /** The threads that go on with the turn the last close cut short. None when that is turned off. */
  function cutShort(threads: Thread[]) {
    if (!resolvePreferences(preferences.read()).continueAfterRestart) return;
    return [...checkouts.values()]
      .flatMap((at) => at.journal.cutShort())
      .flatMap((cut) => {
        const thread = threads.find((item) => item.id === cut.thread);
        return thread && canContinue(cut, thread, Date.now()) ? [thread.id] : [];
      });
  }
  const readerAt = (root: string): ReadReference =>
    options.references ?? {
      pull: async (ref) => (await pullProvider(root)).detail(ref),
      issue: (ref) => mount(root).issues.issueDetail(ref),
    };
  // `claim` records what started the turn. It saves with the turn or stops it from starting. A
  // `wake` is a turn the agent began itself, which takes no message.
  const startTurn = Effect.fn("Host.startTurn")(function* (body: Job, claim?: () => void, wake = false) {
    const { id, provider, prompt, access, model, sessionId, folders } = body;
    const { effort, speed, ultracode, agentOptions } = body;
    if (!isJob(body)) throw Error("Invalid job");
    const refused = refusal(policy, body);
    if (refused) throw Error(refused);
    const account = { provider, account: body.account };
    attachments.check(body.images);
    const at = yield* rpc(() => checkout(body.workspace));
    requireOpen();
    const { root, workspace } = at;
    const override = settingsAt(at).providerOverrides[accountId(account)];
    accounts.find(account, override);
    // Another page sent this queued message first, so this one joins its turn.
    if (body.turnId && at.journal.hasTurn(id, body.turnId))
      return streamResponse(at.journal.follow(id, body.turnId));
    if (jobs.has(id)) throw Error(threadBusy);
    requireCli(provider);
    if (moves.isGone(id)) throw Error("This thread moved to another machine.");
    const resting = left.take(body, root);
    if (wake && !resting) throw Error("The agent's process ended.");
    const turn = db.transaction(() => {
      claim?.();
      return at.journal.start(body);
    })();
    const releaseCli = useCli(account);
    const job = new AbortController();
    const tracked = trackedBy(root).filter((folder) => existsSync(folder));
    const running: Running = { stop: job, root, folders: [...(folders ?? []), ...tracked], account };
    jobs.set(id, running);
    syncAwake();
    let closed = false;
    let finish: (event: WireEvent) => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        let pending = "";
        function flush() {
          if (!pending || closed) return;
          try {
            controller.enqueue(encoder.encode(pending));
          } catch {
            closed = true;
          }
          pending = "";
        }
        // The journal commits each event synchronously. Share its JSON and
        // send a burst of tool updates in one chunk, keeping every line.
        function send(event: WireEvent, payload = JSON.stringify(event)) {
          if (closed) return;
          const first = !pending;
          pending += payload + "\n";
          if (event.type !== "tool" || pending.length >= 64 * 1024) flush();
          else if (first) queueMicrotask(flush);
        }
        finish = (event) => {
          writers.delete(finish);
          send(event);
          if (!closed) controller.close();
          closed = true;
        };
        writers.set(finish, id);
        let messageRecorded = false;
        let session = sessionId;
        let kept: Kept | undefined;
        const steps = new Map<string, ToolStep>();
        const lookups: Promise<void>[] = [];
        const alertPhones = (event: AlertEvent) =>
          void remote?.alerts.notify(event, id, {
            title: savedThread(id)?.title,
            project: store.find(body.project ?? owner(root) ?? "")?.name,
          });
        // Why the turn could not be recorded any more, such as a full disk.
        let unrecorded: { error: unknown } | undefined;
        const emit = (event: WireEvent) => {
          // A stopped provider can outlive its turn and emit after this thread has been reused.
          if (stopping || jobs.get(id) !== running) return;
          try {
            record(event);
          } catch (error) {
            // Agents also report from timers, where a throw would end the app with every turn.
            if (!job.signal.aborted) unrecorded = { error };
            job.abort("unrecorded");
          }
        };
        const launched = Deferred.makeUnsafe<void>();
        const record = (reported: WireEvent) => {
          let event = reported;
          if (event.type === "text" || (event.type === "status" && event.value === "running"))
            Deferred.doneUnsafe(launched, Exit.void);
          if (event.type === "output") return outputs.write(id, event);
          if (event.type === "tool") {
            let step = event.value;
            const printed = step.status !== "running" && outputs.end(id, step.id);
            if (printed && printed.value) {
              step = { ...step, output: step.output ?? clip(printed.value) };
              if (printed.cut || printed.value.length > LONGEST) {
                turn.keepOutput(step.id, printed);
                step.more = true;
              }
              event = { ...event, value: step };
            }
            if (builtin) linkCreated(id, root, step, steps.get(step.id));
            steps.set(step.id, step);
          }
          if (event.type === "session") {
            session = event.value;
            if (kept) kept.settings.sessionId = session;
            if (!stopping)
              ledger.enter({ thread: id, turn: turn.id, provider }, session, turn.startedAt);
          }
          if (event.type === "usage" && !stopping) {
            const total =
              adapters[provider].sessionUsage && session ? { session, total: event.value } : undefined;
            if (total)
              event = {
                type: "usage",
                value: ledger.spent(total.session, total.total, sessionId, event.held),
              };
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
                total,
              );
            } catch (error) {
              console.error("Could not record a turn's usage.", error);
            }
          }
          const payload = turn.append(event);
          // Recorded for rewinds only, so a live stream still equals its replay.
          if (event.type === "cursor") messageRecorded = true;
          else if (event.type !== "patches") send(event, payload);
          if (event.type === "approval" || event.type === "input") alertPhones("asks");
        };
        // A thread rebuilt from the journal then still hides what came before from the agent.
        if (body.fresh === true) emit({ type: "status", value: NEW_SESSION });
        const replyLayer = agentRepliesLayer(
          job.signal,
          emit,
          remembered.forTurn(id, access, root, body.fresh === true),
        );
        let outcome: Outcome = "failed";
        let before: Snapshot | null = null;
        const prepare = Effect.fn("Host.prepareWorkspace")(function* () {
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
          yield* Effect.gen(function* () {
            yield* Fiber.join(at.recovered);
            job.signal.throwIfAborted();
            at.validate();
            if (access !== "read-only") {
              const baseline = yield* snapshotEffect(root, workspace, job.signal).pipe(
                Effect.catch(() => Effect.succeed(null)),
              );
              job.signal.throwIfAborted();
              // Directory identity may change while reading the baseline.
              at.validate();
              if (baseline) turn.baseline(baseline);
              before = baseline;
            }
            report("completed", "Preparing workspace");
          }).pipe(
            Effect.tapCause((cause) =>
              Effect.sync(() => {
                if (job.signal.aborted) return;
                const error = Cause.squash(Cause.map(cause, (failure) => failure.cause));
                report(
                  "failed",
                  "Workspace preparation failed",
                  error instanceof Error ? error.message : String(error),
                );
              }),
            ),
            Effect.ensuring(Effect.sync(() => job.signal.removeEventListener("abort", cancel))),
          );
        });
        const provide = Effect.fn("Host.runProvider")(function* (channel: AgentReplies["Service"]) {
          const ask: Caller["ask"] = (request, signal) =>
            Effect.runPromise(channel.ask(request), { signal });
          yield* prepare();
          // A read-only turn could use none of their tools, so no server is started for it.
          const project = store.open().some((item) => item.id === body.project)
            ? body.project
            : owner(root);
          const others =
            access === "read-only" || !mcp
              ? undefined
              : yield* attempt(() => mcp.forTurn(project, provider));
          const launch = options.run ? undefined : yield* attempt(() => accounts.launch(account, override));
          const context = yield* attempt(() =>
            readReferences(body.userText ?? "", readerAt(root), job.signal, (label, status, output) =>
              emit({
                type: "tool",
                value: { id: "reference:" + label, name: "GitHub", detail: label, status, output },
              }),
            ),
          );
          job.signal.throwIfAborted();
          const caller = {
            ...{ thread: id, turn: turn.id, project, root, ...account, model, effort, access },
            signal: job.signal,
            ask,
          };
          // The process can have ended since the turn began.
          const process = resting?.process;
          if (wake && !process) throw Error("The agent's process ended.");
          const fresh = process ? undefined : left.keep(body, root);
          kept = fresh?.kept ?? resting!;
          let send: (event: AgentEvent) => void = emit;
          if (process) send = kept.app?.renew(caller, emit) ?? emit;
          else if (mcp && access !== "read-only") {
            const relayed = others && relay.join(others, provider, root, origin);
            const app = agents.join(caller, origin, emit, relayed?.mcp);
            kept.app = {
              ...app,
              end() {
                app.end();
                relayed?.end();
              },
            };
            send = app.emit;
          }
          const servers = kept.app?.servers;
          const called = (call: ToolCall) =>
            void lookups.push(
              apps
                .find(
                  call,
                  { ...others!, secrets: secrets.values },
                  { thread: id, project, root },
                  job.signal,
                )
                .then(
                  (app) => {
                    const step = steps.get(call.step);
                    if (app && step) emit({ type: "tool", value: { ...step, app } });
                  },
                  // The step stays as it is.
                  () => {},
                ),
            );
          const message = {
            ask,
            images: body.images,
            prompt: prompt + context,
            signal: job.signal,
            steering(steer?: Steer) {
              running.steer =
                steer &&
                (async ({ text, prompt, images, attachments }) => {
                  if (!(await steer(prompt, images))) return false;
                  emit({
                    type: "steer",
                    value: text,
                    ...(attachments?.length ? { attachments } : {}),
                  });
                  return true;
                });
            },
          };
          if (process) {
            // The turn also takes what came since it began.
            kept.news = undefined;
            yield* attempt(() =>
              process.run(
                {
                  ...message,
                  prompt: wake ? undefined : message.prompt,
                  called: others && called,
                },
                send,
              ),
            );
          } else {
            const input: RunInput = {
              ...message,
              ...(provider === "codex" && !options.run && {
                codexPool: { pool: codexPool, account: accountId(account) },
              }),
              backgroundCompactionEnabled: labs().backgroundCompactionEnabled,
              ...(servers ? { mcp: { ...servers, called: others && called } } : {}),
              skills: skills
                ? yield* skills.folder
                    .effect()
                    .pipe(
                      Effect.mapError((error) => new TurnFailure({ cause: skillPublicError(error) })),
                    )
                : undefined,
              cwd: root,
              folders: provider === "claude" ? [...(folders ?? []), ...attachments.folder()] : folders,
              ...(tracked.length && { tracked }),
              provider,
              access,
              effort,
              speed,
              ultracode: ultracode === true,
              agentOptions,
              model: model || undefined,
              sessionId,
              forkSession: body.forkSession === true,
              resumeSessionAt: body.resumeSessionAt,
              background: fresh!.background,
              thread: id,
            };
            job.signal.throwIfAborted();
            const injected = options.run;
            if (injected) yield* attempt(() => injected(input, send));
            else if (provider === "claude" && launch && input.backgroundCompactionEnabled) {
              const prep = compactions.turn(input, account.account);
              if (prep.applied) send({type:"tool",value:{id:crypto.randomUUID(), name:"Compact context",status:"completed"}});
              yield* runner.run(input, event => { prep.observe(event); send(event); }, launch);
              if (!kept.process && !stopping && !job.signal.aborted && labs().backgroundCompactionEnabled)
                prep.prepare(launch);
            } else yield* runner.run(input, send, launch);
          }
        });
        const execute = Effect.fn("Host.executeTurn")(function* () {
          const channel = yield* AgentReplies;
          replies.set(id, channel);
          const exit = yield* Effect.exit(
            runInSlot(
              provide(channel),
              job.signal,
              agents.isTask(turn.id),
              (value) => emit({ type: "status", value }),
              Deferred.await(launched),
            ),
          );
          if (stopping) return;
          let thrown = Exit.isFailure(exit)
            ? Cause.squash(
                Cause.map(exit.cause, (failure) =>
                  failure._tag === "TurnFailure" ? failure.cause : failure,
                ),
              )
            : undefined;
          let result: WireEvent = { type: "end", value: "" };
          if (unrecorded) thrown = unrecorded.error;
          if (thrown !== undefined)
            result = { type: "error", value: thrown instanceof Error ? thrown.message : String(thrown) };
          // Also when the turn was stopped before its process read of it.
          if (job.signal.aborted) {
            left.close(id);
            yield* Effect.promise(allStopped);
          }
          if (kept?.process) kept.app?.rest();
          else kept?.app?.end();
          yield* Effect.promise(() => Promise.all(lookups));
          channel.close();
          const after = before
            ? yield* snapshotEffect(root, workspace, AbortSignal.timeout(4500)).pipe(
                Effect.catch(() => Effect.succeed(null)),
              )
            : null;
          if (stopping) return;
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
          // A command that was cut short keeps what it printed.
          for (const step of steps.values())
            if (step.status === "running" && outputs.printed(id, step.id))
              emit({ type: "tool", value: { ...step, status: "interrupted" } });
          outputs.close(id);
          const stopped = job.signal.aborted && !unrecorded;
          if (stopped) result = stoppedByUser;
          if (!stopping) ledger.leave({ thread: id, turn: turn.id });
          result = {
            ...result,
            startedAt: turn.startedAt,
            finishedAt: Date.now(),
            ...(messageRecorded ? { messageRecorded } : {}),
          };
          turn.finish(
            result,
            stopped ? "interrupted" : result.type === "end" ? "completed" : "failed",
            review.coverage,
            review.files,
          );
          outcome = stopped ? "stopped" : result.type === "end" ? "completed" : "failed";
          const stats = {
            provider,
            outcome,
            seconds: (Date.now() - turn.startedAt) / 1000,
            ...(thrown !== undefined && outcome === "failed" && { problem: describeError(thrown) }),
          };
          health?.log.turn(stats);
          metrics.turn(stats, model);
          finish(result);
          if (!stopped) alertPhones(result.type === "end" ? "finished" : "failed");
        });
        const work = execute().pipe(
          Effect.provide(replyLayer),
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              if (stopping) return;
              turn.fail();
              finish({ type: "error", value: String(Cause.squash(cause)) });
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              replies.delete(id);
              jobs.delete(id);
              releaseCli();
              if (stopping) return;
              agents.ended(id, outcome);
              edits.ended(id, { turn: turn.id, outcome });
              syncAwake();
              left.over(id);
              tasks.resume([id]);
            }),
          ),
        );
        forkTurn(work);
      },
      cancel() {
        writers.delete(finish);
        closed = true;
        // The stream is a subscriber. Only the stop RPC or host shutdown cancels a provider.
      },
    });
    return streamResponse(stream);
  });
  // The scheduler and agent tools still accept Promise callbacks.
  function run(body: Job, claim?: () => void, wake = false) {
    return Effect.runPromise(startTurn(body, claim, wake).pipe(Effect.mapError((error) => error.cause)));
  }
  // Legacy callbacks drain after their producers have been told to close.
  // Keep the response fiber alive to forward their actual final answer.
  const responses = yield* Scope.fork(workers);
  const pending = yield* Scope.provide(FiberSet.make(), responses);
  yield* Scope.addFinalizer(responses, FiberSet.awaitEmpty(pending));
  const dispatch = makeDispatch({
    requests,
    pending,
    methods,
    scoped,
    checkout,
    run: startTurn,
    requireOpen,
    sync,
    devices,
    browser,
    attachments,
    remote: () => remote,
    outputs,
    running: (id) => jobs.has(id),
    log: (method, error) => {
      if (!stopping) health?.log.request(method, error);
      if (!stopping) metrics.error("request", describeError(error).name);
    },
  });
  const websocket = liveSockets(
    sync,
    dispatch.socket,
    socketRouter({
      terminal: terminals.websocket,
      browser: browser?.websocket ?? terminals.websocket,
    }),
  );
  /** For a page of the workbench. `sources` adds to the policy on where it may connect. */
  const pageHeaders = (sources: string) => ({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Content-Security-Policy":
      "default-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" +
      // Replies show images and play media from any address, as T3 Code does.
      "; img-src 'self' data: blob: http: https:; media-src http: https:" +
      sources,
  });
  const live = { "sec-websocket-protocol": protocolHeader };
  const remote: RemoteAccess["Service"] | undefined =
    options.remote && builtin
      ? Context.get(
          yield* Layer.buildWithScope(
            RemoteAccess.layer(db, options.remote, {
              assets,
              webhook: tasks.webhook,
              guests: {
                enabled: guestLinksEnabled,
                thread(id) {
                  const saved = savedThread(id);
                  if (!saved || saved.archivedAt) return;
                  // What a running turn wrote is only in the journal so far.
                  const journal = checkouts.get(rootOf(saved) ?? "")?.journal;
                  const thread =
                    journal?.recover([saved], saved).find((item) => item.id === id) ?? saved;
                  return { ...thread, running: jobs.has(id) };
                },
                title: (id) => savedThread(id)?.title,
                changed,
              },
              outside: {
                serve: outsideServer({ ...forThreads, threads: threadsFor, projects: store.list }),
                allows: (access) => allowsAccess(policy, access),
                blocked: policy?.limits.connect === false,
              },
              call: dispatch.remote,
              ownPorts: () => [server.port!],
              left: terminals.closeDevice,
              // The bundled workbench, never a custom frontend: that one was trusted for this window.
              async asset(path, host, request) {
                if (path.startsWith(framePath))
                  return frames.serve(path.slice(framePath.length), "http://" + host);
                const file = path === "/" ? "/index.html" : path;
                try {
                  return await sendAsset(
                    request,
                    assetPath(
                      assets,
                      file === "/pair" || file === "/guest"
                        ? file.slice(1) + "/index.html"
                        : decodeURIComponent(file.slice(1)),
                    ),
                    pageHeaders(
                      `; connect-src 'self' ws://${host} wss://${host}; frame-src http://${host}${framePath}`,
                    ),
                  );
                } catch {
                  return new Response(null, { status: 404 });
                }
              },
              upgrade(req, path, device, accept): boolean {
                if (path === "/api/live") return accept(req, { page: pageOf(req) }, live);
                if (path === "/api/calls")
                  return accept(req, { caller: { page: pageOf(req) || undefined, device } }, live);
                if (path === "/api/browser")
                  return !!browser && !!remote?.devServers && accept(req, { service: "browser" }, live);
                return (
                  path === "/api/terminal" &&
                  !!options.terminal &&
                  accept(req, { service: "terminal" }, live)
                );
              },
              websocket,
            }).pipe(Layer.provide(HostRelay.live)),
            yield* resourceScope("sequential"),
          ),
          RemoteAccess,
        )
      : undefined;
  const remoteCalls = yield* FiberSet.make();
  const runRemote = yield* FiberSet.runtimePromise(remoteCalls)();
  const remoteRequest = <A, E>(operation: Effect.Effect<A, E>) =>
    FiberSet.run(remoteCalls, operation).pipe(Effect.flatMap(Fiber.join));
  const server: Bun.Server<SocketData> = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 32 * 1024 * 1024,
    websocket,
    async fetch(req, server): Promise<Response | undefined> {
      const url = new URL(req.url);
      const host = "127.0.0.1:" + server.port;
      if (req.headers.get("host") !== host) return new Response(null, { status: 403 });
      if (url.pathname === "/api/terminal" || url.pathname === "/api/browser") {
        const service = url.pathname === "/api/browser" ? "browser" : "terminal";
        if (
          (service === "browser" ? browser : options.terminal) &&
          req.method === "GET" &&
          req.headers.get("origin") === "http://" + host &&
          server.upgrade(req, { data: { service } })
        )
          return;
        return new Response(null, { status: 403 });
      }
      if (url.pathname === "/mcp") {
        server.timeout(req, 0);
        return agents.fetch(req);
      }
      if (url.pathname === relayPath) {
        server.timeout(req, 0);
        return relay.fetch(req);
      }
      if (req.method === "GET" && url.pathname.startsWith(framePath))
        return frames.serve(url.pathname.slice(framePath.length), "http://" + host);
      if (url.pathname === "/api/live" || url.pathname === "/api/calls") {
        const signedIn = req.headers.get("origin") === "http://" + host && socketToken(req) === token;
        const page = pageOf(req);
        const data = url.pathname === "/api/live" ? { page } : { caller: { page: page || undefined } };
        if (signedIn && server.upgrade(req, { data, headers: live })) return;
        return new Response(null, { status: 403 });
      }
      if (url.pathname.startsWith("/control/")) {
        server.timeout(req, 0);
        return commands?.answer(req, url.pathname.slice(9)) ?? new Response(null, { status: 403 });
      }
      if (req.method === "GET") {
        const custom = options.customFrontend?.current;
        const server = custom && "server" in custom ? custom.server : undefined;
        const path = url.pathname === "/" ? "/index.html" : url.pathname;
        const headers = pageHeaders(
          // A dev server sends hot updates over its own socket, and they run as blob scripts.
          (server ? "; script-src 'self' 'unsafe-inline' blob:" : "") +
            `; connect-src 'self' ${previews.origin}` +
            (options.terminal || browser || server || sync
              ? ` ws://${host} ${server?.replace("http:", "ws:") ?? ""}`
              : "") +
            // Pages of agents, which can go nowhere else, previews of files, and the W Connect
            // account page. Clerk never runs here.
            `; frame-src http://${host}${framePath} ${previews.origin} ${accountOrigin ?? ""}`,
        );
        try {
          if (custom && "server" in custom) {
            if (!custom.connected) throw Error("Disconnected");
            const {
              status,
              body,
              headers: sent,
            } = await fetch(custom.server + path + url.search, {
              redirect: "error",
            });
            const type = sent.get("content-type") ?? "application/octet-stream";
            return new Response(body, { status, headers: { ...headers, "Content-Type": type } });
          }
          const file = assetPath(custom?.directory ?? assets, decodeURIComponent(path.slice(1)));
          return new Response(Bun.file(file), { headers });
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
      server.timeout(req, 0);
      return dispatch.http(url.pathname, req);
    },
  });
  yield* Scope.addFinalizer(
    drain,
    Effect.promise(() => server.stop()).pipe(
      Effect.interruptible,
      Effect.timeoutOrElse({ duration: 1500, orElse: () => Effect.promise(() => server.stop(true)) }),
    ),
  );
  const stopUpdates = updates?.start(() => resolvePreferences(preferences.read()).autoUpdate);
  yield* onClose(() => stopUpdates?.());
  const origin = "http://127.0.0.1:" + server.port;
  // The `w-code` command reaches the running host through this.
  const commands =
    remote &&
    announceHost(options.remote!.profile, server.port!, {
      status: async () => ({
        ...(await runRemote(remote.access({ type: "snapshot" }))),
        pid: process.pid,
        running: jobs.size,
        kind: options.remote!.kind ?? "app",
      }),
      access: (action) => runRemote(remote.access(action)),
      window: () => ({ url: self.url, kind: options.remote!.kind ?? "app" }),
      show() {
        options.remote!.show?.();
        return !!options.remote!.show;
      },
      project(folder) {
        requireOpen();
        const { id, name, root } = store.add(ensureFolder(folder));
        changed();
        return { name, root };
      },
      gateway: (wanted) => runRemote(remote.gatewayPort(wanted)),
      usageLimits: () => limits(),
      usage: () => ledger.list(),
      stop() {
        setTimeout(options.remote!.stop ?? self.close, 50);
        return true;
      },
      ...threadsFor({ name: "the command line", most: "full-access" }),
    });
  yield* onClose(() => commands?.remove());

  // A subscriber may go away at any time. The host scope owns the work it started.
  const forkTurn = yield* FiberSet.makeRuntime();
  yield* onClose(syncAwake);
  yield* onClose(stopKept);
  yield* Effect.addFinalizer((exit) => Scope.close(background, exit));
  yield* onClose(() => {
    for (const [id, job] of jobs) {
      job.stop.abort("closing");
      outputs.close(id);
    }
  });
  // Finalizers run newest first. Record pending questions and finish subscribers before
  // aborting agents (which resolves the questions) or letting the listeners shut down.
  yield* onClose(() => {
    const stopped = new Set([...jobs].flatMap(([id, job]) => (job.stop.signal.aborted ? [id] : [])));
    for (const at of checkouts.values()) {
      at.search?.abort();
      const interruption = at.journal.close(stopped);
      for (const [finish, id] of writers) finish(stopped.has(id) ? stoppedByUser : interruption);
    }
  });
  yield* onClose(stopAtOnce);

  // Claude Code deletes old logs, so import periodically even when Usage stays closed.
  if (logs)
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.gen(function* () {
          yield* Effect.sleep("3 hours");
          if (readsLogs()) yield* Effect.tryPromise(() => logs.read(0)).pipe(Effect.ignore);
        }),
      ),
    );
  const recovered = yield* Effect.forkScoped(
    builtin
      ? agents.recover.effect(goesOn).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              if (!stopping) console.error("Could not pick up delegated tasks.", originalError(error));
            }),
          ),
        )
      : Effect.void,
    { startImmediately: true },
  );
  const self = {
    /** How many agents are working, or have a command running that closing the host would end. */
    get running() {
      return new Set([...jobs.keys(), ...left.list().map(({ thread }) => thread)]).size;
    },
    /** Whether closing the window leaves the app running in the notification area. */
    get closesToTray() {
      return resolvePreferences(preferences.read()).closeToTray;
    },
    /** How many terminals a close would interrupt, when the user wants to be asked about that. */
    get busyTerminals() {
      return resolvePreferences(preferences.read()).confirmTerminalClose ? terminals.busy() : 0;
    },
    origin,
    url: origin + "/#" + token,
    browser,
    /** Answers a request to a task's webhook that reached this computer another way than loopback. */
    webhook: tasks.webhook,
    /** The page in the window did not answer for this many seconds and was loaded again. */
    pageLost: (seconds: number) => health?.log.stall("window", seconds),
    close() {
      if (stopping) return stopping;
      // Publish before running any finalizer, including callbacks that can re-enter close().
      const closed = Promise.withResolvers<void>();
      stopping = closed.promise;
      void Effect.runPromise(
        Scope.close(scheduler, Exit.void).pipe(Effect.ensuring(Scope.close(scope, Exit.void))),
      ).then(closed.resolve, closed.reject);
      return stopping;
    },
  };
  return self;
});
