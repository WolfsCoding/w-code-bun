import { RangeSet } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { mentionPattern, readMention, type Mention } from "../../../packages/protocol/mentions";
import { openQuote, quoteTip } from "./reply/quotes";

class Chip extends WidgetType {
  constructor(
    readonly label: string,
    readonly mention: Mention,
    readonly source: string,
  ) {
    super();
  }
  eq(other: Chip) {
    return other.source === this.source;
  }
  toDOM() {
    const { mention } = this;
    const node = document.createElement("span");
    node.className = "chat-mention";
    node.dataset.kind = mention.kind;
    node.textContent = this.label;
    if (mention.kind === "quote") {
      node.dataset.tip = quoteTip(mention);
      node.onmousedown = (e) => e.preventDefault();
      node.onclick = () => openQuote(node, mention);
    }
    return node;
  }
  ignoreEvent() {
    return this.mention.kind === "quote";
  }
}

const matcher = new MatchDecorator({
  regexp: mentionPattern(),
  decorate(add, from, to, match) {
    const found = readMention(match);
    if (found)
      add(from, to, Decoration.replace({ widget: new Chip(found.label, found.mention, match[0]) }));
  },
});

/** Shows each mention as a chip that the cursor, selection and Backspace treat as one character. */
export const mentionChips = ViewPlugin.fromClass(
  class {
    chips: DecorationSet;
    constructor(view: EditorView) {
      this.chips = matcher.createDeco(view);
    }
    update(update: ViewUpdate) {
      this.chips = matcher.updateDeco(update, this.chips);
    }
  },
  {
    decorations: (plugin) => plugin.chips,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.chips ?? RangeSet.empty),
  },
);
