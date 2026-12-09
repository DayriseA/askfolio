// One admitted job-offer analysis on its open SSE stream (docs/09-job-offer-analysis.md §4, §7;
// docs/03 §8.2 to §8.4; docs/05 §5, §8.1, §8.2; AGENTS.md rules 5, 6, 7, 9, 12):
//
//   progress {exploring}            phase A: requirements (no tools, JSON)
//   progress {exploring, tool, path}* phase B: evidence (the three tools, ASKFOLIO_JOB_OFFER_MAX_STEPS)
//   progress {writing}              phase C: report (no tools, JSON, JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS)
//   post-processing (docs/09 §4.4), then validation (§4.5) with `progress {verifying}` per round
//   when phase B touched a private project's files
//   `result { report }` or `message` (the fixed refusal) ─▶ `sources` ─▶ `turns.finish` ─▶ `done`
//
// - Nothing but `progress` is sent before the outcome: the report is never streamed (rule 6), and a
//   refused analysis is never sent as `result`.
// - A phase output that fails its schema twice ends the stream with `error internal_error`; one
//   cut at its output cap twice (`runStructuredPhase`), a provider failure or the deadline
//   (`ASKFOLIO_JOB_OFFER_TIMEOUT_MS`, from the opening of the stream) with
//   `error service_unavailable`; then `done { status: "error" }`. So does a validation that
//   cannot conclude (a judge failure, a missing judge, a repeated phase C that fails): no
//   `result`, no `message`, no `sources` (D28). A disconnect aborts
//   the model calls, a running search and the judge, and nothing more is written.
// - `turns.finish` runs exactly once, `saved: false` (an analysis is never part of a
//   conversation), with every ledger row of the analysis (`job_offer` for each model call,
//   `judge` for each judge call) and the question-log row (`kind = 'job_offer'`, `question` null,
//   scope `all`, the job-offer prompt version). Its rows are re-sent with `recordSpend` when its
//   input cannot be built (rule 12).
// - Rule 9: the offer text lives in this function's memory and in the requests to the LLM
//   provider only. It is never logged (log lines carry counts, classes and outcomes), never sent to
//   the state store (the question-log row has no text and no hash of it), never written anywhere.
import {
  codePointLength,
  type FinishTurnInput,
  type FinishTurnResult,
  type IpHash,
  type JobOfferReport,
  JobOfferReportDraftSchema,
  type QuestionLogRow,
  QuestionLogRowSchema,
  renderReportText,
  type ServiceConfig,
  type SpendRow,
  type TurnFinish,
  type UsageFields,
  utcDayOf,
} from "@askfolio/shared";
import type { ModelMessage } from "ai";
import type { z } from "zod";
import { callPricingOf, type ModelCallRecord } from "../agent/cost.js";
import type { TurnResult } from "../agent/events.js";
import type { AgentTurn } from "../agent/loop.js";
import { spendTotal, turnSpendRows } from "../chat/persist.js";
import { buildSources } from "../chat/sources.js";
import { type ChatEngine, ERROR_TEXT, progressOf, TurnDeadlineError } from "../chat/turn.js";
import type { Logger } from "../logger.js";
import type { SseWriter } from "../sse/writer.js";
import type { Clock } from "../state/clock.js";
import { spendRow } from "../state/cost.js";
import type { TurnLease } from "../state/holder.js";
import { AGENT_TOOLS, type ScopeView } from "../tools/index.js";
import {
  privateIdsOfTurn,
  questionLogFields,
  type ValidationCall,
  type ValidationOutcome,
} from "../validation/index.js";
import type { PdfQueue } from "./pdf-queue.js";
import type { ExtractOutcome, PdfWorkerOptions } from "./pdf-worker.js";
import {
  type JobOfferPrompt,
  jobOfferInstructions,
  type OfferText,
  offerDataMessage,
  PHASE_A_NOTE,
  PHASE_B_EMPTY_NOTES,
  PHASE_B_FORCE_NOTE,
  PHASE_B_NOTE,
  PHASE_C_NOTE,
  PhaseASchema,
  type PhaseAttempt,
  type PhaseDeps,
  REPORT_MAX_OUTPUT_TOKENS,
  REQUIREMENTS_MAX_OUTPUT_TOKENS,
  reportRewriteNote,
  runStructuredPhase,
  type StructuredFailure,
  type StructuredResult,
} from "./phases.js";
import { postprocessReport } from "./postprocess.js";
import { refusalLanguageOf, validateReport } from "./validate.js";

