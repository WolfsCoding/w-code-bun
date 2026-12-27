// Example tasks and empty-state copy adapted from T3 Code's scheduled task templates.
import { Clock, FlaskConical, GitBranch, Inbox, MessageSquare, Package } from "@w-code/icons";

export const examples = [
  {
    icon: Package,
    badge: "Daily at 02:00",
    title: "Nightly dependency check",
    prompt: "Update outdated dependencies and open a PR if tests pass.",
    schedule: { kind: "daily", time: { hour: 2, minute: 0 } },
  },
  {
    icon: Inbox,
    badge: "Weekdays at 09:30",
    title: "Triage new issues",
    prompt: "Label and summarize issues opened since yesterday.",
    schedule: { kind: "weekly", time: { hour: 9, minute: 30 } },
  },
  {
    icon: FlaskConical,
    badge: "Every 6 hours",
    title: "Watch flaky tests",
    prompt: "Rerun the flaky suite and report tests that failed twice.",
    schedule: { kind: "interval", every: "360" },
  },
] as const;
export const hints = [
  {
    icon: Clock,
    title: "On schedule",
    description: "The task starts at its time as long as the environment is running.",
  },
  {
    icon: GitBranch,
    title: "In its workspace",
    description: "A project checkout or a fresh worktree, with the model you chose.",
  },
  {
    icon: MessageSquare,
    title: "As a thread",
    description: "It lands in the sidebar as a thread, like any other run.",
  },
];
