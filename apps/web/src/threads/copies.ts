import type { Thread } from "@w-code/contracts";

export const threadLink = (id: string) => "w-code://thread/" + id;
/** The thread a link names, or undefined when it is another kind of link. */
export const linkedThread = (link: string) => /^w-code:\/\/thread\/([\w-]+)\/?$/i.exec(link)?.[1];

export type Copy = { label: string; text: string };

/** What can be copied of a thread besides its link. */
export const copiesOf = ({ id }: Thread, at: { root?: string; branch?: string }): Copy[] => [
  { label: "Thread ID", text: id },
  ...(at.branch ? [{ label: "Branch", text: at.branch }] : []),
  ...(at.root ? [{ label: "Path", text: at.root }] : []),
];
export const copyAction = ({ label }: Pick<Copy, "label">) =>
  "Copy " + label[0].toLowerCase() + label.slice(1);