/** What the job-offer route runs besides the chat engine: segment 3 and PDF extraction. */
export type JobOfferEngine = {
  readonly prompt: JobOfferPrompt;
  readonly queue: PdfQueue;
  /** One PDF in a fresh child process (`extractPdfText`; tests may replace it). */
  readonly extract: (bytes: Uint8Array, options: PdfWorkerOptions) => Promise<ExtractOutcome>;
  /** Provider exhaustion (402, key-limit 403) in phase A or C: sets the budget flag. */
  readonly onProviderExhausted?: () => void;
};

export type JobOfferRunConfig = PhaseDeps["config"] &
  Pick<ServiceConfig, "jobOfferMaxSteps" | "jobOfferMaxRequirements" | "maxOffTopicPerSession">;

export type JobOfferRunDeps = {
  readonly config: JobOfferRunConfig;
  readonly engine: ChatEngine;
  readonly jobOffer: JobOfferEngine;
  readonly clock: Clock;
  readonly holder: { recordSpend(input: { now: number; rows: SpendRow[] }): Promise<unknown> };
  readonly logger: Logger;
  /** `ASKFOLIO_JOB_OFFER_TIMEOUT_MS`. */
  readonly deadlineMs: number;
};

/** The offer as analysed, with what the report's `input` says of it. */
export type AnalysedOffer = OfferText & {
  /** Code points after normalisation and truncation. */
  readonly characters: number;
  /** PDF only. */
  readonly pages?: number;
};

export type JobOfferRunInput = {
  readonly requestId: string;
  readonly turnId: string;
  /** When the request reached its admission step. */
  readonly startedAt: number;
  readonly view: ScopeView;
  readonly offer: AnalysedOffer;
  readonly sessionId: string;
  readonly ipHash: IpHash;
  readonly lease: TurnLease;
  /**
   * The fields of docs/03 §2.2 for `done` (the routes always pass it): the visitor's share from the finish's counter, or the
   * admission's when the finish failed, and `budget` now.
   */
  readonly usage?: (finished: FinishTurnResult | null) => UsageFields;
};

type StreamErrorCode = "service_unavailable" | "internal_error";

/** A phase that cannot go on, with the stream error it gives. */
class AnalysisStop extends Error {
  override readonly name = "AnalysisStop";
  constructor(readonly code: StreamErrorCode | null) {
    super("the analysis stopped");
  }
}

function errorClassOf(error: unknown): string {
  if (error instanceof Error) return error.name || error.constructor.name;
  return typeof error;
}

const NOT_JUDGED = Object.freeze({
  judge_verdict: "not_applied",
  judge_probability: null,
  rewrites: 0,
  precheck_flags: null,
} satisfies Partial<QuestionLogRow>);

export type JobOfferQuestionLogInput = {
  readonly at: number;
  readonly startedAt: number;
  readonly ipHash: IpHash;
  /** Code points of the delivered text (the rendered report, or the refusal); 0 when none. */
  readonly answerChars: number;
  /** Model calls of the analysis. */
  readonly steps: number;
  readonly toolCalls: number;
  readonly touchedPrivate: boolean;
  readonly outcome: ValidationOutcome | null;
  readonly finish: TurnFinish;
  readonly costUsd: number;
  readonly model: string;
  readonly systemPromptVersion: string;
  readonly rubricVersion: string;
  readonly snapshotVersion: string;
  readonly jobOfferPromptVersion: string;
};

