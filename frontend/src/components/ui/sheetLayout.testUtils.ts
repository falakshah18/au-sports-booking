/**
 * Whether something keeps `element` clear of the home indicator on a phone: a phone-width bottom
 * padding of env(safe-area-inset-bottom) on it or an ancestor inside the panel, or on something
 * that comes after it in the panel (a footer, a spacer). md: and wider classes don't count: the
 * panel sits above the bottom edge there.
 */
export function homeIndicatorSpaceBelow(element: Element, panel: Element): boolean {
  const pads = (node: Element) =>
    node.className
      .toString()
      .split(/\s+/)
      .some((name) => /^pb-\[.*safe-area-inset-bottom/.test(name));
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (pads(node)) return true;
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (pads(next)) return true;
    }
    if (node === panel) break;
  }
  return false;
}
