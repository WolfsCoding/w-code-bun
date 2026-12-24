// Browser-safe: what a model offers next to its reasoning levels, and what a run takes of it.
import type { Model } from "./catalog";

/** A speed above the model's normal one. Codex calls it a service tier. */
export type Speed = { id: string; name: string; description?: string };
/** The ID Codex gives its normal speed. Claude has no name for it. */
export const STANDARD = "default";
export const SPEED = /^[\w-]{1,40}$/;

/** The speeds to choose from. Empty when there is only one. */
export const speedsOf = (model: Model | undefined): Speed[] =>
  model?.speeds?.length ? [{ id: STANDARD, name: "Standard" }, ...model.speeds] : [];

/** The speed the thread runs at: its own when the model has it, else the one the CLI is set to. */
export function threadSpeed(model: Model | undefined, speed: string | undefined) {
  const speeds = speedsOf(model);
  return (
    speeds.find(({ id }) => id === speed) ?? speeds.find(({ id }) => id === model?.speed) ?? speeds[0]
  );
}

type Chosen = { speed?: string };
/** The choices of a thread without those that this model does not have. */
export const optionsFor = (model: Model | undefined, { speed }: Chosen): Chosen => ({
  speed: speedsOf(model).some(({ id }) => id === speed) ? speed : undefined,
});
