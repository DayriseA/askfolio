// The only reader of Convex environment variables (docs/10 §4, AGENTS.md rule 11): `process.env`
// of the deployment, validated with `convexEnvSchema` of `@askfolio/shared` and its defaults.
// Read on every call, so `npx convex env set` takes effect without a redeploy.
import { type ConvexEnv, parseConvexEnv } from "@askfolio/shared";

/**
 * The deployment's environment, or `null` when it is invalid (`ASKFOLIO_STATE_SECRET` missing or
 * shorter than 32 characters, `ASKFOLIO_LOG_RETENTION_DAYS` out of range): the guard then refuses
 * every call and the retention run fails, so a misconfiguration is visible, never ignored.
 */
export function readConvexEnv(): ConvexEnv | null {
  const result = parseConvexEnv(process.env);
  return result.ok ? result.env : null;
}
