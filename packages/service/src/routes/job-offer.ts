// `POST /v1/job-offer` (docs/03-api-contract.md §2.1, §7, §8; docs/09-job-offer-analysis.md;
// docs/06 §4.6, §4.7; AGENTS.md rule 9). The pipeline runs the checks in the order of §2.1, the
// first failure answered as a plain HTTP error:
//
//   origin → shutdown gate → content type (JSON or multipart) → body size (JSON:
//   `ASKFOLIO_JOB_OFFER_MAX_BODY_BYTES`; multipart: `ASKFOLIO_PDF_MAX_BYTES + 65536`, aborted at the
//   limit) → bearer token → body: JSON `{ text }` normalised (`normaliseOfferText`), below
//   `ASKFOLIO_JOB_OFFER_MIN_CHARS` `400`, above `ASKFOLIO_JOB_OFFER_MAX_CHARS` `413`; multipart
//   exactly one `file` part, `application/pdf`, `%PDF-`, in memory (`job-offer/multipart.ts`) →
//   scope `all` (a loaded snapshot) → concurrency slots
//
// then this handler: the IP hash, the provider-402 flag, one `admitTurn` (kind `job_offer`:
// session record, job-offer quotas of the session and the IP, daily budget), then, for a PDF, the
// extraction in a fresh child process through the FIFO queue (`job-offer/pdf-worker.ts`), and only
// then the stream opens. A refusal before admission consumed nothing. Once admitted, the request
// has consumed its job-offer quota: an unreadable PDF (`422 document_unreadable`) or a queue wait
// past `ASKFOLIO_PDF_TIMEOUT_MS` (`503`) does not give it back; such a request ends with one
// `turns.finish` without ledger rows and a question-log row with `finish = 'error'` (S53).
//
// The upload's bytes and the offer text stay in memory: the PDF buffer is dropped as soon as the
// extraction returned, the text when the stream ends. Neither is logged nor stored.
import {
  codePointLength,
  type FinishTurnResult,
  type JobOfferTextRequest,
  JobOfferTextRequestSchema,
  normaliseOfferText,
  type ServiceConfig,
  SSE_ABORT_FLUSH_MS,
  SSE_STREAM_GRACE_MS,
} from "@askfolio/shared";
import type { Context } from "hono";
import type { AppEnv, PostHandler } from "../app.js";
import { newTurnId } from "../chat/persist.js";
import { type ChatEngine, ERROR_TEXT } from "../chat/turn.js";
import type { Rejection } from "../http-errors.js";
import { parsePdfUpload } from "../job-offer/multipart.js";
import {
  type AnalysedOffer,
  type JobOfferEngine,
  jobOfferFinishInput,
  jobOfferQuestionLogRow,
  runJobOffer,
} from "../job-offer/run.js";
import type { Logger } from "../logger.js";
import { type Check, type RequestState, schemaCheck, UNAUTHORIZED } from "../pipeline.js";
import type { SnapshotVersion } from "../snapshot/version.js";
import { openSseStream } from "../sse/writer.js";
import type { TurnLease } from "../state/holder.js";
import { admissionRejection, usageFields } from "../state/usage.js";
import type { ServiceState } from "../state/wiring.js";
import { createScopeView } from "../tools/index.js";

/** The checked body of a job-offer request. */
export type JobOfferPayload =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "pdf"; bytes: Uint8Array | null };

/** The scope of every analysis (docs/03 §7): not sent by the client. */
export const JOB_OFFER_SCOPE = "all";

export type JobOfferCheckConfig = Pick<
  ServiceConfig,
  "jobOfferMinChars" | "jobOfferMaxChars" | "pdfMaxBytes"
>;

/** The body: pasted text or one PDF part (docs/03 §7, docs/09 §1). */
export function jobOfferSchemaCheck(config: JobOfferCheckConfig): Check {
  const json = schemaCheck(JobOfferTextRequestSchema);
  return async (state) => {
    if (state.mediaType === "multipart") {
      const body = state.body ?? new Uint8Array(0);
      const upload = await parsePdfUpload(
        body,
        state.request.headers.get("content-type") ?? "",
        config.pdfMaxBytes,
      );
      // The raw body is not needed any more: only the file's bytes are kept, until extraction.
      state.body = undefined;
      if (!upload.ok) return upload.rejection;
      state.payload = { kind: "pdf", bytes: upload.bytes } satisfies JobOfferPayload;
      return null;
    }
    const rejection = await json(state);
    state.body = undefined;
    if (rejection !== null) return rejection;
    const text = normaliseOfferText((state.payload as JobOfferTextRequest).text);
    const length = codePointLength(text);
    if (length < config.jobOfferMinChars) {
      return { code: "invalid_request", message: "The job offer text is too short." };
    }
    if (length > config.jobOfferMaxChars) {
      return { code: "payload_too_large", message: "The job offer text is too long." };
    }
    state.payload = { kind: "text", text } satisfies JobOfferPayload;
    return null;
  };
}

