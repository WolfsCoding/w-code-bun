import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFile, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Workspace } from "@w-code/workspace";
import { git } from "@w-code/workspace/git";
import { startHost, type HostOptions } from "..";
import type {
  AddedProject,
  FolderListing,
  Info,
  Match,
  PreferenceSnapshot,
  Project,
  State,
  Thread,
  TurnChange,
  TurnSummary,
} from "@w-code/contracts";
import type { SearchResults } from "@w-code/contracts/search";
import { savedThreads } from "@w-code/testing/savedThreads";

const assets = resolve(import.meta.dir, "../../../../examples/frontend");
type Host = ReturnType<typeof startHost>;
let profile: string;
let database: string;
let hosts: Host[];
beforeEach(async () => {
  profile = await realpath(await mkdtemp(join(tmpdir(), "wcb-test-")));
  database = join(profile, "state.sqlite");
  hosts = [];
});
afterEach(async () => {
  await Promise.all(hosts.map((host) => host.close()));
  await rm(profile, { recursive: true, force: true });
});

function start(options: Omit<HostOptions, "assets" | "database"> & { database?: string } = {}) {
  const host = startHost({ database, ...options, assets });
  hosts.push(host);
  return host;
}
function api(host: Host, method: string, body: unknown = []) {
  return fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(body),
  });
}
async function call<T>(host: Host, method: string, body: unknown = []) {
  const response = await api(host, method, body);
  if (!response.ok) throw Error(await response.text());
  return (await response.json()) as T;
}
async function refusal(host: Host, method: string, body: unknown = []) {
  const response = await api(host, method, body);
  expect(response.status).toBe(400);
  return response.text();
}
async function folder(name: string, notes = name + "\n") {
  const root = join(profile, name);
  await mkdir(root);
  await Bun.write(join(root, "notes.md"), notes);
  return root;
}
const notes = (root: string) => Bun.file(join(root, "notes.md")).text();
/** The saved projects, each with its threads. */
function rows(file = database) {
  using db = new Database(file, { readonly: true });
  return db
    .query<{ root: string; data: string }, []>("SELECT root,data FROM projects ORDER BY rowid")
    .all()
    .map(({ root, data }) => {
      const { threads, ...rest } = JSON.parse(data);
      return [root, JSON.stringify({ threads: [...threads, ...savedThreads(db, root)], ...rest })];
    });
}
/** What a row holds, whichever build wrote it. */
const held = (entries: string[][]) =>
  Object.fromEntries(
    entries.map(([root, data]) => {
      const { threads, ...rest } = JSON.parse(data);
      return [root, { ...rest, threads: threads.map(({ project: _, ...thread }: Thread) => thread) }];
    }),
  );
const row = (root: string, file = database) => JSON.parse(Object.fromEntries(rows(file))[root]);

type LegacyThread = Omit<Thread, "project">;
const legacyThread = (id: string): LegacyThread => ({
  id,
  title: id,
  provider: "codex",
  model: "",
  access: "approval-required",
  settled: false,
  pinned: false,
  updated: 1,
  messages: [],
  tabs: [],
  active: "",
  draft: "",
});
const thread = (id: string, project: Project): Thread => ({ ...legacyThread(id), project: project.id });
const unsaved = (text: string) => ({ text, saved: "", version: "0" });

