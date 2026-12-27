import { useState } from "react";
import { createRoot } from "react-dom/client";
import { createThread, initial } from "../../app/state";
import { Sidebar } from "../Sidebar";
import type { Info, Project, State } from "@w-code/contracts";
import type { SidebarPreferences } from "../model";

const list: Project[] = ["orbit", "comet"].map((name) => ({ id: "/" + name, root: "/" + name, name }));
const info: Info = {
  projects: list,
  state: {
    threads: [],
    current: null,
    installed: [],
    theme: "midnight",
    fontSize: 13,
    wordWrap: false,
  },
  desktop: true,
  newProjectsFolder: "/projects",
  windows: true,
  providers: { codex: true, claude: false },
};
const threads = ["Pinned", "Newest", "Latest", "Busy", "Past"].map((title, i) => ({
  ...createThread("codex", { project: title === "Latest" ? "/comet" : "/orbit" }),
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
    confirmDelete: true,
  });
  return (
    <div className="workbench" data-theme="midnight">
      <button onClick={() => update((s) => ({ ...s, projectScope: ["/comet"] }))}>Only comet</button>
      <button onClick={() => update((s) => ({ ...s, projectScope: undefined }))}>All projects</button>
      <button
        onClick={() =>
          configure({
            ...preferences,
            projectOrder: "manual",
            projectGrouping: true,
            workingSection: true,
          })
        }
      >
        Change settings
      </button>
      <dialog aria-label="Settings">
        <input />
      </dialog>
      <Sidebar
        commands={() => {}}
        {...{ info, state, preferences, update }}
        status={{ Busy: "Working" }}
        select={(current) => update((s) => ({ ...s, current }))}
        openMatch={() => {}}
        projects={{
          list,
          groups: list.map((project) => [project]),
          scope: state.projectScope,
          setScope: (projectScope) => update((s) => ({ ...s, projectScope })),
          choose: () => {},
          open: () => {},
          add: () => {
            document.body.dataset.added = "yes";
          },
          remove: (id) => {
            document.body.dataset.removed = id;
          },
          every: [],
          archived: [],
          archive: async () => {},
          restore: async () => {},
          changeFolder: () => {},
          update: async () => true,
          settings: () => {},
          newThread: (project) => {
            document.body.dataset.started = project ?? "";
          },
        }}
        fork={() => {}}
        canMove={() => true}
        askMove={() => {}}
        attach={() => {}}
        canBecomeProject={() => false}
        turnIntoProject={async () => {}}
        copyLink={() => {}}
        copies={() => []}
        copy={() => {}}
        canPopOut={() => false}
        popOut={() => {}}
        editSnoozes={() => {}}
        titles={{ writing: {}, name: () => {}, regenerate: () => {} }}
        openPullRequest={() => {}}
        openIssue={() => {}}
        rowFacts={() => ({ terminals: 0, subagents: 0 })}
        remove={async (id) =>
          update((s) => ({ ...s, threads: s.threads.filter((thread) => thread.id !== id) }))
        }
        report={() => {}}
      />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Harness />);
