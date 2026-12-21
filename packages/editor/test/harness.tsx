import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "../index";

const initial: Record<string, string> = {
  "/src/search.ts":
    "import type { Project } from './project';\n\nexport function searchProjects(projects: Project[], query: string) {\n\tconst term = query.trim().toLowerCase();\n\treturn projects.filter(project => project.name.toLowerCase().includes(term));\n}\n",
  "/src/project.ts": "export interface Project {\n\tname: string;\n\ttags: string[];\n}\n",
};

// Worst-case host on purpose: `value` is always the on-disk text, never the unsaved buffer.
function App() {
  const [path, setPath] = useState("/src/search.ts");
  const [disk, setDisk] = useState(initial);
  const [log, setLog] = useState({ text: "", saves: 0, cursor: "" });
  return (
    <>
      {Object.keys(initial).map((file) => (
        <button key={file} id={file.slice(5, -3)} onClick={() => setPath(file)}>
          {file}
        </button>
      ))}
      <button
        id="reload"
        onClick={() => setDisk((current) => ({ ...current, [path]: "// reloaded\n" }))}
      >
        reload
      </button>
      <output id="text">{log.text}</output>
      <output id="saves">{log.saves}</output>
      <output id="cursor">{log.cursor}</output>
      <div id="frame" style={{ width: 800, height: 400 }}>
        <Editor
          path={path}
          value={disk[path]!}
          onChange={(text) => setLog((current) => ({ ...current, text }))}
          onSave={() => setLog((current) => ({ ...current, saves: current.saves + 1 }))}
          onCursor={(line, column) => setLog((current) => ({ ...current, cursor: `${line}:${column}` }))}
          theme="midnight"
          fontSize={14}
          wordWrap={false}
        />
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