test("a profile from an older build becomes the project list and keeps every row it does not save", async () => {
  const [atlas, orbit] = [await folder("atlas"), await folder("orbit")];
  const gone = join(profile, "gone");
  const custom = JSON.stringify([orbit, assets]);
  const legacy = (ids: string[], settings: object) =>
    JSON.stringify({
      threads: ids.map(legacyThread),
      current: ids[0],
      installed: [],
      theme: "midnight",
      fontSize: 13,
      wordWrap: false,
      ...settings,
    });
  const old = [
    [
      atlas,
      legacy(["a1", "a2"], {
        current: "a2",
        theme: "dark",
        fontSize: 12,
        installed: ["one"],
        recovery: { "notes.md": unsaved("atlas draft") },
      }),
    ],
    [gone, legacy(["g1"], { fontSize: 20 })],
    [orbit, legacy(["o1"], { theme: "light", fontSize: 15, wordWrap: true, installed: ["two"] })],
    [custom, legacy(["c1"], { fontSize: 22 })],
  ];
  const original = join(profile, "original.sqlite");
  {
    using db = new Database(original);
    db.run("CREATE TABLE projects(root TEXT PRIMARY KEY, data TEXT NOT NULL)");
    for (const entry of old) db.run("INSERT INTO projects VALUES (?,?)", entry);
    db.run(
      "CREATE TABLE connect_routes (workspace TEXT, route TEXT, data TEXT NOT NULL, PRIMARY KEY(workspace,route))",
    );
    for (const workspace of [atlas, gone, custom])
      db.run("INSERT INTO connect_routes VALUES (?,?,?)", [workspace, "route of " + workspace, "{}"]);
  }
  const bytes = await Bun.file(original).bytes();
  await copyFile(original, database);

  let host = start();
  const info = await call<Info>(host, "init");
  expect(info.projects).toEqual([
    { id: expect.any(String), root: orbit, name: "orbit" },
    { id: expect.any(String), root: gone, name: "gone" },
    { id: expect.any(String), root: atlas, name: "atlas" },
  ]);
  expect(info.startProject).toBeUndefined();
  const [first, missing, second] = info.projects;
  expect(info.state.threads.map((item) => [item.id, item.project])).toEqual([
    ["o1", first.id],
    ["g1", missing.id],
    ["a1", second.id],
    ["a2", second.id],
  ]);
  expect(info.state).toMatchObject({ current: "o1", theme: "light", fontSize: 15, wordWrap: true });
  expect(info.state.installed.toSorted()).toEqual(["one", "two"]);
  expect(info.state.recovery).toEqual({ [atlas]: { "notes.md": unsaved("atlas draft") } });
  expect(held(rows())).toEqual(held(old));
  {
    using db = new Database(database, { readonly: true });
    expect(
      db.query("SELECT workspace,route FROM connect_routes ORDER BY workspace,route").values(),
    ).toEqual(
      [
        [custom, "route of " + custom],
        [atlas, "route of " + atlas],
        [gone, "route of " + gone],
        ["workbench", "route of " + atlas],
        ["workbench", "route of " + gone],
      ].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  }

  const loaded = [first.id, second.id];
  expect(await call(host, "persist", [info.state, loaded])).toBeTrue();
  const saved = Object.fromEntries(rows());
  expect(Object.keys(saved).sort()).toEqual([atlas, gone, orbit, custom].sort());
  expect(held(rows())).toMatchObject(held([old[1], old[3]]));
  for (const [root, ids, current] of [
    [orbit, ["o1"], "o1"],
    [atlas, ["a1", "a2"], "a2"],
  ] as const) {
    const data = JSON.parse(saved[root]);
    expect(data.threads.map((item: Thread) => item.id)).toEqual([...ids]);
    expect(Object.keys(data).sort()).toEqual(
      ["current", "fontSize", "installed", "theme", "threads", "wordWrap"]
        .concat(root === atlas ? ["recovery"] : [])
        .sort(),
    );
    expect(data).toMatchObject({ current, theme: "light", fontSize: 15, wordWrap: true });
    expect(data.installed.toSorted()).toEqual(["one", "two"]);
  }
  expect(row(atlas).recovery).toEqual({ "notes.md": unsaved("atlas draft") });

  // The list is built once. A removed project does not come back with the next start.
  expect(await call(host, "removeProject", [second.id])).toBeTrue();
  await host.close();
  host = start();
  const reopened = await call<Info>(host, "init");
  expect(reopened.projects).toEqual([first, missing]);
  expect(reopened.state).toEqual({
    ...info.state,
    threads: info.state.threads.filter((item) => item.project !== second.id),
    recovery: {},
  });
  expect(Object.fromEntries(rows())).toEqual(saved);

  const frontend = start({ frontend: assets });
  const own = await call<Info>(frontend, "init");
  expect(own.projects).toEqual([{ id: expect.any(String), root: orbit, name: "orbit" }]);
  expect(own.state).toMatchObject({
    fontSize: 22,
    threads: [{ id: "c1", project: own.projects[0].id }],
  });
  expect(held(rows())).toEqual(held(Object.entries(saved)));
  expect(await Bun.file(original).bytes()).toEqual(bytes);
});

async function pair(options: Parameters<typeof start>[0] = {}) {
  const [a, b] = [await folder("alpha"), await folder("beta")];
  const host = start({ root: a, ...options });
  const first = await call<Info>(host, "init");
  const added = await call<AddedProject>(host, "addProject", [b]);
  const [pa, pb] = [first.projects[0], added.project];
  const state: State = {
    ...first.state,
    threads: [thread("ta", pa), thread("tb", pb)],
    current: "tb",
    recovery: {
      [a]: { "notes.md": unsaved("alpha draft") },
      [b]: { "notes.md": unsaved("beta draft") },
    },
  };
  return { host, first, added, a, b, pa, pb, state, loaded: [pa.id, pb.id] };
}

test("started on a folder, the app opens on the thread that project last had selected", async () => {
  const { host, state, loaded, a, pa } = await pair();
  const threads = [thread("ta", pa), thread("ta2", pa), ...state.threads.slice(1)];
  expect(await call(host, "persist", [{ ...state, threads, current: "ta2" }, loaded])).toBeTrue();
  expect(await call(host, "persist", [{ ...state, threads, current: "tb" }, loaded])).toBeTrue();
  await host.close();
  expect((await call<Info>(start(), "init")).state.current).toBe("tb");
  const info = await call<Info>(start({ root: a }), "init");
  expect(info).toMatchObject({ startProject: pa.id, state: { current: "ta2" } });
});

test("each project reads, saves and searches its own folder and keeps its own threads, unsaved text and preferences", async () => {
  const { host, first, added, a, b, pa, pb, state, loaded } = await pair();
  expect(first).toMatchObject({ projects: [{ root: a, name: "alpha" }], startProject: pa.id });
  expect(first.state).toMatchObject({ threads: [], current: null });
  expect(added).toEqual({
    project: { id: expect.any(String), root: b, name: "beta" },
    threads: [],
    preferences: {},
    activeTurns: [],
  });
  expect(await call(host, "addProject", [b])).toEqual(added);
  expect(await call(host, "projects")).toEqual([pa, pb]);

  const read = (root: string) =>
    call<{ text: string; version: string }>(host, "read", [root, "notes.md"]);
  expect((await read(a)).text).toBe("alpha\n");
  expect((await read(b)).text).toBe("beta\n");
  await call(host, "save", [a, "notes.md", "alpha saved\n", (await read(a)).version]);
  expect(await notes(a)).toBe("alpha saved\n");
  expect(await notes(b)).toBe("beta\n");
  expect(await refusal(host, "save", [b, "notes.md", "stale", (await read(a)).version])).toContain(
    "changed",
  );
  const search = (root: string, query: string) => call<Match[]>(host, "search", [root, query]);
  expect(await search(a, "saved")).toEqual([{ path: "notes.md", line: 1, text: "alpha saved" }]);
  expect(await search(b, "saved")).toEqual([]);
  expect(await search(b, "beta")).toEqual([{ path: "notes.md", line: 1, text: "beta" }]);
  const groups = async (root: string) =>
    (await call<SearchResults>(host, "searchContents", [root, { query: "beta" }])).groups;
  expect(await groups(a)).toEqual([]);
  expect((await groups(b)).map((group) => group.path)).toEqual(["notes.md"]);

  expect(await call(host, "persist", [state, loaded])).toBeTrue();
  expect((await call<Info>(host, "init")).state).toEqual(state);
  expect(rows().map(([root]) => root)).toEqual([a, b]);
  expect(row(a)).toMatchObject({
    threads: [{ id: "ta" }],
    current: "ta",
    recovery: { "notes.md": unsaved("alpha draft") },
  });
  expect(row(b)).toMatchObject({
    threads: [{ id: "tb" }],
    current: "tb",
    recovery: { "notes.md": unsaved("beta draft") },
  });

  const patch = { defaultProvider: "claude" } as const;
  expect(await call<PreferenceSnapshot>(host, "preferences", ["project", patch, pa.id])).toEqual({
    device: {},
    shared: {},
    projects: { [pa.id]: patch, [pb.id]: {} },
  });
  expect(await refusal(host, "preferences", ["project", patch, "missing"])).toBe("Unknown project");
  expect(await refusal(host, "preferences", ["project", patch])).toBe("Invalid preference scope");
  expect(await call<PreferenceSnapshot>(host, "preferences", ["device", { wordWrap: true }])).toEqual({
    device: { wordWrap: true },
    shared: {},
    projects: { [pa.id]: patch, [pb.id]: {} },
  });
});

const waiting: NonNullable<HostOptions["run"]> = async (input, emit) => {
  emit({ type: "text", value: input.cwd });
  if (input.prompt === "write") await Bun.write(join(input.cwd, "notes.md"), "agent\n");
  if (input.prompt === "wait")
    await new Promise<void>((done) =>
      input.signal.addEventListener("abort", () => done(), { once: true }),
    );
  input.signal.throwIfAborted();
};
const job = (workspace: string, id: string, prompt: string, extra: object = {}) => ({
  workspace,
  id,
  turnId: id + "-" + prompt,
  provider: "codex",
  access: "read-only",
  prompt,
  userText: prompt,
  ...extra,
});
async function begin(host: Host, body: object) {
  const response = await api(host, "run", body);
  if (!response.ok) throw Error(await response.text());
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const first = decoder.decode((await reader.read()).value, { stream: true });
  return {
    first,
    async rest() {
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return text;
        text += decoder.decode(value, { stream: true });
      }
    },
  };
}

