// The production `StateCaller` (docs/05 §8): `ConvexHttpClient` from `convex/browser` at
// `ASKFOLIO_STATE_URL`. `ConvexHttpClient` has no timeout option, so every call gets a `fetch`
// that bounds the request and the reading of its body with `AbortSignal.timeout(timeoutMs)`
// around the injected `fetch` (the service passes `resilientFetch`, docs/05 §2.4). Each call
// uses its own client: mutations are not queued behind each other, and the classification of a
// failure sees that call's own response. Failures reject with `StateUnavailableError` or
// `StateFunctionError` (src/convex-errors.ts), never with the arguments or the response body.
import { ConvexHttpClient } from "convex/browser";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import {
  classifyStateError,
  type HttpOutcome,
  TransportFailure,
  UDF_FAILED_STATUS,
} from "./convex-errors.js";
import { operationOf, type StateCaller, type StateFunctionOperation } from "./convex-functions.js";
import { errorClassOf } from "./errors.js";

export type HttpCallerOptions = {
  /** The deployment URL, `https://<deployment>.convex.cloud` (`ASKFOLIO_STATE_URL`). */
  url: string;
  /** Deadline of one call (`ASKFOLIO_STATE_TIMEOUT_MS`). */
  timeoutMs: number;
  /** Deadlines of the operations that get their own (the replay of degraded mode, docs/05 §8.5). */
  operationTimeoutsMs?: Partial<Record<StateFunctionOperation, number>>;
  /** The `fetch` to wrap; the global `fetch` when absent. */
  fetch?: typeof globalThis.fetch;
};

/** Statuses whose response has no body (the `Response` constructor refuses one). */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * Whether a body is a function failure: `{ "status": "error", … }`, which a deployment sends with
 * HTTP 200 (seen live) or 560 when the function rejected its arguments or threw.
 */
function isFunctionFailure(body: ArrayBuffer | null): boolean {
  if (body === null) return false;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    return typeof parsed === "object" && parsed !== null && "status" in parsed
      ? parsed.status === "error"
      : false;
  } catch {
    return false;
  }
}

function failureReason(timeout: AbortSignal): "timeout" | "transport" {
  return timeout.aborted ? "timeout" : "transport";
}

/**
 * A `fetch` that bounds the request and the body with the timeout, records the outcome, buffers
 * the body, and throws `TransportFailure` for a connection error, a timeout, an HTTP 5xx, or any
 * other status that is neither a success nor a function failure (a refusal by the deployment).
 */
function boundedFetch(
  base: () => typeof globalThis.fetch,
  timeoutMs: number,
  outcome: HttpOutcome,
): typeof globalThis.fetch {
  return async (input, init) => {
    outcome.requested = true;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal =
      init?.signal === undefined || init.signal === null
        ? timeout
        : AbortSignal.any([init.signal, timeout]);
    let response: Response;
    let body: ArrayBuffer | null;
    try {
      response = await base()(input, { ...init, signal });
    } catch (error) {
      throw new TransportFailure(failureReason(timeout), errorClassOf(error));
    }
    if (!response.ok && response.status !== UDF_FAILED_STATUS) {
      await response.body?.cancel().catch(() => undefined);
      throw new TransportFailure(response.status >= 500 ? "transport" : "refused", "HttpStatus");
    }
    try {
      body = NULL_BODY_STATUSES.has(response.status) ? null : await response.arrayBuffer();
    } catch (error) {
      throw new TransportFailure(failureReason(timeout), errorClassOf(error));
    }
    outcome.functionFailed = isFunctionFailure(body);
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

/**
 * The `StateCaller` over `ConvexHttpClient` at `url`, every call bounded by `timeoutMs`, or by
 * its operation's own deadline in `operationTimeoutsMs`.
 */
export function createHttpCaller(options: HttpCallerOptions): StateCaller {
  const deadlines = [options.timeoutMs, ...Object.values(options.operationTimeoutsMs ?? {})];
  if (!deadlines.every((ms) => Number.isInteger(ms) && ms > 0)) {
    throw new RangeError("timeoutMs must be a positive integer");
  }
  const base = () => options.fetch ?? globalThis.fetch;

  async function call(
    kind: "query" | "mutation",
    reference: FunctionReference<"query" | "mutation">,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const operation = operationOf(reference);
    // A reference outside `stateFunctions` is a programming error, not a state store failure.
    if (operation === null) throw new TypeError("unknown state function");
    const outcome: HttpOutcome = { requested: false, functionFailed: false };
    try {
      const client = new ConvexHttpClient(options.url, {
        fetch: boundedFetch(
          base,
          options.operationTimeoutsMs?.[operation as StateFunctionOperation] ?? options.timeoutMs,
          outcome,
        ),
        logger: false,
      });
      return kind === "query"
        ? await client.query(reference as FunctionReference<"query">, args)
        : await client.mutation(reference as FunctionReference<"mutation">, args, {
            skipQueue: true,
          });
    } catch (error) {
      throw classifyStateError(operation, error, outcome);
    }
  }

  return {
    query: <Ref extends FunctionReference<"query">>(reference: Ref, args: FunctionArgs<Ref>) =>
      call("query", reference, args) as Promise<FunctionReturnType<Ref>>,
    mutation: <Ref extends FunctionReference<"mutation">>(
      reference: Ref,
      args: FunctionArgs<Ref>,
    ) => call("mutation", reference, args) as Promise<FunctionReturnType<Ref>>,
  };
}
