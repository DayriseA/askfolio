// `POST /v1/chat` (docs/03-api-contract.md §2.1, §5, §6, §8; docs/05 §8.2; docs/06 §4.4, §4.7).
// The pipeline runs the checks in the order of §2.1, the first failure answered as a plain HTTP
// error:
//
//   origin → shutdown gate → content type → body size → bearer token → `ChatRequest` schema, the
//   message normalised (`normaliseVisitorText`), empty `400`, more code points than
//   `ASKFOLIO_MAX_MESSAGE_CHARS` `413`; a lone scope grammar issue `invalid_scope` → scope against
//   the loaded snapshot → concurrency slots (in process)
//
// then this handler: the IP hash with the day's salt (raw IPs never reach the store), the
// provider-402 flag (`503 budget_exhausted` until 00:00 UTC, without a store call), and one
// `admitTurn` mutation (kind `chat`: session record, conversation, quotas, daily budget with the
// in-flight reservation). A refusal consumed nothing; an admitted turn has consumed its message
// quota whatever happens next. Then the stream opens and `chat/turn.ts` runs the turn. The
// concurrency slot and the turn's lease are released when the stream ends, after `turns.finish`.
import {
  type ChatRequest,
  ChatRequestSchema,
  type ConversationId,
  codePointLength,
  type FinishTurnResult,
  normaliseVisitorText,
  type ServiceConfig,
  SSE_ABORT_FLUSH_MS,
  SSE_STREAM_GRACE_MS,
} from "@askfolio/shared";
import type { Context } from "hono";
import type { z } from "zod";
import type { AppEnv, PostHandler } from "../app.js";
import { newConversationId, newTurnId } from "../chat/persist.js";
import { type ChatEngine, ERROR_TEXT, runChatTurn } from "../chat/turn.js";
import type { Rejection } from "../http-errors.js";
import type { Logger } from "../logger.js";
import { type Check, type RequestState, schemaCheck, UNAUTHORIZED } from "../pipeline.js";
import type { SnapshotVersion } from "../snapshot/version.js";
import { openSseStream } from "../sse/writer.js";
import { admissionRejection, usageFields } from "../state/usage.js";
import type { ServiceState } from "../state/wiring.js";
import { createScopeView } from "../tools/index.js";

/**
 * A schema failure whose only issue is the scope grammar (a `custom` issue at path `scope`) is
 * `invalid_scope`; any other failure, a missing or non-string scope included, `invalid_request`.
 */
export function classifyChatSchemaError(error: z.ZodError): Rejection | null {
  const [issue, ...rest] = error.issues;
  if (
    issue !== undefined &&
    rest.length === 0 &&
    issue.code === "custom" &&
    issue.path.length === 1 &&
    issue.path[0] === "scope"
  ) {
    return { code: "invalid_scope" };
  }
  return null;
}

/** The `ChatRequest` body, its message normalised and measured (docs/03 §1, §6, §10). */
export function chatSchemaCheck(config: Pick<ServiceConfig, "maxMessageChars">): Check {
  const schema = schemaCheck(ChatRequestSchema, classifyChatSchemaError);
  return async (state) => {
    const rejection = await schema(state);
    if (rejection !== null) return rejection;
    const payload = state.payload as ChatRequest;
    const message = normaliseVisitorText(payload.message);
    if (message === "") return { code: "invalid_request", message: "The message is empty." };
    if (codePointLength(message) > config.maxMessageChars) {
      return { code: "payload_too_large", message: "The message is too long." };
    }
    state.payload = { ...payload, message } satisfies ChatRequest;
    return null;
  };
}

/** The scope the chat body names, for `scopeCheck`. */
export function chatScopeOf(state: RequestState): string {
  return (state.payload as ChatRequest).scope;
}

export type ChatRouteOptions = {
  /** Turn deadline instead of `ASKFOLIO_TURN_TIMEOUT_MS` (tests). */
  readonly deadlineMs?: number;
  /** Stream bound past the deadline instead of `SSE_STREAM_GRACE_MS` (tests). */
  readonly graceMs?: number;
  /** Time the bound's final events get before the abort, instead of `SSE_ABORT_FLUSH_MS` (tests). */
  readonly flushMs?: number;
  /** Keepalive interval instead of 15 s (tests). */
  readonly keepaliveMs?: number;
  /** Receives the background work a turn leaves after `done` (observation mode). */
  readonly track?: (task: Promise<unknown>) => void;
};

export type ChatRouteDeps = {
  readonly config: ServiceConfig;
  readonly snapshot: SnapshotVersion | null;
  readonly state: ServiceState;
  readonly engine: ChatEngine;
  readonly logger: Logger;
  readonly options?: ChatRouteOptions;
};

const retryAfter = (seconds: number): Readonly<Record<string, string>> => ({
  "Retry-After": String(seconds),
});

