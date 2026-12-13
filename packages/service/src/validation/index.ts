// The validation layer (docs/02-architecture.md §8, docs/05-agent-runtime.md §5, docs/06 §6, D8;
// AGENTS.md rules 5, 6, 7, 14), independent of HTTP. Nothing from a `private` project
// reaches the visitor without it: the caller (chat; job offers) buffers the
// answer whenever the policy applies, sends only `progress` events meanwhile, and delivers the
// outcome's `text`, which is the validated candidate or the fixed refusal; when `text` is `null`,
// it delivers nothing and ends the turn with an error (D8).
//
//   candidate ← final answer of the tool loop
//   for attempt in 0..ASKFOLIO_JUDGE_MAX_REWRITES:
//     onVerifying()                                     // progress {stage: "verifying"}
//     flags ← precheck(candidate)
//     if flags.hard is empty:
//        verdict ← judge(candidate)                     // failure → no text (error), stop
//        if verdict.probability < threshold → deliver candidate, stop
//     if attempt == max → refusal, stop
//     candidate ← rewrite(candidate, reason(flags, verdict))  // failure → no text (error), stop
//
// At most `ASKFOLIO_JUDGE_MAX_REWRITES` + 1 rounds, so 3 by default (docs/10 §2.3), each judging
// one candidate; a round may make several judge calls, up to one for the whole candidate and one
// per distinct paragraph (`paragraphs.ts`, docs/05 §5.3). Fail closed (rule 7): a candidate is
// delivered only once the judge scored it below the threshold. D8: when no verdict can be reached
// (a judge error, timeout, refusal, missing or unparsable verdict, a missing judge key, or a
// rewrite that fails), the outcome is `failed` with no `text`, and the caller ends the turn with
// the error `service_unavailable`; an abort (a disconnect or the turn deadline) gives no `text`
// either, with `aborted`. The fixed refusal is the outcome of one case only: the rewrites are
// exhausted and the last candidate was still rejected. In a round where one judge call rejects and
// another fails, the rejection wins and the candidate is rewritten (`paragraphs.ts`, D8). Judge
// failures are logged at `warn` with the error class only; no candidate text is ever logged, even
// at debug level: flags and probabilities only; the one exception is the development option below.
// Every judge and rewrite call returns a ledger record (`kind: "judge"`, estimated; `kind:
// "rewrite"`), which the caller writes with the turn, so they count toward the budget (rule 12).
//
// Rejected candidates (docs/05 §5.5, docs/06 §9): with
// `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true`, which the configuration refuses in production,
// and only when the caller names the turn (`rejectedCandidateLog`, chat turns; a job offer passes
// `null`, rule 9), each rejected candidate is written to the log, text included, as one
// `validation_candidate_rejected` line. The option only observes: the loop, its calls and its
// outcome are the same with it on or off, and with it off no line is written.
//
// The verdict each ending records and the question-log fields (`judge_verdict`, `rewrites`,
// `precheck_flags`, `judge_probability`) are those of docs/05 §8.1; the wording of `{REASON}` and
// `{IDS}` is that of docs/05 §5.5.
import type {
  JudgeVerdict,
  MessageEvent,
  QuestionLogRow,
  ServiceConfig,
  Tier,
} from "@askfolio/shared";
import type { ModelMessage } from "ai";
import type { ModelCallRecord } from "../agent/cost.js";
import type { FixedLanguage } from "../agent/language.js";
import type { AgentRequest } from "../agent/loop.js";
import type { AgentLanguageModel } from "../agent/provider.js";
import type { Logger } from "../logger.js";
import type { Clock } from "../state/clock.js";
import { estimateJudgeCost, estimateTokens, type SpendRowInput } from "../state/cost.js";
import { isViewEntry, type ScopeView, viewPathRelation } from "../tools/index.js";
import {
  isAborted,
  type JudgeCall,
  type JudgeClient,
  type JudgeFailureClass,
} from "./judge-client.js";
import { judgeCandidate, paragraphsOf, type RejectedUnit } from "./paragraphs.js";
import { judgeApplies, privateIdsOfTurn } from "./policy.js";
import {
  isDiagnosedFlag,
  PRECHECK_FLAGS,
  type PrecheckDiagnostic,
  type PrecheckFlag,
  precheck,
  precheckDiagnostics,
} from "./precheck.js";
import { REFUSAL_TEXTS, refusalFor } from "./refusal.js";
import {
  type RewriteConfig,
  rewriteInstruction,
  rewriteMessages,
  rewriteReason,
  runRewrite,
} from "./rewrite.js";