test("saving leaves the rows of projects that are not loaded, and a removed project keeps its row, files and threads", async () => {
  const { host, a, b, pa, pb, state, loaded } = await pair({ run: waiting });
  await call(host, "persist", [state, loaded]);
  const beta = Object.fromEntries(rows())[b];

  const renamed = { ...state, threads: [{ ...thread("ta", pa), title: "Renamed" }], recovery: {} };
  await call(host, "persist", [renamed, [pa.id]]);
  expect(row(a)).toMatchObject({ threads: [{ title: "Renamed" }] });
  expect(row(a).recovery).toBeUndefined();
  expect(Object.fromEntries(rows())[b]).toBe(beta);
  expect((await call<Info>(host, "init")).state).toMatchObject({
    threads: [{ id: "ta", title: "Renamed" }, { id: "tb" }],
    recovery: { [b]: { "notes.md": unsaved("beta draft") } },
  });
  // A loaded project whose last thread was deleted has nothing left to keep.
  await call(host, "persist", [{ ...renamed, threads: [] }, [pa.id]]);
  expect(rows()).toEqual([[b, beta]]);

  const turn = await begin(host, job(b, "tb", "wait"));
  expect(await refusal(host, "removeProject", [pb.id])).toBe("Stop the running threads in beta first.");
  expect(await call(host, "projects")).toEqual([pa, pb]);
  expect(await call(host, "cancel", ["tb"])).toBeTrue();
  expect(await turn.rest()).toContain("Stopped");
  expect(await call(host, "removeProject", [pb.id])).toBeTrue();
  expect(await call(host, "removeProject", [pb.id])).toBeFalse();
  expect(await call(host, "projects")).toEqual([pa]);
  const without = await call<Info>(host, "init");
  expect(without.projects).toEqual([pa]);
  expect(without.state.threads).toEqual([]);
  expect(without.state.current).toBeNull();
  for (const [method, body] of [
    ["read", [b, "notes.md"]],
    ["turns", [b, "tb"]],
    ["run", job(b, "tb", "again")],
    ["follow", { workspace: b, id: "tb", turnId: "tb-wait" }],
  ] as const)
    expect(await refusal(host, method, body)).toBe("Unknown workspace");
  // The workbench still holds the removed project's id until it reloads.
  await call(host, "persist", [without.state, loaded]);
  expect(rows()).toEqual([[b, beta]]);
  expect(await notes(b)).toBe("beta\n");

  await host.close();
  const next = start({ run: waiting });
  expect((await call<Info>(next, "init")).projects).toEqual([pa]);
  const back = await call<AddedProject>(next, "addProject", [b]);
  expect(back).toMatchObject({
    project: pb,
    threads: [
      {
        id: "tb",
        project: pb.id,
        messages: [
          { role: "user", text: "wait" },
          { role: "assistant", text: b },
          { role: "error", text: "Stopped", stoppedByUser: true },
        ],
      },
    ],
    recovery: { [b]: { "notes.md": unsaved("beta draft") } },
    activeTurns: [],
  });
  expect(await call(next, "projects")).toEqual([pa, pb]);
  expect((await call<Info>(next, "init")).state.threads).toEqual(back.threads);
  expect(await call<TurnSummary[]>(next, "turns", [b, "tb"])).toMatchObject([
    { id: "tb-wait", status: "interrupted" },
  ]);
});

test("turns run in two projects at once with their own cwd, and only a project's own turns block its restores and rewinds", async () => {
  const { host, a, b } = await pair({ run: waiting });
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: a }).exitCode).toBe(0);
  const wrote = await begin(host, job(a, "ta", "write", { access: "auto-accept-edits" }));
  expect(wrote.first + (await wrote.rest())).toContain('"type":"end"');
  expect(await notes(a)).toBe("agent\n");
  const reviewed = [a, "ta", "ta-write"];
  expect(await call<TurnChange[]>(host, "turnChanges", reviewed)).toMatchObject([
    { path: "notes.md", before: "alpha\n", after: "agent\n" },
  ]);
  expect(await call(host, "turnChanges", [b, "ta", "ta-write"])).toEqual([]);
  expect(await call(host, "turns", [b, "ta"])).toEqual([]);

  const [inA, inB] = await Promise.all([
    begin(host, job(a, "ta-busy", "wait")),
    begin(host, job(b, "tb", "wait")),
  ]);
  expect(inA.first).toContain(JSON.stringify(a));
  expect(inB.first).toContain(JSON.stringify(b));
  const { activeTurns } = await call<Info>(host, "init");
  expect(activeTurns?.map((turn) => [turn.thread, turn.id, turn.workspace]).sort()).toEqual([
    ["ta-busy", "ta-busy-wait", a],
    ["tb", "tb-wait", b],
  ]);

  expect(await refusal(host, "restoreCheckpoint", [...reviewed, null, "before"])).toContain(
    "active turns",
  );
  expect(await refusal(host, "rewindThread", [...reviewed, true])).toContain("active turns");
  expect(await notes(a)).toBe("agent\n");
  expect(await call(host, "cancel", ["ta-busy"])).toBeTrue();
  expect(await inA.rest()).toContain("Stopped");

  // The turn in the other project is still running.
  expect(await call(host, "restoreCheckpoint", [...reviewed, null, "before"])).toBeTrue();
  expect(await notes(a)).toBe("alpha\n");
  expect(await call(host, "restoreCheckpoint", [...reviewed, null, "after"])).toBeTrue();
  expect(await notes(a)).toBe("agent\n");
  expect(await call(host, "rewindThread", [...reviewed, true, { turns: ["ta-write"] }])).toEqual({
    removed: [],
  });
  expect(await notes(a)).toBe("alpha\n");
  expect(await call<TurnSummary[]>(host, "turns", [a, "ta"])).toMatchObject([{ status: "rolled_back" }]);
  expect(await refusal(host, "rewindThread", [b, "tb", "tb-wait", false])).toContain(
    "Finish or stop pending turns",
  );
  expect(await call(host, "cancel", ["tb"])).toBeTrue();
  expect(await inB.rest()).toContain("Stopped");
  expect(await call(host, "rewindThread", [b, "tb", "tb-wait", false])).toEqual({ removed: [] });
  expect(await notes(b)).toBe("beta\n");
});

