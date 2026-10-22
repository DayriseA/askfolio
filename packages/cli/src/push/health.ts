// Step 4 of `push --target fly` (docs/07-maintainer-cli.md §2.6): when `ASKFOLIO_PUBLIC_URL` is
// set, `GET /v1/health` must report the snapshot version just pushed. The deploy already
// succeeded, so a failed request, a mismatching version or `state: "degraded"` is a warning, never
// a failure.
import { HealthResponseSchema, PUSH_HEALTH_TIMEOUT_MS } from "@askfolio/shared";

export type HealthCheck = {
  /** Whether the service reported the pushed version with `state: "ok"`. */
  readonly ok: boolean;
  readonly snapshotVersion: string | null;
  readonly state: string | null;
  /** The warning printed when `ok` is false. */
  readonly warning: string | null;
};

export type FetchFunction = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/** `<public URL>/v1/health`, keeping a path prefix of the public URL. */
export function healthUrl(publicUrl: string): string {
  const base = publicUrl.endsWith("/") ? publicUrl : `${publicUrl}/`;
  return new URL("v1/health", base).href;
}

export async function checkHealth(
  publicUrl: string,
  expectedVersion: string,
  fetchImpl: FetchFunction,
): Promise<HealthCheck> {
  const url = healthUrl(publicUrl);
  let body: unknown;
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(PUSH_HEALTH_TIMEOUT_MS) });
    if (!response.ok) {
      return failed(null, null, `health: GET ${url} answered HTTP ${response.status}`);
    }
    body = await response.json();
  } catch (error) {
    return failed(null, null, `health: GET ${url} failed (${(error as Error).message})`);
  }
  const parsed = HealthResponseSchema.safeParse(body);
  if (!parsed.success) {
    return failed(null, null, `health: GET ${url} returned an unexpected document`);
  }
  const version = parsed.data.snapshot?.version ?? null;
  const state = parsed.data.state;
  const problems: string[] = [];
  if (version !== expectedVersion) {
    problems.push(`reports snapshot ${version ?? "none"}, expected ${expectedVersion}`);
  }
  if (state === "degraded") problems.push('reports state "degraded"');
  if (problems.length > 0) return failed(version, state, `health: ${problems.join("; ")}`);
  return { ok: true, snapshotVersion: version, state, warning: null };
}

function failed(version: string | null, state: string | null, warning: string): HealthCheck {
  return { ok: false, snapshotVersion: version, state, warning };
}
