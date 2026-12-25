import { positionBounds } from "./source";
import type { FindSession } from "./search";

// W Code constructs its first view zone at the collapsed Find height, even
// for Ctrl+H. The extra Replace row is measured after revealing the widget.
const initialHeight = 33;

// The textarea owns scrolling and hit testing. Exchange some of its trailing
// blank space for a scrollable gap above line one, keeping its outer size fixed.
export class FindSpace {
  height = 0;
  private inset = 0;
  constructor(private readonly session: FindSession) {}

  layout(node: HTMLTextAreaElement, widget: HTMLElement | null, starts: number[], seeded: boolean) {
    const bar = widget?.getBoundingClientRect();
    this.height = bar ? Math.ceil(bar.height) : 0;
    if (!bar || this.session.opened) return 0;
    // Closing destroys the initial zone. Reopens, match navigation, and
    // changes to the widget height all keep the current text anchored.
    this.session.opened = true;
    // An empty Find field (including a multiline selection) opens in place.
    if (!seeded) return 0;
    const start = positionBounds(node, starts, node.selectionStart);
    if (!start || start.top - node.getBoundingClientRect().top >= initialHeight) return 0;
    if (start.left > bar.left) return -initialHeight;
    if (node.selectionStart === node.selectionEnd) return 0;
    const end = positionBounds(node, starts, node.selectionEnd);
    return end && end.left > bar.left ? -initialHeight : 0;
  }

  measure(node: HTMLTextAreaElement, lineHeight: number, delta = 0) {
    // On a pane shrink the old padding can temporarily hold the textarea
    // taller than its parent. Size from the pane, minus any horizontal bar.
    const scrollbar = node.offsetHeight - node.clientHeight;
    const available = Math.max(0, node.parentElement!.clientHeight - scrollbar - lineHeight);
    const requested = Math.min(this.height, available);
    const max = node.scrollHeight - node.clientHeight;
    // Keep the document anchored even at line one. The gap lives before
    // logical scroll zero and only becomes visible when scrolling up.
    const top = Math.max(-requested, Math.min(max, node.scrollTop - this.inset + delta));
    const inset = Math.min(requested, max - top);
    const bottom = available - inset + "px";
    if (inset !== this.inset || node.style.paddingBottom !== bottom || delta) {
      node.style.paddingTop = inset + "px";
      node.style.paddingBottom = bottom;
      this.inset = inset;
      node.scrollTop = top + inset;
    }
    return {
      top: node.scrollTop - inset,
      left: node.scrollLeft,
      width: node.clientWidth,
      // A classic vertical scrollbar (WebView2) sits over the row bands in W Code.
      scrollbar: node.getBoundingClientRect().width - node.clientWidth,
      height: node.clientHeight,
      inset,
    };
  }

  // At either native edge use any remaining padding to finish the wheel
  // scroll. In a one-line file both edges can be at zero.
  wheel(node: HTMLTextAreaElement, delta: number) {
    if (delta < 0) return this.inset < this.height && node.scrollTop === 0;
    return delta > 0 && this.inset > 0 && node.scrollTop === node.scrollHeight - node.clientHeight;
  }
}
