// Job-offer report schema (docs/09-job-offer-analysis.md §5). The enumerations, the disclaimers
// and the notice before an analysis (§6) and `renderReportText` (§4.5, §8) live in the zod-free
// `job-offer-report.ts`, re-exported here, so that the widget uses them without bundling the
// schemas (S84 (a)).
import { z } from "zod";
import { REQUIREMENT_IMPORTANCES, REQUIREMENT_MATCHES } from "./job-offer-report.js";
import { PROJECT_ID_PATTERN } from "./scope.js";

export {
  JOB_OFFER_DISCLAIMERS,
  JOB_OFFER_NOTICES,
  jobOfferDisclaimer,
  orderRequirements,
  REQUIREMENT_IMPORTANCES,
  REQUIREMENT_MATCHES,
  renderReportText,
} from "./job-offer-report.js";

/** `"profile"` or a project id of the manifest (S26 reserves `profile` as a project id in 04). */
export const ProjectRefSchema = z.union([
  z.literal("profile"),
  z.string().regex(PROJECT_ID_PATTERN),
]);

export const EvidenceSchema = z.object({
  projectId: ProjectRefSchema,
  description: z.string().min(1).max(400), // prose; no code
  files: z.array(z.string().max(300)).max(5).optional(), // virtual paths; public projects only
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const RequirementSchema = z
  .object({
    requirement: z.string().min(1).max(200),
    importance: z.enum(REQUIREMENT_IMPORTANCES),
    evidence: z.array(EvidenceSchema).max(4),
    match: z.enum(REQUIREMENT_MATCHES),
  })
  .refine(
    (r) =>
      r.match === "strong" || r.match === "partial"
        ? r.evidence.length > 0
        : r.evidence.length === 0,
    { message: "strong/partial need evidence; none/unknown carry none" },
  );
export type Requirement = z.infer<typeof RequirementSchema>;

/** What phase C must produce. The runtime cap is `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS` (1-15). */
export const JobOfferReportDraftSchema = z.object({
  language: z.string().regex(/^[a-z]{2}$/), // ISO 639-1 of the offer
  summary: z.string().min(1).max(800),
  requirements: z.array(RequirementSchema).min(1).max(15),
  gaps: z.array(z.string().min(1).max(300)).max(10),
  questionsForCandidate: z.array(z.string().min(1).max(300)).max(8),
});
export type JobOfferReportDraft = z.infer<typeof JobOfferReportDraftSchema>;

/** What the `result` event carries. */
export const JobOfferReportSchema = JobOfferReportDraftSchema.extend({
  formatVersion: z.literal(1),
  disclaimer: z.string().min(1),
  input: z.object({
    kind: z.enum(["text", "pdf"]),
    characters: z.number().int().nonnegative(), // after normalisation and truncation
    pages: z.number().int().positive().optional(), // pdf only
    truncated: z.boolean(),
  }),
});
export type JobOfferReport = z.infer<typeof JobOfferReportSchema>;