test("a new search replaces the running search of its own project only", async () => {
  const { host, a, b } = await pair();
  const search = Workspace.prototype.searchContents;
  const release = Promise.withResolvers<void>();
  const started = new Map<string, PromiseWithResolvers<AbortSignal>>(
    ["alpha", "beta", "notes"].map((query) => [query, Promise.withResolvers()]),
  );
  const held = spyOn(Workspace.prototype, "searchContents").mockImplementation(async function (
    this: Workspace,
    options,
    signal,
  ) {
    started.get(options.query)!.resolve(signal!);
    if (options.query !== "notes") await release.promise;
    return search.call(this, options, signal);
  });
  try {
    const inB = api(host, "searchContents", [b, { query: "beta" }]);
    const signalB = await started.get("beta")!.promise;
    const inA = api(host, "searchContents", [a, { query: "alpha" }]);
    const signalA = await started.get("alpha")!.promise;
    await call(host, "searchContents", [a, { query: "notes" }]);
    expect(signalA.aborted).toBeTrue();
    expect(signalB.aborted).toBeFalse();
    release.resolve();
    expect((await inA).status).toBe(400);
    const found: SearchResults = await (await inB).json();
    expect(found.groups.map((group) => group.path)).toEqual(["notes.md"]);
  } finally {
    release.resolve();
    held.mockRestore();
  }
});

test("Add Project takes a typed path or asks for a folder, and a custom frontend always gets the dialog", async () => {
  const [a, b] = [await folder("alpha"), await folder("beta")];
  let picked: string | undefined = b;
  let asked = 0;
  const chooseFolder = async () => {
    asked++;
    return picked;
  };
  const desktop = start({ chooseFolder });
  expect((await call<Info>(desktop, "init")).desktop).toBeTrue();
  expect((await call<AddedProject>(desktop, "addProject", [a])).project).toMatchObject({ root: a });
  expect(asked).toBe(0);
  expect((await call<AddedProject>(desktop, "addProject")).project).toMatchObject({ root: b });
  expect(await call<string>(desktop, "pickFolder", ["~/"])).toBe(b);
  picked = undefined;
  expect(await call(desktop, "addProject")).toBeNull();
  expect(await call(desktop, "pickFolder", ["~/"])).toBeNull();
  expect(asked).toBe(4);
  await desktop.close();

  // The frontend is someone else's code, so the user picks every folder it can reach.
  picked = b;
  const custom = start({ chooseFolder, frontend: assets, database: join(profile, "custom.sqlite") });
  const added = await call<AddedProject>(custom, "addProject", [a, true]);
  expect(added.project).toMatchObject({ root: b, name: "beta" });
  expect(await call(custom, "projects")).toEqual([added.project]);
  expect((await api(custom, "read", [a, "notes.md"])).status).toBe(400);
  for (const [method, ...args] of [
    ["browseFolders", profile],
    ["newProject", "Gamma"],
    ["cloneProject", a, join(profile, "copy")],
    ["publishProject", b],
  ])
    expect(await refusal(custom, method, args)).toBe("This requires the built-in workbench.");

  const web = start({ database: join(profile, "web.sqlite") });
  expect((await call<Info>(web, "init")).desktop).toBeFalse();
  for (const path of [undefined, 1, "alpha", "../alpha"])
    expect(await refusal(web, "addProject", [path])).toBe("Enter the full path of a folder.");
  for (const path of [join(profile, "missing"), join(a, "notes.md")])
    expect(await refusal(web, "addProject", [path])).toBe("Folder not found: " + path);
  expect(await call(web, "projects")).toEqual([]);
  expect((await call<AddedProject>(web, "addProject", [join(a, ".")])).project).toMatchObject({
    root: a,
    name: "alpha",
  });
  const fresh = join(profile, "deep", "fresh");
  expect((await call<AddedProject>(web, "addProject", [fresh, true])).project).toMatchObject({
    root: fresh,
  });
});

test("browsing lists only the folders in a path", async () => {
  const root = await folder("alpha");
  for (const name of ["pkg10", "pkg2", ".cache"]) await mkdir(join(root, name));
  const host = start();
  const list = (path: string) => call<FolderListing | null>(host, "browseFolders", [path]);
  expect(await list(root)).toEqual({ parent: root, folders: [".cache", "pkg2", "pkg10"] });
  expect(await list(join(root, "missing"))).toBeNull();
  expect(await list(join(root, "notes.md"))).toBeNull();
  expect((await list("~/"))?.parent).toBe(homedir());
  expect(await refusal(host, "browseFolders", ["alpha"])).toBe("Enter the full path of a folder.");
});

test("New Project starts a repository of its own and Clone copies one into an empty folder", async () => {
  const home = process.env.HOME;
  process.env.HOME = profile;
  try {
    await Bun.write(join(profile, ".gitconfig"), "[user]\n\tname = Test\n\temail = test@example.com\n");
    const host = start();
    const { newProjectsFolder } = await call<Info>(host, "init");
    expect(newProjectsFolder).toBe(join(profile, "projects"));
    const create = (name: string) =>
      call<AddedProject & { commitError?: string }>(host, "newProject", [name]);
    const { project, commitError } = await create("  Café Tools ");
    expect(commitError).toBeUndefined();
    expect(project).toMatchObject({ name: "Café Tools", root: join(newProjectsFolder, "cafe-tools") });
    expect((await git(project.root, ["log", "--format=%s"])).trim()).toBe("Initial commit");
    expect(await git(project.root, ["status", "--porcelain"])).toBe("");
    // The same name again never writes into the first folder.
    expect((await create("Café Tools")).project.root).toBe(join(newProjectsFolder, "cafe-tools-2"));
    expect(await refusal(host, "newProject", [" "])).toBe("Enter a project name.");

    const copy = join(profile, "copies", "tools");
    const cloned = await call<AddedProject>(host, "cloneProject", [project.root, copy]);
    expect(cloned.project).toMatchObject({ root: copy, name: "tools" });
    expect(await Bun.file(join(copy, "README.md")).text()).toContain("# Café Tools");
    expect(await refusal(host, "cloneProject", [project.root, copy])).toBe(
      "Destination path already exists and is not empty.",
    );
    const missing = join(profile, "missing");
    expect(await refusal(host, "cloneProject", [missing, join(profile, "never")])).toStartWith(
      "Clone failed. ",
    );
    expect(await call<Project[]>(host, "projects")).toHaveLength(3);
  } finally {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  }
});

