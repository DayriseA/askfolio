// Deterministic post-processing of a phase C draft, before validation (docs/09-job-offer-analysis.md
// §4.4, §6; AGENTS.md rule 5):
//
// 1. Evidence whose `projectId` is neither `"profile"` nor a project of the current manifest is
//    dropped.
// 2. `files` is removed from evidence unless the project's tier is `public`. On public evidence, a
//    path is kept only if it lies under `projects/<id>/files/` of that project and was read or
//    matched by a tool during phase B (which also proves it exists); an emptied list is removed.
// 3. A requirement whose `match` is `strong` or `partial` but whose evidence list became empty is
//    set to `unknown`.
// 4. The service adds `formatVersion`, `input` and the disclaimer of the report's language; the
//    model never writes the disclaimer.
//
// Requirements past `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS` are dropped first (most important
// first, docs/09 §4.3). The result is checked against `JobOfferReport`.
import {
  type Evidence,
  type JobOfferReport,
  type JobOfferReportDraft,
  JobOfferReportSchema,
  jobOfferDisclaimer,
  type Requirement,
  type Tier,
} from "@askfolio/shared";
import { parseVirtualPath } from "../tools/resolve.js";

export type PostprocessContext = {
  /** The tier of every project of the manifest the analysis ran on. */
  readonly tiers: ReadonlyMap<string, Tier>;
  /** Virtual paths `read_file` returned or `search_files` matched during phase B. */
  readonly evidencePaths: ReadonlySet<string>;
  readonly maxRequirements: number;
  readonly input: JobOfferReport["input"];
};

const PROFILE = "profile";

/** The normalised virtual path of `raw` when it is a file of project `id`, else `null`. */
function projectFilePath(raw: string, id: string): string | null {
  const segments = parseVirtualPath(raw);
  if (
    segments === null ||
    segments.length < 4 ||
    segments[0] !== "projects" ||
    segments[1] !== id ||
    segments[2] !== "files"
  ) {
    return null;
  }
  return segments.join("/");
}

function cleanEvidence(evidence: Evidence, context: PostprocessContext): Evidence | null {
  const { projectId } = evidence;
  const tier = projectId === PROFILE ? undefined : context.tiers.get(projectId);
  if (projectId !== PROFILE && tier === undefined) return null;
  const { files, ...rest } = evidence;
  if (files === undefined || tier !== "public") return rest;
  const kept: string[] = [];
  for (const raw of files) {
    const path = projectFilePath(raw, projectId);
    if (path !== null && context.evidencePaths.has(path) && !kept.includes(path)) kept.push(path);
  }
  return kept.length === 0 ? rest : { ...rest, files: kept };
}

function cleanRequirement(requirement: Requirement, context: PostprocessContext): Requirement {
  const evidence = requirement.evidence
    .map((entry) => cleanEvidence(entry, context))
    .filter((entry): entry is Evidence => entry !== null);
  const needsEvidence = requirement.match === "strong" || requirement.match === "partial";
  return {
    ...requirement,
    evidence,
    match: needsEvidence && evidence.length === 0 ? "unknown" : requirement.match,
  };
}

/** The report of `draft`, post-processed (docs/09 §4.4). */
export function postprocessReport(
  draft: JobOfferReportDraft,
  context: PostprocessContext,
): JobOfferReport {
  const requirements = draft.requirements
    .slice(0, context.maxRequirements)
    .map((requirement) => cleanRequirement(requirement, context));
  return JobOfferReportSchema.parse({
    formatVersion: 1,
    language: draft.language,
    summary: draft.summary,
    requirements,
    gaps: draft.gaps,
    questionsForCandidate: draft.questionsForCandidate,
    disclaimer: jobOfferDisclaimer(draft.language),
    input: context.input,
  } satisfies JobOfferReport);
}
