// `POST /v1/sessions` (docs/03 §4.1, §2.1; docs/06 §4.3, §4.4). The generic checks of the
// pipeline run first (origin → shutdown gate → content type → body size → body schema
// `{ turnstileToken }`, 1..2048 characters); then, in this order (S53 default):
//
// 1. Turnstile Siteverify: a refused token is `403 turnstile_failed`, Siteverify unreachable
//    `503 service_unavailable`; neither touches the state store, so a failure consumes nothing.
// 2. The provider-402 flag (docs/05 §9.3): `503 budget_exhausted` until 00:00 UTC.
// 3. The IP hash with the day's salt (raw IPs never reach the store, AGENTS.md rule 9).
// 4. One `createSession` mutation: the per-IP hourly session quota, then the daily budget and the
//    visitor's spend ceiling (D31), then the insert and the increment, atomically. Its refusals
//    are `429 rate_limited` and `503 budget_exhausted`, each with the store's `Retry-After` and
//    the fields of docs/03 §2.2; a refusal consumes no counter.
//    An unreachable Convex never fails the request: the holder switches to degraded mode and
//    retries in memory, under the degraded budget (docs/05 §8.5); a function error is `500`.
// 5. `201` with the signed `af1.` token, its expiry, the session limits, the visitor's share and
//    the budget level (docs/03 §2.2).
import {
  type CreateSessionRequest,
  type CreateSessionResponse,
  CreateSessionResponseSchema,
  type ServiceConfig,
} from "@askfolio/shared";
import type { Context } from "hono";
import type { AppEnv, PostHandler } from "../app.js";
import { jsonResponse, type Rejection } from "../http-errors.js";
import type { Logger } from "../logger.js";
import type { RequestState } from "../pipeline.js";
import { issueSessionToken, newSessionId } from "../state/token.js";
import { admissionRejection, usageFields } from "../state/usage.js";
import type { ServiceState } from "../state/wiring.js";

/** Cloudflare error codes are logged only in this form (they come from a remote answer). */
const ERROR_CODE = /^[a-z0-9-]{1,64}$/;

function retryAfter(seconds: number): Readonly<Record<string, string>> {
  return { "Retry-After": String(seconds) };
}

/** The session limits sent with the token (docs/03 §4.1), from the configuration. */
export function sessionLimitsOf(config: ServiceConfig): CreateSessionResponse["limits"] {
  return {
    messagesPerSession: config.sessionMaxMessages,
    jobOffersPerSession: config.rateJobOfferPerSession,
    maxMessageChars: config.maxMessageChars,
    maxTurnsPerConversation: config.maxTurnsPerConversation,
    jobOfferMaxPdfBytes: config.pdfMaxBytes,
    jobOfferMaxPdfPages: config.pdfMaxPages,
    jobOfferMaxTextChars: config.jobOfferMaxChars,
    jobOfferMinTextChars: config.jobOfferMinChars,
  };
}

/** ISO 8601 UTC without fractional seconds (`2026-10-20T17:20:00Z`). */
function isoSeconds(at: number): string {
  return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export type SessionsRouteDeps = {
  readonly config: ServiceConfig;
  readonly state: ServiceState;
  readonly logger: Logger;
};

export function sessionsHandler(deps: SessionsRouteDeps): PostHandler {
  const { config, state, logger } = deps;
  return async (c: Context<AppEnv>, request: RequestState): Promise<Response | Rejection> => {
    const { turnstileToken } = request.payload as CreateSessionRequest;
    const requestId = c.get("requestId");

    const outcome = await state.turnstile.verify(turnstileToken, c.get("clientIp"));
    if (!outcome.ok) {
      if (outcome.kind === "unavailable") {
        logger.warn(
          { event: "turnstile_unavailable", requestId, reason: outcome.reason },
          "Turnstile Siteverify unreachable",
        );
        return { code: "service_unavailable", message: "The bot check is unavailable." };
      }
      logger.info(
        {
          event: "turnstile_failed",
          requestId,
          reasons: outcome.reason.filter((code) => ERROR_CODE.test(code)).slice(0, 8),
        },
        "Turnstile token refused",
      );
      return { code: "turnstile_failed" };
    }

    const provider = state.budget.providerRefusal();
    if (provider !== null) {
      return { code: "budget_exhausted", headers: retryAfter(provider.retryAfterSeconds) };
    }

    const ipHash = await state.ipHasher.hash(c.get("clientKey"));
    c.set("ipHash", ipHash);
    const now = state.clock();
    const sessionId = newSessionId(state.random);
    const issued = issueSessionToken(
      config.sessionSecret,
      sessionId,
      now,
      config.sessionTtlSeconds,
    );
    // One time for the record and the token: `iat` in milliseconds.
    const admission = await state.holder.createSession({
      now: issued.session.createdAt,
      sessionId,
      ipHash,
      expiresAt: issued.session.expiresAt,
      limits: { rateSessionsPerIpPerHour: config.rateSessionsPerIpPerHour },
      budgetUsd: config.dailyBudgetUsd,
      reservedUsd: state.slots.reservedUsd(),
      visitorBudgetUsd: config.visitorDailyBudgetUsd,
    });
    const usage = usageFields(state.holder, config.visitorDailyBudgetUsd, admission.visitorSpend);
    if (!admission.ok) {
      if (admission.code !== "rate_limited" && admission.code !== "budget_exhausted") {
        throw new Error(`createSession refused with an unexpected code: ${admission.code}`);
      }
      return admissionRejection({ ...admission, code: admission.code }, usage);
    }
    const body = CreateSessionResponseSchema.parse({
      token: issued.token,
      expiresAt: isoSeconds(issued.session.expiresAt),
      limits: sessionLimitsOf(config),
      ...usage,
    } satisfies CreateSessionResponse);
    return jsonResponse(201, body);
  };
}
