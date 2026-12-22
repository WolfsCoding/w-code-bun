import { useState } from "react";
import { createRoot } from "react-dom/client";
import { installKeymap } from "../../preferences/keys";
import {
  Editor,
  FindSession,
  type FindOptions,
  closeFile,
  confirmEditorRead,
  getEditorIndentation,
  revealLine,
  runEditorAction,
  serveProjectFiles,
} from "../index";

const initial: Record<string, string> = {
  "/src/search.ts":
    "import type { Project } from './project';\n\nexport function searchProjects(projects: Project[], query: string) {\n  const term = query.trim().toLowerCase();\n  return projects.filter(project => project.name.toLowerCase().includes(term));\n}\n",
  "/src/project.ts": "export interface Project {\n  name: string;\n  tags: string[];\n}\n",
  "/src/notes.txt": "Plain text only",
  "/src/four.txt": "top\n    one\n        two\n",
  "/src/tabs.txt": "top\n\tone\n\t\ttwo\n",
  "/src/page.tsx": "export const Page = () => null;\n",
  "/src/site.html": "<main>\n  <p>Hello</p>\n</main>\n",
  "/src/style.css": "a {\n  colr: red;\n}\n",
  "/src/data.json": '{"name":"w","tags":[1,2],}',
  "/src/package.json": '{\n  "name": "w",\n  "private": "yes"\n}\n',
  "/src/check.js": "// @ts-check\nconst sample = { total: 14 };\nsample.total.toUpperCase();\n",
  "/src/long.ts": Array.from(
    { length: 500 },
    (_, i) => "const sample" + i + " = '" + "a".repeat(116) + "';",
  ).join("\r\n"),
};

