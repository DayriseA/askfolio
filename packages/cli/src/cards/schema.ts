// The card JSON a local agent writes (docs/04-snapshot-and-manifest.md §6.3), validated before it
// is rendered. Every object is strict: a key the schema does not define fails the schema, so the
// agent writes "one JSON object matching the card schema and nothing else" (§6.2). The `summary-only`
// refinements (§6.2) apply to that tier only.
//
// Changing this schema changes what the agent is asked for and what passes: bump the version of
// every card prompt it affects (§6.2); the prompt-hash test records the JSON schema per version.
import { codePointLength, LinkSchema, type Tier } from "@askfolio/shared";
import { z } from "zod";

/** `oneLiner`: at most 160 characters (code points). */
export const ONE_LINER_MAX_CHARS = 160;
/** `whatItIs`: 40 to 120 words. */
export const WHAT_IT_IS_WORDS = Object.freeze({ min: 40, max: 120 });
/** `highlights`: 3 to 8 entries. */
export const HIGHLIGHTS_COUNT = Object.freeze({ min: 3, max: 8 });
/** `summary-only` `architecture`: 300 to 900 words. */
export const SUMMARY_ONLY_ARCHITECTURE_WORDS = Object.freeze({ min: 300, max: 900 });
/** `summary-only` `modules`: 3 to 15 entries. */
export const SUMMARY_ONLY_MODULES_COUNT = Object.freeze({ min: 3, max: 15 });
/** `summary-only` `challengesAndDecisions`: at least 3 entries. */
export const SUMMARY_ONLY_MIN_CHALLENGES = 3;

const WORD = /\S+/g;

/** Number of words: runs of non-whitespace characters. */
export function wordCount(text: string): number {
  return text.match(WORD)?.length ?? 0;
}

/** `summary-only` metrics are quantified: at least one value matches this pattern. */
export const QUANTIFIED_VALUE_PATTERN = /\d/;

function words(min: number, max: number) {
  return z.string().refine(
    (value) => {
      const count = wordCount(value);
      return count >= min && count <= max;
    },
    { error: (issue) => `must be ${min} to ${max} words, got ${wordCount(String(issue.input))}` },
  );
}

const ModuleSchema = z.strictObject({ name: z.string().min(1), responsibility: z.string().min(1) });

const ChallengeSchema = z.strictObject({
  challenge: z.string().min(1),
  decision: z.string().min(1),
  rationale: z.string().min(1),
});

const MetricSchema = z.strictObject({ label: z.string().min(1), value: z.string().min(1) });

const EvidenceSchema = z.strictObject({
  claim: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1),
});

/** The fields shared by every tier. */
const baseShape = {
  oneLiner: z
    .string()
    .min(1)
    .refine((value) => codePointLength(value) <= ONE_LINER_MAX_CHARS, {
      message: `must be at most ${ONE_LINER_MAX_CHARS} characters`,
    }),
  whatItIs: words(WHAT_IT_IS_WORDS.min, WHAT_IT_IS_WORDS.max),
  roleAndContext: z.string(),
  stack: z.strictObject({
    languages: z.array(z.string().min(1)),
    frameworks: z.array(z.string().min(1)),
    infrastructure: z.array(z.string().min(1)),
    tools: z.array(z.string().min(1)),
  }),
  architecture: z.string(),
  modules: z.array(ModuleSchema).optional(),
  highlights: z.array(z.string().min(1)).min(HIGHLIGHTS_COUNT.min).max(HIGHLIGHTS_COUNT.max),
  challengesAndDecisions: z.array(ChallengeSchema),
  metricsAndFacts: z.array(MetricSchema),
  links: z.array(LinkSchema),
  /** Optional for every tier; checked when present, never rendered (§6.3). */
  evidence: z.array(EvidenceSchema).optional(),
};

/** The card of a `public` or `private` project. */
export const CardJsonSchema = z.strictObject(baseShape);
export type CardJson = z.infer<typeof CardJsonSchema>;

/**
 * The card of a `summary-only` project, the only runtime trace of it (§6.2): a 300-900 word
 * `architecture`, 3-15 `modules`, at least 3 `challengesAndDecisions`, and quantified
 * `metricsAndFacts` (at least one value holding a number).
 */
export const SummaryOnlyCardJsonSchema = z.strictObject({
  ...baseShape,
  architecture: words(SUMMARY_ONLY_ARCHITECTURE_WORDS.min, SUMMARY_ONLY_ARCHITECTURE_WORDS.max),
  modules: z
    .array(ModuleSchema)
    .min(SUMMARY_ONLY_MODULES_COUNT.min)
    .max(SUMMARY_ONLY_MODULES_COUNT.max),
  challengesAndDecisions: z.array(ChallengeSchema).min(SUMMARY_ONLY_MIN_CHALLENGES),
  metricsAndFacts: z
    .array(MetricSchema)
    .refine((metrics) => metrics.some((metric) => QUANTIFIED_VALUE_PATTERN.test(metric.value)), {
      message: "must be quantified: at least one value must hold a number",
    }),
});

/** The schema a card of `tier` must match. */
export function cardJsonSchemaFor(tier: Tier): z.ZodType<CardJson> {
  return tier === "summary-only" ? SummaryOnlyCardJsonSchema : CardJsonSchema;
}

/**
 * The JSON Schema of a card of `tier`, written as `card.schema.json` of a prepared directory
 * (§6.7). Refinements (word counts, the quantified metrics) cannot be expressed there; the Zod
 * schema checks them (`card check`, the build).
 */
export function cardJsonSchemaDocument(tier: Tier): Record<string, unknown> {
  return z.toJSONSchema(cardJsonSchemaFor(tier), {
    target: "draft-7",
    unrepresentable: "any",
  }) as Record<string, unknown>;
}
