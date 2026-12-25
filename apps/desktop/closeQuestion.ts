const some = (count: number, one: string) => (count === 1 ? "1 " + one : `${count} ${one}s`);

/** What to ask before a close that ends running work. Nothing when none runs. */
export function closeQuestion(agents: number, terminals: number) {
  if (!agents && !terminals) return;
  const work = [agents && some(agents, "agent"), terminals && some(terminals, "terminal")];
  const [are, them] = agents + terminals === 1 ? ["is", "it"] : ["are", "them"];
  return {
    type: "warning" as const,
    title: "W Code Bun",
    message: "Close W Code Bun?",
    detail: `${work.filter(Boolean).join(" and ")} ${are} still running. Closing the window stops ${them}.`,
    buttons: ["Cancel", "Close"],
    defaultId: 0,
    cancelId: 0,
  };
}
