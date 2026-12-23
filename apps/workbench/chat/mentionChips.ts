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
import { mentionPattern, readMention } from "../../../packages/protocol/mentions";

class Chip extends WidgetType {
  constructor(
    readonly label: string,
    readonly kind: string,
  ) {
    super();
  }
  eq(other: Chip) {
    return other.label === this.label && other.kind === this.kind;
  }
  toDOM() {
    const node = document.createElement("span");
    node.className = "chat-mention";
    node.dataset.kind = this.kind;
    node.textContent = this.label;
    return node;
  }
  ignoreEvent() {
    return false;
  }
}

const matcher = new MatchDecorator({
  regexp: mentionPattern(),
  decorate(add, from, to, match) {
    const found = readMention(match);
    if (found)
      add(from, to, Decoration.replace({ widget: new Chip(found.label, found.mention.kind) }));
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
