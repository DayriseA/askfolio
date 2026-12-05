// Accessibility helpers (docs/08-widget.md §11): the visually hidden `aria-live="polite"` region
// through which final answers, progress labels and notices are announced, and the deep active
// element, to give focus back to the opener when the panel closes.

/** One polite live region. Each turn announces each of its progress stages at most once. */
export class LiveRegion {
  readonly node: HTMLElement;
  readonly #stages = new Set<string>();
  #last: string | null = null;
  #variant = false;

  constructor(doc: Document, parent: Node) {
    this.node = doc.createElement("div");
    this.node.className = "vh";
    this.node.setAttribute("aria-live", "polite");
    this.node.setAttribute("aria-atomic", "true");
    parent.appendChild(this.node);
  }

  /** What the region last announced, `""` before anything. */
  get last(): string {
    return this.#last ?? "";
  }

  announce(text: string): void {
    // The same text twice in a row alternates with a zero-width space, so that the region's
    // content changes and the text is read again.
    this.#variant = text === this.#last && !this.#variant;
    this.#last = text;
    this.node.textContent = this.#variant ? `${text}\u200B` : text;
  }

  /** Announces `text` unless `stage` was already announced in this turn. */
  stage(stage: string, text: string): void {
    if (this.#stages.has(stage)) return;
    this.#stages.add(stage);
    this.announce(text);
  }

  /** A new turn: every stage may be announced again. */
  reset(): void {
    this.#stages.clear();
  }
}

/** The focused element, looked up through open shadow roots. */
export function deepActiveElement(doc: Document): Element | null {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement != null) active = active.shadowRoot.activeElement;
  return active;
}
