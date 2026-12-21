import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Ellipsis, Layers, Plus } from "lucide-react";
import { defaults, type Preferences } from "../../../packages/preferences";
import type { Info, RecentProject, Thread } from "../../../packages/protocol";
import { call } from "../api";
import type { Action } from "./commands";

// Adapted from W Code wc-threads/src/catalog.ts identity() and titleIcon().
const palette = [
  "#99a1af",
  "#ff6467",
  "#ff8904",
  "#ffb900",
  "#fdc700",
  "#9ae600",
  "#05df72",
  "#00d492",
  "#00d5be",
  "#00d3f2",
  "#00bcff",
  "#51a2ff",
  "#7c86ff",
  "#a684ff",
  "#c27aff",
  "#ed6aff",
  "#fb64b6",
  "#ff637e",
];
export function ProjectIcon({ name, size = 16 }: { name: string; size?: number }) {
  const normalized = name.normalize("NFKC").trim();
  const words = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  const glyphs = Array.from(words[0] ?? "PR");
  const second =
    glyphs.slice(1).find((glyph) => /\p{N}/u.test(glyph)) ??
    (words.length > 1 ? Array.from(words.at(-1)!)[0] : glyphs.at(-1)!);
  const text = Array.from((glyphs[0] + second).toUpperCase())
    .slice(0, 2)
    .join("");
  let index = 0;
  for (const glyph of normalized.toLocaleLowerCase("en-US") || "project")
    index = (index * 31 + glyph.codePointAt(0)!) % palette.length;
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill={palette[index]}>
      <rect width="16" height="16" rx="4" opacity=".14" />
      <text x="8" y="10.8" textAnchor="middle" fontFamily="monospace" fontSize="8.25" fontWeight="700">
        {text}
      </text>
    </svg>
  );
}

type PickerPreferences = Pick<Preferences, "projectOrder" | "projectGrouping">;
type Project = RecentProject & { createdAt?: number; updatedAt?: number };

// W Code's sortedProjects falls back to the earliest thread and latest user turn.
function currentProject(info: Info, threads: Thread[]): Project {
  let createdAt = Infinity,
    updatedAt = 0,
    count = 0;
  for (const thread of threads) {
    if (!thread.settled && !thread.archivedAt) count++;
    createdAt = Math.min(createdAt, thread.createdAt ?? thread.updated);
    const sent = thread.messages.findLast((message) => message.role === "user");
    updatedAt = Math.max(updatedAt, sent?.createdAt ?? thread.updated);
  }
  return { root: info.root, name: info.name, count, createdAt, updatedAt };
}

function readOrder(): string[] {
  try {
    const order = JSON.parse(sessionStorage.getItem("wc.projectOrder") ?? "[]");
    if (Array.isArray(order) && order.every((value) => typeof value === "string")) return order;
  } catch {
    /* A missing or unreadable local order falls back to host order. */
  }
  return [];
}

function orderedProjects(
  projects: Project[],
  order: PickerPreferences["projectOrder"],
  manual: string[],
) {
  const rank = (project: Project) => {
    if (order === "manual") {
      const index = manual.indexOf(project.root);
      return index < 0 ? manual.length : index;
    }
    const time = order === "created_at" ? project.createdAt : project.updatedAt;
    return time !== undefined && Number.isFinite(time) ? -time : 0;
  };
  // Sorting is stable, so older hosts without timestamps keep their recency order.
  return projects.sort((a, b) => rank(a) - rank(b));
}

