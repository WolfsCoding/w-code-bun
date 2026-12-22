import type TS from "typescript";
import type { ProjectFiles } from "../services";
import { Disk, parent } from "./disk";

// pack.ts puts the compiler and its declaration files in front of the bundled worker.
declare const ts: typeof TS;
declare const standardLibraries: Record<string, string>;
const matchFiles = (
  ts as unknown as {
    matchFiles: (
      path: string,
      extensions: readonly string[] | undefined,
      excludes: readonly string[] | undefined,
      includes: readonly string[] | undefined,
      caseSensitive: boolean,
      currentDirectory: string,
      depth: number | undefined,
      entries: (path: string) => { files: string[]; directories: string[] },
      realpath: (path: string) => string,
    ) => string[];
  }
).matchFiles;

const LIB = "/lib/";
const script = /\.[cm]?[jt]sx?$/i;
type Config = { path: string; options: TS.CompilerOptions; names: string[]; files: Set<string> };
type Project = { service: TS.LanguageService; config?: Config; structure: number; used: number };
let revision = 0;
let uses = 0;

// Files outside every tsconfig, like tsserver's inferred project. JavaScript is not type
// checked unless the file or a jsconfig asks for it.
const inferred = (): TS.CompilerOptions => ({
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  moduleDetection: ts.ModuleDetectionKind.Force,
  allowJs: true,
  strictNullChecks: true,
  jsx: ts.JsxEmit.Preserve,
  allowImportingTsExtensions: true,
  allowSyntheticDefaultImports: true,
  resolveJsonModule: true,
  skipLibCheck: true,
  noEmit: true,
  allowNonTsExtensions: true,
});

/** One workspace root: its files on disk, the open buffers over them and its projects. */
export class Workspace {
  readonly disk: Disk;
  /** Open buffers by canonical path. Their text wins over the disk. */
  private readonly overlays = new Map<string, { path: string; text: string; version: number }>();
  private readonly snapshots = new Map<string, { version: string; snapshot: TS.IScriptSnapshot }>();
  private readonly projects = new Map<string, Project>();
  private readonly configs = new Map<
    string,
    { structure: number; sources: string[]; versions: string; config: Config | null }
  >();
  private readonly registry: TS.DocumentRegistry;

  /** `root` is the workspace root with forward slashes, `hostRoot` as the host names it. */
  constructor(
    readonly root: string,
    hostRoot: string,
    source: ProjectFiles | undefined,
    private readonly caseSensitive: boolean,
  ) {
    this.disk = new Disk(hostRoot, source, caseSensitive);
    this.registry = ts.createDocumentRegistry(caseSensitive, root);
  }

  private canonical(path: string) {
    return this.caseSensitive ? path : path.toLowerCase();
  }
  /** The path below the root, or undefined outside it. */
  relative(named: string) {
    // The compiler names the folder of `import "./"` with its slash.
    const path = named.replace(/\/+$/, "");
    if (this.canonical(path) === this.canonical(this.root)) return "";
    return this.canonical(path).startsWith(this.canonical(this.root) + "/")
      ? path.slice(this.root.length + 1)
      : undefined;
  }
  text(path: string) {
    return this.readFile(path);
  }
  update(changes: [path: string, text: string | null][]) {
    let resolution = false;
    for (const [path, text] of changes) {
      const key = this.canonical(path);
      // An import of a file that only exists as a tab resolves while that tab is open.
      if (this.overlays.has(key) === (text === null)) {
        const relative = this.relative(path);
        resolution ||= relative === undefined || this.disk.name(relative) === undefined;
      }
      if (text === null) this.overlays.delete(key);
      else this.overlays.set(key, { path, text, version: ++revision });
    }
    if (resolution) for (const project of this.projects.values()) project.service.cleanupSemanticCache();
    if (changes.length) revision++;
  }
  dispose() {
    for (const project of this.projects.values()) project.service.dispose();
    this.projects.clear();
  }

  private readFile = (path: string) => {
    if (path.startsWith(LIB)) return standardLibraries[path.slice(LIB.length)];
    const overlay = this.overlays.get(this.canonical(path));
    if (overlay) return overlay.text;
    const relative = this.relative(path);
    return relative === undefined ? undefined : this.disk.file(relative)?.text;
  };
  private fileExists = (path: string) => {
    if (path.startsWith(LIB)) return Object.hasOwn(standardLibraries, path.slice(LIB.length));
    if (this.overlays.has(this.canonical(path))) return true;
    const relative = this.relative(path);
    return relative !== undefined && this.disk.name(relative) !== undefined;
  };
  private directoryExists = (path: string) => {
    const relative = this.relative(path);
    if (relative !== undefined && this.disk.folder(relative)) return true;
    const prefix = this.canonical(path) + "/";
    return LIB.startsWith(prefix) || [...this.overlays.keys()].some((key) => key.startsWith(prefix));
  };
  private entries = (path: string) => {
    const relative = this.relative(path);
    const folder = relative === undefined ? null : this.disk.folder(relative);
    return {
      files: folder ? [...folder.files.values()] : [],
      directories: folder ? [...folder.folders.values()] : [],
    };
  };
  private readDirectory = (
    path: string,
    extensions?: readonly string[],
    exclude?: readonly string[],
    include?: readonly string[],
    depth?: number,
  ) =>
    matchFiles(
      path,
      extensions,
      exclude,
      include,
      this.caseSensitive,
      this.root,
      depth,
      this.entries,
      (path) => path,
    );
  private version = (path: string) => {
    if (path.startsWith(LIB)) return "lib";
    const overlay = this.overlays.get(this.canonical(path));
    if (overlay) return "open" + overlay.version;
    const relative = this.relative(path);
    return "disk" + ((relative !== undefined && this.disk.file(relative)?.version) || 0);
  };
  private snapshot = (path: string) => {
    const version = this.version(path);
    const key = this.canonical(path);
    const known = this.snapshots.get(key);
    if (known?.version === version) return known.snapshot;
    const text = this.readFile(path);
    if (text === undefined) return;
    const snapshot = ts.ScriptSnapshot.fromString(text);
    this.snapshots.set(key, { version, snapshot });
    return snapshot;
  };

