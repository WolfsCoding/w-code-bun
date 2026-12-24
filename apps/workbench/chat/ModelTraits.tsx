import { Workflow, Zap } from "lucide-react";
import type { Model } from "../../../packages/agents/catalog";
import { optionsFor, speedsOf, STANDARD, threadSpeed } from "../../../packages/agents/modelOptions";
import type { Thread } from "../../../packages/protocol";

type Props = { t: Thread; model: Model | undefined; patch: (change: Partial<Thread>) => void };

function Bolt({ speed }: { speed: string }) {
  return (
    <span className="chat-bolt" aria-hidden="true">
      <Zap fill="currentColor" />
      {speed === "ultrafast" && <Zap fill="currentColor" />}
    </span>
  );
}

/** What the model button shows after the reasoning level. */
export function TraitIcons({ t, model }: Omit<Props, "patch">) {
  const speed = threadSpeed(model, t.speed);
  return (
    <>
      {speed && speed.id !== STANDARD && (
        <span role="img" aria-label={speed.name + " mode on"}>
          <Bolt speed={speed.id} />
        </span>
      )}
      {optionsFor(model, t).ultracode && (
        <span role="img" aria-label="Ultracode on">
          <Workflow className="chat-ultracode" aria-hidden="true" />
        </span>
      )}
    </>
  );
}

/** T3 Code's SpeedControl in the footer of the model picker. */
export function SpeedControl({ t, model, patch }: Props) {
  const speeds = speedsOf(model);
  if (!speeds.length) return null;
  const current = threadSpeed(model, t.speed);
  return (
    <div
      className="chat-model-segments"
      role="radiogroup"
      aria-label="Speed"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        const items = [...e.currentTarget.querySelectorAll("button")];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        items[(at + step + items.length) % items.length].focus();
      }}
    >
      {speeds.map((speed) => (
        <button
          key={speed.id}
          role="radio"
          aria-checked={speed.id === current?.id}
          tabIndex={speed.id === current?.id ? 0 : -1}
          data-tip={speed.description}
          onClick={() => patch({ speed: speed.id })}
        >
          {speed.id !== STANDARD && <Bolt speed={speed.id} />}
          {speed.name}
        </button>
      ))}
    </div>
  );
}

/** T3 Code's UltracodeControl, held to the mode that lets its agents work. */
export function UltracodeControl({ t, model, patch }: Props) {
  if (!model?.ultracode) return null;
  const allowed = t.access === "full-access";
  const on = !!optionsFor(model, t).ultracode;
  return (
    <div className="chat-model-segments">
      <button
        aria-pressed={on}
        // A disabled button shows no tooltip, so this one only ignores the press.
        aria-disabled={!allowed || undefined}
        data-tip={
          allowed
            ? "Claude plans the work as workflows of many agents. Uses up your limits much sooner."
            : "Ultracode needs Full access."
        }
        onClick={() => allowed && patch({ ultracode: !on })}
      >
        <Workflow aria-hidden="true" />
        Ultracode
      </button>
    </div>
  );
}
