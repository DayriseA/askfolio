// Focus trap of the panel (docs/08-widget.md §11): while the dialog is open, Tab from its last
// control goes to its first, and Shift+Tab from its first to its last. Between them the browser
// moves focus itself; the trap only wraps at the ends, and brings back a focus that left the panel.

const CANDIDATES = "button,textarea,input,select,a[href],summary,[tabindex]";

/** Whether `node` is rendered: no `hidden` ancestor, and not inside a closed `<details>`. */
function rendered(node: HTMLElement): boolean {
  if (node.closest("[hidden]") !== null) return false;
  const details = node.closest("details");
  return details === null || details.open || node.parentElement === details;
}

/** The controls of `container` that Tab reaches, in tab order (the widget sets no positive tabindex). */
export function focusables(container: ParentNode): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(CANDIDATES)].filter(
    (node) => node.tabIndex >= 0 && !(node as HTMLButtonElement).disabled && rendered(node),
  );
}

/**
 * Handles a Tab `keydown` inside `container`, whose focused element is `active`: wraps at the
 * ends; a focus on a non-control moves to the next (or previous) control in document order.
 */
export function trapTab(
  event: KeyboardEvent,
  container: HTMLElement,
  active: Element | null,
): void {
  const items = focusables(container);
  const first = items[0];
  const last = items.at(-1);
  if (first === undefined || last === undefined) {
    event.preventDefault();
    return;
  }
  const index = active === null ? -1 : items.indexOf(active as HTMLElement);
  if (index === -1) {
    // Focus on a non-control (the result, a heading): the next or previous control in document
    // order, wrapping at the ends only; from outside the panel, the first or the last.
    event.preventDefault();
    let target = event.shiftKey ? last : first;
    if (active !== null && container.contains(active)) {
      const follows = (item: HTMLElement): boolean =>
        (active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      target = event.shiftKey
        ? (items.filter((item) => !follows(item)).at(-1) ?? last)
        : (items.find(follows) ?? first);
    }
    target.focus();
    return;
  }
  if (event.shiftKey ? index === 0 : index === items.length - 1) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
