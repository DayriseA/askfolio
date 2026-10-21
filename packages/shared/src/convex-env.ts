// Environment of the Convex deployment (docs/10-configuration-reference.md §4), read by
// `packages/state/convex/lib/env.ts` inside the Convex runtime: no Node built-in, no top-level
// side effect, only `zod`. The rules are those of the service configuration (env-rules.ts).
import { z } from "zod";
import {
  type ConfigError,
  deepFreeze,
  type EnvInput,
  numberRule,
  type RedactedString,
  readVariables,
  requiredRule,
  stateSecretRule,
} from "./env-rules.js";

export const convexEnvSchema = z.object({
  ASKFOLIO_STATE_SECRET: requiredRule(stateSecretRule),
  ASKFOLIO_LOG_RETENTION_DAYS: numberRule("ASKFOLIO_LOG_RETENTION_DAYS"),
});

export type ConvexEnv = {
  /** Compared with the `secret` argument of every public function (docs/05 §8.3). */
  readonly stateSecret: RedactedString;
  /** Question-log retention applied by the hourly cron (docs/05 §8.4). */
  readonly logRetentionDays: number;
};

export type ConvexEnvResult =
  | { readonly ok: true; readonly env: ConvexEnv }
  | { readonly ok: false; readonly errors: readonly ConfigError[] };

/** Validates the Convex environment variables; errors name the variable, never the value. */
export function parseConvexEnv(env: EnvInput): ConvexEnvResult {
  const { values, errors } = readVariables(convexEnvSchema.shape, env);
  if (
    errors.length > 0 ||
    values.ASKFOLIO_STATE_SECRET === undefined ||
    values.ASKFOLIO_LOG_RETENTION_DAYS === undefined
  ) {
    return deepFreeze({ ok: false, errors });
  }
  return deepFreeze({
    ok: true,
    env: {
      stateSecret: values.ASKFOLIO_STATE_SECRET,
      logRetentionDays: values.ASKFOLIO_LOG_RETENTION_DAYS,
    },
  });
}
