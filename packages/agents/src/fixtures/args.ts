import { buildArgs as claude } from "../claude";
import { buildArgs as codex } from "../codex";
import type { RunInput } from "..";

export const buildArgs = (input: RunInput) =>
  input.provider === "codex" ? codex(input) : claude(input);
