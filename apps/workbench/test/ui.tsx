import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Select, SuggestInput } from "../ui/Select";
import { Tooltip } from "../ui/Tooltip";
import "../dialogs.css";

const fruits = ["Apple", "Banana", "Blueberry", "Cherry"].map(
  (name) => [name.toLowerCase(), name] as const,
);

function App() {
  const [fruit, setFruit] = useState("banana");
  const [model, setModel] = useState("");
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
      <Tooltip />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
