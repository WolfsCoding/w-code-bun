import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ColorPicker } from "../ui/ColorPicker";
import { Select, SuggestInput } from "../ui/Select";
import { Tooltip } from "../ui/Tooltip";
import "../ui/dialogs.css";

const fruits = ["Apple", "Banana", "Blueberry", "Cherry"].map(
  (name) => [name.toLowerCase(), name] as const,
);

function App() {
  const [fruit, setFruit] = useState("banana");
  const [model, setModel] = useState("");
  const [color, setColor] = useState("#336699");
  const [saved, save] = useState(false);
  const [marks, setMarks] = useState<(string | undefined)[]>([]);
  return (
    <div className="workbench" data-theme="midnight">
      <div className="row">
        <button data-tip aria-label="Save" aria-keyshortcuts="Control+S">
          S
        </button>
        <button disabled data-tip="Stage changes first">
          Commit
        </button>
        <span title="Set by a library">Library</span>
        <span className="fill" />
        <button data-tip="A long explanation that is much wider than its trigger">Edge</button>
      </div>
      <label>
        Fruit
        <Select label="Fruit" value={fruit} options={fruits} onChange={setFruit} />
      </label>
      <SuggestInput
        label="Model"
        value={model}
        suggestions={["opus", "sonnet", "sol"]}
        onValue={setModel}
      />
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          save(true);
        }}
      >
        <ColorPicker
          label="Accent"
          value={color}
          swatches={["#336699", "#ff0000", "#336699"]}
          onChange={setColor}
          onOpen={() => () => setColor(color)}
        />
        <output>{color + (saved ? " saved" : "")}</output>
      </form>
      <div className="row">
        <ColorPicker
          label="Marker"
          value={marks.at(-1)}
          onChange={(hex, settled) => settled && setMarks([...marks, hex])}
          onClear={() => setMarks([...marks, undefined])}
        />
        <span role="status" aria-label="Marker">
          {marks.map((hex) => hex ?? "none").join(" ")}
        </span>
      </div>
      <Tooltip />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
