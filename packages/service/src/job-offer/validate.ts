// Validation of a job-offer report (docs/09-job-offer-analysis.md §4.5; docs/05 §5; AGENTS.md
// rules 5, 6, 7). Same policy as chat: the judge applies when phase B touched the `files/` of a
// `private` project (scope `all`, so only touched projects count). The report is rendered to plain
// text by the shared `renderReportText` (widget order, disclaimer excluded), and the task 19
// validation layer runs its pre-check and judge rounds on that text, one `verifying` progress
// event per round. On rejection, phase C is repeated with the rejection reason (instead of the
// chat rewrite) within the same bounded attempts; exhausted attempts give the fixed refusal in the
// language of the offer (S25): no report then. A judge failure, a missing judge or a repeat that
// fails give neither a report nor the refusal: the analysis ends with an error (D28).
import { type JobOfferReport, renderReportText, type Tier } from "@askfolio/shared";
import type { FixedLanguage } from "../agent/language.js";
import type { AgentRequest } from "../agent/loop.js";
import type { ScopeView } from "../tools/index.js";
import type { ValidationCall, ValidationLayer, ValidationOutcome } from "../validation/index.js";

/** Phase C again with `{REASON}` and `{IDS}`: the next report, post-processed, or a failure. */
export type RegenerateReport = (input: {
  readonly reason: string;
  readonly privateIds: readonly string[];
  readonly abortSignal?: AbortSignal;
}) => Promise<
  | { readonly ok: true; readonly report: JobOfferReport }
  | { readonly ok: false; readonly errorClass: string }
>;

export type ReportValidationInput = {
  readonly view: ScopeView;
  /** Phase B's touched projects. */
  readonly touchedProjects: ReadonlyMap<string, Tier>;
  readonly report: JobOfferReport;
  readonly regenerate: RegenerateReport;
  readonly refusalLanguage: FixedLanguage;
  /** The phase C request (instructions and messages): the layer's input, unused by a regeneration. */
  readonly request: AgentRequest;
  readonly abortSignal?: AbortSignal;
  readonly onVerifying?: () => void | Promise<void>;
  readonly onCall?: (call: ValidationCall) => void;
};

/**
 * What the analysis delivers: the report as `result`, the fixed refusal as `message`, or nothing
 * (`none`: the validation could not conclude or was aborted; the analysis ends with an error).
 */
export type ReportValidation =
  | {
      readonly kind: "report";
      readonly outcome: ValidationOutcome;
      readonly report: JobOfferReport;
    }
  | { readonly kind: "refusal"; readonly outcome: ValidationOutcome; readonly text: string }
  | { readonly kind: "none"; readonly outcome: ValidationOutcome };

/** The language of the refusal (S25): `fr` when phase A said `fr`, else `en`. */
export function refusalLanguageOf(language: string): FixedLanguage {
  return language === "fr" ? "fr" : "en";
}

export async function validateReport(
  validation: ValidationLayer,
  input: ReportValidationInput,
): Promise<ReportValidation> {
  let current = input.report;
  const outcome = await validation.validate({
    view: input.view,
    touchedProjects: input.touchedProjects,
    candidate: renderReportText(current),
    // The refusal's language comes from the offer; the visitor wrote no message.
    visitorMessage: "",
    refusalLanguage: input.refusalLanguage,
    request: input.request,
    responseMessages: [],
    conversationId: null,
    ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
    ...(input.onVerifying === undefined ? {} : { onVerifying: input.onVerifying }),
    ...(input.onCall === undefined ? {} : { onCall: input.onCall }),
    // Never a rejected candidate in the log, even with ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES
    // (task 58): a report restates the offer, and rule 9 keeps offer text out of what is kept.
    rejectedCandidateLog: null,
    regenerate: async ({ reason, privateIds, abortSignal }) => {
      const next = await input.regenerate({
        reason,
        privateIds,
        ...(abortSignal === undefined ? {} : { abortSignal }),
      });
      if (!next.ok) return next;
      current = next.report;
      return { ok: true, text: renderReportText(current) };
    },
  });
  if (outcome.text === null) return { kind: "none", outcome };
  if (outcome.validation === "refused") return { kind: "refusal", outcome, text: outcome.text };
  // The delivered text is the rendering of the last report: never another one.
  if (outcome.text !== renderReportText(current)) {
    throw new Error("job offer: the validated text is not the rendering of the last report");
  }
  return { kind: "report", outcome, report: current };
}