test("threads without a project work in folders of the profile, one each", async () => {
  const host = start();
  const first = await call<Info>(host, "init");
  const { scratch, projects } = first;
  expect(scratch).toBe(join(profile, "scratch"));
  expect(projects).toEqual([]);
  const { project } = await call<AddedProject>(host, "openScratch");
  expect(project).toMatchObject({ id: scratch, root: scratch, name: "No project" });
  expect((await call<AddedProject>(host, "openScratch")).project).toEqual(project);
  expect(await call(host, "list", [scratch, ""])).toEqual([]);

  const own = await call<string>(host, "ownFolder", ["2f1c9a77-1", "Plan: a trip to Málaga!"]);
  expect(own.slice(project.root.length + 1)).toMatch(/^\d{4}-\d\d-\d\d-plan-a-trip-to-malaga-2f1c9a77$/);
  const other = await call<string>(host, "ownFolder", ["2f1c9a77-1", "Plan: a trip to Málaga!"]);
  expect(other).toBe(own + "-2");
  expect(await call(host, "list", [own, ""])).toEqual([]);
  expect(await refusal(host, "list", [join(project.root, "2026-01-01-gone"), ""])).toContain("Unknown");
  expect(await refusal(host, "list", [profile, ""])).toContain("Unknown");
  const state = { ...first.state, threads: [{ ...thread("t", project), worktree: own }] };
  await call(host, "persist", [state, [project.id]]);
  // The folder can become a project, and is not the shared one's then.
  const promoted = await call<AddedProject>(host, "addProject", [own]);
  expect(promoted.project).toMatchObject({ id: own, root: own });
  await call(host, "removeProject", [own]);
  await host.close();

  await rm(project.root, { recursive: true });
  const next = start();
  expect((await call<Info>(next, "init")).projects).toEqual([project]);
  expect(await call(next, "list", [scratch, ""])).toEqual([]);
  // A deleted folder of one thread is reported as missing instead.
  expect(await call(next, "folderMissing", [own])).toBeTrue();
  expect(await refusal(next, "list", [own, ""])).toContain("Unknown");

  const custom = start({ frontend: assets, database: join(profile, "custom.sqlite") });
  expect(await call<Info>(custom, "init")).not.toHaveProperty("scratch");
  expect(await refusal(custom, "openScratch")).toBe("This requires the built-in workbench.");
});

