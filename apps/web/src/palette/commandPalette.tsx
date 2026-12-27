// Groups, limits and ranking follow T3 Code's command palette. See licenses/t3code.txt.
import { CircleDot, MessageSquare, Monitor, Moon, Palette, Sun } from "@w-code/icons";
import type { Info, Project, Thread } from "@w-code/contracts";
import { isLocked } from "@w-code/policy";
import { library, modesOf } from "@w-code/themes";
import { callIn } from "../app/api";
import { age, isListed, titleOf } from "../app/state";
import { numbered, t } from "../i18n";
import { ProjectIcon } from "../projects/ProjectIcon";
import { searchItems, sections, type Context } from "../settings/catalog";
import type { SettingsController } from "../settings/preferences";
import type { Action, Dialog, Pick, Picked } from "../ui/dialogs";
import { classOf, matchFields, parseQuery, type Field, type Match, type Query } from "./match";
import {
  searchesMessages,
  searchThread,
  searchThreads,
  type MessageHit,
  type MessageHits,
} from "./messages";

type Options = {
  value: string;
  commands: Action[];
  threads: Thread[];
  projects: Project[];
  /** The id of the selected thread. */
  current: string;
  settings: SettingsController;
  info: Info;
  openThread: (id: string) => void;
  openMatch: (id: string, hit: MessageHit) => void;
  openProject: (id: string) => void;
  notify: (text: string) => void;
};
/** Something to find by its first field. `rank` orders matches that fit equally well. */
type Entry = { fields: Field[]; rank?: number; thread?: string; pick: Pick };
type Found = { entry: Entry; match: Match; score: number };

const limits = { recent: 12, threads: 20, messages: 10, others: 5, alone: 20 };
const halfLife = 14 * 86400000;

function rankOf({ updated, pinned, settled }: Thread, now: number) {
  const recency = 2 ** (-Math.max(0, now - updated) / halfLife);
  return 1 + recency + (pinned ? 0.15 : 0) - (settled ? 0.15 : 0);
}

function find(entries: Entry[], query: Query) {
  const found: Found[] = [];
  for (const entry of entries) {
    const match = matchFields(entry.fields, query);
    if (match) found.push({ entry, match, score: match.quality * (entry.rank ?? 1) });
  }
  return found.sort((a, b) => b.score - a.score);
}

function shownMatch({ entry: { pick }, match: { spans, why } }: Found): Pick {
  const label = why && why.field.label + ": ";
  return {
    ...pick,
    labelMatch: spans,
    ...(label && {
      description: label + why.field.text,
      descriptionMatch: why.spans.map(({ start, end }) => ({
        start: start + label.length,
        end: end + label.length,
      })),
    }),
  };
}

const headed = (section: string, picks: Pick[]) =>
  picks.map((pick, i) => (i ? pick : { ...pick, section }));

function settingEntries({ settings, info }: Options): Entry[] {
  const context: Context = {
    desktop: info.desktop,
    popouts: !!info.popouts,
    windows: info.windows,
    fastCheckout: info.fastWorktreeCheckout,
    snapShots: !!info.snapShots,
    mac: navigator.platform.startsWith("Mac"),
    scope: "device",
    preferences: settings.preferences,
  };
  return searchItems
    .filter(({ when }) => when?.(context) ?? true)
    .map(({ page, id, title, texts = [], terms = "" }) => {
      const Icon = sections[page];
      const shown = numbered(title);
      // A hotkey is named like the command it runs, which is listed on its own.
      const weight = page === "Keybindings" ? 0.6 : 1;
      return {
        fields: [
          { text: shown, weight },
          { text: t(page), weight: 0.5 },
          { text: [title, ...texts, ...texts.map(numbered)].join(" "), weight: 0.3, hidden: true },
          { text: terms, weight: 0.4, hidden: true },
        ],
        pick: {
          label: shown,
          description: t(page),
          icon: <Icon />,
          open: () => settings.openPage(page, undefined, id),
        },
      };
    });
}

