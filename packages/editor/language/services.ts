import { languageOf } from "../languages";
import type { LanguageService } from "./protocol";

/** An HTTP endpoint that answers a POST of `[root, SourceRequest]` with a SourceReply. */
export type ProjectFiles = { url: string; headers: Record<string, string> };

let files: ProjectFiles | undefined;
/** Lets the services read the files of a workspace. Without it they only see open files. */
export function serveProjectFiles(source: ProjectFiles | undefined) {
  files = source;
}
export const projectFiles = () => files;

const services = new Map<string, LanguageService>();
/** A later registration replaces the service of the ids it names. Returns its removal. */
export function registerService(languages: string[], service: LanguageService) {
  for (const id of languages) services.set(id, service);
  return () => {
    for (const id of languages) if (services.get(id) === service) services.delete(id);
  };
}
// Large files stay plain text for every service.
export function serviceOf(path: string, text: string) {
  const language = languageOf(path);
  return language && text.length <= 200_000 ? services.get(language.id) : undefined;
}

const listeners = new Set<() => void>();
/** Runs when files of a workspace may have changed, on disk or in another editor. */
export function onProjectChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export function projectChanged() {
  for (const notify of listeners) notify();
}
let epoch = 0;
/** Counts the times the workbench reported that files may have changed on disk. */
export const filesEpoch = () => epoch;
/** Call after a save, an agent's turn or anything else that writes files outside the editor. */
export function projectFilesChanged() {
  epoch++;
  projectChanged();
}
