// `GET /v1/health` (docs/03-api-contract.md §9) and its mapping to a widget state
// (docs/08-widget.md §5): network failure, timeout, non-200, an unusable body or `snapshot: null`
// → `unavailable`; `budget: "exhausted"` → `budget-exhausted`; otherwise `idle`. The `state` field
// (degraded or not) is ignored. Never throws and never retries.
import { CLIENT_HEALTH_TIMEOUT_MS, type HealthResponse } from "@askfolio/shared";
import { isObject } from "./stream.js";

export type HealthState = "idle" | "unavailable" | "budget-exhausted";

export type HealthResult = {
  state: HealthState;
  /** `turnstileSiteKey` of the response, `null` when the service is unavailable. */
  siteKey: string | null;
  /** `Date.now()` when the result arrived. */
  at: number;
};

/** Whether `body` carries the fields of `HealthResponse` the widget reads. */
function isHealthResponse(body: unknown): body is HealthResponse {
  if (!isObject(body)) return false;
  const snapshot = body.snapshot;
  return (
    (snapshot === null || (isObject(snapshot) && typeof snapshot.version === "string")) &&
    (body.budget === "ok" || body.budget === "exhausted") &&
    typeof body.turnstileSiteKey === "string" &&
    body.turnstileSiteKey !== ""
  );
}

export function healthState(body: HealthResponse): HealthState {
  if (body.snapshot === null) return "unavailable";
  return body.budget === "exhausted" ? "budget-exhausted" : "idle";
}

/**
 * Calls health with a `CLIENT_HEALTH_TIMEOUT_MS` timeout (body included). Resolves to `null` when
 * `signal` aborted the call (disconnect), to a result otherwise.
 */
export async function checkHealth(
  serviceUrl: string,
  signal: AbortSignal,
  timeoutMs: number = CLIENT_HEALTH_TIMEOUT_MS,
): Promise<HealthResult | null> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  const unavailable = (): HealthResult | null =>
    signal.aborted ? null : { state: "unavailable", siteKey: null, at: Date.now() };
  try {
    const response = await fetch(`${serviceUrl}/v1/health`, {
      method: "GET",
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
    });
    if (response.status !== 200) return unavailable();
    const body: unknown = await response.json();
    if (signal.aborted) return null;
    if (!isHealthResponse(body)) return unavailable();
    const state = healthState(body);
    return { state, siteKey: body.turnstileSiteKey, at: Date.now() };
  } catch {
    return unavailable();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
