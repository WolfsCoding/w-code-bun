import { rm } from "node:fs/promises";

/**
 * Deletes a folder a browser had open. Its helpers let go of files a moment after it ends, and
 * Bun's `rm` takes `maxRetries` but does not try again.
 */
export async function removeFolder(folder: string) {
  for (const end = Date.now() + 5000; ; await Bun.sleep(100))
    try {
      return await rm(folder, { recursive: true, force: true });
    } catch (error) {
      if (Date.now() > end) throw error;
    }
}