// Another process on the same database, as a second start of the app would be.
function elsewhere(root: string) {
  const options = JSON.stringify({ database, assets, root });
  return Bun.spawn(
    [
      process.execPath,
      "-e",
      `import { startHost } from ${JSON.stringify(resolve(import.meta.dir, "../index.ts"))};
      try {
        startHost(${options});
        console.log("started");
      } catch (error) {
        console.log(error.message);
        process.exit(1);
      }`,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
}
const said = async (app: ReturnType<typeof elsewhere>) =>
  new TextDecoder().decode((await app.stdout.getReader().read()).value);

test("a second app on the same profile refuses to start and leaves the first one's work alone", async () => {
  const [a, b] = [await folder("alpha"), await folder("beta")];
  const host = start({ root: a, run: waiting });
  const { projects } = await call<Info>(host, "init");
  const turn = await begin(host, job(a, "ta", "wait"));
  const second = elsewhere(b);
  expect(await said(second)).toContain("already running with this profile");
  expect(await second.exited).toBe(1);
  expect(await call(host, "projects")).toEqual(projects);
  expect(await call<TurnSummary[]>(host, "turns", [a, "ta"])).toMatchObject([{ status: "running" }]);
  expect(await call(host, "cancel", ["ta"])).toBeTrue();
  expect(await turn.rest()).toContain("Stopped");
}, 20000);

test("a profile is free again when the app that held it was killed", async () => {
  const a = await folder("alpha");
  const crashed = elsewhere(a);
  expect(await said(crashed)).toContain("started");
  crashed.kill("SIGKILL");
  await crashed.exited;
  expect((await call<Info>(start(), "init")).projects).toMatchObject([{ root: a }]);
}, 20000);

test("a project keeps its unsaved text when its last thread is deleted", async () => {
  const { host, a, pa, state, loaded } = await pair();
  await call(host, "persist", [state, loaded]);
  await call(host, "persist", [{ ...state, threads: state.threads.slice(1), current: "tb" }, loaded]);
  expect(row(a)).toMatchObject({ threads: [], recovery: { "notes.md": unsaved("alpha draft") } });
  await host.close();
  const next = start();
  expect((await call<Info>(next, "init")).state).toMatchObject({
    threads: [{ id: "tb" }],
    recovery: state.recovery,
  });
  // Without threads and without unsaved text there is nothing left to keep.
  const { [a]: _, ...rest } = state.recovery!;
  await call(next, "persist", [{ ...state, threads: state.threads.slice(1), recovery: rest }, loaded]);
  expect(rows().map(([root]) => root)).not.toContain(pa.root);
});

// A profile as a build with one project per window left it: one thread under each folder.
function olderProfile(threads: Record<string, string>) {
  using db = new Database(database);
  db.run("CREATE TABLE projects(root TEXT PRIMARY KEY, data TEXT NOT NULL)");
  for (const [root, id] of Object.entries(threads))
    db.run("INSERT INTO projects VALUES (?,?)", [
      root,
      JSON.stringify({
        threads: [legacyThread(id)],
        current: id,
        installed: [],
        theme: "midnight",
        fontSize: 13,
        wordWrap: false,
      }),
    ]);
}

test("a folder that is offline when an older profile is first read is listed, and works once it is back", async () => {
  const [a, b] = [await folder("alpha"), await folder("beta")];
  olderProfile({ [a]: "ta", [b]: "tb" });
  await rename(b, b + "-offline");
  const host = start();
  const info = await call<Info>(host, "init");
  expect(info.projects).toMatchObject([{ root: b }, { root: a }]);
  expect(info.state.threads.map((item) => item.id)).toEqual(["tb", "ta"]);
  expect(await refusal(host, "read", [b, "notes.md"])).toBe("Project folder is unavailable: " + b);
  await rename(b + "-offline", b);
  expect(await call(host, "read", [b, "notes.md"])).toMatchObject({ text: "beta\n" });
});

const windows = process.platform === "win32";
test.skipIf(!windows)("on Windows a folder typed in another case is the same project", async () => {
  const a = await folder("Alpha");
  const host = start({ root: a });
  const { projects } = await call<Info>(host, "init");
  expect(projects).toMatchObject([{ root: a, name: "Alpha" }]);
  for (const path of [a.toLowerCase(), a.toUpperCase(), a + "\\"])
    expect(await call(host, "addProject", [path])).toMatchObject({ project: projects[0] });
  expect(await call(host, "projects")).toEqual(projects);
});

test.skipIf(!windows)(
  "on Windows a folder an older build saved in another case stays one project with its threads",
  async () => {
    const a = await folder("Alpha");
    const typed = a.toLowerCase();
    olderProfile({ [typed]: "ta" });
    const host = start();
    const { projects } = await call<Info>(host, "init");
    expect(projects).toMatchObject([{ root: typed }]);
    expect(await call(host, "addProject", [a])).toMatchObject({
      project: projects[0],
      threads: [{ id: "ta" }],
    });
    expect(await call(host, "projects")).toEqual(projects);
    expect(await call(host, "read", [typed, "notes.md"])).toMatchObject({ text: "Alpha\n" });
  },
);

test("a project that is added again comes back with the preferences saved for it", async () => {
  const { host, b, pb } = await pair();
  const supervised = { defaultAccess: "approval-required" } as const;
  await call(host, "preferences", ["project", supervised, pb.id]);
  expect(await call(host, "removeProject", [pb.id])).toBeTrue();
  expect((await call<PreferenceSnapshot>(host, "preferences")).projects).not.toHaveProperty(pb.id);
  expect(await call(host, "addProject", [b])).toMatchObject({ project: pb, preferences: supervised });
});

test("a project keeps the name and icon it is given, and takes its folder's back", async () => {
  const { host, b, pa, pb, state, loaded } = await pair();
  await call(host, "persist", [state, loaded]);
  const saved = rows();
  const icon = { kind: "glyph", name: "rocket", color: "teal" } as const;
  const named = { ...pb, name: "Beta Station", icon };
  expect(await call(host, "updateProject", [pb.id, { name: "  Beta Station ", icon }])).toEqual(named);
  expect(await call(host, "projects")).toEqual([pa, named]);
  // The id stays the folder, and the saved threads are not written again.
  expect(rows()).toEqual(saved);
  expect(await call(host, "read", [named.id, "notes.md"])).toMatchObject({ text: "beta\n" });

  for (const [patch, reason] of [
    [{ name: "x".repeat(201) }, "Enter a shorter project name."],
    [{ icon: { kind: "glyph", name: "../rocket", color: "teal" } }, "Invalid project icon"],
    [{ icon: { kind: "glyph", name: "rocket", color: "beige" } }, "Invalid project icon"],
    [{ icon: { kind: "monogram", text: "ABC", color: "teal" } }, "Invalid project icon"],
    [{ icon: { kind: "emoji", emoji: "rocket" } }, "Invalid project icon"],
    [{ icon: { kind: "file", path: "notes.md" } }, "Invalid project icon"],
    [{ pinned: "yes" }, "Invalid project pin"],
    [{ actions: [{ id: "a", name: "Test", icon: "test" }] }, "Invalid project actions"],
    [{ actions: "none" }, "Invalid project actions"],
  ] as const)
    expect(await refusal(host, "updateProject", [pb.id, patch])).toBe(reason);
  expect(await refusal(host, "updateProject", [join(profile, "gone"), { name: "Gone" }])).toBe(
    "Unknown project",
  );
  expect(await call(host, "projects")).toEqual([pa, named]);

  await host.close();
  const next = start();
  expect((await call<Info>(next, "init")).projects).toEqual([pa, named]);
  expect(await call(next, "removeProject", [pb.id])).toBeTrue();
  expect(await call(next, "addProject", [b])).toMatchObject({ project: named, threads: [{ id: "tb" }] });

  // One field changes at a time and the others stay.
  expect(await call(next, "updateProject", [pb.id, { pinned: true }])).toEqual({
    ...named,
    pinned: true,
  });
  expect(await call(next, "updateProject", [pb.id, { icon: null }])).toEqual({
    ...pb,
    name: named.name,
    pinned: true,
  });
  expect(await call(next, "updateProject", [pb.id, { pinned: false }])).toEqual({
    ...pb,
    name: named.name,
  });
  const actions = [{ id: "a", name: "Test", command: "bun test", icon: "test", shortcut: "Ctrl+Alt+T" }];
  await call(next, "updateProject", [pb.id, { actions }]);
  expect(await call(next, "updateProject", [pb.id, { name: " " }])).toEqual({ ...pb, actions });
  expect(await call(next, "projects")).toEqual([pa, { ...pb, actions }]);
  // An empty list is the project's own too. Without one it has the default actions.
  await call(next, "updateProject", [pb.id, { actions: [] }]);
  expect(await call(next, "updateProject", [pb.id, { name: " " }])).toEqual({ ...pb, actions: [] });
  expect(await call(next, "updateProject", [pb.id, { actions: null }])).toEqual(pb);
  using db = new Database(database, { readonly: true });
  expect(db.query("SELECT * FROM projectDetails").all()).toEqual([]);
});

test("a profile saved before projects had names opens as it was and keeps all it held", async () => {
  const atlas = await folder("atlas");
  const saved = JSON.stringify({
    threads: [{ ...legacyThread("a1"), project: atlas, title: "Chart the coast" }],
    recovery: { "notes.md": unsaved("atlas draft") },
    current: "a1",
    installed: [],
    theme: "midnight",
    fontSize: 13,
    wordWrap: false,
  });
  const shared = { current: "a1", installed: [], theme: "midnight", fontSize: 13, wordWrap: false };
  const enlist = `INSERT OR IGNORE INTO projectList VALUES (?1,?2,
    (SELECT coalesce(max(position),0)+1 FROM projectList WHERE frontend=?1))`;
  {
    using db = new Database(database);
    db.exec(`
      CREATE TABLE projects(root TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE projectList(
        frontend TEXT NOT NULL, root TEXT NOT NULL, position INTEGER NOT NULL,
        PRIMARY KEY(frontend,root));
      CREATE TABLE workbench(frontend TEXT PRIMARY KEY, data TEXT NOT NULL);
    `);
    db.run("INSERT INTO projects VALUES (?,?)", [atlas, saved]);
    db.run(enlist, ["", atlas]);
    db.run("INSERT INTO workbench VALUES ('',?)", [JSON.stringify(shared)]);
  }
  const host = start();
  const info = await call<Info>(host, "init");
  expect(info.projects).toEqual([{ id: atlas, root: atlas, name: "atlas" }]);
  expect(info.state).toMatchObject({
    current: "a1",
    threads: [{ id: "a1", project: atlas, title: "Chart the coast" }],
    recovery: { [atlas]: { "notes.md": unsaved("atlas draft") } },
  });
  expect(await call(host, "projectImage", [atlas])).toBeNull();
  await call(host, "persist", [info.state, [atlas]]);
  expect(row(atlas)).toEqual(JSON.parse(saved));

  await call(host, "updateProject", [atlas, { name: "Atlas", icon: { kind: "emoji", emoji: "🧭" } }]);
  expect(row(atlas)).toEqual(JSON.parse(saved));
  await host.close();
  // The older build lists a folder with three values. What it puts in a row is taken over.
  {
    using db = new Database(database);
    expect(db.run(enlist, ["", await folder("orbit")]).changes).toBe(1);
    const late = { ...JSON.parse(saved), threads: [{ ...legacyThread("a2"), project: atlas }] };
    db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(late), atlas]);
  }
  const { state } = await call<Info>(start(), "init");
  expect(state.threads.map(({ id }) => id).toSorted()).toEqual(["a1", "a2"]);
});

