// DOM events (docs/08-widget.md §4): `CustomEvent`s dispatched on the element, bubbling and
// composed. No payload ever carries message or answer text, so host scripts cannot harvest
// conversations: every `detail` below is built from counts, codes and identifiers only.
import type { ErrorCode, MessageEvent } from "@askfolio/shared";
import type { AskfolioState, AskfolioView } from "./state.js";

export type WidgetErrorCode = ErrorCode | "network_error" | "stream_dropped";

export type AskfolioEventDetails = {
  "askfolio:open": { scope: string; view: AskfolioView; hasDraft: boolean };
  "askfolio:close": Record<string, never>;
  "askfolio:message": {
    role: "visitor" | "assistant";
    kind: "chat" | "job-offer";
    scope: string;
    length: number;
    conversationId?: string;
    turnId?: string;
    validation?: MessageEvent["validation"];
  };
  "askfolio:error": { code: WidgetErrorCode; httpStatus?: number };
  "askfolio:statechange": { state: AskfolioState; previous: AskfolioState };
};

export type AskfolioEventName = keyof AskfolioEventDetails;

export function emit<N extends AskfolioEventName>(
  target: EventTarget,
  name: N,
  detail: AskfolioEventDetails[N],
): void {
  target.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
}
