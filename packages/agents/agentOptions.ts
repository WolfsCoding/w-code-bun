// Browser-safe: what an ACP agent lets the user set besides its model and reasoning level.
import type { Model } from "./catalog";

export type OptionValue = string | boolean;
export type AgentOption = {
  id: string;
  name: string;
  description?: string;
  /** What the agent uses when the thread chooses nothing. */
  value: OptionValue;
  /** Absent for one that is on or off. */
  choices?: { value: string; name: string; description?: string }[];
};
/** The choices of a thread by option. One that its agent does not have now is not used. */
export type AgentOptions = Record<string, OptionValue>;

const takes = ({ choices }: AgentOption, value: OptionValue | undefined): value is OptionValue =>
  choices ? choices.some((choice) => choice.value === value) : typeof value === "boolean";
/** What each option of the model is set to in the thread. */
export const shownOptions = (model: Model | undefined, chosen: AgentOptions = {}) =>
  (model?.options ?? []).map((option) => {
    const value = Object.hasOwn(chosen, option.id) ? chosen[option.id] : undefined;
    return { ...option, value: takes(option, value) ? value : option.value };
  });
/** The choices that differ from what the agent uses anyway. */
export function changedOptions(options: AgentOption[], chosen: AgentOptions = {}) {
  return options.flatMap((option) => {
    const value = Object.hasOwn(chosen, option.id) ? chosen[option.id] : undefined;
    return takes(option, value) && value !== option.value ? [{ id: option.id, value }] : [];
  });
}
export function isAgentOptions(value: unknown): value is AgentOptions {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= 100 &&
    entries.every(
      ([, item]) => typeof item === "boolean" || (typeof item === "string" && item.length <= 256),
    )
  );
}