test("a project's image is its picked file or the favicon in its folder, and never a file outside it", async () => {
  const { host, a, b, pa, pb } = await pair();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  const url = (text: string) => "data:image/svg+xml;base64," + Buffer.from(text).toString("base64");
  const image = (id: string, path?: string) =>
    call<string | null>(host, "projectImage", path === undefined ? [id] : [id, path]);
  expect(await image(pa.id)).toBeNull();
  await mkdir(join(a, "public"));
  await Bun.write(join(a, "public/favicon.svg"), svg);
  await Bun.write(join(a, "logo.svg"), svg + "<!--logo-->");
  await Bun.write(join(b, "secret.svg"), svg + "<!--beta-->");
  await Bun.write(join(profile, "outside.png"), "png");
  expect(await image(pa.id)).toBe(url(svg));
  expect(await image(pa.id, "logo.svg")).toBe(url(svg + "<!--logo-->"));

  for (const path of [
    "../outside.png",
    "..\\outside.png",
    join(profile, "outside.png"),
    "../beta/secret.svg",
    "notes.md",
    "missing.png",
    "public",
  ])
    expect(await image(pa.id, path)).toBeNull();
  expect(await refusal(host, "projectImage", [join(profile, "gone")])).toBe("Unknown project");
  expect(await refusal(host, "projectImage", [pa.id, 7])).toBe("Invalid path");

  await call(host, "updateProject", [pa.id, { icon: { kind: "file", path: "logo.svg" } }]);
  expect(await image(pa.id)).toBe(url(svg + "<!--logo-->"));
  // A picked icon that is not an image file hides the favicon.
  await call(host, "updateProject", [pa.id, { icon: { kind: "emoji", emoji: "🚀" } }]);
  expect(await image(pa.id)).toBeNull();
  await call(host, "updateProject", [pa.id, { icon: { kind: "file", path: "../beta/secret.svg" } }]);
  expect(await image(pa.id)).toBeNull();
  expect(await image(pb.id, "secret.svg")).toBe(url(svg + "<!--beta-->"));

  await Bun.write(join(a, "huge.png"), new Uint8Array(1024 * 1024 + 1));
  expect(await image(pa.id, "huge.png")).toBeNull();
});

test("Archive can manage individual threads while their project stays hidden", async () => {
  const { host, pb, b, state, loaded } = await pair();
  state.threads.push(
    { ...thread("restore", pb), archivedAt: 1, settled: true },
    { ...thread("side", pb), parent: "tb", side: true },
    { ...thread("child", pb), parent: "tb" },
  );
  Object.assign(state.threads[1], { settled: true, archivedAt: 2 });
  await call(host, "persist", [state, loaded]);
  const edit = (id: string, action: string) => [pb.id, id, action];
  expect(await refusal(host, "editArchivedThread", edit("tb", "delete"))).toContain("project");
  await call(host, "archiveProject", [pb.id]);
  const { threads: index } = await call<{ threads: Thread[] }>(host, "archiveIndex");
  expect(index.map((item) => item.id)).toEqual(["tb", "restore"]);
  expect(index[0]).not.toHaveProperty("messages");
  await call(host, "editArchivedThread", edit("restore", "unarchive"));
  expect(await refusal(host, "editArchivedThread", edit("restore", "delete"))).toContain("thread");
  await call(host, "editArchivedThread", edit("tb", "delete"));
  expect(await call(host, "archiveIndex")).toMatchObject({ threads: [] });
  expect((await call<Info>(host, "init")).projects[1].archived).toBeTrue();
  await host.close();
  const next = start();
  const back = await call<AddedProject>(next, "restoreProject", [pb.id]);
  expect(back.threads.map((item) => item.id)).toEqual(["restore", "child"]);
  expect(back.threads[0].settled).toBeFalse();
  expect(back.threads[0].archivedAt).toBeUndefined();
  expect(back.threads[0].autoSettled).toBe(back.threads[0].updated);
  expect(back.threads[1].parent).toBeUndefined();
  expect(back.recovery?.[b]["notes.md"]).toEqual(unsaved("beta draft"));
});