/** The question-log row of an analysis: no text of the offer or of the report (rule 9). */
export function jobOfferQuestionLogRow(input: JobOfferQuestionLogInput): QuestionLogRow {
  return QuestionLogRowSchema.parse({
    at: input.at,
    day: utcDayOf(input.at),
    ip_hash: input.ipHash,
    kind: "job_offer",
    scope: "all",
    question: null,
    answer_chars: input.answerChars,
    steps: input.steps,
    tool_calls: input.toolCalls,
    touched_private: input.touchedPrivate,
    ...(input.outcome === null ? NOT_JUDGED : questionLogFields(input.outcome)),
    finish: input.finish,
    cost_usd: input.costUsd,
    latency_ms: Math.max(0, Math.round(input.at - input.startedAt)),
    model: input.model,
    system_prompt_version: input.systemPromptVersion,
    rubric_version: input.rubricVersion,
    snapshot_version: input.snapshotVersion,
    job_offer_prompt_version: input.jobOfferPromptVersion,
  } satisfies z.input<typeof QuestionLogRowSchema>);
}

/** The `turns.finish` input of an analysis: never saved, no conversation (docs/05 §8.2). */
export function jobOfferFinishInput(input: {
  readonly now: number;
  readonly sessionId: string;
  readonly spend: readonly SpendRow[];
  readonly questionLog: QuestionLogRow;
  readonly config: Pick<ServiceConfig, "maxOffTopicPerSession">;
}): FinishTurnInput {
  return {
    now: input.now,
    kind: "job_offer",
    sessionId: input.sessionId,
    conversationId: null,
    scope: "all",
    saved: false,
    messages: null,
    spend: [...input.spend],
    questionLog: input.questionLog,
    offTopic: false,
    limits: { maxOffTopicPerSession: input.config.maxOffTopicPerSession },
  };
}

type Delivered =
  | { readonly kind: "result"; readonly report: JobOfferReport; readonly text: string }
  | { readonly kind: "refusal"; readonly text: string };

