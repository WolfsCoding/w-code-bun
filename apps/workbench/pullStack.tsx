import { useState } from "react";
import { Check, ChevronDown, Layers, RefreshCw } from "lucide-react";
import type { PullDetail, StackHead, StackLayer } from "../../packages/pulls/model";
import { ConfirmDialog, type Confirmation } from "./dialogs";
import type { Act } from "./pullActions";
import { Glyph, Menu } from "./pullControls";
import type { PullProps } from "./pulls";

export const headsOf = (layers: StackLayer[]): StackHead[] =>
  layers.flatMap(({ number, sha }) => (sha ? { number, sha } : []));
export const listed = (layers: StackLayer[]) =>
  layers.map(({ number, title }) => `#${number} ${title}`).join("\n");

/** Where the pull request sits in its stack, and the way to the others. */
export function StackMenu({
  item,
  act,
  choose,
}: { item: PullDetail; act: Act } & Pick<PullProps, "choose">) {
  const [dialog, ask] = useState<Confirmation>();
  const { stack, repository, number, service } = item;
  if (stack === null)
    return (
      <small className="pr-blocked">
        Could not check whether this belongs to a stack. Refresh before you merge it.
      </small>
    );
  if (!stack) return null;
  const { layers, base } = stack;
  const position = layers.findIndex((layer) => layer.number === number) + 1;
  const open = layers.filter((layer) => layer.state !== "merged");
  const rebase = () =>
    ask({
      title: `Rebase ${open.length} pull requests onto ${base}?`,
      description: `${listed(open)}\n\nIn this order, each branch is rebased onto the one before it and replaced on ${service}. This rewrites their history and can start checks again. The files in your checkout stay as they are. When one conflicts, those before it stay rebased.`,
      confirmLabel: "Rebase stack",
      onConfirm: () => act({ kind: "rebaseStack", stack: stack.number, heads: headsOf(open) }),
    });
  return (
    <div className="pr-line pr-stack">
      <Menu
        title="Stack"
        button={
          <>
            <Layers />
            Layer {position} of {layers.length} in stack
            <ChevronDown />
          </>
        }
      >
        {layers.toReversed().map((layer) => (
          <button
            className="item"
            key={layer.number}
            aria-current={layer.number === number}
            onClick={() => choose({ repository, number: layer.number })}
          >
            <Glyph item={layer} />
            <span className="clip">
              #{layer.number} {layer.title}
            </span>
            {layer.number === number && (
              <small>
                <Check />
              </small>
            )}
          </button>
        ))}
        <div className="pr-caption">Merges into {base}</div>
        {item.can.includes("rebaseStack") && (
          <button className="item" onClick={rebase}>
            <RefreshCw />
            Rebase stack…
          </button>
        )}
      </Menu>
      {dialog && <ConfirmDialog dialog={dialog} close={() => ask(undefined)} />}
    </div>
  );
}
