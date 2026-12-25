import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createThread } from "../../apps/workbench/app/state";
import type { State } from "../../packages/protocol";

const source = `import type { Project } from './project';

export type SearchOptions = {
  query: string;
  limit?: number;
};

export function searchProjects(
  projects: Project[],
  options: SearchOptions
) {
  const { query, limit = 10 } = options;
  const term = query.trim().toLowerCase();
  if (!term) {
    return projects.slice(0, limit);
  }

  return projects
    .filter(project => matches(project, term))
    .slice(0, limit);
}


function matches(project: Project, term: string) {
  return project.name.toLowerCase().includes(term)
    || project.tags.some(tag => tag.toLowerCase().includes(term));
}
`;
export async function fixture() {
  const profile = await mkdtemp(join(tmpdir(), "wcb-test-"));
  const root = join(profile, "orbit");
  await mkdir(join(root, "src"), { recursive: true });
  await Bun.write(join(root, "src/search.ts"), source);
  await Bun.write(
    join(root, "src/project.ts"),
    "export interface Project { name: string; tags: string[] }\n",
  );
  const threads = [
    "Improve project search",
    "Add keyboard shortcuts",
    "Build the activity feed",
    "Refine dark mode",
    "Organize project tags",
  ].map((title, i) => {
    // Builds before the project list saved threads without a project.
    const { project: _, ...thread } = createThread("codex", { project: "" });
    return {
      ...thread,
      title,
      pinned: i === 0,
      updated: Date.now() - (i === 0 ? 300000 : i * 2000),
    };
  });
  const t = threads[0];
  t.active = "src/search.ts";
  t.tabs = [t.active, "src/project.ts"];
  t.model = "gpt-6.3-astra";
  t.messages = [
    {
      role: "user",
      text: "Can you make search ignore case and extra spaces? Include tags in the results too.",
    },
    {
      role: "assistant",
      text: "I updated \u0060searchProjects\u0060 in \u0060src/search.ts\u0060. It trims the query and checks both project names and tags, ignoring case.\n\nFor example, searching for \u0060MAPS\u0060 now finds Atlas through its \u0060maps\u0060 tag.",
    },
    { role: "user", text: "What happens when the query is empty?" },
    {
      role: "assistant",
      text: "An empty query returns the first ten projects in their original order. You can change that with the \u0060limit\u0060 option.",
    },
  ];
  const state: Omit<State, "threads"> & { threads: typeof threads } = {
    threads,
    current: t.id,
    installed: [],
    theme: "midnight",
    fontSize: 13,
    wordWrap: false,
  };
  const database = join(profile, "state.sqlite");
  const db = new Database(database);
  db.run("CREATE TABLE projects(root TEXT PRIMARY KEY, data TEXT NOT NULL)");
  db.run("INSERT INTO projects VALUES (?,?)", [await realpath(root), JSON.stringify(state)]);
  db.close();
  return { profile, root, database };
}

/** Lists the projects as they were added, for a check that is not about their order. */
export function keepProjectOrder({ database }: { database: string }) {
  using db = new Database(database);
  db.run("CREATE TABLE IF NOT EXISTS preferences(scope TEXT PRIMARY KEY, data TEXT NOT NULL)");
  db.run("INSERT INTO preferences VALUES ('device',?)", [JSON.stringify({ projectOrder: "manual" })]);
}
