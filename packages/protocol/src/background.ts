import type { BackgroundCommand } from "@w-code/agents";

/** The commands the agent of a thread left running. */
export type LeftCommands = {
  thread: string;
  commands: (BackgroundCommand & {
    /** The agent goes on in the same turn once it ended. */
    waiting?: true;
    /** Only the user can end it, such as a sign-in. */
    needsUser?: true;
  })[];
};

/** What the host answers a turn that another process would have to run. */
export const wouldEndCommands =
  "The agent still has commands running, and this change of model, settings or session would end them. Wait for them, or stop them above the message box, and send the message again.";