// Keep the disk value unchanged while editing to exercise independent buffer lifetime.
function App() {
  const [path, setPath] = useState(location.hash === "#plain" ? "/src/notes.txt" : "/src/search.ts");
  const [disk, setDisk] = useState(initial);
  const [log, setLog] = useState({ text: "", saves: 0, cursor: "" });
  const [wrap, setWrap] = useState(false);
  const [view, setView] = useState<"a" | "b">("a");
  // Loading an uncached tab can unmount Editor while its group survives.
  const [sessions] = useState(() =>
    location.hash === "#group" ? { a: new FindSession(), b: new FindSession() } : undefined,
  );
  return (
    <>
      {Object.keys(initial).map((file) => (
        <button key={file} id={file.slice(5, file.lastIndexOf("."))} onClick={() => setPath(file)}>
          {file}
        </button>
      ))}
      <button
        id="reload"
        onClick={() => setDisk((current) => ({ ...current, [path]: "// reloaded\n" }))}
      >
        Reload
      </button>
      {location.search === "?reload" && (
        <>
          <button id="confirm" onClick={() => confirmEditorRead(path, disk[path]!)}>
            Confirm unchanged read
          </button>
          <button
            id="prepend"
            onClick={() => {
              const next = "// alpha\n// beta\n// gamma\n" + disk["/src/search.ts"];
              confirmEditorRead("/src/search.ts", next);
              setDisk({ ...disk, "/src/search.ts": next });
            }}
          >
            Prepend to search.ts
          </button>
          <button
            id="external"
            onClick={() =>
              setDisk((current) => ({
                ...current,
                "/src/search.ts": current["/src/search.ts"] + "// external\n",
              }))
            }
          >
            Append to search.ts
          </button>
        </>
      )}
      <button
        id="close"
        onClick={() => {
          closeFile(path);
          setPath("/src/project.ts");
        }}
      >
        Close
      </button>
      <button id="wrap" onClick={() => setWrap(!wrap)}>
        Wrap
      </button>
      <button id="view" onClick={() => setView(view === "a" ? "b" : "a")}>
        Switch view
      </button>
      <button id="find" onClick={() => runEditorAction("actions.find")}>
        Find
      </button>
      <button id="persist" onClick={() => setDisk({ ...disk, [path]: log.text })}>
        Write fixture
      </button>
      <button id="reveal" onClick={() => revealLine(410, 7, 9)}>
        Reveal
      </button>
      <output id="saves">{log.saves}</output> <output id="cursor">{log.cursor}</output>
      <output id="indentation">{getEditorIndentation(path, disk[path]).label}</output>
      <div id="frame" style={{ width: 800, height: 400 }}>
        <Editor
          key={sessions ? path : undefined}
          findSession={sessions?.[view]}
          path={path}
          viewId={view}
          value={disk[path]!}
          onChange={(text) => setLog((current) => ({ ...current, text }))}
          onSave={() => setLog((current) => ({ ...current, saves: current.saves + 1 }))}
          onCursor={(line, column) => setLog((current) => ({ ...current, cursor: line + ":" + column }))}
          theme="midnight"
          fontSize={13}
          wordWrap={wrap}
        />
      </div>
      <output hidden id="text">
        {log.text}
      </output>
    </>
  );
}
// Simulate the workspace owning just the four booleans. Editor instances
// remain mounted while a sibling changes the workspace defaults.
function OptionsFixture() {
  const [files, setFiles] = useState(initial);
  const [options, setOptions] = useState<Partial<FindOptions>>({});
  const [changes, setChanges] = useState<[keyof FindOptions, boolean][]>([]);
  const [split, setSplit] = useState(false);
  const [project, setProject] = useState(false);
  const [generation, setGeneration] = useState(0);
  return (
    <>
      <button id="split" onClick={() => setSplit(true)}>
        Split
      </button>
      <button
        id="undo-twice"
        onClick={() => {
          runEditorAction("undo");
          runEditorAction("undo");
        }}
      >
        Undo twice in one render
      </button>
      <button id="file" onClick={() => setProject(!project)}>
        Change file
      </button>
      <button id="remount" onClick={() => setGeneration(generation + 1)}>
        Remount
      </button>
      <output hidden id="changes">
        {JSON.stringify(changes)}
      </output>
      <div key={generation} style={{ display: "flex" }}>
        {(split ? ["a", "b"] : ["a"]).map((id) => {
          const path = id === "a" && project ? "/src/project.ts" : "/src/search.ts";
          return (
            <div key={id} id={id} style={{ width: 600, height: 350 }}>
              <Editor
                path={path}
                viewId={id}
                value={files[path]!}
                active={id === "a"}
                theme="midnight"
                fontSize={13}
                wordWrap={false}
                findOptions={options}
                onFindOptionChange={(...change) => {
                  setChanges((previous) => [...previous, change]);
                  setOptions((previous) => ({ ...previous, [change[0]]: change[1] }));
                }}
                onChange={(text) => setFiles((files) => ({ ...files, [path]: text }))}
                onSave={() => {}}
                onCursor={() => {}}
              />
            </div>
          );
        })}
      </div>
    </>
  );
}
// One file of a folder that the test server reads from disk, like the workbench's host does.
function ProjectFixture({ root, path, text }: { root: string; path: string; text: string }) {
  const [opened, setOpened] = useState("");
  const [renamed, setRenamed] = useState("");
  return (
    <>
      <output id="opened">{opened}</output>
      <output id="renamed">{renamed}</output>
      <div id="frame" style={{ width: 900, height: 480 }}>
        <Editor
          workspace={root}
          path={path}
          value={text}
          onChange={() => {}}
          onSave={() => {}}
          onCursor={() => {}}
          onOpen={(...place) => setOpened(place.join(":"))}
          onEdits={async (files) => {
            setRenamed(JSON.stringify(files));
            return !query.has("refuse");
          }}
          theme={(query.get("theme") as "dark" | "light" | null) ?? "midnight"}
          fontSize={13}
          wordWrap={false}
        />
      </div>
    </>
  );
}
const query = new URLSearchParams(location.search);
const root = query.get("project");
const path = query.get("file") ?? "src/main.ts";
let fixture = location.search === "?options" ? <OptionsFixture /> : <App />;
if (root) {
  const url = location.origin + "/api/sourceFiles";
  serveProjectFiles({ url, headers: {} });
  const reply = await fetch(url, { method: "POST", body: JSON.stringify([root, { read: [path] }]) });
  fixture = <ProjectFixture root={root} path={path} text={(await reply.json()).files[path].text} />;
}
installKeymap();
createRoot(document.getElementById("root")!).render(fixture);
