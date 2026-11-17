// The `<askfolio-chat>` custom element (docs/08-widget.md §1-§3): an open shadow root, observed
// attributes and the `open`/`close`/`state` API. The element only wires the DOM callbacks to a
// `Controller`; every callback is guarded so that nothing ever throws into the host page (rule 1).
import { logError, OBSERVED_ATTRIBUTES, readAttributes } from "./attributes.js";
import { emit } from "./events.js";
import { Controller } from "./lifecycle.js";
import type { AskfolioChatElement, AskfolioState, AskfolioView, OpenOptions } from "./state.js";

function readOptions(options: unknown): OpenOptions {
  if (typeof options !== "object" || options === null) return {};
  const { scope, draft, view } = options as Record<string, unknown>;
  const result: OpenOptions = {};
  if (typeof scope === "string") result.scope = scope;
  if (typeof draft === "string") result.draft = draft;
  if (view === "chat" || view === "job-offer") result.view = view as AskfolioView;
  return result;
}

export class AskfolioChat extends HTMLElement implements AskfolioChatElement {
  static get observedAttributes(): readonly string[] {
    return OBSERVED_ATTRIBUTES;
  }

  #controller: Controller | null = null;
  #missingServiceUrlLogged = false;
  /**
   * Set between `connectedCallback` and `disconnectedCallback`. Not `isConnected`: an upgrade queues
   * one attribute callback per attribute before `connectedCallback`, with `isConnected` already
   * true, and only `connectedCallback` may start the controller.
   */
  #connected = false;

  connectedCallback(): void {
    this.#connected = true;
    try {
      this.#connect();
    } catch {
      this.#controller = null;
    }
  }

  disconnectedCallback(): void {
    this.#connected = false;
    try {
      this.#controller?.destroy();
    } finally {
      this.#controller = null;
    }
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (!this.#connected || oldValue === newValue) return;
    try {
      if (name === "service-url" || this.#controller === null) {
        // A new service: new health check, session discarded (docs/08 §2).
        const previous = this.state;
        this.#controller?.destroy();
        this.#controller = null;
        this.#connect();
        if (previous !== this.state) {
          emit(this, "askfolio:statechange", { state: this.state, previous });
        }
      } else {
        this.#controller.updateAttributes(readAttributes(this));
      }
    } catch {
      // Never into the host page.
    }
  }

  open(options?: OpenOptions): void {
    try {
      this.#controller?.open(readOptions(options));
    } catch {
      // Never into the host page.
    }
  }

  close(): void {
    try {
      this.#controller?.close();
    } catch {
      // Never into the host page.
    }
  }

  get state(): AskfolioState {
    return this.#controller?.state ?? "unavailable";
  }

  /** `state` is read-only: assigning to it has no effect (and does not throw). */
  set state(_value: AskfolioState) {}

  #connect(): void {
    const shadow = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    shadow.replaceChildren();
    const attributes = readAttributes(this);
    if (attributes.serviceUrl === null) {
      if (!this.#missingServiceUrlLogged) {
        this.#missingServiceUrlLogged = true;
        logError("missing or invalid service-url attribute: the widget is not rendered");
      }
      return;
    }
    this.#missingServiceUrlLogged = false;
    const controller = new Controller(this, shadow, attributes.serviceUrl, attributes);
    this.#controller = controller;
    controller.start();
  }
}
