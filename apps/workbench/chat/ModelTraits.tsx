import { Check, Workflow, Zap } from "lucide-react";
import type { Model } from "../../../packages/agents/catalog";
import {
  optionsFor,
  speedsOf,
  STANDARD,
  threadSpeed,
  windowsOf,
} from "../../../packages/agents/modelOptions";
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

/** What the model button shows after the reasoning level. `id` is the model the thread runs. */
export function TraitIcons({ t, model, id }: Omit<Props, "patch"> & { id: string }) {
  const speed = threadSpeed(model, t.speed);
  const window = windowsOf(id).find((window) => window.id === id);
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
      {window && <span className="chat-effort">{window.name}</span>}
    </>
  );
}

/** The sizes of the context window, below the reasoning levels. The arrow keys go through both. */
export function WindowControl({ id, patch }: { id: string } & Pick<Props, "patch">) {
  const windows = windowsOf(id);
  if (!windows.length) return null;
  return (
    <div className="chat-model-levels chat-model-windows" role="radiogroup" aria-label="Context window">
      <small aria-hidden="true">Context window</small>
      {windows.map((window) => (
        <button
          key={window.id}
          role="radio"
          aria-checked={window.id === id}
          tabIndex={window.id === id ? 0 : -1}
          data-tip={window.id.endsWith("]") ? "Some plans need usage credits for it" : undefined}
          onClick={() => patch({ model: window.id })}
        >
          <span className="clip fill">{window.name}</span>
          {window.id === id && <Check aria-hidden="true" />}
        </button>
      ))}
    </div>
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