function themeEntries({ settings, notify }: Options): Entry[] {
  const { preferences, appearance, stored, write } = settings;
  const { mode, customThemes } = preferences;
  const schemes = { system: Monitor, light: Sun, dark: Moon };
  const entries: Entry[] = library(customThemes).flatMap((theme) => {
    const { id, name } = theme;
    const modes = modesOf(theme).filter((half) => !isLocked(stored.policy, `${half}Theme`));
    if (!modes.length) return [];
    const kind =
      modes.length > 1 ? "Light and dark theme" : modes[0] === "light" ? "Light theme" : "Dark theme";
    return {
      fields: [
        { text: name, weight: 1 },
        { text: kind, weight: 0.5 },
      ],
      pick: {
        label: name,
        description: kind,
        icon: <Palette />,
        hint: preferences[`${appearance}Theme`] === id ? "Current" : undefined,
        open() {
          write("device", Object.fromEntries(modes.map((half) => [`${half}Theme`, id])));
          if (!modes.includes(appearance)) notify(`${name} is now your ${modes[0]} theme.`);
        },
      },
    };
  });
  if (!isLocked(stored.policy, "mode"))
    for (const value of ["system", "light", "dark"] as const) {
      const Icon = schemes[value];
      const label = "Color scheme: " + value[0].toUpperCase() + value.slice(1);
      entries.push({
        fields: [
          { text: label, weight: 1 },
          { text: "theme appearance mode", weight: 0.4, hidden: true },
        ],
        pick: {
          label,
          icon: <Icon />,
          hint: mode === value ? "Current" : undefined,
          open: () => write("device", { mode: value }),
        },
      });
    }
  return entries;
}

