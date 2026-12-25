import type { ToolStep } from "@w-code/agents/activity";
import { linkOf, pullRef } from "@w-code/pulls/model";
import { pullsCreatedBy } from "@w-code/pulls/created";
import type { PullProvider } from "@w-code/pulls/provider";
import type { ThreadEdits } from "../threads/threadEdits";
import { linked } from "./pullTools";

const shells = ["Command", "Bash", "PowerShell"];

/** Links a pull request that an agent opened from a shell, as create_pull_request would. */
export function pullLinker(pulls: (root: string) => Promise<PullProvider>, edits: ThreadEdits) {
  return (thread: string, root: string, step: ToolStep, before?: ToolStep) => {
    const settledBefore = before && before.status !== "running";
    if (step.status === "running" || settledBefore || !shells.includes(step.name)) return;
    for (const created of pullsCreatedBy(step.detail ?? "", step.output ?? ""))
      void (async () => {
        const link = await pulls(root)
          .then((service) => service.detail(pullRef(created)))
          .then(linkOf)
          .catch(() => ({
            ...created,
            title: `Pull request #${created.number}`,
            state: "open" as const,
            draft: false,
          }));
        await edits.edit(thread, (item) => linked(item, [link]));
      })().catch((error) => console.error("Could not link a pull request a command opened.", error));
  };
}
