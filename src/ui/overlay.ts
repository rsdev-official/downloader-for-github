/** Keeps a popover next to its button, and inside the window. */
export function place(panel: HTMLElement, anchor: DOMRect | null, gap = 4): void {
  const margin = 16;
  const { innerWidth, innerHeight } = window;
  const { width, height } = panel.getBoundingClientRect();
  const visible = anchor !== null && anchor.width > 0 && anchor.bottom > 0 && anchor.top < innerHeight;
  if (!visible) {
    // Scrolled or navigated away from the button: dock in the corner.
    Object.assign(panel.style, { left: innerWidth - width - margin + 'px', top: innerHeight - height - margin + 'px' });
    return;
  }
  const left = Math.max(margin, Math.min(anchor.right - width, innerWidth - width - margin));
  const below = anchor.bottom + gap;
  const top = below + height > innerHeight - margin && anchor.top > height + margin ? anchor.top - gap - height : below;
  Object.assign(panel.style, { left: left + 'px', top: top + 'px' });
}
