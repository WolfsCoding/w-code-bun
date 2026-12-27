import {
  hostLabel,
  offeredHosts,
  hostOf,
  repositoryAddress,
  type ForgeAccount,
  type CodeHost,
} from "@w-code/forges/services";
import { usePreferences } from "../settings/context";
import { SourceMark } from "../settings/SourceControl";
// Follows the add-project views of T3 Code's CommandPalette: pick a source, then browse to a
// folder, clone a repository, or start a new one.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  CornerLeftUp,
  Folder,
  FolderGit2,
  FolderPlus,
  GitHub,
  Link,
  Search,
} from "@w-code/icons";
import type { AddedProject, FolderListing, Info, SourceControlStatus } from "@w-code/contracts";
import { projectFolderName } from "@w-code/contracts/project";
import { call } from "../app/api";
import { CheckMark } from "../ui/Checkbox";
import { Modal } from "../ui/dialogs";
import { Keys } from "../ui/Keys";
import {
  asFolder,
  cloneDestination,
  clonePath,
  cloneFolder,
  cloneName,
  cloneUrl,
  completeFolder,
  exactFolder,
  isPath,
  matchFolders,
  newProjectPath,
  parentFolder,
  pastedPath,
  repositoryName,
  splitPath,
  startFolder,
} from "./paths";

type Source = "url" | "github" | { kind: CodeHost; site: string };
type View =
  | { name: "sources" | "new" | "browse" }
  | { name: "repository"; source: Source }
  | { name: "destination"; source: Source; title: string; url: string; clone: string };
