import { buildArgs as claude } from "../claude";
import { buildArgs as codex } from "../codex";
import type { RunInput } from "../index";

export const buildArgs = (input: RunInput, platform?: NodeJS.Platform) =>
  input.provider === "codex" ? codex(input, platform) : claude(input);
