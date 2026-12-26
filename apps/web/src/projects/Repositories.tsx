// Follows T3 Code's ProjectRepositoriesSettings: the repositories of a project, and the folders
// from somewhere else that the user added to it.
import { useEffect, useId, useState, type FormEvent } from "react";
import { Folder, Plus } from "@w-code/icons";
import type { FolderListing, Project } from "@w-code/contracts";
import { maxTracked, type ProjectFolder, type ProjectFolders } from "@w-code/contracts/project";
import { call } from "../app/api";
import type { ProjectActions } from "../app/workspace";
import { t } from "../i18n";
import { Group } from "../settings/Controls";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { TextField } from "../ui/TextField";
import { asFolder, exactFolder, isPath, matchFolders, parentFolder, splitPath } from "./paths";

const SHOWN = 100;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Listing = { folder: string; found: FolderListing | null; error?: string };
/** The full path `query` names, or undefined while it names none. */
function pathOf(query: string, found: FolderListing | null | undefined) {
  if (!isPath(query)) return;
  const { name } = splitPath(query);
  if (found && !name) return found.parent;
  const exact = found && exactFolder(found.folders, name, query);
  if (exact) return asFolder(found.parent) + exact;
  return query.startsWith("~") ? undefined : query;
}

function AddFolder({
  root,
  busy,
  add,
  close,
}: {
  root: string;
  busy: boolean;
  add: (path: string) => void;
  close: () => void;
}) {
  const id = useId();
  // Repositories next to the project's folder are the common case, so the list starts there.
  const [query, setQuery] = useState(() => parentFolder(root) ?? asFolder(root));
  const [listing, setListing] = useState<Listing>();
  const { folder, name } = splitPath(query);
  const browsing = isPath(query);
  useEffect(() => {
    if (!browsing) return;
    let active = true;
    call("browseFolders", folder).then(
      (found) => active && setListing({ folder, found }),
      (reason) => active && setListing({ folder, found: null, error: messageOf(reason) }),
    );
    return () => {
      active = false;
    };
  }, [folder, browsing]);
  const current = browsing && listing?.folder === folder ? listing : undefined;
  const matches = matchFolders(current?.found?.folders ?? [], name);
  const more = matches.length - SHOWN;
  const path = pathOf(query, current?.found);
  const above = browsing ? parentFolder(folder) : undefined;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (path && !busy) add(path);
  }
  return (
    <Modal label={t("Add folder")} descriptionId={id} className="wc-confirm" close={close}>
      <form className="pj-track" onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{t("Add folder")}</h2>
          <p id={id}>{t("Track a repository or folder anywhere on this project’s machine.")}</p>
          <label>
            {t("Folder path")}
            <TextField
              code
              data-initial-focus
              autoComplete="off"
              spellCheck={false}
              placeholder="/path/to/repository"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
        <div className="pj-track-list scroll">
          {above && (
            <button type="button" onClick={() => setQuery(above)}>
              <Folder />
              ..
            </button>
          )}
          {matches.slice(0, SHOWN).map((item) => (
            <button key={item} type="button" onClick={() => setQuery(asFolder(folder + item))}>
              <Folder />
              <span className="clip">{item}</span>
            </button>
          ))}
          {current?.error ? (
            <p role="alert">{current.error}</p>
          ) : browsing && !current ? (
            <p role="status">{t("Loading folders…")}</p>
          ) : (
            more > 0 && <p>{t("{count} more. Keep typing to narrow the list.", { count: more })}</p>
          )}
        </div>
        <DialogActions>
          <DialogButton onClick={close}>{t("Cancel")}</DialogButton>
          <DialogButton type="submit" variant="primary" disabled={!path || busy}>
            {t("Add folder")}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}

const states = { git: "Git repository", plain: "Folder", missing: "Missing" };
/** A folder's path from the project's folder, or the full one when it is somewhere else. */
function shownPath(path: string, root: string) {
  const inside = asFolder(root);
  return path.startsWith(inside) ? path.slice(inside.length) : path;
}

type CheckoutProps = { project: Project; update: ProjectActions["update"] };
function Checkout({ project, update }: CheckoutProps) {
  const { id, root } = project;
  const [listed, setListed] = useState<ProjectFolders>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  async function load() {
    try {
      setListed(await call("projectFolders", id));
      setError("");
    } catch (reason) {
      setError(messageOf(reason));
    }
  }
  useEffect(() => void load(), [id]);
  async function save(patch: { track: string } | { untrack: string }) {
    setSaving(true);
    const saved = await update(id, patch);
    if (saved) await load();
    setSaving(false);
    return saved;
  }
  const { folders = [], suggested = [] } = listed ?? {};
  const disabled = !listed || saving;
  const row = (
    { path, name, state, found }: Pick<ProjectFolder, "path" | "name"> & Partial<ProjectFolder>,
    offered?: boolean,
  ) => (
    <div key={path} className="pref-row pj-line">
      <div>
        <h3 data-offered={offered}>
          <span className="clip">{name}</span>
          {(offered || state) && (
            <small className="pj-tag" data-tone={state === "missing" ? "warning" : undefined}>
              {state ? t(states[state]) : t("In workspace file")}
            </small>
          )}
        </h3>
        <p className="clip">
          <code>{shownPath(path, root)}</code>
        </p>
      </div>
      {!found && (
        <div className="pref-control">
          <button
            className="pj-quiet"
            disabled={disabled}
            aria-label={
              offered
                ? t("Add {name} to the project", { name })
                : t("Remove {name} from the project", { name })
            }
            onClick={() => void save(offered ? { track: path } : { untrack: path })}
          >
            {offered ? t("Add") : t("Remove")}
          </button>
        </div>
      )}
    </div>
  );
  return (
    <>
      <div className="pref-row">
        <div>
          <h3>{t("Local")}</h3>
          <p>{root}</p>
        </div>
        <div className="pref-control">
          <button
            className="pref-action"
            disabled={disabled || folders.length >= maxTracked}
            onClick={() => setAdding(true)}
          >
            <Plus />
            {t("Add folder")}
          </button>
        </div>
      </div>
      {listed && !folders.length && (
        <p className="pref-row pj-line">
          {t(
            "Repositories inside this folder are part of the project as soon as they are there. Add a folder to bring in one from somewhere else.",
          )}
        </p>
      )}
      {folders.map((folder) => row(folder))}
      {suggested.map((folder) => row(folder, true))}
      {error && (
        <p role="alert" className="pref-row">
          {error}
        </p>
      )}
      {adding && (
        <AddFolder
          root={root}
          busy={saving}
          add={(track) => void save({ track }).then((saved) => saved && setAdding(false))}
          close={() => setAdding(false)}
        />
      )}
    </>
  );
}

export function Repositories({
  members,
  update,
}: { members: Project[] } & Omit<CheckoutProps, "project">) {
  if (!members.length) return null;
  return (
    <Group title={t("Repositories")}>
      {members.map((project) => (
        <Checkout key={project.id} {...{ project, update }} />
      ))}
    </Group>
  );
}