type ProjectProps = {
  info: Info;
  preferences?: PickerPreferences;
  threads: Thread[];
  create: () => void;
  explore: () => void;
  show: (dialog: { title: string; items: Action[] }) => void;
  report: (error: unknown) => void;
};
export function useProjects({
  info,
  preferences,
  threads,
  create,
  explore,
  show,
  report,
}: ProjectProps) {
  const picker = useRef<HTMLDivElement>(null);
  const [recents, setRecents] = useState<RecentProject[]>([]);
  const [sidebar, setSidebar] = useState<PickerPreferences>(() => ({
    projectOrder: info.preferences?.device.projectOrder ?? defaults.projectOrder,
    projectGrouping: info.preferences?.device.projectGrouping ?? defaults.projectGrouping,
  }));
  const { projectOrder, projectGrouping } = preferences ?? sidebar;
  const [manual, setManual] = useState(readOrder);
  const [related, setRelated] = useState<string[]>([]);
  const [scoped, scope] = useState(false);
  useEffect(() => {
    if (!info.desktop) return;
    const refresh = () => call("recentProjects").then(setRecents).catch(report);
    const node = picker.current;
    const onToggle = () => {
      if (node?.matches(":popover-open")) void refresh();
    };
    void refresh();
    window.addEventListener("focus", refresh);
    node?.addEventListener("toggle", onToggle);
    return () => {
      window.removeEventListener("focus", refresh);
      node?.removeEventListener("toggle", onToggle);
    };
  }, [info.desktop]);
  useEffect(() => {
    window.addEventListener("wc:new-thread", create);
    return () => window.removeEventListener("wc:new-thread", create);
  }, [create]);
  const recentRoots = useMemo(
    () =>
      recents
        .map((row) => row.root)
        .sort()
        .join("\0"),
    [recents],
  );
  // A shared name is not proof of repository identity. Use the host's Git
  // checkout list, and leave unrelated roots and non-repositories separate.
  useEffect(() => {
    if (!projectGrouping || !info.worktrees || !recentRoots) return;
    let active = true;
    call("worktrees")
      .then(({ trees }) => {
        if (active) setRelated(trees.filter((t) => !t.current && !t.unavailable).map((t) => t.path));
      })
      .catch(() => {
        if (active) setRelated([]);
      });
    return () => {
      active = false;
    };
  }, [info.worktrees, projectGrouping, recentRoots]);
  const current = useMemo(() => currentProject(info, threads), [info.root, info.name, threads]);
  const projects = orderedProjects([current, ...recents], projectOrder, manual);
  const siblings = projectGrouping ? projects.filter((p) => related.includes(p.root)) : [];
  const rows = [...new Set(projects.map((p) => (siblings.includes(p) ? current : p)))];
  const chooseProject = (options?: PickerPreferences) => {
    if (options) setSidebar(options);
    picker.current?.togglePopover();
  };
  function move(project: Project, delta: number) {
    const roots = rows.map((row) => row.root);
    const index = roots.indexOf(project.root);
    if (index < 0 || !roots[index + delta]) return;
    roots.splice(index, 1);
    roots.splice(index + delta, 0, project.root);
    roots.splice(roots.indexOf(current.root) + 1, 0, ...siblings.map((s) => s.root));
    setManual(roots);
    try {
      sessionStorage.setItem("wc.projectOrder", JSON.stringify(roots));
    } catch (error) {
      report(error);
    }
  }
  const add = info.desktop ? () => call("open", "workspace").catch(report) : undefined;
  function open(project: RecentProject, newThread = false) {
    picker.current?.hidePopover();
    if (project.root === info.root) return newThread ? create() : explore();
    void call("openRecent", project.root, newThread).catch(report);
  }
  function options(project: RecentProject) {
    picker.current?.hidePopover();
    show({
      title: project.name,
      items: [
        [project.root === info.root ? "Browse files" : "Open project", () => open(project)],
        ["New thread in " + project.name, () => open(project, true)],
        ["Copy project path", () => navigator.clipboard.writeText(project.root).catch(report)],
      ],
    });
  }
  function newThreadIn() {
    show({
      title: "New thread in…",
      items: projects.map((p) => [
        p.name,
        () => open(p, true),
        p.root === info.root ? "Current" : p.root,
      ]),
    });
  }
  return {
    picker,
    projects,
    rows,
    siblings,
    move: projectOrder === "manual" ? move : undefined,
    current,
    scoped,
    scope,
    chooseProject,
    open,
    add,
    options,
    newThreadIn,
  };
}

