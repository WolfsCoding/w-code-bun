import type { Thread } from "../../../../packages/protocol";
import { changeDraft, draftOf } from "./drafts";
import type { Phone } from "./phone";

/** What a new thread is about: the project, and what it is linked to from its start. */
export type About = Pick<Thread, "project" | "pullRequests" | "issues">;

/** Where the text of a new thread is kept. One about something has a draft of its own. */
export function newDraft(host: string, about?: About) {
  const [link] = about?.pullRequests ?? about?.issues ?? [];
  return "new/" + host + (link ? "#" + link.url : "");
}
/** Opens the screen of a new thread, whose message starts with `text`. */
export function startAbout(phone: Phone, host: string, about: About, text: string) {
  const draft = newDraft(host, about);
  if (!draftOf(draft).text) changeDraft(draft, { text });
  phone.go({ name: "new", host, about });
}
