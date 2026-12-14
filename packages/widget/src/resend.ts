// The one automatic resend of a chat or job-offer request (docs/03-api-contract.md §11,
// docs/08-widget.md §5 items 5 and 6): after `401 unauthorized`, a new session, then the request
// once more without its conversation (a conversation belongs to the session that created it);
// after `404 not_found` on a conversation, the request once more without it. Anything else, or a
// failure of the resend itself, is not resent. `sendWithSession` sends a turn's request under
// that rule, for the widget and the headless client alike.
//
// A client module (shared with the headless client): it imports only other client modules and
// zod-free values of `@askfolio/shared`, and touches no DOM at import time.
import type { Session } from "./session.js";
import type { Failure, Outcome } from "./stream.js";

/**
 * What to do before the one resend: create a new session and drop the conversation
 * (`new_session`), only drop the conversation (`drop_conversation`), or not resend (`null`).
 */
type ResendPlan = "new_session" | "drop_conversation" | null;

/**
 * The resend for `failure` of a request that carried a conversation (`hasConversation`) or not,
 * and that was or was not itself a resend (`alreadyResent`). A job offer has no conversation, so
 * it is resent after `401` only.
 */
export function resendPlan(
  failure: Failure,
  context: { hasConversation: boolean; alreadyResent: boolean },
): ResendPlan {
  if (failure.kind !== "http" || context.alreadyResent) return null;
  if (failure.code === "unauthorized") return "new_session";
  return failure.code === "not_found" && context.hasConversation ? "drop_conversation" : null;
}

/**
 * What `sendWithSession` ended with: the response and when its request was sent (what the
 * response says of the day's limits is of that moment's UTC day); a failure that is not resent,
 * with the same moment; no session, with what the caller's `ensure` gave; or `"aborted"`.
 */
export type Sent<E> =
  | { kind: "response"; response: Response; sentAt: number }
  | { kind: "refused"; failure: Failure; sentAt: number }
  | { kind: "no_session"; reason: E }
  | "aborted";

/**
 * Sends a turn's request with `session`: `ensure` makes sure a session exists (null once it
 * does), `send` posts with its bearer and the conversation, and a failure that `resendPlan`
 * resends is sent once more, without the conversation. A refused session (`401`) is dropped
 * with `dropSession`, even when the request is not resent, so that the next send renews it;
 * `expireConversation` is called before the resend of a request that carried a conversation.
 */
export async function sendWithSession<E>(
  session: Session,
  conversationId: string | undefined,
  signal: AbortSignal,
  steps: {
    ensure: () => Promise<E | null>;
    send: (bearer: string, conversationId: string | undefined) => Promise<Outcome<Response>>;
    dropSession: () => void;
    expireConversation?: () => void;
  },
): Promise<Sent<E>> {
  let conversation = conversationId;
  for (let resent = false; ; resent = true) {
    if (!session.ready) {
      const reason = await steps.ensure();
      if (reason !== null) return { kind: "no_session", reason };
    }
    const bearer = session.bearer();
    if (bearer === null) {
      return signal.aborted
        ? "aborted"
        : { kind: "refused", failure: { kind: "network" }, sentAt: Date.now() };
    }
    // Taken just before the request: a moment later than it would keep a response of the day
    // before for the new day.
    const sentAt = Date.now();
    const result = await steps.send(bearer, conversation);
    if (result === "aborted" || signal.aborted) return "aborted";
    if (result.ok) return { kind: "response", response: result.value, sentAt };
    const failure = result.failure;
    const plan = resendPlan(failure, {
      hasConversation: conversation !== undefined,
      alreadyResent: resent,
    });
    if (failure.kind === "http" && failure.code === "unauthorized") steps.dropSession();
    if (plan === null) return { kind: "refused", failure, sentAt };
    if (conversation !== undefined) steps.expireConversation?.();
    conversation = undefined;
  }
}
