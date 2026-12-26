import type { Message, Project, State, Thread } from "@w-code/contracts";
import { branchOf, commitsOf, newestKnown, packCheckout, unpackCheckout } from "@w-code/workspace/pack";
import type { WorktreeOptions } from "@w-code/workspace/worktrees";
import type { MoveOffer, MovePlace, MoveReceipt, MoveThread } from "./types";

type Store = {
  read: () => State;
  write: (state: State, loaded: string[]) => void;
  open: () => Project[];
  /** A thread with all its tool calls. */
  whole: (thread: Thread) => Thread;
};
type Deps = {
  store: Store;
  /** The pages get a project's threads again. */
  reload: (project: string) => void;
  running: (thread: string) => boolean;
  rootOf: (thread: Thread) => string | undefined;
  /** The project for threads without one. */
  scratch: () => Promise<Project>;
  /** Makes a folder for a thread that belongs to no project. */
  ownFolder: (project: Project, thread: Pick<Thread, "id" | "title">) => string | undefined;
  worktreeOptions: (project: Project) => WorktreeOptions;
  /** Calls a method of another machine, in its owner's name. */
  ask: (machine: string, method: string, args: unknown[]) => Promise<unknown>;
  label: (machine: string) => string;
};

// The provider session is on this machine. The other one gets the conversation with the next message.
const travels = [
  "title",
  "provider",
  "model",
  "effort",
  "access",
  "createdAt",
  "updated",
  "messages",
  "issues",
  "pullRequests",
] as const satisfies (keyof Thread)[];

function received(id: string, project: string, worktree: string | undefined, sent: Partial<Thread>) {
  const { title, provider, access, messages } = sent;
  const isMessage = (message: Message) =>
    ["user", "assistant", "error"].includes(message?.role) && typeof message.text === "string";
  if (
    typeof title !== "string" ||
    (provider !== "codex" && provider !== "claude") ||
    typeof access !== "string" ||
    !Array.isArray(messages) ||
    !messages.every(isMessage)
  )
    throw Error("Invalid thread");
  const kept = Object.fromEntries(
    travels.flatMap((key) => (sent[key] === undefined ? [] : [[key, sent[key]]])),
  );
  return {
    model: "",
    updated: Date.now(),
    ...kept,
    id,
    project,
    ...(worktree ? { worktree } : {}),
    settled: false,
    pinned: false,
    unread: true,
    tabs: [],
    active: "",
    draft: "",
  } as unknown as Thread;
}

/** Moves threads to other machines and takes them from there. */
export function threadMoves({ store, reload, running, rootOf, ...deps }: Deps) {
  const leaving = new Set<string>();
  const arriving = new Map<string, Promise<MoveReceipt>>();

  function find(id: string) {
    const thread = store.read().threads.find((thread) => thread.id === id);
    if (!thread) throw Error("This thread is not saved here.");
    return thread;
  }
  async function pick({ commits, name }: MoveOffer): Promise<{ project: Project; have?: string }> {
    if (!commits) return { project: await deps.scratch() };
    if (!Array.isArray(commits) || commits.length > 5000) throw Error("Invalid move");
    const found = await Promise.all(
      store.open().map(async (project) => ({ project, at: await newestKnown(project.root, commits) })),
    );
    const known = found.filter(({ at }) => at >= 0);
    // Of two clones with the same commits, the one with the same name.
    const [best] = known.sort(
      (a, b) => a.at - b.at || Number(b.project.name === name) - Number(a.project.name === name),
    );
    if (!best)
      throw Error(
        "That machine has no project with these commits. Clone or open the project there first.",
      );
    return { project: best.project, have: commits[best.at] };
  }
  async function take(move: MoveThread): Promise<MoveReceipt> {
    const { id, thread, checkout } = move;
    const project = store.open().find((project) => project.id === move.project);
    if (!project) throw Error("Unknown project");
    // Read first, so that a thread that cannot be saved leaves no worktree.
    received(id, project.id, undefined, thread);
    const at =
      checkout &&
      (await unpackCheckout(
        project.root,
        { ...checkout, pack: Uint8Array.fromBase64(checkout.pack) },
        deps.worktreeOptions(project),
      ));
    const state = store.read();
    const folder = at?.root ?? deps.ownFolder(project, { id, title: thread.title ?? "" });
    const arrived = received(id, project.id, folder, thread);
    store.write({ ...state, threads: [arrived, ...state.threads] }, [project.id]);
    reload(project.id);
    return { project: project.name, branch: at?.branch };
  }

  return {
    /** Whether the thread goes on elsewhere, or is about to. */
    isGone: (id: string) =>
      leaving.has(id) || !!store.read().threads.find((it) => it.id === id)?.movedTo,
    methods: {
      async moveThread(id: string, machine: string) {
        const thread = find(id);
        if (thread.movedTo) throw Error("This thread already moved to " + thread.movedTo.label + ".");
        if (running(id)) throw Error("Stop this thread before moving it.");
        if (leaving.has(id)) throw Error("This thread is already moving.");
        const root = rootOf(thread);
        if (!root) throw Error("Unknown project");
        if (Object.keys(store.read().recovery?.[root] ?? {}).length)
          throw Error("Save your open files first. Unsaved text would stay here.");
        leaving.add(id);
        try {
          const commits = await commitsOf(root);
          const name = store.open().find((project) => project.id === thread.project)?.name ?? "";
          const offer: MoveOffer = { commits, name };
          const place = (await deps.ask(machine, "offerThread", [offer])) as MovePlace;
          const packed = commits && (await packCheckout(root, String(place.have)));
          const checkout = packed && {
            branch: packed.branch,
            work: packed.work,
            pack: packed.pack.toBase64(),
          };
          const whole = store.whole(thread);
          const sent = Object.fromEntries(
            travels.flatMap((key) => (whole[key] === undefined ? [] : [[key, whole[key]]])),
          );
          // An answer that got lost must not leave two copies, so the same work has the same id.
          const content = JSON.stringify([id, sent, packed?.work]);
          const move: MoveThread = {
            id: "moved-" + new Bun.CryptoHasher("sha256").update(content).digest("hex").slice(0, 32),
            project: place.project,
            thread: sent,
            checkout,
          };
          const receipt = (await deps.ask(machine, "receiveThread", [move])) as MoveReceipt;
          const movedTo: Thread["movedTo"] = {
            label: deps.label(machine),
            project: receipt.project,
            ...(receipt.branch ? { branch: receipt.branch } : {}),
            ...(packed?.left.length ? { left: packed.left } : {}),
          };
          const state = store.read();
          const threads = state.threads.map((it) => (it.id === id ? { ...it, movedTo } : it));
          store.write({ ...state, threads }, [thread.project]);
          reload(thread.project);
          return movedTo;
        } finally {
          leaving.delete(id);
        }
      },
      async offerThread(offer: MoveOffer): Promise<MovePlace> {
        const { project, have } = await pick(offer);
        return { project: project.id, have };
      },
      async receiveThread(move: MoveThread): Promise<MoveReceipt> {
        if (!/^moved-[0-9a-f]{32}$/.test(move?.id)) throw Error("Invalid move");
        const here = store.read().threads.find((thread) => thread.id === move.id);
        if (here) {
          const project = store.open().find((project) => project.id === here.project);
          return {
            project: project?.name ?? "",
            branch: here.worktree && (await branchOf(here.worktree)),
          };
        }
        let arrival = arriving.get(move.id);
        if (!arrival) {
          arrival = take(move).finally(() => arriving.delete(move.id));
          arriving.set(move.id, arrival);
        }
        return arrival;
      },
    },
  };
}