export async function runJobOffer(
  deps: JobOfferRunDeps,
  input: JobOfferRunInput,
  writer: SseWriter,
): Promise<void> {
  const { clock, engine, logger, config } = deps;
  const { turnId, view } = input;
  const deadline = new AbortController();
  const stop = AbortSignal.any([writer.signal, deadline.signal]);
  const endsAt = Date.now() + deps.deadlineMs;
  const remainingMs = (): number => Math.max(1, endsAt - Date.now());
  const deadlineTimer = setTimeout(() => deadline.abort(new TurnDeadlineError()), deps.deadlineMs);
  deadlineTimer.unref?.();

  const phaseDeps: PhaseDeps = {
    config,
    model: engine.agent.model,
    ...(deps.jobOffer.onProviderExhausted === undefined
      ? {}
      : { onProviderExhausted: deps.jobOffer.onProviderExhausted }),
  };
  // Every model call of the analysis, as it returned (rule 12): `job_offer` rows.
  const modelCalls: { at: number; call: ModelCallRecord }[] = [];
  const recordCall = (call: ModelCallRecord): void => {
    modelCalls.push({ at: clock(), call });
  };
  const validationCalls: ValidationCall[] = [];
  let turn: AgentTurn | null = null;
  let evidence: TurnResult | null = null;
  let outcome: ValidationOutcome | null = null;
  let delivered: Delivered | null = null;
  let failure: StreamErrorCode | null = null;
  let phase = "requirements";

  // Why a phase stopped, logged with classes, finish reasons and schema issue paths only (never a
  // text, S83 (k)); the stream error it gives. `attempts` lists the calls of a structured phase.
  const stopped = (
    structured: StructuredFailure | string,
    errorClass?: string,
    attempts: readonly PhaseAttempt[] = [],
  ): AnalysisStop => {
    const last = attempts.at(-1);
    logger.warn(
      {
        event: "job_offer_failed",
        requestId: input.requestId,
        phase,
        failure: structured,
        errorClass: errorClass ?? null,
        finishReason: last?.finishReason ?? null,
        issues: last?.issues ?? null,
        attempts,
      },
      "the job-offer analysis stopped",
    );
    if (structured === "schema") return new AnalysisStop("internal_error");
    return new AnalysisStop(writer.disconnected ? null : "service_unavailable");
  };
  // A structured phase that needed more than one call and did not stop the analysis (S83 (k)).
  const retried = <T>(name: string, result: StructuredResult<T>): StructuredResult<T> => {
    if (result.attempts.length > 1) {
      logger.info(
        {
          event: "job_offer_phase_retried",
          requestId: input.requestId,
          phase: name,
          ok: result.ok,
          failure: result.ok ? null : result.failure,
          attempts: result.attempts,
        },
        "a job-offer phase needed more than one call",
      );
    }
    // An answer that passed once the text around its object was ignored (task 27b): counts only.
    const accepted = result.ok ? result.attempts.at(-1) : undefined;
    if (accepted?.extraction !== undefined) {
      logger.info(
        {
          event: "job_offer_answer_extracted",
          requestId: input.requestId,
          phase: name,
          kind: accepted.kind,
          ...accepted.extraction,
        },
        "a job-offer answer passed once the text around its object was ignored",
      );
    }
    return result;
  };

  try {
    try {
      const instructions = jobOfferInstructions(
        engine.agent.systemPrompt,
        deps.jobOffer.prompt,
        view.version,
      );
      const base: ModelMessage[] = [
        offerDataMessage(input.offer),
        { role: "user", content: PHASE_A_NOTE },
      ];

      // Phase A: requirements.
      await writer.send("progress", { stage: "exploring" });
      const requirements = await runStructuredPhase(phaseDeps, {
        view,
        instructions,
        messages: base,
        schema: PhaseASchema,
        maxOutputTokens: REQUIREMENTS_MAX_OUTPUT_TOKENS,
        remainingMs,
        abortSignal: stop,
        onCall: recordCall,
      });
      if (!requirements.ok) {
        throw stopped(requirements.failure, requirements.errorClass, requirements.attempts);
      }
      retried("requirements", requirements);
      const language = requirements.value.language;
      const kept = {
        ...requirements.value,
        requirements: requirements.value.requirements.slice(0, config.jobOfferMaxRequirements),
      };

      // Phase B: evidence, through the tool loop of the runtime.
      phase = "evidence";
      const evidenceMessages: ModelMessage[] = [
        ...base,
        { role: "assistant", content: JSON.stringify(kept) },
        { role: "user", content: PHASE_B_NOTE },
      ];
      turn = engine.agent.runLoop({
        view,
        request: { instructions, messages: evidenceMessages, tools: AGENT_TOOLS },
        maxSteps: config.jobOfferMaxSteps,
        totalMs: remainingMs(),
        forceAnswerNote: PHASE_B_FORCE_NOTE,
        emptyAnswer: PHASE_B_EMPTY_NOTES,
        conversationId: null,
        abortSignal: stop,
      });
      for await (const event of turn) {
        if (event.type === "tool-call") await writer.send("progress", progressOf(event));
        else if (event.type === "step-finish") recordCall(event.call);
        else if (event.type === "finish") evidence = event.result;
      }
      const ended: TurnResult | null = evidence;
      if (ended === null) throw new Error("the evidence phase ended without a result");
      if ((ended.finish === "error" && !ended.emptyAnswer) || ended.finish === "client_abort") {
        throw stopped(ended.error?.kind ?? ended.finish, ended.error?.errorClass);
      }
      const trace = turn.trace;

      // Phase C: the report.
      phase = "report";
      await writer.send("progress", { stage: "writing" });
      const reportMessages: ModelMessage[] = [
        ...evidenceMessages,
        ...ended.responseMessages,
        { role: "user", content: PHASE_C_NOTE },
      ];
      const draftPhase = (messages: readonly ModelMessage[], signal: AbortSignal) =>
        runStructuredPhase(phaseDeps, {
          view,
          instructions,
          messages,
          schema: JobOfferReportDraftSchema,
          maxOutputTokens: REPORT_MAX_OUTPUT_TOKENS,
          remainingMs,
          abortSignal: signal,
          onCall: recordCall,
        });
      const context = {
        tiers: view.version.tiers,
        evidencePaths: new Set([...trace.reads.map((read) => read.path), ...trace.matchedPaths]),
        maxRequirements: config.jobOfferMaxRequirements,
        input: {
          kind: input.offer.kind,
          characters: input.offer.characters,
          ...(input.offer.pages === undefined ? {} : { pages: input.offer.pages }),
          truncated: input.offer.truncated,
        },
      };
      const draft = await draftPhase(reportMessages, stop);
      if (!draft.ok) throw stopped(draft.failure, draft.errorClass, draft.attempts);
      retried("report", draft);
      let lastAnswer = draft.answer;
      const report = postprocessReport(draft.value, context);

      // Validation (docs/09 §4.5): phase C again on a rejection.
      phase = "validation";
      const validated = await validateReport(engine.validation, {
        view,
        touchedProjects: trace.touchedProjects,
        report,
        refusalLanguage: refusalLanguageOf(language),
        request: { instructions, messages: reportMessages, tools: AGENT_TOOLS },
        abortSignal: stop,
        onVerifying: async () => {
          await writer.send("progress", { stage: "verifying" });
        },
        onCall: (call) => validationCalls.push(call),
        regenerate: async ({ reason, privateIds, abortSignal }) => {
          const next = retried(
            "report_rewrite",
            await draftPhase(
              [
                ...reportMessages,
                { role: "assistant", content: lastAnswer },
                { role: "user", content: reportRewriteNote(reason, privateIds) },
              ],
              abortSignal ?? stop,
            ),
          );
          if (!next.ok) return { ok: false, errorClass: `report_${next.failure}` };
          lastAnswer = next.answer;
          return { ok: true, report: postprocessReport(next.value, context) };
        },
      });
      outcome = validated.outcome;
      if (validated.outcome.aborted || stop.aborted) throw stopped("aborted");
      // The validation could not conclude (D28): the analysis fails like a failed model call.
      if (validated.kind === "none") throw stopped("validation");

      phase = "delivery";
      const sources = (answer: boolean) =>
        buildSources({
          view,
          reads: trace.reads,
          delivered: answer ? "answer" : "private_code_refusal",
        });
      if (validated.kind === "report") {
        const sent = await writer.send("result", { report: validated.report });
        if (sent && !writer.finished) {
          delivered = {
            kind: "result",
            report: validated.report,
            text: renderReportText(validated.report),
          };
          await writer.send("sources", sources(true));
        }
      } else {
        const sent = await writer.send("message", {
          text: validated.text,
          mode: "buffered",
          validation: "refused",
        });
        if (sent && !writer.finished) {
          delivered = { kind: "refusal", text: validated.text };
          await writer.send("sources", sources(false));
        }
      }
    } catch (error) {
      if (error instanceof AnalysisStop) {
        failure = error.code;
      } else {
        logger.error(
          {
            event: "job_offer_failed",
            requestId: input.requestId,
            phase,
            errorClass: errorClassOf(error),
          },
          "the job-offer analysis failed",
        );
        failure = "internal_error";
      }
      // Past the deadline or the stream bound, nothing is delivered late.
      if (failure === null && !writer.disconnected) failure = "service_unavailable";
    }
    if (failure !== null) {
      await writer.send("error", { code: failure, message: ERROR_TEXT[failure] });
    }

    // The end of the analysis: one `turns.finish`, whatever happened.
    const timedOut = deadline.signal.aborted || (writer.signal.aborted && !writer.disconnected);
    const finish: TurnFinish =
      delivered !== null && failure === null
        ? (evidence as TurnResult | null)?.finish === "step_limit"
          ? "step_limit"
          : "ok"
        : writer.disconnected
          ? "client_abort"
          : failure !== null || timedOut
            ? "error"
            : "client_abort";
    const now = clock();
    let spend: SpendRow[] = [];
    let costUsd = 0;
    let finishCalled = false;
    let finished = false;
    let finishResult: FinishTurnResult | null = null;
    try {
      spend = [
        ...modelCalls.map(({ at, call }) =>
          spendRow({
            at,
            kind: "job_offer",
            requestId: input.requestId,
            model: call.model,
            usage: call,
            costUsd: call.costUsd,
            costSource: call.costSource,
            budgetWeight: call.budgetWeight,
          }),
        ),
        ...turnSpendRows({ requestId: input.requestId, agentCalls: [], validationCalls }),
      ];
      costUsd = spendTotal(spend);
      const touched = turn?.trace.touchedProjects ?? new Map();
      const finishInput = jobOfferFinishInput({
        now,
        sessionId: input.sessionId,
        spend,
        config,
        questionLog: jobOfferQuestionLogRow({
          at: now,
          startedAt: input.startedAt,
          ipHash: input.ipHash,
          answerChars: delivered === null ? 0 : codePointLength(delivered.text),
          steps: modelCalls.length,
          toolCalls: turn?.trace.toolCalls ?? 0,
          touchedPrivate:
            privateIdsOfTurn({ scope: view.scope, version: view.version, touchedProjects: touched })
              .length > 0,
          outcome,
          finish,
          costUsd,
          model: modelCalls.at(-1)?.call.model ?? callPricingOf(config).unknown.model,
          systemPromptVersion: engine.agent.systemPrompt.version,
          rubricVersion: engine.rubricVersion,
          snapshotVersion: view.version.name,
          jobOfferPromptVersion: deps.jobOffer.prompt.version,
        }),
      });
      finishCalled = true;
      finishResult = await input.lease.finish(finishInput);
      finished = true;
    } catch (error) {
      logger.error(
        {
          event: "turn_finish_failed",
          requestId: input.requestId,
          errorClass: errorClassOf(error),
          called: finishCalled,
        },
        "turns.finish failed",
      );
      if (!finishCalled && spend.length > 0) {
        await deps.holder
          .recordSpend({ now, rows: spend })
          .catch((spendError: unknown) =>
            logger.error(
              { event: "turn_spend_lost", errorClass: errorClassOf(spendError) },
              "the analysis's ledger rows could not be recorded",
            ),
          );
      }
      if (failure === null && delivered !== null) {
        await writer.send("error", { code: "internal_error", message: ERROR_TEXT.internal_error });
      }
    }

    logger.info(
      {
        event: "job_offer_turn",
        requestId: input.requestId,
        turnId,
        input: input.offer.kind,
        characters: input.offer.characters,
        truncated: input.offer.truncated,
        finish,
        delivered: delivered?.kind ?? null,
        validation: outcome?.validation ?? null,
        modelCalls: modelCalls.length,
        steps: turn?.trace.steps ?? 0,
        toolCalls: turn?.trace.toolCalls ?? 0,
        costUsd,
      },
      "job-offer analysis finished",
    );

    if (failure !== null || (delivered !== null && !finished)) {
      await writer.send("done", { turnId, status: "error", ...input.usage?.(finishResult) });
    } else if (delivered !== null) {
      await writer.send("done", {
        turnId,
        status: delivered.kind === "refusal" ? "refused" : "ok",
        ...input.usage?.(finishResult),
      });
    }
    // A disconnected client gets nothing more.
  } finally {
    clearTimeout(deadlineTimer);
  }
}
