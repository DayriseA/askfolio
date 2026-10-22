// Cloudflare Turnstile inside Shadow DOM (docs/08-widget.md §6, docs/03-api-contract.md §4.3). The
// script is loaded on first need only, never at page load. The challenge renders into a light-DOM
// child the component creates (`<div slot="turnstile">`), projected into the panel through a
// `<slot>`, so the third-party iframe behaves as in a normal page.
import { TURNSTILE_ACTION, WIDGET_TURNSTILE_LOAD_TIMEOUT_MS } from "@askfolio/shared";

export const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export type TurnstileRenderOptions = {
  sitekey: string;
  action: string;
  theme: "auto";
  callback: (token: string) => void;
  "error-callback": () => boolean;
};

/** The part of the Turnstile API the widget uses. */
export type TurnstileApi = {
  render(container: HTMLElement, options: TurnstileRenderOptions): string | null | undefined;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

function globalTurnstile(): TurnstileApi | null {
  const candidate = (globalThis as { turnstile?: Partial<TurnstileApi> }).turnstile;
  return candidate !== undefined &&
    typeof candidate.render === "function" &&
    typeof candidate.reset === "function" &&
    typeof candidate.remove === "function"
    ? (candidate as TurnstileApi)
    : null;
}

let loading: Promise<TurnstileApi> | null = null;

/**
 * The Turnstile API: the page's own when it already loaded the script, otherwise from one script
 * element added to `document.head`, shared by every instance while it loads. A failed load is
 * forgotten, so the next call (a visitor's retry) adds a new script.
 */
export function loadTurnstile(doc: Document): Promise<TurnstileApi> {
  const existing = globalTurnstile();
  if (existing !== null) return Promise.resolve(existing);
  if (loading !== null) return loading;
  const attempt = new Promise<TurnstileApi>((resolve, reject) => {
    const script = doc.createElement("script");
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    const fail = (reason: string): void => {
      clearTimeout(timer);
      script.remove();
      reject(new Error(reason));
    };
    // A script that neither loads nor fails (a stalled network) must not leave Send pending.
    const timer = setTimeout(
      () => fail("turnstile script timed out"),
      WIDGET_TURNSTILE_LOAD_TIMEOUT_MS,
    );
    script.addEventListener("load", () => {
      const api = globalTurnstile();
      if (api === null) fail("turnstile unavailable");
      else {
        clearTimeout(timer);
        resolve(api);
      }
    });
    script.addEventListener("error", () => fail("turnstile script failed to load"));
    doc.head.append(script);
  });
  loading = attempt;
  // Only a load in progress is shared; afterwards the global (or a new script) is used.
  const done = (): void => {
    if (loading === attempt) loading = null;
  };
  attempt.then(done, done);
  return attempt;
}

/**
 * One challenge of one element: renders it on `start`, resets it on `restart`, removes it on
 * `remove`. A token is delivered only while one is awaited, so Turnstile's own refreshes never
 * trigger a request.
 */
export class TurnstileChallenge {
  readonly #host: HTMLElement;
  #container: HTMLElement | null = null;
  #api: TurnstileApi | null = null;
  #widgetId: string | null = null;
  #awaiting: ((outcome: string | null) => void) | null = null;

  constructor(host: HTMLElement) {
    this.#host = host;
  }

  /** Resolves to a token, or to `null` when the script or the challenge failed. */
  async token(siteKey: string): Promise<string | null> {
    this.#awaiting?.(null);
    let api: TurnstileApi;
    try {
      api = await loadTurnstile(this.#host.ownerDocument);
    } catch {
      return null;
    }
    this.#api = api;
    return new Promise<string | null>((resolve) => {
      this.#awaiting = resolve;
      try {
        if (this.#widgetId !== null) {
          api.reset(this.#widgetId);
          return;
        }
        const id = api.render(this.#ensureContainer(), {
          sitekey: siteKey,
          action: TURNSTILE_ACTION,
          theme: "auto",
          callback: (token) => this.#settle(token),
          "error-callback": () => {
            this.#settle(null);
            return true;
          },
        });
        this.#widgetId = typeof id === "string" ? id : null;
      } catch {
        this.#settle(null);
      }
    });
  }

  /** Removes the rendered widget and the light-DOM container. */
  remove(): void {
    this.#awaiting?.(null);
    this.#awaiting = null;
    if (this.#api !== null && this.#widgetId !== null) {
      try {
        this.#api.remove(this.#widgetId);
      } catch {
        // Already gone.
      }
    }
    this.#widgetId = null;
    this.#container?.remove();
    this.#container = null;
  }

  #settle(token: string | null): void {
    const resolve = this.#awaiting;
    if (resolve === null) return;
    this.#awaiting = null;
    resolve(token);
  }

  #ensureContainer(): HTMLElement {
    if (this.#container === null || !this.#container.isConnected) {
      const container = this.#host.ownerDocument.createElement("div");
      container.slot = "turnstile";
      this.#host.append(container);
      this.#container = container;
    }
    return this.#container;
  }
}