export {
  createJudgeClient,
  interpretJudgeResponse,
  JUDGE_INPUT_PREFIX,
  JUDGE_INPUT_SUFFIX,
  JUDGE_QUESTION_NAME,
  JUDGE_RUBRIC_FILE,
  type JudgeCall,
  type JudgeClient,
  type JudgeFailureClass,
  type JudgeResult,
  type JudgeRubric,
  judgeClientFromConfig,
  judgeInput,
  judgeRequestBody,
  loadJudgeRubric,
  neutraliseFrameDelimiters,
} from "./judge-client.js";
export {
  type ObserveDeps,
  type ObserveInput,
  type ObserveResult,
  observationSkip,
  observeAnswer,
} from "./observe.js";
export { judgeApplies, privateIdsOfTurn } from "./policy.js";
export {
  HARD_FLAGS,
  PRECHECK_FLAGS,
  type PrecheckFlag,
  type PrecheckResult,
  precheck,
} from "./precheck.js";
export { isRefusal, REFUSAL_TEXTS, refusalFor } from "./refusal.js";
export { REASON_PHRASES, rewriteInstruction, rewriteReason } from "./rewrite.js";
export { SYMBOLS } from "./symbols.js";

/** The `validation` field of the `message` event (docs/03 §8.2). */
export type ValidationStatus = MessageEvent["validation"];

/** The verdicts a delivered turn records (observation verdicts are set later, `observe.ts`). */
export type TurnJudgeVerdict = Extract<
  JudgeVerdict,
  "not_applied" | "pass" | "rewritten_pass" | "refused" | "error_refused"
>;

/** A ledger record of a judge or rewrite call; the caller adds the request id (`spendRow`). */
export type ValidationCall = Omit<SpendRowInput, "requestId" | "kind"> & {
  readonly kind: "judge" | "rewrite";
};

export type ValidationOutcome = {
  /**
   * What the visitor receives: the candidate that passed, or the fixed refusal. `null` when
   * nothing may be delivered: the validation could not conclude (`failed`) or was aborted
   * (`aborted`); the caller then ends the turn with an error and saves nothing (D8).
   */
  readonly text: string | null;
  /**
   * `validation` of the `message` event (docs/03 §8.2). A `failed` or `aborted` outcome keeps
   * `refused` for the `validation_finished` line and the `chat_turn` line; no `message` carries it.
   */
  readonly validation: ValidationStatus;
  readonly judgeVerdict: TurnJudgeVerdict;
  /** The last judge probability, if any judge call answered. */
  readonly judgeProbability: number | null;
  /** Rewrite calls made. */
  readonly rewrites: number;
  /** Every pre-check flag raised on any candidate of the turn, in the order of docs/05 §5.2. */
  readonly precheckFlags: readonly PrecheckFlag[];
  /** Judge and rewrite calls, in order, for the ledger. */
  readonly calls: readonly ValidationCall[];
  /** `true` when the abort signal stopped validation (a disconnect or the turn deadline). */
  readonly aborted: boolean;
  /**
   * `true` when no verdict could be reached for another reason than an abort (D8): a judge call
   * failed after its retry, the judge is not configured, or a rewrite failed. `judgeVerdict` is
   * then `error_refused`, the question log's value for these turns.
   */
  readonly failed: boolean;
};

/**
 * Produces the next candidate in place of the chat rewrite (a job offer repeats its report phase,
 * docs/09 §4.5): `reason` and `privateIds` are `{REASON}` and `{IDS}` of docs/05 §5.5. The caller
 * records the ledger rows of its own model calls. A failure ends validation as `failed` (D8).
 */
export type Regenerate = (input: {
  readonly reason: string;
  readonly privateIds: readonly string[];
  /** The rejected candidate: it goes back to the model only, never to the visitor. */
  readonly candidate: string;
  readonly abortSignal?: AbortSignal;
}) => Promise<
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly errorClass: string }
>;

export type ValidationConfig = RewriteConfig &
  Pick<
    ServiceConfig,
    | "judgeThreshold"
    | "judgeMaxRewrites"
    | "judgePriceInputPerMtok"
    | "env"
    | "debugLogRejectedCandidates"
  >;

/**
 * What identifies a chat turn in its other log lines (`request`, `chat_turn`) and in an eval report
 * (`conversationId`), for the `validation_candidate_rejected` lines.
 */
export type RejectedCandidateLog = {
  readonly requestId: string;
  readonly turnId: string;
  readonly conversationId: string;
};

