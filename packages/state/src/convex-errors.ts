// Classification of a failed Convex call into the two error classes of degraded mode (docs/05
// §8.5, src/errors.ts). `StateUnavailableError`: the deployment is out of reach or refuses the
// service as a whole (connection error, HTTP 5xx, timeout, a refusal by the deployment such as a
// Free plan cap, the guard's `state_unauthorized`). `StateFunctionError`: the deployment ran the
// function and it failed (argument validation, a handler error). The result never carries the
// underlying error, its message or the call's arguments: a validator message quotes them.
import { ConvexError } from "convex/values";
import {
  errorClassOf,
  STATE_UNAUTHORIZED,
  StateFunctionError,
  type StateOperation,
  StateUnavailableError,
  type StateUnavailableReason,
} from "./errors.js";

/** HTTP status of a function that ran and failed (`ConvexHttpClient`'s `STATUS_CODE_UDF_FAILED`). */
export const UDF_FAILED_STATUS = 560;

/** Thrown by the HTTP caller's `fetch` when the deployment is out of reach or refuses the call. */
export class TransportFailure extends Error {
  override readonly name = "TransportFailure";
  readonly reason: StateUnavailableReason;
  readonly errorClass: string;

  constructor(reason: StateUnavailableReason, errorClass: string) {
    super(`state store transport failure: ${reason}`);
    this.reason = reason;
    this.errorClass = errorClass;
  }
}

/**
 * What the HTTP caller saw of a failed call: whether it sent a request, and whether the
 * deployment answered that the function failed (a body with `status: "error"`, which a
 * deployment sends with HTTP 200, or 560).
 */
export type HttpOutcome = { requested: boolean; functionFailed: boolean };

/** The `code` of a `ConvexError` (the guard's, or a handler's `functionError`), else `null`. */
function convexErrorCode(error: unknown): string | null {
  const isConvexError =
    error instanceof ConvexError ||
    (error instanceof Error && error.name === "ConvexError" && "data" in error);
  if (!isConvexError) return null;
  const data: unknown = (error as { data: unknown }).data;
  if (typeof data !== "object" || data === null || !("code" in data)) return "";
  return typeof data.code === "string" ? data.code : "";
}

/**
 * An argument rejected by a `v` validator: `ArgumentValidationError` from a deployment,
 * `Validator error` from convex-test.
 */
const ARGUMENT_VALIDATION = /ArgumentValidationError|^Validator error/;

/**
 * The deployment has no such public function: it runs other functions than this release calls
 * (not deployed yet, or another deployment). A refusal of the service as a whole.
 */
const UNKNOWN_FUNCTION = /Could not find (?:public )?function/;

/**
 * The error class of a failed call to `operation`. Errors already classified pass through.
 * `ConvexError` codes: `state_unauthorized` switches, `invalid_argument` is an argument error,
 * any other code a handler error. Other errors by their message (a deployment's, or
 * convex-test's): an argument rejected by a validator, a function the deployment does not have
 * (a refusal), else a handler error. `http` describes the request when the caller is the HTTP
 * client: an error raised before any request (argument encoding) is an argument error, and one
 * raised after a response that is not a function failure (an unreadable body) is a refusal.
 */
export function classifyStateError(
  operation: StateOperation,
  error: unknown,
  http?: HttpOutcome,
): StateUnavailableError | StateFunctionError {
  if (error instanceof StateUnavailableError || error instanceof StateFunctionError) return error;
  if (error instanceof TransportFailure) {
    return new StateUnavailableError(operation, error.reason, error.errorClass);
  }
  const code = convexErrorCode(error);
  if (code === STATE_UNAUTHORIZED) {
    return new StateUnavailableError(operation, "unauthorized", "ConvexError");
  }
  if (code !== null) {
    // `invalid_argument` from `functionError`; `not_found`, `conflict` or anything else is a
    // handler error.
    const reason = code === "invalid_argument" ? "invalid_argument" : "handler_error";
    return new StateFunctionError(operation, reason, "ConvexError");
  }
  if (http !== undefined && !http.requested) {
    return new StateFunctionError(operation, "invalid_argument", errorClassOf(error));
  }
  const message = error instanceof Error ? error.message : "";
  if ((http !== undefined && !http.functionFailed) || UNKNOWN_FUNCTION.test(message)) {
    return new StateUnavailableError(operation, "refused", errorClassOf(error));
  }
  return new StateFunctionError(
    operation,
    ARGUMENT_VALIDATION.test(message) ? "invalid_argument" : "handler_error",
    errorClassOf(error),
  );
}
