// What the two turn routes, `POST /v1/chat` and `POST /v1/job-offer`, do the same way around their
// own flow (docs/03-api-contract.md §2.1, §2.2, §8; docs/05 §8.2; docs/06 §4.7): the one
// `turns.admit` with the configured limits and budgets, the `usage` of their answers, and the
// opening of the turn's bounded stream.
import {
  type AdmitTurnInput,
  type FinishTurnResult,
  type ServiceConfig,
  SSE_ABORT_FLUSH_MS,
  SSE_STREAM_GRACE_MS,
  type UsageFields,
} from "@askfolio/shared";
import { errorClassOf } from "@askfolio/state";
import type { Context } from "hono";
import type { AppEnv } from "../app.js";
import { ERROR_TEXT } from "../chat/turn.js";
import type { Logger } from "../logger.js";
import { openSseStream, type SseWriter } from "../sse/writer.js";
import type { TurnAdmission } from "../state/holder.js";
import { usageFields } from "../state/usage.js";
import type { ServiceState } from "../state/wiring.js";

export type TurnAdmissionConfig = Pick<
  ServiceConfig,
  | "maxTurnsPerConversation"
  | "sessionMaxMessages"
  | "rateSessionPerHour"
  | "rateIpPerHour"
  | "rateIpPerDay"
  | "rateJobOfferPerSession"
  | "rateJobOfferIpPerDay"
  | "dailyBudgetUsd"
  | "visitorDailyBudgetUsd"
>;

/** An admission, with the fields of docs/03 §2.2 for the answers of its request. */
export type RouteAdmission = TurnAdmission & {
  /** The visitor's share from `finished`'s counter once `turns.finish` recorded the turn, else the admission's; `budget` now. */
  readonly usage: (finished?: FinishTurnResult | null) => UsageFields;
};

/** One `turns.admit` of a request, with every quota limit, the daily budget, the in-flight reservation and the visitor's ceiling. */
export async function admitRouteTurn(
  state: Pick<ServiceState, "holder" | "slots">,
  config: TurnAdmissionConfig,
  request: Pick<AdmitTurnInput, "now" | "kind" | "session" | "ipHash" | "conversationId" | "scope">,
): Promise<RouteAdmission> {
  const { admission, turn } = await state.holder.admitTurn({
    now: request.now,
    kind: request.kind,
    session: request.session,
    ipHash: request.ipHash,
    conversationId: request.conversationId,
    scope: request.scope,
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
  const usage = (finished?: FinishTurnResult | null) =>
    usageFields(
      state.holder,
      config.visitorDailyBudgetUsd,
      finished?.visitorSpend ?? admission.visitorSpend,
    );
  return { admission, turn, usage };
}

/** The test overrides of a turn's stream. */
export type TurnStreamOptions = {
  /** Stream bound past the deadline instead of `SSE_STREAM_GRACE_MS`. */
  readonly graceMs?: number;
  /** Time the bound's final events get before the abort, instead of `SSE_ABORT_FLUSH_MS`. */
  readonly flushMs?: number;
  /** Keepalive interval instead of 15 s. */
  readonly keepaliveMs?: number;
};

type TurnKind = AdmitTurnInput["kind"];

const STREAM_FAILED: Readonly<Record<TurnKind, string>> = Object.freeze({
  chat: "the chat stream failed",
  job_offer: "the job-offer stream failed",
});

/**
 * Opens the stream of an admitted turn under its bound: the deadline plus its margin, the final
 * flush included. Past the bound `<kind>_stream_expired` (`chat_stream_expired`,
 * `job_offer_stream_expired`) is logged and `error service_unavailable` and `done { status:
 * "error" }` are queued; an error `run` lets through is logged as `<kind>_stream_failed`.
 */
export function openTurnStream(
  c: Context<AppEnv>,
  turn: {
    readonly kind: TurnKind;
    readonly requestId: string;
    readonly turnId: string;
    readonly deadlineMs: number;
    readonly usage: () => UsageFields;
    readonly logger: Logger;
    readonly options: TurnStreamOptions;
  },
  run: (writer: SseWriter) => Promise<void>,
): Response {
  const { kind, requestId, turnId, logger, options } = turn;
  const flushMs = options.flushMs ?? SSE_ABORT_FLUSH_MS;
  // The stream never outlives the deadline plus its margin, the final flush included.
  const boundMs = Math.max(0, turn.deadlineMs + (options.graceMs ?? SSE_STREAM_GRACE_MS) - flushMs);
  return openSseStream(c, run, {
    ...(options.keepaliveMs === undefined ? {} : { keepaliveMs: options.keepaliveMs }),
    bound: {
      ms: boundMs,
      flushMs,
      onExpire: (writer) => {
        logger.warn({ event: `${kind}_stream_expired`, requestId }, "stream bound reached");
        void writer.send("error", {
          code: "service_unavailable",
          message: ERROR_TEXT.service_unavailable,
        });
        void writer.send("done", { turnId, status: "error", ...turn.usage() });
      },
    },
    socket: c.env?.incoming?.socket ?? null,
    response: c.env?.outgoing ?? null,
    onError: (error) =>
      logger.error(
        { event: `${kind}_stream_failed`, requestId, errorClass: errorClassOf(error) },
        STREAM_FAILED[kind],
      ),
  });
}