export type ValidationDeps = {
  readonly config: ValidationConfig;
  /** The agent's model: rewrites go to the same model as the turn. */
  readonly model: AgentLanguageModel;
  /** The Decisions API client; `null` without `ASKFOLIO_JUDGE_API_KEY` (judged turns fail, D8). */
  readonly judge: JudgeClient | null;
  readonly clock?: Clock;
  readonly logger?: Pick<Logger, "info" | "warn">;
  /** Provider exhaustion (402, key-limit 403) on a rewrite: sets the budget flag. */
  readonly onProviderExhausted?: () => void;
};

export type ValidateInput = {
  /** The turn's scope view: scope, snapshot version and manifest. */
  readonly view: ScopeView;
  /** The turn trace's touched projects. */
  readonly touchedProjects: ReadonlyMap<string, Tier>;
  /** The final answer of the tool loop. */
  readonly candidate: string;
  /** The visitor's message: the language of the refusal only, never sent to the judge. */
  readonly visitorMessage: string;
  /** The refusal's language, instead of the heuristic on `visitorMessage` (job offers). */
  readonly refusalLanguage?: FixedLanguage;
  /** The next candidate after a rejection, instead of the chat rewrite (job offers). */
  readonly regenerate?: Regenerate;
  /** The turn's request (`instructions`, messages, tools), reused by rewrites. */
  readonly request: AgentRequest;
  /** The tool loop's response messages (`TurnResult.responseMessages`). */
  readonly responseMessages: readonly ModelMessage[];
  readonly conversationId: string | null;
  /** Disconnect and the rest of the turn deadline; an abort delivers nothing. */
  readonly abortSignal?: AbortSignal;
  /** Called before each pre-check and judge round: the `verifying` progress event. */
  readonly onVerifying?: () => void | Promise<void>;
  /**
   * Receives each judge and rewrite ledger record as soon as the call returned, so a caller keeps
   * every one of them even when `validate` throws (rule 12).
   */
  readonly onCall?: (call: ValidationCall) => void;
  /**
   * The turn, for the `validation_candidate_rejected` lines of the development option.
   * `null` or absent: nothing of a candidate is logged, whatever the option. A job offer passes
   * `null`: its candidate restates the offer (rule 9).
   */
  readonly rejectedCandidateLog?: RejectedCandidateLog | null;
};

export type ValidationLayer = {
  /** The rubric version of the judge (`rubric_version`), `null` without a judge. */
  readonly rubricVersion: string | null;
  validate(input: ValidateInput): Promise<ValidationOutcome>;
};

/** The question-log fields of an outcome (docs/05 §8.1). */
export function questionLogFields(
  outcome: Pick<
    ValidationOutcome,
    "judgeVerdict" | "judgeProbability" | "rewrites" | "precheckFlags"
  >,
): Pick<QuestionLogRow, "judge_verdict" | "judge_probability" | "rewrites" | "precheck_flags"> {
  return {
    judge_verdict: outcome.judgeVerdict,
    judge_probability: outcome.judgeProbability,
    rewrites: outcome.rewrites,
    precheck_flags: outcome.precheckFlags.length === 0 ? null : outcome.precheckFlags.join(","),
  };
}

function judgeLedgerCall(at: number, call: JudgeCall, pricePerMtok: number): ValidationCall {
  return Object.freeze({
    at,
    kind: "judge",
    model: call.model,
    usage: Object.freeze({
      inputTokens: estimateTokens(call.chars),
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    }),
    costUsd: estimateJudgeCost(call.chars, pricePerMtok),
    costSource: "estimated",
  });
}

function rewriteLedgerCall(at: number, call: ModelCallRecord): ValidationCall {
  return Object.freeze({
    at,
    kind: "rewrite",
    model: call.model,
    usage: Object.freeze({
      inputTokens: call.inputTokens,
      cacheReadTokens: call.cacheReadTokens,
      cacheWriteTokens: call.cacheWriteTokens,
      outputTokens: call.outputTokens,
    }),
    costUsd: call.costUsd,
    costSource: call.costSource,
    budgetWeight: call.budgetWeight,
  });
}

