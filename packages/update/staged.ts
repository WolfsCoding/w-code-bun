import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { StagedUpdate } from ".";

const recordOf = (folder: string) => join(folder, "self-extraction", ".electrobun-prepared-update.json");

/**
 * What Electrobun 2.0.8 unpacked and would install. Its record names a recipe by digest, and the
 * recipe holds the digest of the whole archive and of each file, which Electrobun compares with
 * the unpacked files before it swaps them in. It checks no signature, so the digest found here
 * has to match a signed one.
 */
export function readStaged(folder: string): StagedUpdate | undefined {
  try {
    const record = JSON.parse(readFileSync(recordOf(folder), "utf8"));
    const text = readFileSync(record.recipe_path);
    if (createHash("sha256").update(text).digest("hex") !== record.recipe_sha256) return;
    const recipe = JSON.parse(text.toString());
    return {
      version: record.version,
      hash: record.hash,
      tarSha256: recipe.archive_sha256,
      tarSize: recipe.archive_size,
    };
  } catch {
    return;
  }
}

/**
 * Forgets a staged update, so it is never installed and the next download starts again. Electrobun
 * would compare that download with the recipe of the refused one, so the recipe goes too.
 */
export function discardStaged(folder: string) {
  const record = recordOf(folder);
  let hash = "";
  try {
    hash = String(JSON.parse(readFileSync(record, "utf8")).hash);
  } catch {}
  rmSync(record, { force: true });
  if (!/^\w+$/.test(hash)) return;
  rmSync(join(folder, "self-extraction", hash + ".recipe.json"), { force: true });
  rmSync(join(folder, "app.prepared-" + hash), { recursive: true, force: true });
}
