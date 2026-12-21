import { useEffect, useState } from "react";
import {
  ChevronRight,
  ChevronDown,
  FilePlus2,
  Folder,
  FolderOpen,
  File,
  RefreshCw,
  Search,
  GitBranch,
  Paintbrush,
  FlaskConical,
  Braces,
  ScanEye,
  Eraser,
  ArrowLeft,
  PanelTop,
  FolderInput,
} from "lucide-react";
import { available, parseExtension, type Extension } from "../../packages/extensions";
import type { Info, State, Repo, Entry, Match } from "../../packages/protocol";
import { call } from "./api";
import type { Panel } from "./state";
import { ConnectPanel } from "./connect/ConnectPanel";

type Props = {
  panel: Panel;
  info: Info;
  state: State;
  change: (patch: Partial<State>) => void;
  open: (path: string, line?: number) => void;
  create: () => void;
  repo: Repo;
  refresh: () => void;
  revision: number;
  activate: (ext: Extension) => void;
  error: (e: unknown) => void;
};

export function FileIcon({ path }: { path: string }) {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "ts" || ext === "tsx" || ext === "js" || ext === "jsx" || ext === "json")
    return <b className={"filetype " + ext}>{ext === "json" ? "{}" : ext.slice(0, 2).toUpperCase()}</b>;
  return <File size={14} />;
}
function Tree({ path, depth, props }: { path: string; depth: number; props: Props }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [expanded, toggle] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    call("list", path)
      .then((data) => {
        if (active) setEntries(data);
      })
      .catch(props.error);
    return () => {
      active = false;
    };
  }, [path, props.revision]);
  return (
    <>
      {entries.map((e) => {
        const show = expanded.includes(e.path);
        const current = props.state.threads.find((t) => t.id === props.state.current)?.active;
        return (
          <div key={e.path}>
            <button
              className={"item " + (e.path === current ? "selected" : "")}
              style={{ paddingLeft: 8 + depth * 15 }}
              title={e.path}
              onClick={() =>
                e.directory
                  ? toggle(show ? expanded.filter((p) => p !== e.path) : [...expanded, e.path])
                  : props.open(e.path)
              }
            >
              {e.directory ? (
                <>
                  {show ? <ChevronDown /> : <ChevronRight />}
                  {show ? <FolderOpen /> : <Folder />}
                </>
              ) : (
                <>
                  <span className="indent" />
                  <FileIcon path={e.path} />
                </>
              )}
              <span className="clip">{e.name}</span>
            </button>
            {show && <Tree path={e.path} depth={depth + 1} props={props} />}
          </div>
        );
      })}
    </>
  );
}
function SearchView({ open, error }: Props) {
  const [query, set] = useState("");
  const [hits, show] = useState<Match[]>([]);
  const [busy, setBusy] = useState(false);
  const [last, submitted] = useState("");
  async function search() {
    setBusy(true);
    try {
      show(await call("search", query));
      submitted(query);
    } catch (e) {
      error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          autoFocus
          placeholder="Search files"
          value={query}
          onChange={(e) => set(e.target.value)}
        />
        <button title="Search files" disabled={!query || busy}>
          <Search />
        </button>
      </form>
      <p className="muted">
        {busy
          ? "Searching…"
          : last
            ? hits.length + " results for “" + last + "”"
            : "Press Enter to search this project"}
      </p>
      {hits.map((hit) => (
        <button
          className="result"
          key={hit.path + ":" + hit.line}
          onClick={() => open(hit.path, hit.line)}
        >
          <small>
            {hit.path}:{hit.line}
          </small>
          <code className="clip">{hit.text.trim()}</code>
        </button>
      ))}
    </>
  );
}
function Git({ repo, open, error, revision }: Props) {
  const [path, setPath] = useState("");
  const [diff, write] = useState("");
  useEffect(() => {
    let alive = true;
    if (path)
      call("diff", path)
        .then((data) => {
          if (alive) write(data || "No text changes");
        })
        .catch(error);
    return () => {
      alive = false;
    };
  }, [path, revision]);
  if (path)
    return (
      <>
        <button
          className="item"
          onClick={() => {
            setPath("");
            write("");
          }}
        >
          <ArrowLeft />
          {path}
        </button>
        <pre className="diff">
          {diff.split("\n").map((l, i) => (
            <div key={i} className={l.startsWith("+") ? "plus" : l.startsWith("-") ? "minus" : ""}>
              {l || " "}
            </div>
          ))}
        </pre>
        <button className="item" onClick={() => open(path)}>
          Open file
        </button>
      </>
    );
  return (
    <>
      <h4>
        <GitBranch />
        {repo.branch || "No Git repository"}
      </h4>
      {repo.changes.map((c) => (
        <button key={c.path} className="item" onClick={() => setPath(c.path)}>
          <FileIcon path={c.path} />
          <span className="clip">{c.path}</span>
          <small>{c.status}</small>
        </button>
      ))}
      {repo.branch && !repo.changes.length && <p className="muted">Working tree clean</p>}
    </>
  );
}
function Store({ state, change, activate, error }: Props) {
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
      ...(ext.kind === "Theme" && (!remove || state.theme === ext.theme)
        ? { theme: remove ? "midnight" : ext.theme }
        : {}),
    });
  }
  return (
    <>
      <div className="field">
        <Search />
        <input
          autoFocus
          value={q}
          placeholder="Search the extension store"
          onChange={(e) => set(e.target.value)}
        />
      </div>
      <div className="row filters">
        <button className={!filter ? "selected" : ""} onClick={() => setFilter(false)}>
          Browse
        </button>
        <button className={filter ? "selected" : ""} onClick={() => setFilter(true)}>
          Installed · {state.installed.length}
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
          "dark-2026": Paintbrush,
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
                {installed && (
                  <button onClick={() => activate(ext)}>{ext.kind === "Theme" ? "Apply" : "Run"}</button>
                )}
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
      {!!state.installed.length && (
        <p className="muted">Installed commands are available in the command palette (Ctrl+P).</p>
      )}
    </>
  );
}
function Settings({ info, state, change, error }: Props) {
  return (
    <div className="settings">
      <h4>Appearance</h4>
      <label>
        Color theme
        <select
          value={state.theme}
          onChange={(e) => change({ theme: e.target.value as State["theme"] })}
        >
          <option value="midnight">W Midnight</option>
          <option value="light">W Code Light</option>
          {state.installed.includes("dark-2026") && <option value="dark">Dark 2026</option>}
        </select>
      </label>
      <label>
        Editor font size{" "}
        <input
          type="range"
          min="11"
          max="22"
          value={state.fontSize}
          onChange={(e) => change({ fontSize: +e.target.value })}
        />
        {state.fontSize}px
      </label>
      <label>
        Word wrap
        <input
          type="checkbox"
          checked={state.wordWrap}
          onChange={(e) => change({ wordWrap: e.target.checked })}
        />
      </label>
      <h4>Local agents</h4>
      {Object.entries(info.providers).map(([name, ok]) => (
        <label key={name}>
          {name === "codex" ? "Codex" : "Claude Code"}
          <small>{ok ? "CLI detected" : "CLI not found"}</small>
        </label>
      ))}
      <p>Agents use your local CLI sign-ins. Select access in each thread.</p>
      {info.desktop && (
        <>
          <h4>Desktop</h4>
          <button className="item" onClick={() => call("open", "workspace").catch(error)}>
            <FolderInput />
            Open project in new window
          </button>
          <button className="item" onClick={() => call("open", "frontend").catch(error)}>
            <PanelTop />
            Open custom frontend…
          </button>
          <p>
            Select a trusted folder containing a built index.html. It will have access to this project
            and your agents.
          </p>
        </>
      )}
    </div>
  );
}
export function Panels(props: Props) {
  const { panel, info, refresh, create } = props;
  if (panel === "W Connect") return <ConnectPanel />;
  return (
    <>
      <div className="panel-title row">
        {panel === "Extensions" ? "Extension Store" : panel}
        <span className="fill" />
        {panel === "Explorer" && (
          <button title="New file" onClick={create}>
            <FilePlus2 />
          </button>
        )}
        {(panel === "Explorer" || panel === "Source Control") && (
          <button title="Refresh" onClick={refresh}>
            <RefreshCw />
          </button>
        )}
      </div>
      <div className="scroll panel-body">
        {panel === "Explorer" ? (
          <>
            <h4>
              <FolderOpen />
              {info.name}
            </h4>
            <Tree path="" depth={0} props={props} />
          </>
        ) : panel === "Source Control" ? (
          <Git {...props} />
        ) : panel === "Search" ? (
          <SearchView {...props} />
        ) : panel === "Extensions" ? (
          <Store {...props} />
        ) : (
          <Settings {...props} />
        )}
      </div>
    </>
  );
}
