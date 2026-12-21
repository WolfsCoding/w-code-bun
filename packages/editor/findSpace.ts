// The textarea owns scrolling and hit testing. Exchange some of its trailing
// blank space for a scrollable gap above line one, keeping its outer size fixed.
export class FindSpace {
  height = 0;
  private inset = 0;

  measure(node: HTMLTextAreaElement, lineHeight: number) {
    const scroll = node.scrollTop;
    const top = scroll - this.inset;
    // On a pane shrink the old padding can temporarily hold the textarea
    // taller than its parent. Size from the pane, minus any horizontal bar.
    const scrollbar = node.offsetHeight - node.clientHeight;
    const available = Math.max(0, node.parentElement!.clientHeight - scrollbar - lineHeight);
    const requested = Math.min(this.height, available);
    // At the bottom there may be no scroll range left to compensate for a
    // larger gap. Defer it until the reader scrolls back up.
    const defer =
      scroll > 0 && requested > this.inset && top + requested > node.scrollHeight - node.clientHeight;
    const inset = defer ? this.inset : requested;
    const bottom = available - inset + "px";
    if (inset !== this.inset || node.style.paddingBottom !== bottom) {
      node.style.paddingTop = inset + "px";
      node.style.paddingBottom = bottom;
      this.inset = inset;
      // Pin the gap open at scroll zero. Else keep the same text under the
      // pointer as Find expands, contracts, or closes.
      node.scrollTop = scroll === 0 ? 0 : Math.max(0, top + inset);
    }
    return {
      top: node.scrollTop - inset,
      left: node.scrollLeft,
      width: node.clientWidth,
      height: node.clientHeight,
      inset,
    };
  }
}
