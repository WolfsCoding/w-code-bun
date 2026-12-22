import { useEffect, useState } from "react";
import type { Attachment } from "../../../packages/protocol";
import { useWorkspace } from "../workspace";

export type Preferences = {
  chatFontSize: number;
  openAtLastMessage: boolean;
  sendShortcut: "enter" | "mod-enter" | "mod-enter-multiline";
};
export function shouldSend(
  shortcut: Preferences["sendShortcut"] = "enter",
  text: string,
  modifier: boolean,
) {
  return (
    modifier || shortcut === "enter" || (shortcut === "mod-enter-multiline" && !text.includes("\n"))
  );
}
export function checkAttachments(files: Attachment[]) {
  if (files.length > 12 || files.filter((f) => f.image).length > 4)
    throw Error("Choose up to 12 files, including up to four images.");
  if (files.reduce((size, f) => size + (f.image?.length ?? 0) + (f.text?.length ?? 0), 0) > 6000000)
    throw Error("Attachments exceed 6 MB.");
  return files;
}
export async function readAttachment(file: File): Promise<Attachment> {
  if (!file.size || file.size > 2 * 1024 * 1024) throw Error("Attach non-empty files up to 2 MiB each.");
  if (/^image\/(jpeg|png|gif|webp)$/.test(file.type)) {
    const image = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    return { name: file.name, image };
  }
  const bytes = await file.arrayBuffer();
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw Error();
    return { name: file.name, text };
  } catch {
    throw Error("Attach UTF-8 text or PNG, JPEG, GIF and WebP images.");
  }
}

const commands = [
  ["plan", "Toggle read-only planning"],
  ["model", "Switch response model"],
  ["attach", "Attach files"],
  ["actions", "Browse thread actions"],
  ["permissions", "Choose access"],
  ["fork", "Fork thread with context"],
];
export type Suggestion = { name: string; path?: string; hint?: string; directory?: boolean };

export function useSuggestions(token: string, tabs: string[]) {
  const ws = useWorkspace();
  const [items, set] = useState<Suggestion[]>([]);
  const kind = token[0];
  const query = token.slice(1).toLowerCase();
  const directory = token.slice(1, token.lastIndexOf("/") + 1).replace(/\/$/, "");
  useEffect(() => {
    let active = true;
    set([]);
    if (kind === "@") {
      ws.call("list", directory)
        .then((files) => {
          const paths = new Map<string, Suggestion>(
            tabs.map((path) => [path, { name: path, path, hint: "Open" }]),
          );
          for (const entry of files)
            if (!paths.has(entry.path))
              paths.set(entry.path, { ...entry, name: entry.path + (entry.directory ? "/" : "") });
          if (active) set([...paths.values()]);
        })
        .catch(() => {});
    }
    if (kind === "$") {
      Promise.all(
        [".agents/skills", ".claude/skills"].map((dir) => ws.call("list", dir).catch(() => [])),
      ).then((groups) => {
        if (active)
          set(
            groups
              .flat()
              .filter((entry) => entry.directory)
              .map((entry) => ({ name: entry.name, path: entry.path + "/SKILL.md", hint: "Project" })),
          );
      });
    }
    return () => {
      active = false;
    };
  }, [kind, directory, tabs]);
  const list: Suggestion[] = kind === "/" ? commands.map(([name, hint]) => ({ name, hint })) : items;
  return list.filter((item) => item.name.toLowerCase().includes(query)).slice(0, 40);
}
