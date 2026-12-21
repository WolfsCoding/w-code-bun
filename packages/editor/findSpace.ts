// The textarea owns scrolling and hit testing. Exchange some of its trailing
// blank space for a scrollable gap above line one, keeping its outer size fixed.
export class FindSpace {
  height = 0;
  private inset = 0;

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

  // A match can span multiple tokens or wrapped lines. Only reveal the gap
  // when a painted fragment actually falls behind the floating widget.
  coversMatch(node: HTMLTextAreaElement) {
    const pane = node.parentElement!;
    const bar = pane.querySelector(".we-find")?.getBoundingClientRect();
    if (!bar) return false;
    for (const token of pane.querySelectorAll(".we-current")) {
      for (const r of token.getClientRects()) {
        if (r.right >= bar.left && r.left < bar.right && r.bottom > bar.top && r.top < bar.bottom)
          return true;
      }
    }
    return false;
  }
}