export type Projects = ReturnType<typeof useProjects>;
export function ProjectPicker({ projects: p, width }: { projects: Projects; width: number }) {
  const [expanded, setExpanded] = useState(false);
  const [dragging, drag] = useState<string>();
  const [target, over] = useState<string>();
  const displayed = p.rows.flatMap((row) =>
    row === p.current && expanded ? [row, ...p.siblings] : [row],
  );
  return (
    <div
      ref={p.picker}
      role="dialog"
      aria-label="Select Projects"
      id="wc-projects"
      popover="auto"
      className="wc-projects"
      style={{ width }}
      onToggle={(event) => {
        const node = event.currentTarget;
        if (node.matches(":popover-open")) node.querySelector<HTMLButtonElement>(".wc-pick")?.focus();
        else setExpanded(false);
      }}
      onKeyDown={(event) => {
        const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
        const list = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            vertical ? ".wc-pick,.wc-add,.wc-all" : "button",
          ),
        );
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        const delta = (
          { ArrowDown: 1, ArrowUp: -1, ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>
        )[event.key];
        if (delta) {
          event.preventDefault();
          list[(i + delta + list.length) % list.length]?.focus();
        }
      }}
    >
      <div className="scroll">
        {displayed.map((project) => {
          const current = project.root === p.current.root;
          const group = current && p.siblings.length > 0;
          const count =
            group && !expanded
              ? p.siblings.reduce((total, row) => total + row.count, project.count)
              : project.count;
          const index = p.rows.indexOf(project);
          return (
            <div
              className="row wc-choice"
              key={project.root}
              data-nested={index < 0 || undefined}
              data-drop={target === project.root || undefined}
              onDragOver={(event) => {
                if (!dragging || index < 0 || !p.move) return;
                event.preventDefault();
                over(project.root);
              }}
              onDrop={(event) => {
                const from = p.rows.findIndex((row) => row.root === dragging);
                if (from < 0 || index < 0 || !p.move) return;
                event.preventDefault();
                p.move(p.rows[from], index - from);
                drag(undefined);
                over(undefined);
              }}
            >
              {group && (
                <button
                  aria-label="Project worktrees"
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? <ChevronDown /> : <ChevronRight />}
                </button>
              )}
              <button
                className="wc-pick fill"
                title={project.root}
                draggable={!!p.move && index >= 0}
                aria-keyshortcuts={p.move && index >= 0 ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", project.name);
                  drag(project.root);
                }}
                onDragEnd={() => {
                  drag(undefined);
                  over(undefined);
                }}
                onKeyDown={(event) => {
                  if (
                    event.altKey &&
                    p.move &&
                    index >= 0 &&
                    ["ArrowUp", "ArrowDown"].includes(event.key)
                  ) {
                    event.preventDefault();
                    event.stopPropagation();
                    p.move(project, event.key === "ArrowUp" ? -1 : 1);
                  }
                }}
                aria-pressed={current ? p.scoped : undefined}
                onClick={() => (current ? p.scope(!p.scoped) : p.open(project))}
              >
                <ProjectIcon name={project.name} />
                <span className="clip">{project.name}</span>
                <small>{count}</small>
                <Check />
              </button>
              <button
                aria-label={"New Thread in " + project.name}
                title={"New Thread in " + project.name}
                onClick={() => p.open(project, true)}
              >
                <Plus />
              </button>
              <button
                aria-label="Project Options"
                title="Project Options"
                onClick={() => p.options(project)}
              >
                <Ellipsis />
              </button>
            </div>
          );
        })}
      </div>
      {p.add && (
        <button
          className="wc-add"
          onClick={() => {
            p.picker.current?.hidePopover();
            p.add?.();
          }}
        >
          <Plus />
          Add Project
        </button>
      )}
      <button
        className="wc-all"
        onClick={() => {
          p.scope(false);
          p.picker.current?.hidePopover();
          document.querySelector<HTMLInputElement>(".sidebar-host input")?.focus();
        }}
      >
        <Layers />
        Show all Projects
      </button>
    </div>
  );
}
