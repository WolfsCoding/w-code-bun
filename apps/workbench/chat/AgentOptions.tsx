import type { Model } from "../../../packages/agents/catalog";
import { shownOptions, type OptionValue } from "../../../packages/agents/agentOptions";
import type { Thread } from "../../../packages/protocol";
import { Select } from "../ui/Select";

/** What an ACP agent offers besides its reasoning levels, below them in the model picker. */
export function AgentOptions({
  t,
  model,
  patch,
}: {
  t: Thread;
  model: Model | undefined;
  patch: (change: Partial<Thread>) => void;
}) {
  const options = shownOptions(model, t.agentOptions);
  if (!options.length) return null;
  const set = (id: string, value: OptionValue) =>
    patch({ agentOptions: { ...t.agentOptions, [id]: value } });
  return (
    // The arrow keys of the levels above it stay out of here.
    <div
      className="chat-agent-options scroll"
      role="group"
      aria-label="Agent options"
      onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}
    >
      {options.map(({ id, name, description, value, choices }) =>
        choices ? (
          <div key={id} data-tip={description}>
            <small>{name}</small>
            <Select
              label={name}
              value={String(value)}
              options={choices.map((choice) => [choice.value, choice.name] as const)}
              onChange={(value) => set(id, value)}
            />
          </div>
        ) : (
          <label key={id} data-tip={description}>
            <input
              type="checkbox"
              checked={value === true}
              onChange={(e) => set(id, e.target.checked)}
            />
            {name}
          </label>
        ),
      )}
    </div>
  );
}
