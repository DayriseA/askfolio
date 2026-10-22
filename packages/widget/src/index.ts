// Entry of `dist/askfolio-chat.js` (docs/08-widget.md §1): importing the module defines
// `<askfolio-chat>` once; loading it twice is harmless.
import { AskfolioChat } from "./element.js";
import type { AskfolioChatElement } from "./state.js";

export type { AskfolioEventDetails, AskfolioEventName } from "./events.js";
export type { AskfolioChatElement, AskfolioState, AskfolioView, OpenOptions } from "./state.js";
export { AskfolioChat };

export const TAG_NAME = "askfolio-chat";

declare global {
  interface HTMLElementTagNameMap {
    "askfolio-chat": AskfolioChatElement;
  }
}

/** Defines `<askfolio-chat>` unless it is already defined. */
export function defineAskfolioChat(): void {
  if (typeof customElements !== "undefined" && customElements.get(TAG_NAME) === undefined) {
    customElements.define(TAG_NAME, AskfolioChat);
  }
}

defineAskfolioChat();