export function commandPalette(options: Options): Dialog {
  const { projects, current, openThread, openMatch, openProject } = options;
  const now = Date.now();
  const threads = options.threads
    .filter((thread) => isListed(thread) && !thread.archivedAt)
    .sort((a, b) => b.updated - a.updated);
  const names = new Map(projects.map(({ id, name }) => [id, name]));
  const ranks = new Map(threads.map((thread) => [thread.id, rankOf(thread, now)]));

  const branches: Record<string, string> = {};
  const inWorktrees = new Set(threads.flatMap(({ project, worktree }) => (worktree ? project : [])));
  let reading: Promise<unknown> | undefined;
  if (inWorktrees.size)
    // A project whose folder is gone has no branches to find.
    reading = Promise.allSettled(
      projects
        .filter(({ id }) => inWorktrees.has(id))
        .map(async ({ root }) => Object.assign(branches, await callIn(root, "worktreeBranches"))),
    ).then(() => (reading = undefined));

  function threadPick(thread: Thread): Pick {
    const branch = branches[thread.worktree ?? ""];
    return {
      label: titleOf(thread),
      description: [names.get(thread.project), branch].filter(Boolean).join(" · "),
      icon: <MessageSquare />,
      hint: thread.id === current ? "Current" : age(thread.updated),
      open: () => openThread(thread.id),
    };
  }
  function threadEntry(thread: Thread): Entry {
    const { pullRequests = [], issues = [], worktree = "", project } = thread;
    const fields: Field[] = [{ text: titleOf(thread), weight: 1 }];
    for (const pull of pullRequests) {
      fields.push({ text: `#${pull.number} ${pull.title}`, weight: 0.9, label: "Pull request" });
      if (pull.head) fields.push({ text: pull.head, weight: 0.6, label: "Branch" });
    }
    for (const issue of issues)
      fields.push({
        text: `${issue.key ?? "#" + issue.number} ${issue.title}`,
        weight: 0.9,
        label: "Issue",
      });
    if (branches[worktree]) fields.push({ text: branches[worktree], weight: 0.6, label: "Branch" });
    fields.push({ text: names.get(project) ?? "", weight: 0.25, label: "Project" });
    return { fields, rank: ranks.get(thread.id), thread: thread.id, pick: threadPick(thread) };
  }

  const commands = options.commands.map(([label, open, hint, icon]): Entry => ({
    fields: [
      { text: label, weight: 1 },
      { text: hint && !hint.includes("+") ? hint : "", weight: 0.4, hidden: true },
    ],
    pick: { label, open, hint, icon },
  }));
  const recent = threads
    .filter((thread) => !thread.settled && thread.id !== current)
    .slice(0, limits.recent);
  const projectEntries = projects.map((project): Entry => ({
    fields: [
      { text: project.name, weight: 1 },
      { text: project.root, weight: 0.4, label: "Folder" },
    ],
    pick: {
      label: project.name,
      description: project.root,
      icon: <ProjectIcon project={project} />,
      open: () => openProject(project.id),
    },
  }));
  const settings = settingEntries(options);
  const themes = themeEntries(options);

  /** The rows of the last search. The next one reads them at once, so they do not blink. */
  let last: Thread[] = [];
  function picksOf(query: Query, hits: MessageHits) {
    const matching = find(threads.map(threadEntry), query).slice(0, limits.threads);
    const others = matching.length ? limits.others : limits.alone;
    const groups = [
      { section: "Commands", found: find(commands, query).slice(0, others) },
      { section: "Threads", found: matching },
      { section: "Projects", found: find(projectEntries, query).slice(0, others) },
      { section: "Settings", found: find(settings, query).slice(0, others) },
      { section: "Themes", found: find(themes, query).slice(0, others) },
    ].filter(({ found }) => found.length);
    const best = (found: Found[]) => classOf(Math.max(...found.map(({ match }) => match.quality)));
    groups.sort((a, b) => best(b.found) - best(a.found));

    const listed = new Set(matching.map(({ entry }) => entry.thread));
    const score = (thread: Thread) => hits.get(thread.id)!.quality * ranks.get(thread.id)!;
    last = threads
      .filter(({ id }) => hits.has(id) && !listed.has(id))
      .sort((a, b) => score(b) - score(a))
      .slice(0, limits.messages);
    return [
      ...groups.flatMap(({ section, found }) => headed(section, found.map(shownMatch))),
      ...headed(
        "In messages",
        last.map((thread) => {
          const hit = hits.get(thread.id)!;
          return {
            ...threadPick(thread),
            description: hit.excerpt,
            descriptionMatch: hit.spans,
            open: () => openMatch(thread.id, hit),
          };
        }),
      ),
    ];
  }

  let runs = 0;
  return {
    title: "Type a command",
    placeholder: "Search commands, threads, projects and settings",
    headings: true,
    items: [],
    value: options.value,
    pick(text): Picked {
      const run = ++runs;
      const onlyCommands = text.trimStart().startsWith(">");
      const query = parseQuery(onlyCommands ? text.trimStart().slice(1) : text);
      if (!query.words.length)
        return {
          picks: [
            ...headed(
              "Commands",
              commands.map(({ pick }) => pick),
            ),
            ...(onlyCommands ? [] : headed("Recent threads", recent.map(threadPick))),
          ],
        };
      if (onlyCommands) return { picks: headed("Commands", find(commands, query).map(shownMatch)) };

      const hitsIn = (list: Thread[]): MessageHits =>
        new Map(
          list.flatMap((thread) => {
            const hit = searchThread(thread, query);
            return hit ? [[thread.id, hit] as const] : [];
          }),
        );
      const first = { picks: picksOf(query, searchesMessages(query) ? hitsIn(last) : new Map()) };
      const pending = searchThreads(threads, query, () => run === runs).then((hits): Picked => {
        if (!hits) return first;
        const branched = reading?.then(() => (run === runs ? { picks: picksOf(query, hits) } : first));
        return { picks: picksOf(query, hits), pending: branched };
      });
      return { ...first, pending };
    },
  };
}