  // The nearest tsconfig.json or jsconfig.json at or above the file, inside the workspace.
  private configPath(relative: string) {
    for (let folder = parent(relative); ; folder = parent(folder)) {
      for (const name of ["tsconfig.json", "jsconfig.json"]) {
        const found = this.disk.name(folder ? folder + "/" + name : name);
        if (found) return this.root + "/" + (folder ? folder + "/" : "") + found;
      }
      if (!folder) return;
    }
  }
  private config(path: string) {
    const known = this.configs.get(path);
    // An edit of the config, or of one it extends, shows as a new version of that file.
    const versions = (sources: string[]) => sources.map(this.version).join();
    if (known?.structure === this.disk.structure && known.versions === versions(known.sources))
      return known.config;
    this.disk.walk(this.relative(path.slice(0, path.lastIndexOf("/"))) ?? "");
    const sources = new Set([path]);
    const parsed = ts.getParsedCommandLineOfConfigFile(path, undefined, {
      useCaseSensitiveFileNames: this.caseSensitive,
      getCurrentDirectory: () => this.root,
      readDirectory: this.readDirectory,
      fileExists: this.fileExists,
      readFile: (file) => {
        sources.add(file);
        return this.readFile(file);
      },
      directoryExists: this.directoryExists,
      onUnRecoverableConfigFileDiagnostic() {},
    });
    let config: Config | null = null;
    if (parsed) {
      const options = { ...parsed.options, allowNonTsExtensions: true };
      // Keep the running service when a re-read changes nothing it works from.
      const same =
        known?.config &&
        JSON.stringify([known.config.options, known.config.names]) ===
          JSON.stringify([options, parsed.fileNames]);
      config = same
        ? known.config
        : {
            path,
            options,
            names: parsed.fileNames,
            files: new Set(parsed.fileNames.map((name) => this.canonical(name))),
          };
      this.disk.load(
        parsed.fileNames.map((name) => this.relative(name)).filter((name) => name !== undefined),
      );
    }
    this.configs.set(path, {
      structure: this.disk.structure,
      sources: [...sources],
      versions: versions([...sources]),
      config,
    });
    return config;
  }
  private open(key: string, config?: Config) {
    let project = this.projects.get(key);
    if (project && project.config !== config) {
      project.service.dispose();
      project = undefined;
    }
    if (!project) {
      const options = config?.options ?? inferred();
      const service = ts.createLanguageService(
        {
          getCurrentDirectory: () =>
            config ? config.path.slice(0, config.path.lastIndexOf("/")) : this.root,
          getCompilationSettings: () => options,
          getDefaultLibFileName: (options) => LIB + ts.getDefaultLibFileName(options),
          getScriptFileNames: () =>
            config
              ? config.names
              : [...this.overlays.values()]
                  .map((overlay) => overlay.path)
                  .filter((path) => script.test(path) && !this.configured(path)),
          getScriptSnapshot: this.snapshot,
          getScriptVersion: this.version,
          getProjectVersion: () => revision + ":" + this.disk.generation + ":" + this.disk.structure,
          readFile: this.readFile,
          fileExists: this.fileExists,
          directoryExists: this.directoryExists,
          getDirectories: (path) => this.entries(path).directories,
          readDirectory: this.readDirectory,
          useCaseSensitiveFileNames: () => this.caseSensitive,
        },
        this.registry,
      );
      project = { service, config, structure: this.disk.structure, used: ++uses };
      this.projects.set(key, project);
      // Each project holds a whole program in memory.
      if (this.projects.size > 4) {
        const [oldest] = [...this.projects].sort(([, a], [, b]) => a.used - b.used)[0];
        this.projects.get(oldest)!.service.dispose();
        this.projects.delete(oldest);
      }
    }
    // A file that appeared or went away changes what imports resolve to.
    if (project.structure !== this.disk.structure) {
      project.structure = this.disk.structure;
      project.service.cleanupSemanticCache();
    }
    project.used = ++uses;
    return project;
  }
  // The config that lists this file, if one does.
  private configured(path: string) {
    const relative = this.relative(path);
    const found = relative === undefined ? undefined : this.configPath(relative);
    const config = found ? this.config(found) : null;
    return config?.files.has(this.canonical(path)) ? config : undefined;
  }
  /** The service that answers for a file: its tsconfig's project, or the inferred one. */
  service(path: string, now = false) {
    this.disk.refresh(now ? 0 : 5000);
    const relative = this.relative(path);
    const found = relative === undefined ? undefined : this.configPath(relative);
    const config = found ? this.config(found) : null;
    if (config) {
      const { service } = this.open(config.path, config);
      // A config also reaches files through imports alone.
      if (config.files.has(this.canonical(path)) || service.getProgram()?.getSourceFile(path))
        return service;
    }
    return this.open("").service;
  }
}