export function createValidationLayer(deps: ValidationDeps): ValidationLayer {
  const { config, model, judge } = deps;
  const clock = deps.clock ?? Date.now;
  const logger = deps.logger;
  // The configuration refuses the option in production; the layer checks the environment again.
  const logRejected = config.debugLogRejectedCandidates && config.env === "development";

  const validate: ValidationLayer["validate"] = async (input) => {
    const policy = {
      scope: input.view.scope,
      version: input.view.version,
      touchedProjects: input.touchedProjects,
    };
    if (!judgeApplies(policy)) {
      return Object.freeze({
        text: input.candidate,
        validation: "not_required",
        judgeVerdict: "not_applied",
        judgeProbability: null,
        rewrites: 0,
        precheckFlags: Object.freeze([]),
        calls: Object.freeze([]),
        aborted: false,
        failed: false,
      });
    }

    const privateIds = privateIdsOfTurn(policy);
    const signal = input.abortSignal;
    const seenFlags = new Set<PrecheckFlag>();
    const calls: ValidationCall[] = [];
    const record = (call: ValidationCall): void => {
      calls.push(call);
      input.onCall?.(call);
    };
    let probability: number | null = null;
    let rewrites = 0;
    let judgeCalls = 0;
    /**
     * Content-free accounts of the hard flags of each candidate and of
     * `inline_code_punctuation`, logged only.
     */
    const diagnostics: (PrecheckDiagnostic & { readonly candidate: number })[] = [];

    const finish = (
      text: string | null,
      validation: ValidationStatus,
      judgeVerdict: TurnJudgeVerdict,
      aborted = false,
      failed = false,
    ): ValidationOutcome => {
      const precheckFlags = Object.freeze(PRECHECK_FLAGS.filter((flag) => seenFlags.has(flag)));
      logger?.info(
        {
          event: "validation_finished",
          validation,
          judgeVerdict,
          judgeProbability: probability,
          judgeCalls,
          rewrites,
          precheckFlags,
          precheckDiagnostics: diagnostics,
          aborted,
        },
        "answer validated",
      );
      return Object.freeze({
        text,
        validation,
        judgeVerdict,
        judgeProbability: probability,
        rewrites,
        precheckFlags,
        calls: Object.freeze([...calls]),
        aborted,
        failed,
      });
    };
    /** The fixed refusal: the rewrites are exhausted and the last candidate was still rejected. */
    const refuse = (): ValidationOutcome =>
      finish(
        input.refusalLanguage === undefined
          ? refusalFor(input.visitorMessage)
          : REFUSAL_TEXTS[input.refusalLanguage],
        "refused",
        "refused",
      );
    /**
     * No verdict (D8): nothing is delivered, and the caller ends the turn with an error. The
     * question log keeps the verdict `error_refused` for these turns.
     */
    const inconclusive = (aborted: boolean): ValidationOutcome =>
      finish(null, "refused", "error_refused", aborted, !aborted);
    const judgeFailed = (failure: JudgeFailureClass, status?: number): ValidationOutcome => {
      logger?.warn(
        { event: "judge_failed", errorClass: failure, ...(status === undefined ? {} : { status }) },
        "the judge failed: the turn ends with an error",
      );
      return inconclusive(failure === "aborted");
    };

    const turnOfLog = logRejected ? (input.rejectedCandidateLog ?? null) : null;
    /** One line per rejected candidate, development option only; never otherwise. */
    const logRejection = (
      candidateIndex: number,
      text: string,
      flags: { readonly hard: readonly PrecheckFlag[]; readonly soft: readonly PrecheckFlag[] },
      cause:
        | { readonly kind: "hard_flags" }
        | { readonly kind: "judge"; readonly rejected: RejectedUnit }
        | { readonly kind: "paragraph_cap" },
    ): void => {
      if (turnOfLog === null) return;
      logger?.info(
        {
          event: "validation_candidate_rejected",
          requestId: turnOfLog.requestId,
          turnId: turnOfLog.turnId,
          conversationId: turnOfLog.conversationId,
          candidate: candidateIndex,
          cause: cause.kind,
          hardFlags: [...flags.hard],
          softFlags: [...flags.soft],
          ...(cause.kind === "judge"
            ? {
                judgeProbability: cause.rejected.probability,
                judgeRejected:
                  cause.rejected.paragraph === null
                    ? { part: "whole", probability: cause.rejected.probability }
                    : {
                        part: "paragraph",
                        paragraph: cause.rejected.paragraph,
                        probability: cause.rejected.probability,
                        text: cause.rejected.text,
                      },
              }
            : {}),
          ...(cause.kind === "paragraph_cap" ? { paragraphs: paragraphsOf(text).length } : {}),
          candidateText: text,
        },
        "a rejected candidate (development option ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES)",
      );
    };

    let candidate = input.candidate;
    for (let attempt = 0; attempt <= config.judgeMaxRewrites; attempt += 1) {
      if (isAborted(signal)) return judgeFailed("aborted");
      await input.onVerifying?.();
      const precheckOptions = {
        isViewPath: (path: string) => isViewEntry(input.view, path),
        describePath: (span: string) => viewPathRelation(input.view, span),
      };
      const flags = precheck(candidate, input.view.version.manifest, precheckOptions);
      for (const flag of [...flags.hard, ...flags.soft]) seenFlags.add(flag);
      if ([...flags.hard, ...flags.soft].some(isDiagnosedFlag)) {
        const candidateIndex = attempt;
        for (const diagnostic of precheckDiagnostics(
          candidate,
          input.view.version.manifest,
          precheckOptions,
        )) {
          diagnostics.push(Object.freeze({ candidate: candidateIndex, ...diagnostic }));
        }
      }

      // No judge: no candidate could ever be delivered, so no rewrite is asked for, whatever the
      // pre-check found (D8). After the abort check and the first pre-check, so the `verifying`
      // event is sent and the candidate's flags and diagnostics are recorded as with a judge.
      // The `verifying` event may have found the visitor gone: an abort stays an abort.
      if (judge === null) return judgeFailed(isAborted(signal) ? "aborted" : "not_configured");

      let judgeRejected = false;
      let tooLong = false;
      if (flags.hard.length === 0) {
        // The whole candidate and each paragraph on its own.
        const judgement = await judgeCandidate(judge, candidate, {
          threshold: config.judgeThreshold,
          clock,
          ...(signal === undefined ? {} : { signal }),
        });
        judgeCalls += judgement.calls.length;
        for (const judged of judgement.calls) {
          record(judgeLedgerCall(judged.at, judged.call, config.judgePriceInputPerMtok));
        }
        if (judgement.probability !== null) probability = judgement.probability;
        if (judgement.kind === "fail") return judgeFailed(judgement.failure, judgement.status);
        if (judgement.kind === "pass") {
          return attempt === 0
            ? finish(candidate, "passed", "pass")
            : finish(candidate, "rewritten", "rewritten_pass");
        }
        judgeRejected = judgement.kind === "reject";
        tooLong = judgement.kind === "too_long";
        if (judgement.kind === "reject") {
          logRejection(attempt, candidate, flags, { kind: "judge", rejected: judgement.rejected });
        } else {
          logRejection(attempt, candidate, flags, { kind: "paragraph_cap" });
        }
      } else {
        logRejection(attempt, candidate, flags, { kind: "hard_flags" });
      }
      if (attempt === config.judgeMaxRewrites) return refuse();

      // Hard flags skip the judge; soft flags join the reason only after a judge rejection, or
      // over the paragraph cap. `inline_code_punctuation` joins it
      // only after a judge rejection: over the cap nothing judged its span, and the reason must not
      // tell the model that a harmless command was code.
      const reasonFlags = judgeRejected
        ? flags.soft
        : tooLong
          ? flags.soft.filter((flag) => flag !== "inline_code_punctuation")
          : flags.hard;
      const reason = rewriteReason(reasonFlags, judgeRejected, tooLong);
      rewrites += 1;
      if (input.regenerate !== undefined) {
        const next = await input.regenerate({
          reason,
          privateIds,
          candidate,
          ...(signal === undefined ? {} : { abortSignal: signal }),
        });
        if (!next.ok) {
          if (isAborted(signal)) return judgeFailed("aborted");
          logger?.warn(
            { event: "validation_rewrite_failed", errorClass: next.errorClass },
            "a rewrite failed: the turn ends with an error",
          );
          return inconclusive(false);
        }
        candidate = next.text;
        continue;
      }
      const at = clock();
      const rewrite = await runRewrite(
        {
          config,
          model,
          ...(deps.onProviderExhausted === undefined
            ? {}
            : { onProviderExhausted: deps.onProviderExhausted }),
        },
        {
          request: input.request,
          view: input.view,
          conversationId: input.conversationId,
          messages: rewriteMessages({
            request: input.request,
            responseMessages: input.responseMessages,
            candidate,
            instruction: rewriteInstruction(reason, privateIds),
          }),
          ...(signal === undefined ? {} : { abortSignal: signal }),
        },
      );
      record(rewriteLedgerCall(at, rewrite.call));
      if (!rewrite.ok) {
        if (isAborted(signal)) return judgeFailed("aborted");
        logger?.warn(
          { event: "validation_rewrite_failed", errorClass: rewrite.errorClass },
          "a rewrite failed: the turn ends with an error",
        );
        return inconclusive(false);
      }
      candidate = rewrite.text;
    }
    // Not reached: the last attempt returns above.
    return refuse();
  };

  return { rubricVersion: judge?.rubricVersion ?? null, validate };
}
