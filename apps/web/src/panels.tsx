import { useEffect, useState } from "react";
import { RefreshCw, FlaskConical, Braces, ScanEye, Eraser } from "@w-code/icons";
import { available, parseExtension, type Extension } from "@w-code/extensions";
import type { FileGroups } from "@w-code/preferences/fileGroups";
import type { Info, State, Repo, Thread } from "@w-code/contracts";
import type { PullLink } from "@w-code/pulls/model";
import { SearchView } from "./search";
import type { ApplySearchEdits } from "./search/replace";
import type { SearchBuffers } from "@w-code/workspace/searchText";
import type { Panel } from "./app/state";
import { RepositoryChanges, type StateAt } from "./changes/Repositories";
import type { Review } from "./changes/Diff";
import { PairedDevice } from "./connect/Access";
import { ConnectPanel } from "./connect/ConnectPanel";
import { Explorer } from "./explorer/Explorer";
import type { ExplorerActions } from "./explorer/Actions";
import { FileIcon } from "./explorer/FileIcon";
import { DevicesPanel } from "./devices/DevicesPanel";
import type { DeviceControls } from "./devices/useDevices";
import { notAllowed, usePolicy } from "./policy/Managed";
import { SearchField } from "./ui/TextField";
export { FileIcon };

type GlobalProps = {
  reviewRequest?: import("./connect/JoinRequests").Review;
  panel: Panel;
  info: Info;
  state: State;
  change: (patch: Partial<State>) => void;
  activate: (ext: Extension) => void;
  error: (e: unknown) => void;
};
type Props = GlobalProps & {
  thread: Thread;
  searchRequest: { replace: boolean };
  open: (path: string, line?: number, column?: number, length?: number) => void;
  explorer: ExplorerActions;
  toggleHiddenFiles: () => void;
  toggleIgnoredFiles: () => void;
  hiddenPaths: string[];
  setHidden: (path: string, hidden: boolean) => void;
  setFileGroups: (groups: FileGroups) => void;
  repo: Repo;
  refresh: () => Promise<void>;
  stateAt: StateAt;
  visible: boolean;
  dirty: (path: string) => boolean;
  buffers: SearchBuffers;
  applySearchEdits: ApplySearchEdits;
  review: Review | null;
  setReview: (review: Review | null) => void;
  linkPull: (pull: PullLink) => void;
  openPull: (pull: PullLink) => void;
  changed: (removed: string[]) => Promise<void>;
  revision: number;
  devices: DeviceControls;
};
function Store({ state, change, activate, error }: GlobalProps) {
  async function importManifest(file: File) {
    try {
      if (file.size > 16384) throw Error("Manifest exceeds 16 KiB");
      const ext = parseExtension(await file.text());
      const local = [...(state.local ?? []).filter((e) => e.id !== ext.id), ext];
      change({ local, installed: [...new Set([...state.installed, ext.id])] });
      set("");
      setFilter(true);
    } catch (e) {
      error(e);
    }
  }
  const [q, set] = useState("");
  const [filter, setFilter] = useState(false);
  const installedCount = available(state).filter((ext) => state.installed.includes(ext.id)).length;
  const extensions = available(state).filter(
    (ext) =>
      (!filter || state.installed.includes(ext.id)) &&
      [ext.kind, ext.name, ext.description].join(" ").toLowerCase().includes(q.toLowerCase()),
  );
  function install(ext: Extension, remove: boolean) {
    const installed = remove
      ? state.installed.filter((id) => id !== ext.id)
      : [...state.installed, ext.id];
    change({
      installed,
      local: remove ? state.local?.filter((e) => e.id !== ext.id) : state.local,
    });
  }
  return (
    <>
      <SearchField
        className="store-search"
        autoFocus
        value={q}
        placeholder="Search the extension store"
        onChange={(e) => set(e.target.value)}
      />
      <div className="row filters">
        <button className={!filter ? "selected" : ""} onClick={() => setFilter(false)}>
          Browse
        </button>
        <button className={filter ? "selected" : ""} onClick={() => setFilter(true)}>
          Installed · {installedCount}
        </button>
        <span className="fill" />
        <label className="import">
          Import JSON
          <input
            hidden
            type="file"
            accept=".json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importManifest(file);
              event.target.value = "";
            }}
          />
        </label>
      </div>
      {extensions.map((ext) => {
        const installed = state.installed.includes(ext.id);
        const icons: Record<string, typeof ScanEye> = {
          json: Braces,
          review: ScanEye,
          tests: FlaskConical,
          trim: Eraser,
        };
        const Icon = icons[ext.id] ?? ScanEye;
        return (
          <article className="extension" key={ext.id}>
            <div className="art" style={{ color: ext.color }}>
              <Icon />
            </div>
            <div className="fill">
              <strong>{ext.name}</strong> <small>{ext.version}</small>
              <p>{ext.description}</p>
              <div className="row">
                <small>
                  {ext.kind} · {ext.id.startsWith("local.") ? "Local" : "W Code"}
                </small>
                <span className="fill" />
                {installed && <button onClick={() => activate(ext)}>Run</button>}
                <button className={installed ? "" : "primary"} onClick={() => install(ext, installed)}>
                  {installed ? "Uninstall" : "Install"}
                </button>
              </div>
            </div>
          </article>
        );
      })}
      {!extensions.length && (
        <p className="muted">{q ? "No matching extensions" : "No extensions installed"}</p>
      )}
      {!!installedCount && (
        <p className="muted">Installed commands are available in the command palette.</p>
      )}
    </>
  );
}
/** The panels of one thread. Each works in that thread's workspace. */
export function Panels(props: Props) {
  const { panel, info, refresh, state } = props;
  if (panel === "Explorer")
    return (
      <Explorer
        info={info}
        theme={state.theme}
        repo={props.repo}
        active={props.thread.active}
        visible={props.visible}
        revision={props.revision}
        refresh={refresh}
        actions={props.explorer}
        toggleHidden={props.toggleHiddenFiles}
        toggleIgnored={props.toggleIgnoredFiles}
        hiddenPaths={props.hiddenPaths}
        setHidden={props.setHidden}
        setGroups={props.setFileGroups}
        error={props.error}
      />
    );
  if (panel === "Search") return <SearchView {...props} icon={FileIcon} />;
  if (panel === "Source Control") return <RepositoryChanges {...props} FileIcon={FileIcon} />;
  if (panel === "Devices")
    return <DevicesPanel thread={props.thread.id} visible={props.visible} controls={props.devices} />;
  return <GlobalPanel {...props} />;
}
/** The panels that need no thread. */
export function GlobalPanel(props: GlobalProps) {
  const { panel, info } = props;
  const policy = usePolicy();
  if (panel === "W Connect" && policy?.limits.connect !== false)
    return info.remote?.device ? (
      <PairedDevice remote={info.remote} browser={!!info.browser} />
    ) : (
      <ConnectPanel review={props.reviewRequest} />
    );
  return (
    <>
      <div className="panel-title row">
        {panel === "Extensions" ? "Extension Store" : panel}
        <span className="fill" />
      </div>
      <div className="scroll panel-body">
        {panel === "Extensions" && <Store {...props} />}
        {panel === "W Connect" && <p className="policy-note policy-banner">{notAllowed(policy!)}</p>}
      </div>
    </>
  );
}