test("an archived project keeps its row and files untouched and comes back with its threads", async () => {
  const { host, a, b, pa, pb, state, loaded } = await pair({ run: waiting });
  await call(host, "persist", [state, loaded]);
  await call(host, "updateProject", [pb.id, { name: "Beta Station", pinned: true }]);
  const beta = Object.fromEntries(rows())[b];
  const named: Project = { ...pb, name: "Beta Station", pinned: true };

  const turn = await begin(host, job(b, "tb", "wait"));
  expect(await refusal(host, "archiveProject", [pb.id])).toBe(
    "Stop the running threads in Beta Station first.",
  );
  expect(await call(host, "projects")).toEqual([pa, named]);
  await call(host, "cancel", ["tb"]);
  await turn.rest();
  expect(await refusal(host, "archiveProject", [join(profile, "gone")])).toBe("Unknown project");
  expect(await call(host, "archiveProject", [pb.id])).toEqual({ ...named, archived: true });

  // It stays on the list without its threads, and its folder is closed.
  const without = await call<Info>(host, "init");
  expect(without.projects).toEqual([pa, { ...named, archived: true }]);
  expect(without.state.threads.map((item) => item.id)).toEqual(["ta"]);
  expect(without.state.recovery).toEqual({ [a]: { "notes.md": unsaved("alpha draft") } });
  expect(await refusal(host, "read", [b, "notes.md"])).toBe("Unknown workspace");
  expect(await refusal(host, "run", job(b, "tb", "again"))).toBe("Unknown workspace");
  // A window that has not heard of it yet saves the project with no threads, or with old ones.
  await call(host, "persist", [{ ...without.state, recovery: {} }, loaded]);
  await call(host, "persist", [{ ...state, threads: [thread("other", pb)] }, loaded]);
  expect(Object.fromEntries(rows())[b]).toBe(beta);
  // Its name, icon and pin can still change.
  expect(await call(host, "updateProject", [pb.id, { pinned: false }])).toEqual({
    ...pb,
    name: "Beta Station",
    archived: true,
  });

  await host.close();
  const next = start({ run: waiting });
  expect((await call<Info>(next, "init")).state.threads.map((item) => item.id)).not.toContain("tb");
  const back = await call<AddedProject>(next, "restoreProject", [pb.id]);
  expect(back).toMatchObject({
    project: { ...pb, name: "Beta Station" },
    threads: [
      { id: "tb", project: pb.id, messages: [{ text: "wait" }, { text: b }, { text: "Stopped" }] },
    ],
    recovery: { [b]: { "notes.md": unsaved("beta draft") } },
  });
  expect(back.project.archived).toBeUndefined();
  expect((await call<Info>(next, "init")).state.threads.map((item) => item.id)).toContain("tb");
  expect(await call(next, "read", [b, "notes.md"])).toMatchObject({ text: "beta\n" });
  expect(await refusal(next, "restoreProject", [join(profile, "gone")])).toBe("Unknown project");

  // Adding the folder of an archived project restores it too, also after it was removed.
  await call(next, "archiveProject", [pb.id]);
  expect((await call<AddedProject>(next, "addProject", [b])).project).toEqual(back.project);
  await call(next, "archiveProject", [pb.id]);
  expect(await call(next, "removeProject", [pb.id])).toBeTrue();
  expect((await call<AddedProject>(next, "addProject", [b])).threads.map((item) => item.id)).toEqual([
    "tb",
  ]);
});

test("a project whose folder moved goes on in the new one with everything it had", async () => {
  const { host, a, b, pa, pb, state, loaded } = await pair({ run: waiting });
  await git(a, ["init", "-q"]);
  await git(a, ["config", "user.name", "Orbit"]);
  await git(a, ["config", "user.email", "orbit@example.invalid"]);
  await git(a, ["add", "."]);
  await git(a, ["commit", "-qm", "Alpha"]);
  const worktree = join(profile, "alpha-feature");
  await git(a, ["worktree", "add", "-q", "-b", "feature", worktree]);
  const wrote = await begin(host, job(a, "ta", "write", { access: "auto-accept-edits" }));
  await wrote.rest();
  await call(host, "updateProject", [pa.id, { name: "First" }]);
  await call(host, "preferences", ["project", { defaultAccess: "approval-required" }, pa.id]);
  const threads = [...state.threads, { ...thread("tw", pa), worktree }];
  await call(host, "persist", [{ ...state, threads }, loaded]);

  const moved = join(profile, "moved");
  expect(await call(host, "folderMissing", [a])).toBeFalse();
  expect(await refusal(host, "changeProjectFolder", [pa.id, a])).toContain("already uses");
  expect(await refusal(host, "changeProjectFolder", [pa.id, b])).toContain("the project beta");
  expect(await refusal(host, "changeProjectFolder", [pa.id, moved])).toContain("Folder not found");
  await rename(a, moved);
  expect(await call(host, "folderMissing", [a])).toBeTrue();
  const added = await call<AddedProject>(host, "changeProjectFolder", [pa.id, moved]);
  expect(added.project).toEqual({ ...pa, name: "First", root: moved });
  expect(added.preferences).toEqual({ defaultAccess: "approval-required" });
  expect(added.recovery).toEqual({ [moved]: { "notes.md": unsaved("alpha draft") } });
  expect(added.threads.map(({ id }) => id)).toEqual(["ta", "tw"]);
  expect(await call(host, "turnChanges", [moved, "ta", "ta-write"])).toMatchObject([
    { path: "notes.md", before: "alpha\n", after: "agent\n" },
  ]);
  // Git finds the worktree from the new place, so its thread works too.
  expect(await call(host, "git", [worktree])).toMatchObject({ branch: "feature" });

  const busy = await begin(host, job(moved, "ta", "wait"));
  expect(busy.first).toContain(JSON.stringify(moved));
  expect(await refusal(host, "changeProjectFolder", [pa.id, profile])).toContain("Stop the running");
  await call(host, "cancel", ["ta"]);
  await busy.rest();
  const now = { ...state, threads, recovery: added.recovery };
  await call(host, "persist", [{ ...now, threads: [threads[0], threads[2]] }, [pa.id]]);
  await host.close();

  // Another project in the old folder starts empty, and the first one keeps what is its own.
  await folder("alpha", "new\n");
  const reopened = start({ run: waiting });
  const second = await call<AddedProject>(reopened, "addProject", [a]);
  expect(second.project).toMatchObject({ root: a, name: "alpha" });
  expect(second.project.id).not.toBe(pa.id);
  expect(second.threads).toEqual([]);
  expect(second.preferences).toEqual({});
  expect(await call(reopened, "turns", [a, "ta"])).toEqual([]);
  await call(reopened, "persist", [
    { ...now, threads: [thread("new", second.project)] },
    [second.project.id],
  ]);
  await reopened.close();
  const { projects, state: read } = await call<Info>(start({ run: waiting }), "init");
  expect(projects).toEqual([added.project, pb, second.project]);
  expect(read.threads.map(({ id, project }) => [id, project])).toEqual([
    ["ta", pa.id],
    ["tw", pa.id],
    ["tb", pb.id],
    ["new", second.project.id],
  ]);
});
