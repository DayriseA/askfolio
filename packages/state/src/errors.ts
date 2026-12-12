// The two failure classes of a state store call (docs/05 §8.5, D15). Degraded mode switches on
// `StateUnavailableError` only; `StateFunctionError` is a bug or a bad input and never switches.
// Neither keeps the call's arguments, the underlying error or its message (a validator message can
// quote an argument): only the operation, a fixed reason and the underlying error's class name,
// which is what the `state_degraded` log line carries.

/** The operations of `StateStore`, plus the memory store's own entry points. */
export type StateOperation =
  | "dailySalt"
  | "createSession"
  | "admitTurn"
  | "finishTurn"
  | "recordSpend"
  | "replayDegraded"
  | "recordObservation"
  | "budgetState"
  | "ping"
  /** `question_log.exportPage`, the read of `askfolio log export` (not part of the interface). */
  | "exportQuestionLog"
  | "constructor"
  | "runRetention";

/**
 * The `ConvexError` code of the guard of the Convex functions (`convex/lib/guard.ts`): a missing or
 * wrong secret. Degraded mode switches on it, as on an outage (docs/05 §8.5).
 */
export const STATE_UNAUTHORIZED = "state_unauthorized";

/** `ConvexError` codes a Convex handler throws on purpose; anything else is a handler exception. */
export const FUNCTION_ERROR_CODES = ["invalid_argument", "not_found", "conflict"] as const;
export type FunctionErrorCode = (typeof FUNCTION_ERROR_CODES)[number];

/** Why the store is out of reach: each one switches to degraded mode. */
export type StateUnavailableReason =
  /** Connection error, HTTP 5xx. */
  | "transport"
  /** The call exceeded `ASKFOLIO_STATE_TIMEOUT_MS`. */
  | "timeout"
  /** A refusal by the deployment itself, for example a Free plan cap reached. */
  | "refused"
  /** The guard's `state_unauthorized` error: the secret does not match. */
  | "unauthorized";

/** Why a function call failed while the store was reachable. */
export type StateFunctionReason =
  /** The arguments do not match the schema (a Convex validator error). */
  | "invalid_argument"
  /** The handler threw. */
  | "handler_error";

/** Name of the class of an underlying error (`TypeError`, `AbortError`…), never its message. */
export function errorClassOf(error: unknown): string {
  if (error instanceof Error) return error.name || error.constructor.name || "Error";
  if (typeof error === "object" && error !== null) return error.constructor?.name ?? "Object";
  return typeof error;
}

abstract class StateStoreError extends Error {
  readonly operation: StateOperation;
  /** Class name of the underlying error. */
  readonly errorClass: string;

  protected constructor(operation: StateOperation, errorClass: string, message: string) {
    super(message);
    this.operation = operation;
    this.errorClass = errorClass;
  }
}

/** The store is out of reach or refuses the service as a whole: degraded mode applies. */
export class StateUnavailableError extends StateStoreError {
  override readonly name = "StateUnavailableError";
  readonly reason: StateUnavailableReason;

  constructor(operation: StateOperation, reason: StateUnavailableReason, errorClass: string) {
    super(operation, errorClass, `state store unavailable during ${operation}: ${reason}`);
    this.reason = reason;
  }
}

/** Argument validation or handler error: never switches, the request fails `internal_error`. */
export class StateFunctionError extends StateStoreError {
  override readonly name = "StateFunctionError";
  readonly reason: StateFunctionReason;

  constructor(operation: StateOperation, reason: StateFunctionReason, errorClass: string) {
    super(operation, errorClass, `state store ${operation} failed: ${reason}`);
    this.reason = reason;
  }
}

export function isStateUnavailableError(error: unknown): error is StateUnavailableError {
  return error instanceof StateUnavailableError;
}

export function isStateFunctionError(error: unknown): error is StateFunctionError {
  return error instanceof StateFunctionError;
}
