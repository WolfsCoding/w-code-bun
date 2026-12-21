import { useState } from "react";
import { createRoot } from "react-dom/client";
import { createThread, initial } from "../../state";
import { Sidebar } from "../Sidebar";
import type { Info, State } from "../../../../packages/protocol";
import type { SidebarPreferences } from "../model";

const info: Info = {
  name: "orbit",
  root: "/orbit",
  state: null,
  desktop: true,
  windows: true,
  providers: { codex: true, claude: false },
};
const threads = ["Pinned", "Newest", "Latest", "Busy", "Past"].map((title, i) => ({
  ...createThread("codex"),
  title,
  id: title,
  createdAt: title === "Newest" ? 5 : i,
  updated: title === "Latest" ? 10 : 9 - i,
  pinned: i === 0,
  settled: i === 4,
}));
function Harness() {
  const [state, update] = useState<State>(() => ({ ...initial(info), threads, current: "Pinned" }));
  const [preferences, configure] = useState<SidebarPreferences>({
    projectOrder: "created_at",
    projectGrouping: false,
    workingSection: false,
    confirmUnpin: true,
    confirmArchive: true,
    hiddenNavigationEntries: ["issues"],
  });
  return (
    <div className="workbench" data-theme="midnight">
      <button
        onClick={() =>
          configure({
            ...preferences,
            projectOrder: "manual",
            projectGrouping: true,
            workingSection: true,
            hiddenNavigationEntries: ["pullRequests", "issues"],
          })
        }
      >
        Change settings
      </button>
      <dialog aria-label="Settings">
        <input />
      </dialog>
      <Sidebar
        {...{ info, state, preferences, update }}
        status={{ Busy: "Working" }}
        select={(current) => update((s) => ({ ...s, current }))}
        onProjects={(options) => {
          document.body.dataset.picker = JSON.stringify(options);
        }}
        create={() => {}}
        fork={() => {}}
        openPullRequests={() => {}}
        openIssues={() => {}}
      />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Harness />);