/** The scope `scopeCheck` checks: always `all`. */
export function jobOfferScopeOf(_state: RequestState): string {
  return JOB_OFFER_SCOPE;
}

export type JobOfferRouteOptions = {
  /** Analysis deadline instead of `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` (tests). */
  readonly deadlineMs?: number;
  /** Stream bound past the deadline instead of `SSE_STREAM_GRACE_MS` (tests). */
  readonly graceMs?: number;
  readonly flushMs?: number;
  readonly keepaliveMs?: number;
};

export type JobOfferRouteDeps = {
  readonly config: ServiceConfig;
  readonly snapshot: SnapshotVersion | null;
  readonly state: ServiceState;
  readonly engine: ChatEngine;
  readonly jobOffer: JobOfferEngine;
  readonly logger: Logger;
  readonly options?: JobOfferRouteOptions;
};

const retryAfter = (seconds: number): Readonly<Record<string, string>> => ({
  "Retry-After": String(seconds),
});

const UNREADABLE: Rejection = Object.freeze({ code: "document_unreadable" });

/** `text` cut to at most `max` code points, and whether it was cut. */
function truncateCodePoints(text: string, max: number): { text: string; truncated: boolean } {
  let count = 0;
  let index = 0;
  for (const character of text) {
    if (count === max) return { text: text.slice(0, index), truncated: true };
    count += 1;
    index += character.length;
  }
  return { text, truncated: false };
}