type Row = {
  id: string;
  section?: string;
  icon: ReactNode;
  title: string;
  note?: string;
  end?: ReactNode;
  /** What is missing before the row can be used. Choosing it opens the settings that explain it. */
  setup?: string;
  checked?: boolean;
  run: () => void;
};
type Props = {
  info: Info;
  /** The folder browsing starts in, from Settings. */
  startIn: string;
  ghqCloneLayout: boolean;
  /** `clone` is the address of a repository, for which only the folder is left to choose. */
  start: "sources" | "new" | { clone: string };
  close: () => void;
  /** `shown` is false when the dialog was closed before the project was ready. */
  added: (added: AddedProject, shown: boolean) => void;
  setup: () => void;
  notify: (text: string) => void;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const sourceIcons = { url: <Link />, github: <GitHub /> };
const placeholders = {
  url: "Enter Git clone URL",
  github: "Enter GitHub repository (owner/repo)",
};

export function AddProject(props: Props) {
  const { info } = props;
  const offered = offeredHosts(usePreferences().offeredSourceControlProviders);
  const [accounts, setAccounts] = useState<ForgeAccount[]>([]);
  const start = startFolder(props.startIn);
  const [stack, setStack] = useState<{ view: View; query: string }[]>(() => {
    if (typeof props.start === "string") return [{ view: { name: props.start }, query: "" }];
    const { clone } = props.start;
    const title = cloneName(clone);
    return [
      {
        view: { name: "destination", source: "github", title, url: clone, clone },
        query: cloneDestination(start, clone, props.ghqCloneLayout),
      },
    ];
  });
  const { view, query } = stack[stack.length - 1];
  const [active, highlight] = useState<number>();
  const [listings, setListings] = useState<Record<string, FolderListing | null>>({});
  const [status, setStatus] = useState<SourceControlStatus>();
  const [publish, setPublish] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ props, open: true });
  useLayoutEffect(() => {
    latest.current.props = props;
  });
  useEffect(() => {
    latest.current.open = true;
    // GitHub is only offered as ready once this answers. Without an answer the lookup says why.
    call("forgeAccounts").then(setAccounts, () => {});
    call("sourceControl").then(setStatus, () => {});
    return () => {
      latest.current.open = false;
    };
  }, []);

  const browsing =
    view.name === "browse" || view.name === "destination" || (view.name === "sources" && isPath(query));
  const at = browsing && isPath(query) ? splitPath(query) : undefined;
  const listing = at && listings[at.folder];
  const folders = listing?.folders ?? [];
  // The clone's own folder name stays at the end of the path and does not filter the list.
  const pinned =
    view.name === "destination" ? clonePath(view.clone, props.ghqCloneLayout).split("/").at(-1)! : "";
  const typed = at && at.name !== pinned ? at.name : "";
  const missing =
    listing !== undefined && !!at && !(at.name ? exactFolder(folders, at.name, query) : listing);

  async function read(folder: string) {
    if (folder in listings) return;
    try {
      const next = await call("browseFolders", folder);
      setListings((old) => ({ ...old, [folder]: next }));
    } catch (reason) {
      setError(messageOf(reason));
    }
  }
  useEffect(() => void read(at ? at.folder : start), [at?.folder]);

  const reset = () => {
    setError("");
    highlight(undefined);
  };
  function type(next: string) {
    reset();
    setStack((old) => [...old.slice(0, -1), { view: old[old.length - 1].view, query: next }]);
  }
  function push(view: View, query = "") {
    reset();
    // Coming back to the sources lists them all, and not what was typed to find one.
    setStack((old) => [
      ...old.map((entry) => (entry.view.name === "sources" ? { ...entry, query: "" } : entry)),
      { view, query },
    ]);
  }
  function back() {
    reset();
    setStack((old) => old.slice(0, -1));
  }
  // The folder is read first, so the list changes once and does not blink through a loading state.
  async function go(folder: string) {
    await read(folder);
    const next = pinned ? cloneFolder(folder, pinned) : folder;
    reset();
    setStack((old) => {
      const top = old[old.length - 1];
      return top.query === query ? [...old.slice(0, -1), { ...top, query: next }] : old;
    });
  }

  async function work(label: string, job: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError("");
    try {
      await job();
    } catch (reason) {
      if (latest.current.open) setError(messageOf(reason));
      else latest.current.props.notify(messageOf(reason));
    }
    setBusy(undefined);
  }
  const adopt = (added: AddedProject) => latest.current.props.added(added, latest.current.open);
  const addFolder = (path: string, create: boolean) =>
    work("Adding", async () => {
      const added = await call("addProject", path, create);
      if (added) adopt(added);
    });
  const create = (name: string) =>
    work("Creating", async () => {
      const { commitError, ...added } = await call("newProject", name);
      adopt(added);
      const { notify } = latest.current.props;
      if (commitError) notify("The first commit failed. " + commitError);
      else if (publish)
        call("publishProject", added.project.id).then(
          (repository) => notify("Created " + repository + " on GitHub."),
          (reason) => notify("Could not create the GitHub repository. " + messageOf(reason)),
        );
    });
  const clone = (url: string, folder: string) =>
    work("Cloning", async () => adopt(await call("cloneProject", url, folder)));
  function toDestination(source: Source, title: string, url: string, address: string) {
    push(
      { name: "destination", source, title, url, clone: address },
      cloneDestination(start, address, props.ghqCloneLayout),
    );
  }
  function lookUp(source: Source) {
    if (typeof source !== "string") {
      try {
        const { url, clone } = repositoryAddress(source.kind, source.site, query);
        toDestination(source, query.trim(), url, clone);
      } catch (error) {
        setError(messageOf(error));
      }
      return;
    }
    if (source === "github")
      return work("Working", async () => {
        const found = await call("findRepository", repositoryName(query));
        toDestination(source, found.name, found.url, found.clone);
      });
    const address = cloneUrl(query);
    const title = cloneName(address);
    if (!title) return setError("Enter a repository path or clone URL.");
    toDestination(source, title, address, address);
  }
  const pick = () =>
    work("Choosing", async () => {
      const folder = await call("pickFolder", listing?.parent ?? at?.folder ?? start);
      if (!folder || !latest.current.open) return;
      if (view.name === "destination") return type(cloneFolder(folder, pinned));
      const added = await call("addProject", folder);
      if (added) adopt(added);
    });

  const name = query.trim();
  let submit: { label: string; run?: () => void } | undefined;
  if (view.name === "new") submit = { label: "Create", run: name ? () => void create(name) : undefined };
  else if (view.name === "repository")
    submit = {
      label: view.source === "github" ? "Lookup" : "Continue",
      run: name ? () => void lookUp(view.source) : undefined,
    };
  else if (view.name === "destination")
    submit = {
      label: listing === null ? "Create & Clone" : "Clone",
      run: at && (() => void clone(view.clone, name)),
    };
  else if (browsing)
    submit = {
      label: missing ? "Create & Add" : "Add",
      run: at && (() => void addFolder(name, missing)),
    };

  let rows: Row[] = [];
  if (at && listing !== undefined && busy !== "Cloning") {
    const section = pinned ? "Select where to clone" : "Directories";
    const parent = parentFolder(at.folder);
    if (parent && !typed)
      rows.push({
        id: "..",
        section,
        icon: <CornerLeftUp />,
        title: "..",
        run: () => void go(parent),
      });
    for (const folder of matchFolders(folders, typed))
      rows.push({
        id: "folder:" + folder,
        section,
        icon: <Folder />,
        title: folder,
        run: () => void go(asFolder(at.folder + folder)),
      });
  } else if (view.name === "sources" && !browsing) {
    const github = !status
      ? undefined
      : !status.gh && !status.account
        ? "GitHub CLI not found. Install gh, then run gh auth login."
        : !status.account
          ? "The GitHub CLI is not signed in. Run gh auth login in a terminal."
          : undefined;
    const sources: Row[] = [
      {
        id: "new",
        icon: <FolderGit2 />,
        title: "New project",
        note: "Start a new Git repository from a name",
        run: () => push({ name: "new" }),
      },
      {
        id: "browse",
        icon: <FolderPlus />,
        title: "Local folder",
        note: "Browse a folder on disk",
        run: () => push({ name: "browse" }, start),
      },
      {
        id: "url",
        icon: sourceIcons.url,
        title: "Git URL",
        note: "Clone from a remote URL",
        run: () => push({ name: "repository", source: "url" }),
      },
      {
        id: "github",
        icon: sourceIcons.github,
        title: "GitHub repository",
        note: "Clone GitHub owner/repo",
        setup: github,
        run: github ? props.setup : () => push({ name: "repository", source: "github" }),
      },
    ];
    if (!offered.includes("github")) sources.pop();
    for (const kind of offered) {
      if (kind === "github") continue;
      const title = hostLabel(kind);
      const sites =
        kind === "origin" && status?.origin?.account
          ? ["https://origin.cursor.com"]
          : accounts.filter((a) => a.service === kind).map((a) => a.site);
      for (const site of sites.length ? sites : [""]) {
        sources.push({
          id: kind + site,
          icon: <SourceMark kind={kind} />,
          title: title + " repository",
          note: sites.length > 1 ? hostOf(site) : "Clone " + title + " owner/repo",
          setup: site ? undefined : "Connect " + title + " in Source control & issues.",
          run: site ? () => push({ name: "repository", source: { kind, site } }) : props.setup,
        });
      }
    }
    const term = name.toLowerCase();
    rows = sources
      .filter((row) => (row.title + " " + row.note).toLowerCase().includes(term))
      .map((row) => ({ ...row, section: "Sources" }));
  } else if (view.name === "new") {
    const { account } = status ?? {};
    if (account && offered.includes("github"))
      rows.push({
        id: "publish",
        section: "Options",
        icon: sourceIcons.github,
        title: "Create private repository on GitHub",
        note: name ? account + "/" + projectFolderName(name) : account,
        end: <CheckMark checked={publish} />,
        checked: publish,
        run: () => setPublish(!publish),
      });
    rows.push({
      id: "existing",
      icon: <FolderPlus />,
      title: "Add existing project",
      note: "Open a folder or clone a repository",
      end: <ChevronRight />,
      run: () => {
        reset();
        setStack([{ view: { name: "sources" }, query: "" }]);
      },
    });
  }
  // A path that is filled in shows its end, where typing goes on.
  useLayoutEffect(() => {
    const field = input.current!;
    if (field.selectionStart === field.value.length) field.scrollLeft = field.scrollWidth;
  }, [query]);
  const index = active ?? (view.name === "sources" && !browsing ? 0 : -1);
  const highlighted = rows[index];
  useLayoutEffect(() => {
    if (index >= 0) document.getElementById(id + index)?.scrollIntoView({ block: "nearest" });
  }, [id, index]);

  let empty = "No matching sources.";
  if (busy === "Cloning")
    empty = "Cloning into " + name + ". You can close this window, the clone goes on without it.";
  else if (view.name === "repository")
    empty =
      view.source !== "url"
        ? "Enter a repository path and press Enter to look it up."
        : "Enter a Git clone URL and press Enter to continue.";
  else if (browsing && !at) empty = "Enter a full path, such as ~/projects/my-app.";
  else if (at && listing === undefined) empty = error ? "" : "Loading folders...";
  else if (view.name === "destination") empty = "Choose a destination path and press Enter to clone.";
  else if (missing) empty = "Press Enter to create this folder and add it as a project.";
  else if (browsing) empty = "Press Enter to add this folder as a project.";

  const summary =
    view.name === "destination"
      ? {
          section: "Repository",
          icon:
            typeof view.source === "string" ? (
              sourceIcons[view.source]
            ) : (
              <SourceMark kind={view.source.kind} />
            ),
          title: view.title,
          note: view.url,
        }
      : view.name === "new"
        ? {
            icon: <FolderGit2 />,
            title: name || "New project",
            note: name
              ? "Creates " + newProjectPath(info.newProjectsFolder, name)
              : "Goes in " + info.newProjectsFolder,
          }
        : undefined;
  const placeholder =
    view.name === "new"
      ? "Project name"
      : view.name === "repository"
        ? typeof view.source === "string"
          ? placeholders[view.source]
          : "Enter " + hostLabel(view.source.kind) + " repository (owner/repo)"
        : view.name === "sources"
          ? "Search..."
          : "Enter path (e.g. ~/projects/my-app)";
  const choose = (row: Row) => {
    if (!busy) row.run();
  };

  return (
    <Modal label="Add project" className="wc-palette pj-add" close={props.close}>
      <div
        className="pj-add-body"
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.nativeEvent.isComposing || stack.length === 1 || busy) return;
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) back();
        }}
      >
        <div className="wc-command-input">
          {view.name === "sources" && !browsing ? (
            <Search />
          ) : view.name === "new" ? (
            <FolderGit2 />
          ) : view.name === "repository" ? (
            typeof view.source === "string" ? (
              sourceIcons[view.source]
            ) : (
              <SourceMark kind={view.source.kind} />
            )
          ) : (
            <FolderPlus />
          )}
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-label="Add project"
            aria-autocomplete="list"
            aria-expanded={rows.length > 0}
            aria-controls={id}
            aria-activedescendant={highlighted ? id + index : undefined}
            aria-describedby={error ? id + "error" : undefined}
            aria-invalid={!!error || undefined}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            data-initial-focus
            readOnly={!!busy}
            value={query}
            onChange={(e) =>
              type(
                view.name === "new" || view.name === "repository"
                  ? e.target.value
                  : pastedPath(query, e.target.value),
              )
            }
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.altKey || e.metaKey || e.shiftKey || busy) return;
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.repeat) return;
                if (highlighted && !e.ctrlKey) choose(highlighted);
                else submit?.run?.();
                return;
              }
              if (e.ctrlKey) return;
              if (e.key === "Backspace" && !query && stack.length > 1) {
                e.preventDefault();
                if (!e.repeat) back();
                return;
              }
              if (e.key === "Tab" && at && typed) {
                const found = completeFolder(folders, typed);
                if (!found) return;
                e.preventDefault();
                e.stopPropagation();
                if (found.whole) void go(asFolder(at.folder + found.name));
                else type(at.folder + found.name);
                return;
              }
              if (!rows.length) return;
              const last = rows.length - 1;
              const steps: Record<string, number | undefined> = {
                ArrowDown: index >= last ? 0 : index + 1,
                ArrowUp: index <= 0 ? last : index - 1,
                Home: 0,
                End: last,
              };
              const next = steps[e.key];
              if (next === undefined) return;
              e.preventDefault();
              highlight(next);
            }}
          />
          {submit && (
            <button
              type="button"
              className="pj-add-submit"
              aria-disabled={!submit.run || !!busy}
              aria-busy={!!busy}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => !busy && submit.run?.()}
            >
              {busy && busy !== "Choosing" ? busy : submit.label}
              {!busy && <Keys keys={highlighted ? "Ctrl+Enter" : "Enter"} aria-hidden />}
            </button>
          )}
        </div>
        {error && (
          <p role="alert" id={id + "error"}>
            {error}
          </p>
        )}
        {summary && (
          <div className="pj-add-summary">
            {summary.section && <div className="pj-add-heading">{summary.section}</div>}
            <div className="pj-add-text">
              {summary.icon}
              <span>
                <strong className="clip">{summary.title}</strong>
                <small className="clip" data-tip={summary.note}>
                  {summary.note}
                </small>
              </span>
            </div>
          </div>
        )}
        <div
          role="listbox"
          id={id}
          aria-label="Add project"
          className="wc-results scroll"
          tabIndex={-1}
          hidden={!rows.length}
        >
          {rows.map((row, i) => (
            <div key={row.id} role="presentation">
              {row.section !== rows[i - 1]?.section && row.section && (
                <div className="pj-add-heading">{row.section}</div>
              )}
              <div
                id={id + i}
                role="option"
                aria-selected={i === index}
                aria-checked={row.checked}
                data-setup={row.setup && ""}
                onPointerMove={(e) => {
                  if (e.pointerType === "mouse" && i !== index) highlight(i);
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(row)}
              >
                {row.icon}
                <span className="clip">
                  {row.title}
                  {row.note && <small>{row.note}</small>}
                </span>
                {row.setup && (
                  <span className="pj-add-setup" data-tip={row.setup}>
                    Setup Required
                  </span>
                )}
                {row.end}
              </div>
            </div>
          ))}
        </div>
        {!rows.length && empty && <div role="status">{empty}</div>}
        <div className="wc-command-help">
          {rows.length > 0 && (
            <span>
              <kbd>
                <ArrowUp />
              </kbd>
              <kbd>
                <ArrowDown />
              </kbd>
              Navigate
            </span>
          )}
          {!busy && (
            <span>
              <kbd>Enter</kbd> {highlighted ? "Select" : (submit?.label ?? "Select")}
            </span>
          )}
          {!busy && stack.length > 1 && (
            <span>
              <kbd>Backspace</kbd> Back
            </span>
          )}
          <span>
            <kbd>Esc</kbd> {stack.length > 1 && !busy ? "Back" : "Close"}
          </span>
          {browsing && info.desktop && (
            <button
              type="button"
              aria-disabled={!!busy}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void pick()}
            >
              {info.windows ? "Open in File Explorer" : "Open in file manager"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
