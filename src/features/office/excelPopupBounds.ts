export function excelPopupBounds(owner: HTMLElement) {
  const panel = owner.getBoundingClientRect();
  const viewport = owner.ownerDocument.documentElement;
  return {
    left: Math.max(0, panel.left) + 6,
    right: Math.min(viewport.clientWidth, panel.right) - 6,
    top: Math.max(0, panel.top) + 6,
    bottom: Math.min(viewport.clientHeight, panel.bottom) - 6,
  };
}

export function excelPopupLeft(x: number, width: number, bounds: { left: number; right: number }) {
  return Math.max(bounds.left, Math.min(x, bounds.right - width));
}