export function jobOfferHandler(deps: JobOfferRouteDeps): PostHandler {
  const { config, state, engine, jobOffer, logger } = deps;
  const options = deps.options ?? {};
  return async (c: Context<AppEnv>, request: RequestState): Promise<Response | Rejection> => {
    const payload = request.payload as JobOfferPayload;
    const session = request.session;
    const snapshot = deps.snapshot;
    if (session === undefined || snapshot === null) {
      throw new Error("job offer: the pipeline did not verify the token and the scope");
    }
    c.set("scope", JOB_OFFER_SCOPE);
    const view = createScopeView(snapshot, JOB_OFFER_SCOPE);
    if (view === null) return { code: "service_unavailable" };
    const requestId = c.get("requestId");

    const ipHash = await state.ipHasher.hash(c.get("clientKey"));
    c.set("ipHash", ipHash);
    const provider = state.budget.providerRefusal();
    if (provider !== null) {
      return { code: "budget_exhausted", headers: retryAfter(provider.retryAfterSeconds) };
    }

    const startedAt = state.clock();
    const { admission, turn: lease } = await state.holder.admitTurn({
      now: startedAt,
      kind: "job_offer",
      session,
      ipHash,
      conversationId: null,
      scope: JOB_OFFER_SCOPE,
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
    // docs/03 §2.2: the share counts the analysis once `turns.finish` recorded it, else the admission's.
    const usage = (finished?: FinishTurnResult | null) =>
      usageFields(
        state.holder,
        config.visitorDailyBudgetUsd,
        finished?.visitorSpend ?? admission.visitorSpend,
      );
    if (!admission.ok) {
      if (admission.code === "unauthorized") return UNAUTHORIZED;
      if (admission.code === "rate_limited" || admission.code === "budget_exhausted") {
        return admissionRejection({ ...admission, code: admission.code }, usage());
      }
      return {
        code: admission.code,
        ...(admission.retryAfterSeconds === undefined
          ? {}
          : { headers: retryAfter(admission.retryAfterSeconds) }),
      };
    }
    if (lease === null) throw new Error("job offer: an admitted analysis has no lease");

    // Admitted: from here `turns.finish` runs exactly once.
    let offer: AnalysedOffer;
    try {
      // The client's disconnect (`@hono/node-server` aborts the request's signal when the connection
      // closes before the response): it leaves the queue, or its child is killed.
      const disconnect = c.req.raw.signal;
      const prepared = await prepareOffer(deps, payload, requestId, disconnect);
      if (!prepared.ok) {
        await finishUnstreamed(deps, lease, {
          requestId,
          startedAt,
          sessionId: session.sessionId,
          ipHash,
          view,
          finish: prepared.aborted === true ? "client_abort" : "error",
        });
        lease.release();
        return prepared.rejection;
      }
      offer = prepared.offer;
    } catch (error) {
      await finishUnstreamed(deps, lease, {
        requestId,
        startedAt,
        sessionId: session.sessionId,
        ipHash,
        view,
        finish: "error",
      });
      lease.release();
      throw error;
    }

    // The stream opens; the slot and the lease are released when it ends, after `turns.finish`.
    const releases = request.releases.splice(0);
    const turnId = newTurnId(state.random);
    const deadlineMs = options.deadlineMs ?? config.jobOfferTimeoutMs;
    const flushMs = options.flushMs ?? SSE_ABORT_FLUSH_MS;
    const boundMs = Math.max(0, deadlineMs + (options.graceMs ?? SSE_STREAM_GRACE_MS) - flushMs);
    return openSseStream(
      c,
      async (writer) => {
        try {
          await runJobOffer(
            {
              config,
              engine,
              jobOffer,
              clock: state.clock,
              holder: state.holder,
              logger,
              deadlineMs,
            },
            {
              requestId,
              turnId,
              startedAt,
              view,
              offer,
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
            logger.warn({ event: "job_offer_stream_expired", requestId }, "stream bound reached");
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
              event: "job_offer_stream_failed",
              requestId,
              errorClass: error instanceof Error ? error.name : typeof error,
            },
            "the job-offer stream failed",
          ),
      },
    );
  };
}

type Prepared =
  | { readonly ok: true; readonly offer: AnalysedOffer }
  | { readonly ok: false; readonly rejection: Rejection; readonly aborted?: boolean };

/** The offer to analyse: the pasted text, or the PDF's text extracted after admission. */
async function prepareOffer(
  deps: JobOfferRouteDeps,
  payload: JobOfferPayload,
  requestId: string,
  signal: AbortSignal,
): Promise<Prepared> {
  const { config, jobOffer, logger } = deps;
  if (payload.kind === "text") {
    return {
      ok: true,
      offer: {
        kind: "text",
        text: payload.text,
        truncated: false,
        characters: codePointLength(payload.text),
      },
    };
  }
  const bytes = payload.bytes ?? new Uint8Array(0);
  // The upload's bytes leave the request state: dropped once the extraction returned.
  payload.bytes = null;
  const queued = await jobOffer.queue.run(
    () =>
      jobOffer.extract(bytes, {
        maxPages: config.pdfMaxPages,
        maxChars: config.pdfMaxChars,
        timeoutMs: config.pdfTimeoutMs,
        maxMemoryMb: config.pdfMaxMemoryMb,
        signal,
      }),
    signal,
  );
  const gone = queued.ok
    ? queued.value.ok === false && queued.value.reason === "aborted"
    : queued.reason === "aborted";
  if (gone || signal.aborted) {
    logger.info(
      { event: "job_offer_extraction_aborted", requestId },
      "the client left during extraction",
    );
    return { ok: false, aborted: true, rejection: { code: "service_unavailable" } };
  }
  if (!queued.ok) {
    logger.warn(
      { event: "job_offer_extraction_queued_out", requestId, reason: queued.reason },
      "PDF extraction: no worker within the wait bound",
    );
    return {
      ok: false,
      rejection: {
        code: "service_unavailable",
        message: "The document could not be processed now.",
      },
    };
  }
  const extracted = queued.value;
  if (!extracted.ok) {
    logger.info(
      { event: "job_offer_extraction_failed", requestId, reason: extracted.reason },
      "PDF extraction failed",
    );
    return { ok: false, rejection: UNREADABLE };
  }
  const normalised = normaliseOfferText(extracted.text);
  const cut = truncateCodePoints(normalised, config.pdfMaxChars);
  const characters = codePointLength(cut.text);
  if (characters < config.jobOfferMinChars) {
    logger.info(
      { event: "job_offer_extraction_failed", requestId, reason: "too_short" },
      "PDF extraction failed",
    );
    return { ok: false, rejection: UNREADABLE };
  }
  return {
    ok: true,
    offer: {
      kind: "pdf",
      text: cut.text,
      truncated: extracted.truncated || cut.truncated,
      characters,
      pages: extracted.pages,
    },
  };
}

/** The one `turns.finish` of an admitted request that never opened its stream (S53). */
async function finishUnstreamed(
  deps: JobOfferRouteDeps,
  lease: TurnLease,
  input: {
    readonly requestId: string;
    readonly startedAt: number;
    readonly sessionId: string;
    readonly ipHash: Parameters<typeof jobOfferQuestionLogRow>[0]["ipHash"];
    readonly view: NonNullable<ReturnType<typeof createScopeView>>;
    readonly finish: "error" | "client_abort";
  },
): Promise<void> {
  const { config, engine, jobOffer, logger, state } = deps;
  const now = state.clock();
  try {
    await lease.finish(
      jobOfferFinishInput({
        now,
        sessionId: input.sessionId,
        spend: [],
        config,
        questionLog: jobOfferQuestionLogRow({
          at: now,
          startedAt: input.startedAt,
          ipHash: input.ipHash,
          answerChars: 0,
          steps: 0,
          toolCalls: 0,
          touchedPrivate: false,
          outcome: null,
          finish: input.finish,
          costUsd: 0,
          model: config.llmModel,
          systemPromptVersion: engine.agent.systemPrompt.version,
          rubricVersion: engine.rubricVersion,
          snapshotVersion: input.view.version.name,
          jobOfferPromptVersion: jobOffer.prompt.version,
        }),
      }),
    );
  } catch (error) {
    logger.error(
      {
        event: "turn_finish_failed",
        requestId: input.requestId,
        errorClass: error instanceof Error ? error.name : typeof error,
        called: true,
      },
      "turns.finish failed",
    );
  }
}
