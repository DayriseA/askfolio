// Widget states (docs/08-widget.md §3, §7) and the public type of the element.

export type AskfolioState =
  | "unavailable"
  | "idle"
  | "waiting"
  | "streaming"
  | "verifying"
  | "limited"
  | "budget-exhausted"
  | "error";

export type AskfolioView = "chat" | "job-offer";

export type OpenOptions = { scope?: string; draft?: string; view?: AskfolioView };

export interface AskfolioChatElement extends HTMLElement {
  open(options?: OpenOptions): void;
  close(): void;
  readonly state: AskfolioState;
}

/** States in which the visitor cannot type: the panel shows a notice instead. */
export function blocksInput(state: AskfolioState): boolean {
  return state === "unavailable" || state === "budget-exhausted" || state === "limited";
}

/** States of a turn in flight. */
export function isBusy(state: AskfolioState): boolean {
  return state === "waiting" || state === "streaming" || state === "verifying";
}
