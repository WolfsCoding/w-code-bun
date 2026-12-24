import { useEffect, useRef } from "react";
import type { Info, Project, Thread } from "../../../packages/protocol";
import { call } from "../app/api";
import type { Confirmation } from "../ui/dialogs";
import { linkedThread } from "./copies";
import { linkedModel, linkedProvider, readPromptLink, type PromptLink } from "./promptLinks";

/**
 * Opens the prompt links the desktop app received. Each becomes the draft of a new thread, so it
 * overwrites nothing, and only the user sends it.
 */
export function usePromptLinks(input: {
  info: Info;
  projects: Project[];
  threads: Thread[];
  draft: (project: string, thread: Partial<Thread>) => Thread | undefined;
  /** Shows the thread a copied link names. */
  openThread: (id: string) => void;
  /** Asks where to clone a repository, and moves the draft of `thread` there. */
  clone: (url: string, thread: string) => void;
  show: (question: Confirmation) => void;
  notify: (message: string) => void;
  report: (error: unknown) => void;
}) {
  const latest = useRef(input);
  latest.current = input;
  async function place(link: PromptLink) {
    const { info, show } = latest.current;
    const { scratch } = info;
    const provider = linkedProvider(link);
    const models = provider && info.providers[provider] ? await call("models", provider) : [];
    const { choice, note } = linkedModel(
      link,
      info.providers,
      provider && models.length ? { [provider]: models } : {},
    );
    const open = (project: string) => {
      const thread = latest.current.draft(project, { draft: link.text, ...choice });
      latest.current.notify(
        "Prompt added from a link. Read it before you send." + (note ? " " + note : ""),
      );
      return thread;
    };
    if (!link.repository) return void (scratch && open(scratch));
    const repositories = await call("projectRepositories");
    const wanted = link.repository.toLowerCase();
    const { projects, threads } = latest.current;
    const used = ({ id }: Project) =>
      Math.max(0, ...threads.filter((thread) => thread.project === id).map((thread) => thread.updated));
    const [project] = projects
      .filter(({ id }) => repositories[id]?.toLowerCase() === wanted)
      .sort((a, b) => used(b) - used(a));
    if (project) return void open(project.id);
    if (!scratch) return;
    show({
      title: "You don't have " + link.repository,
      description: "Clone it to work on it here, or start without a project.",
      confirmLabel: "Clone " + link.repository,
      onConfirm() {
        const thread = open(scratch);
        if (thread) latest.current.clone(`https://github.com/${link.repository}.git`, thread.id);
      },
      secondary: ["Use without project", () => void open(scratch)],
    });
  }
  async function receive(raw: string) {
    const thread = linkedThread(raw);
    if (thread) return latest.current.openThread(thread);
    const link = readPromptLink(raw);
    if (!link.hidden) return place(link);
    const removed = link.hidden === 1 ? "1 hidden character" : link.hidden + " hidden characters";
    latest.current.show({
      title: "This prompt had hidden characters, it may be malicious",
      description: `W Code removed ${removed}. Read the prompt before you send it.`,
      confirmLabel: "Add prompt",
      onConfirm: () => void place(link).catch(latest.current.report),
    });
  }
  useEffect(() => {
    // They belong to the computer they were opened on.
    if (latest.current.info.remote?.device) return;
    const take = async () => {
      for (const link of await call("takePromptLinks"))
        await receive(link).catch((error) => latest.current.report(error));
    };
    const taken = () => void take().catch((error) => latest.current.report(error));
    taken();
    window.addEventListener("prompt-link", taken);
    return () => window.removeEventListener("prompt-link", taken);
  }, []);
}
