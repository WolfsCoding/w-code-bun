import { useEffect, useRef, useState } from "react";
import { Check, Ellipsis, Layers, Plus } from "lucide-react";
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

type ProjectProps = {
  info: Info;
  threads: Thread[];
  create: () => void;
  explore: () => void;
  show: (dialog: { title: string; items: Action[] }) => void;
  report: (error: unknown) => void;
};
export function useProjects({ info, threads, create, explore, show, report }: ProjectProps) {
  const picker = useRef<HTMLDivElement>(null);
  const [recents, setRecents] = useState<RecentProject[]>([]);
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
  const current = { root: info.root, name: info.name, count: threads.filter((t) => !t.settled).length };
  const projects = [current, ...recents];
  const chooseProject = () => picker.current?.togglePopover();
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
  return { picker, projects, current, scoped, scope, chooseProject, open, add, options, newThreadIn };
}

export type Projects = ReturnType<typeof useProjects>;
export function ProjectPicker({ projects: p, width }: { projects: Projects; width: number }) {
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
        if (node.matches(":popover-open")) node.querySelector("button")?.focus();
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
        {p.projects.map((project) => {
          const current = project.root === p.current.root;
          return (
            <div className="row wc-choice" key={project.root}>
              <button
                className="wc-pick fill"
                title={project.root}
                aria-pressed={current ? p.scoped : undefined}
                onClick={() => (current ? p.scope(!p.scoped) : p.open(project))}
              >
                <ProjectIcon name={project.name} />
                <span className="clip">{project.name}</span>
                <small>{project.count}</small>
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
