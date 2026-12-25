import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileName } from "@w-code/host/threads/attachments";
import { guestFileLimits as limits } from "./guestLimits";
import { Refused } from "./store";
import type { GuestFile } from "./types";

const megabytes = (bytes: number) => bytes / 1024 / 1024 + " MB";

/** Reads a guest's message with its files, and no more of it than one may hold. */
export async function guestForm(request: Request) {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += (part as Uint8Array).length;
    // The rest is the text and what a form writes around its fields.
    if (size > limits.message + 100_000)
      throw new Refused(403, `Attach up to ${megabytes(limits.message)} to one message.`);
    parts.push(part as Uint8Array);
  }
  const type = request.headers.get("content-type") ?? "";
  const form = await new Response(Buffer.concat(parts), {
    headers: { "content-type": type },
  }).formData();
  const files = form.getAll("file").filter((entry) => entry instanceof File);
  if (files.length > limits.count)
    throw new Refused(403, `Attach up to ${limits.count} files to one message.`);
  if (files.reduce((sum, file) => sum + file.size, 0) > limits.message)
    throw new Refused(403, `Attach up to ${megabytes(limits.message)} to one message.`);
  return {
    text: form.get("text"),
    files: await Promise.all(
      files.map(async ({ name, size }, i) => ({
        // Characters that turn the writing direction around can hide what kind of file this is.
        name: fileName(name.replace(/\p{Cf}/gu, "")) || "file",
        size,
        bytes: new Uint8Array(await files[i].arrayBuffer()),
      })),
    ),
  };
}

/** What guests sent along and the owner did not take yet. The names are ours and say nothing. */
export function guestFiles(folder: string) {
  const pathOf = (id: string) => join(folder, id);
  return {
    /** Runs in one go with saving the message, so `keep` never sees a file nothing names yet. */
    write(files: { name: string; size: number; bytes: Uint8Array }[]): GuestFile[] {
      if (files.length) mkdirSync(folder, { recursive: true, mode: 0o700 });
      return files.map(({ name, size, bytes }) => {
        const id = crypto.randomUUID();
        writeFileSync(pathOf(id), bytes, { mode: 0o600, flag: "wx" });
        return { id, name, size };
      });
    },
    read: (id: string) => readFileSync(pathOf(id)),
    /** Deletes every file but these. */
    keep(ids: Set<string>) {
      let found: string[];
      try {
        found = readdirSync(folder);
      } catch {
        return; // No guest sent anything in this profile yet.
      }
      for (const id of found) if (!ids.has(id)) rmSync(pathOf(id), { force: true });
    },
  };
}