export function chatHandler(deps: ChatRouteDeps): PostHandler {
  const { config, state, engine, logger } = deps;
  const options = deps.options ?? {};
  return async (c: Context<AppEnv>, request: RequestState): Promise<Response | Rejection> => {
    const payload = request.payload as ChatRequest;
    const session = request.session;
    const snapshot = deps.snapshot;
    if (session === undefined || snapshot === null) {
      throw new Error("chat: the pipeline did not verify the token and the scope");
    }
    c.set("scope", payload.scope);
    const view = createScopeView(snapshot, payload.scope);
    if (view === null) return { code: "invalid_scope" };
    const requestId = c.get("requestId");
    const newConversation = payload.conversationId === undefined;
    const conversationId: ConversationId =
      payload.conversationId ?? newConversationId(state.random);

    const ipHash = await state.ipHasher.hash(c.get("clientKey"));
    c.set("ipHash", ipHash);
    const provider = state.budget.providerRefusal();
    if (provider !== null) {
      return { code: "budget_exhausted", headers: retryAfter(provider.retryAfterSeconds) };
    }

    const startedAt = state.clock();
    const { admission, turn: lease } = await state.holder.admitTurn({
      now: startedAt,
      kind: "chat",
      session,
      ipHash,
      conversationId: newConversation ? null : conversationId,
      scope: payload.scope,
      limits: {
        maxTurnsPerConversation: config.maxTurnsPerConversation,
        sessionMaxMessages: config.sessionMaxMessages,
        rateSessionPerHour: config.rateSessionPerHour,
        rateIpPerHour: config.rateIpPerHour,
        rateIpPerDay: config.rateIpPerDay,
        rateJobOfferPerSession: config.rateJobOfferPerSession,
        rateJobOfferIpPerDay: config.rateJobOfferIpPerDay,
      },
      budgetUsd: config.dailyBudgetUsd,
      reservedUsd: state.slots.reservedUsd(),
      visitorBudgetUsd: config.visitorDailyBudgetUsd,
    });
    // docs/03 §2.2: the share counts the turn once `turns.finish` recorded it, else the admission's.
    const usage = (finished?: FinishTurnResult | null) =>
      usageFields(
        state.holder,
        config.visitorDailyBudgetUsd,
        finished?.visitorSpend ?? admission.visitorSpend,
      );
    if (!admission.ok) {
      switch (admission.code) {
        case "unauthorized":
          return UNAUTHORIZED;
        case "invalid_request":
          return { code: "invalid_request", message: "The conversation has another scope." };
        case "not_found":
          return { code: "not_found", message: "The conversation was not found." };
        case "conversation_limit":
          return { code: "conversation_limit" };
        case "rate_limited":
        case "budget_exhausted":
          return admissionRejection({ ...admission, code: admission.code }, usage());
      }
    }
    if (lease === null) throw new Error("chat: an admitted turn has no lease");

    // The turn is admitted: from here `turns.finish` runs exactly once, and the slot and the lease
    // are released when the stream ends, not when this handler returns.
    const releases = request.releases.splice(0);
    const history = admission.value.history;
    const turnId = newTurnId(state.random);
    const deadlineMs = options.deadlineMs ?? config.turnTimeoutMs;
    const flushMs = options.flushMs ?? SSE_ABORT_FLUSH_MS;
    // The stream never outlives the deadline plus its margin, the final flush included.
    const boundMs = Math.max(0, deadlineMs + (options.graceMs ?? SSE_STREAM_GRACE_MS) - flushMs);
    return openSseStream(
      c,
      async (writer) => {
        try {
          await runChatTurn(
            {
              config,
              engine,
              holder: state.holder,
              clock: state.clock,
              random: state.random,
              logger,
              deadlineMs,
              ...(options.track === undefined ? {} : { track: options.track }),
            },
            {
              requestId,
              turnId,
              startedAt,
              view,
              message: payload.message,
              history,
              conversationId,
              newConversation,
              sessionId: session.sessionId,
              ipHash,
              lease,
              usage,
            },
            writer,
          );
        } finally {
          lease.release();
          for (const release of releases) release();
        }
      },
      {
        ...(options.keepaliveMs === undefined ? {} : { keepaliveMs: options.keepaliveMs }),
        bound: {
          ms: boundMs,
          flushMs,
          onExpire: (writer) => {
            logger.warn({ event: "chat_stream_expired", requestId }, "stream bound reached");
            void writer.send("error", {
              code: "service_unavailable",
              message: ERROR_TEXT.service_unavailable,
            });
            void writer.send("done", { turnId, status: "error", ...usage() });
          },
        },
        socket: c.env?.incoming?.socket ?? null,
        response: c.env?.outgoing ?? null,
        onError: (error) =>
          logger.error(
            {
              event: "chat_stream_failed",
              requestId,
              errorClass: error instanceof Error ? error.name : typeof error,
            },
            "the chat stream failed",
          ),
      },
    );
  };
}
