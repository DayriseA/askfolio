// Snapshot contracts (docs/04-snapshot-and-manifest.md): `askfolio.yaml` (§1.2, the rules of §1.3
// that a schema can express), `lock.json` (§2), `manifest.json` and `meta.json` (§3),
// `push.json` (§9.1) and the snapshot version name (§9.1 rule 5). Free of Node built-ins: the
// tree hash and the snapshot validator live in the `@askfolio/shared/node` subpath.
//
// Every object is strict: an unknown key fails. Zod reports unknown keys as one
// `unrecognized_keys` issue on the parent object; `schemaIssues` expands it into one issue per
// key, with the key as the last path element.
import { z } from "zod";
import { PROJECT_ID_PATTERN } from "./scope.js";
import {
  codePointLength,
  forbiddenPatternRegExp,
  forbiddenTermRegExp,
  isWhiteSpaceOnly,
} from "./text.js";
import { TierSchema } from "./tier.js";

// Patterns and constants

/** Lowercase hex SHA-256 (docs/04: "Hashes are lowercase hex SHA-256"). */
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
/** A full git commit hash: SHA-1 (40 hex) or SHA-256 (64 hex) object format. */
export const COMMIT_HASH_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** An abbreviated commit hash, refused as a `ref` (docs/04 §1.3). */
export const ABBREVIATED_HASH_PATTERN = /^[0-9a-fA-F]{7,39}$/;
/** `<prompt id>@<version>`, one prompt per tier (docs/04 §6.2). */
export const CARD_PROMPT_VERSION_PATTERN = /^card-(?:public|private|summary-only)@[1-9][0-9]*$/;
/** Snapshot version name: the manifest's `builtAt` as `YYYYMMDDTHHMMSSZ` (docs/04 §9.1 rule 5). */
export const SNAPSHOT_VERSION_PATTERN = /^\d{8}T\d{6}Z$/;
/** `<YYYYMMDDTHHMMSSZ>-<8 hex>` (docs/04 §9.1). */
export const PUSH_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/;
/** Allowlist fingerprint: 16 hex chars, or `*` for every match of the rule in the path (§5.4). */
export const ALLOW_FINGERPRINT_PATTERN = /^[0-9a-f]{16}$|^\*$/;
/** Allowlist rule: `builtin:<id>`, `gitleaks:<RuleID>` or `trufflehog:<Detector>` (§1.2). */
export const ALLOW_RULE_PATTERN = /^(?:builtin|gitleaks|trufflehog):\S+$/;

/** Project ids that the grammar admits but `askfolio.yaml` refuses. */
export const RESERVED_PROJECT_IDS: readonly string[] = Object.freeze(["profile"]);

/** Maximum number of projects in `askfolio.yaml` (docs/04 §1.2). */
export const MAX_PROJECTS = 50;
/** Upper bound of `limits.maxFileBytes` (docs/04 §1.3): 4 MiB. */
export const MAX_FILE_BYTES_CEILING = 4_194_304;

/** Defaults of `defaults.limits` (docs/04 §4.2 stages 15 and 16). */
export const SNAPSHOT_LIMIT_DEFAULTS = Object.freeze({
  maxFileBytes: 524_288,
  maxProjectBytes: 20_971_520,
  maxProjectFiles: 5000,
});

/**
 * Defaults of the card guardrails of `defaults.limits` (docs/04 §1.2, §6.3, D6): the rendered
 * `CARD.md` and the owner notes of a project, in characters (Unicode code points). 40,000
 * characters is about 10,000 tokens.
 */
export const CARD_LIMIT_DEFAULTS = Object.freeze({
  maxCardChars: 40_000,
  maxNotesChars: 40_000,
});

/** Every default of `defaults.limits` (docs/04 §1.2): the snapshot limits and the card guardrails. */
export const CONFIG_LIMIT_DEFAULTS = Object.freeze({
  ...SNAPSHOT_LIMIT_DEFAULTS,
  ...CARD_LIMIT_DEFAULTS,
});

/** Most characters of an allow entry's `reason` (docs/04 §1.2). */
export const ALLOW_REASON_MAX_CHARS = 200;

/** Most direct dependencies listed in `meta.json` `stack.dependencies` (docs/04 §3.1). */
export const MAX_STACK_DEPENDENCIES = 40;

/**
 * The writer of a card (docs/04 §3.1, §6, D6): a local agent, or none (the `build --no-cards`
 * placeholder, and a pin never built).
 */
export const CARD_SOURCES = ["local", "none"] as const;
export const CardSourceSchema = z.enum(CARD_SOURCES);
export type CardSource = z.infer<typeof CardSourceSchema>;

/** Fixed paths of the snapshot layout (docs/02 §5.2, docs/04 §3.1). */
export const PROFILE_PATH = "profile/PROFILE.md";
export const INDEX_PATH = "index.md";
export const MANIFEST_PATH = "manifest.json";

// Building blocks

const quoted = (value: unknown): string => JSON.stringify(value) ?? String(value);

/** A string of `min` to `max` Unicode code points. */
function chars(min: number, max: number) {
  return z.string().refine(
    (value) => {
      const length = codePointLength(value);
      return length >= min && length <= max;
    },
    { message: `must be ${min} to ${max} characters` },
  );
}

/** Adds an issue at the `id` of every project whose id an earlier project already has. */
function refuseDuplicateProjectIds(
  projects: readonly { readonly id: string }[],
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  projects.forEach((project, index) => {
    if (seen.has(project.id)) {
      ctx.addIssue({
        code: "custom",
        path: [index, "id"],
        message: `duplicate project id ${quoted(project.id)}`,
        input: project.id,
      });
    }
    seen.add(project.id);
  });
}

/** A lowercase hex SHA-256. */
export const Sha256Schema = z
  .string()
  .regex(SHA256_HEX_PATTERN, { message: "must be lowercase hex SHA-256" });
const CommitSchema = z
  .string()
  .regex(COMMIT_HASH_PATTERN, { message: "must be a full commit hash" });
/** UTC ISO 8601 with a `Z` suffix. */
const TimeSchema = z.iso.datetime({ message: "must be a UTC ISO 8601 time ending in Z" });
const NonEmptySchema = z.string().min(1);
const CountSchema = z.number().int().nonnegative();
const CardPromptVersionSchema = z.string().regex(CARD_PROMPT_VERSION_PATTERN, {
  message: "must be card-<tier>@<version>",
});

/** A project id declared by the owner: the scope grammar, minus the reserved ids. */
export const DeclaredProjectIdSchema = z
  .string({ error: "project id must be a string" })
  .regex(PROJECT_ID_PATTERN, {
    error: (issue) =>
      `invalid project id ${quoted(issue.input)}: use lowercase letters, digits and hyphens, max 64 chars, starting with a letter or digit`,
  })
  .refine((id) => !RESERVED_PROJECT_IDS.includes(id), {
    error: (issue) => `reserved project id ${quoted(issue.input)}: choose another id`,
  });

const ConfigTierSchema = z.enum(TierSchema.options, {
  error: (issue) => `invalid tier ${quoted(issue.input)}: expected public, private or summary-only`,
});

/** A branch, a tag or a full commit hash; an abbreviated hash is ambiguous (docs/04 §1.3). */
export const RefSchema = z
  .string()
  .min(1)
  .refine((ref) => !ABBREVIATED_HASH_PATTERN.test(ref), {
    error: (issue) =>
      `ambiguous ref ${quoted(issue.input)}: use a full commit hash, a branch or a tag`,
  });

const GlobSchema = z.string().min(1);

function limitSchema(name: keyof typeof CONFIG_LIMIT_DEFAULTS) {
  const max = name === "maxFileBytes" ? MAX_FILE_BYTES_CEILING : Number.MAX_SAFE_INTEGER;
  return z
    .number({ error: (issue) => `invalid limit ${name}: ${quoted(issue.input)}` })
    .int({ error: (issue) => `invalid limit ${name}: ${quoted(issue.input)}` })
    .positive({ error: (issue) => `invalid limit ${name}: ${quoted(issue.input)}` })
    .max(max, { error: (issue) => `invalid limit ${name}: ${quoted(issue.input)}` });
}

export const LinkSchema = z.strictObject({
  label: NonEmptySchema,
  url: z.url({
    protocol: /^https?$/,
    error: (issue) => `invalid link URL ${quoted(issue.input)}`,
  }),
});
export type Link = z.infer<typeof LinkSchema>;

// §1.2 askfolio.yaml

export const TOOL_MODES = ["auto", "required", "off"] as const;
export const ToolModeSchema = z.enum(TOOL_MODES);
export type ToolMode = z.infer<typeof ToolModeSchema>;

export const AllowEntrySchema = z.strictObject({
  target: NonEmptySchema,
  path: NonEmptySchema,
  rule: z.string().regex(ALLOW_RULE_PATTERN, {
    message: "rule must be builtin:<id>, gitleaks:<RuleID> or trufflehog:<Detector>",
  }),
  fingerprint: z.string().regex(ALLOW_FINGERPRINT_PATTERN, {
    message: "fingerprint must be 16 hex characters or *",
  }),
  reason: chars(1, ALLOW_REASON_MAX_CHARS),
});
export type AllowEntry = z.infer<typeof AllowEntrySchema>;

export const ConfigLimitsSchema = z.strictObject({
  maxFileBytes: limitSchema("maxFileBytes").default(SNAPSHOT_LIMIT_DEFAULTS.maxFileBytes),
  maxProjectBytes: limitSchema("maxProjectBytes").default(SNAPSHOT_LIMIT_DEFAULTS.maxProjectBytes),
  maxProjectFiles: limitSchema("maxProjectFiles").default(SNAPSHOT_LIMIT_DEFAULTS.maxProjectFiles),
  maxCardChars: limitSchema("maxCardChars").default(CARD_LIMIT_DEFAULTS.maxCardChars),
  maxNotesChars: limitSchema("maxNotesChars").default(CARD_LIMIT_DEFAULTS.maxNotesChars),
});

/** The limits recorded in the manifest: every field present; the card guardrails are not recorded. */
export const SnapshotLimitsSchema = z.strictObject({
  maxFileBytes: limitSchema("maxFileBytes"),
  maxProjectBytes: limitSchema("maxProjectBytes"),
  maxProjectFiles: limitSchema("maxProjectFiles"),
});
export type SnapshotLimits = z.infer<typeof SnapshotLimitsSchema>;

const HintListSchema = z.array(chars(1, 40)).max(20);

/**
 * `true` for a path the owner notes may have (docs/04 §1.3): relative to the workspace,
 * with `/` separators and no empty, `.` or `..` segment, so it stays inside the workspace and is
 * written as the scan reports it and `scan.allow` names it.
 */
export function isWorkspaceRelativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/.test(path)) {
    return false;
  }
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/**
 * Paths the owner notes may not take: `CARD.md` is the path a card is scanned and allowlisted under
 * (docs/04 §5.4), so an allow entry for notes at that path would also approve the rendered card.
 */
export const RESERVED_NOTES_PATHS: readonly string[] = Object.freeze(["CARD.md"]);

/** `card.notes`: the owner notes of a project, a UTF-8 text file of the workspace (D6). */
const NotesPathSchema = z
  .string()
  .refine(isWorkspaceRelativePath, {
    error: (issue) =>
      `invalid notes path ${quoted(issue.input)}: use a path relative to the workspace, inside it, with forward slashes and no . or .. segment`,
  })
  .refine((path) => !RESERVED_NOTES_PATHS.includes(path), {
    error: (issue) =>
      `reserved notes path ${quoted(issue.input)}: it names the rendered card in scan.allow; choose another path, such as one under notes/`,
  });

/**
 * A term of `card.forbiddenTerms` (D6, docs/04 §1.3): refused when it folds to nothing
 * (`caselessText`: empty, white space or invisible characters only), since an empty term would
 * match every card. The message never repeats the entry.
 */
export function isBlankTerm(term: string): boolean {
  // caselessText makes every White_Space run one space, so trim() removes what is left of them.
  return forbiddenTermRegExp(term) === null;
}

/**
 * A sentence of `card.restrictions` (D6): refused when empty or made only of characters with the
 * Unicode `White_Space` property (U+0085 included, which `trim()` keeps).
 */
const RestrictionSchema = z.string().refine((sentence) => !isWhiteSpaceOnly(sentence), {
  message: "empty restriction: write the owner's sentence, or remove the entry",
});

/**
 * A pattern of `card.forbiddenPatterns` (D6, docs/04 §1.3): refused when it is not a valid
 * regular expression with the flags `i` and `u`, or when it matches the empty text (it would match
 * every card). No other limit; the messages never repeat the entry.
 */
const ForbiddenPatternSchema = z.string().superRefine((pattern, ctx) => {
  const compiled = forbiddenPatternRegExp(pattern);
  if (compiled === null) {
    ctx.addIssue({
      code: "custom",
      message:
        "invalid pattern: not a regular expression in ECMAScript syntax with the flags i and u; fix it, or remove the entry",
    });
  } else if (compiled.test("")) {
    ctx.addIssue({
      code: "custom",
      message:
        "empty-matching pattern: it matches the empty text, so it would match every card; fix it, or remove the entry",
    });
  }
});

/** A term of `card.forbiddenTerms` (D6). */
const ForbiddenTermSchema = z.string().refine((term) => !isBlankTerm(term), {
  message: "empty term: it would match every card; write the term, or remove the entry",
});

export const ProjectConfigSchema = z.strictObject({
  id: DeclaredProjectIdSchema,
  title: chars(1, 80),
  source: NonEmptySchema, // kinds and credentials are checked by the CLI
  ref: RefSchema.optional(), // default: defaults.ref
  tier: ConfigTierSchema,
  include: z.array(GlobSchema).default(["**"]),
  exclude: z.array(GlobSchema).default([]),
  // Files exempt from the relevance stages 5, 12 and 13 of the filter (docs/04 §4.2).
  keep: z.array(GlobSchema).default([]),
  hints: z
    .strictObject({ languages: HintListSchema.optional(), stack: HintListSchema.optional() })
    .optional(),
  card: z
    .strictObject({
      // No length or count limit on the owner's texts (D6); the card's size has its guardrail.
      role: z.string().optional(),
      context: z.string().optional(),
      facts: z.array(NonEmptySchema).optional(),
      links: z.array(LinkSchema).max(10).optional(),
      notes: NotesPathSchema.optional(),
      // The owner's limit on what the card names (D6): no count or length limit beyond a
      // non-blank entry, since an empty term would match every card, and a pattern that compiles
      // and does not match the empty text.
      restrictions: z.array(RestrictionSchema).optional(),
      forbiddenTerms: z.array(ForbiddenTermSchema).optional(),
      forbiddenPatterns: z.array(ForbiddenPatternSchema).optional(),
    })
    .optional(),
});
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export const AskfolioConfigSchema = z
  .strictObject({
    version: z.literal(1, {
      error: (issue) =>
        `unsupported config version ${issue.input === undefined ? "(missing)" : quoted(issue.input)}; expected 1`,
    }),
    owner: z.strictObject({ name: NonEmptySchema, emails: z.array(NonEmptySchema) }),
    profile: NonEmptySchema.default(PROFILE_PATH),
    defaults: z
      .strictObject({
        ref: RefSchema.default("main"),
        exclude: z.array(GlobSchema).default([]),
        limits: ConfigLimitsSchema.prefault({}),
      })
      .prefault({}),
    scan: z
      .strictObject({
        tools: z
          .strictObject({
            gitleaks: ToolModeSchema.default("auto"),
            trufflehog: ToolModeSchema.default("auto"),
          })
          .prefault({}),
        allow: z.array(AllowEntrySchema).default([]),
      })
      .prefault({}),
    projects: z
      .array(ProjectConfigSchema)
      .max(MAX_PROJECTS, { message: `at most ${MAX_PROJECTS} projects` })
      .superRefine(refuseDuplicateProjectIds),
  })
  .superRefine((config, ctx) => {
    const targets = new Set(["profile", ...config.projects.map((project) => project.id)]);
    config.scan.allow.forEach((entry, index) => {
      if (!targets.has(entry.target)) {
        ctx.addIssue({
          code: "custom",
          path: ["scan", "allow", index, "target"],
          message: `invalid allow entry #${index + 1}: unknown target ${quoted(entry.target)}`,
          input: entry.target,
        });
      }
    });
  });
/** `askfolio.yaml` after parsing: the defaults of docs/04 §1.2 and §4.2 are filled in. */
export type AskfolioConfig = z.infer<typeof AskfolioConfigSchema>;
/** `askfolio.yaml` as written by the owner. */
export type AskfolioConfigInput = z.input<typeof AskfolioConfigSchema>;

// §2 lock.json

export const LockSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("git"), url: NonEmptySchema, resolvedRef: NonEmptySchema }),
  z.strictObject({ kind: z.literal("local"), path: NonEmptySchema, resolvedRef: NonEmptySchema }),
]);

/** What became of an external scanner in one scan (docs/04 §5.2, §5.4). */
export const SCANNER_STATUSES = ["ran", "not-installed", "off", "skipped"] as const;
export const ScannerStatusSchema = z.enum(SCANNER_STATUSES);
export type ScannerStatus = z.infer<typeof ScannerStatusSchema>;

/**
 * A finding a scan accepted through `scan.allow` (docs/04 §5.4), one per rule: never the matched
 * text nor any part of it (no preview: a short match would be whole in it), only its fingerprint.
 */
export const AcceptedFindingSchema = z.strictObject({
  path: NonEmptySchema,
  line: z.number().int().nonnegative(),
  rule: z.string().regex(ALLOW_RULE_PATTERN),
  fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
});

/** The record of one scan of a project directory in `lock.json` (docs/04 §2, §5.4). */
export const ScanRecordSchema = z.strictObject({
  allowed: z.array(AcceptedFindingSchema),
  scanners: z.strictObject({ gitleaks: ScannerStatusSchema, trufflehog: ScannerStatusSchema }),
});
export type ScanRecord = z.infer<typeof ScanRecordSchema>;

/**
 * The scans of the directory a lock entry describes: its files, and its card (`null` for the
 * placeholder of `build --no-cards`, which is not scanned). Absent from an entry never built
 * (`dirHash` null); `build` and `push` refuse a built entry without it.
 */
export const LockScansSchema = z.strictObject({
  files: ScanRecordSchema,
  card: ScanRecordSchema.nullable(),
});
export type LockScans = z.infer<typeof LockScansSchema>;

export const LockProjectSchema = z.strictObject({
  ref: RefSchema,
  commit: CommitSchema,
  committedAt: TimeSchema,
  source: LockSourceSchema,
  pinnedAt: TimeSchema,
  tier: TierSchema,
  filesKey: Sha256Schema,
  filesHash: Sha256Schema.nullable(),
  cardKey: Sha256Schema,
  cardPromptVersion: CardPromptVersionSchema,
  cardSource: CardSourceSchema,
  cardPending: z.boolean(),
  dirHash: Sha256Schema.nullable(),
  builtAt: TimeSchema.nullable(),
  scans: LockScansSchema.optional(),
});
export type LockProject = z.infer<typeof LockProjectSchema>;

export const LockFileSchema = z.strictObject({
  lockVersion: z.literal(1),
  cliVersion: NonEmptySchema,
  /**
   * The SHA-256 of the `askfolio.yaml` the snapshot was last completely built for; 64 zeros, which
   * no file has, before the first complete build and after an incomplete build that changed the
   * snapshot.
   */
  configSha256: Sha256Schema,
  profileSha256: Sha256Schema.nullable(),
  /** The scan of the profile the snapshot holds (`profileSha256`); absent while `profileSha256` is null. */
  profileScan: ScanRecordSchema.optional(),
  projects: z.record(DeclaredProjectIdSchema, LockProjectSchema),
});
export type LockFile = z.infer<typeof LockFileSchema>;

// §3 manifest.json and meta.json

export const ManifestProjectSchema = z
  .strictObject({
    id: DeclaredProjectIdSchema,
    title: chars(1, 80),
    tier: TierSchema,
    commit: CommitSchema,
    builtAt: TimeSchema,
    cardPromptVersion: CardPromptVersionSchema,
    dirHash: Sha256Schema,
    fileCount: CountSchema,
    bytes: CountSchema,
  })
  .superRefine((project, ctx) => {
    if (!project.cardPromptVersion.startsWith(`card-${project.tier}@`)) {
      ctx.addIssue({
        code: "custom",
        path: ["cardPromptVersion"],
        message: `must be the card prompt of tier ${project.tier}`,
        input: project.cardPromptVersion,
      });
    }
    if (project.tier === "summary-only" && (project.fileCount !== 0 || project.bytes !== 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["fileCount"],
        message: "a summary-only project has no files: fileCount and bytes must be 0",
        input: project.fileCount,
      });
    }
  });
export type ManifestProject = z.infer<typeof ManifestProjectSchema>;

export const ResolvedManifestSchema = z.strictObject({
  formatVersion: z.literal(1),
  builtAt: TimeSchema,
  cliVersion: NonEmptySchema,
  owner: z.strictObject({ name: NonEmptySchema }),
  limits: SnapshotLimitsSchema,
  profile: z.strictObject({ path: z.literal(PROFILE_PATH), sha256: Sha256Schema }),
  index: z.strictObject({ path: z.literal(INDEX_PATH), sha256: Sha256Schema }),
  projects: z.array(ManifestProjectSchema).max(MAX_PROJECTS).superRefine(refuseDuplicateProjectIds),
});
export type ResolvedManifest = z.infer<typeof ResolvedManifestSchema>;

export const ProjectMetaSchema = z
  .strictObject({
    formatVersion: z.literal(1),
    id: DeclaredProjectIdSchema,
    title: chars(1, 80),
    tier: TierSchema,
    source: z.strictObject({ kind: z.enum(["git", "local"]), url: NonEmptySchema.nullable() }),
    commit: CommitSchema,
    committedAt: TimeSchema,
    builtAt: TimeSchema,
    cardPromptVersion: CardPromptVersionSchema,
    cardSource: CardSourceSchema,
    stack: z.strictObject({
      languages: z
        .array(z.strictObject({ name: NonEmptySchema, files: CountSchema, lines: CountSchema }))
        .refine(
          (languages) =>
            languages.every((l, i) => i === 0 || (languages[i - 1]?.lines ?? 0) >= l.lines),
          { message: "languages must be sorted by lines, descending" },
        ),
      dependencies: z
        .array(
          z.strictObject({
            ecosystem: NonEmptySchema,
            name: NonEmptySchema,
            version: NonEmptySchema.nullable(),
          }),
        )
        .max(MAX_STACK_DEPENDENCIES),
    }),
    stats: z.strictObject({ fileCount: CountSchema, lines: CountSchema, bytes: CountSchema }),
    links: z.array(LinkSchema),
  })
  .superRefine((meta, ctx) => {
    // The repository URL is exposed for public git projects only; local paths never (§3.1).
    if (meta.source.url !== null && (meta.tier !== "public" || meta.source.kind !== "git")) {
      ctx.addIssue({
        code: "custom",
        path: ["source", "url"],
        message: "url must be null unless the project is public with a git source",
        input: meta.source.url,
      });
    }
  });
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>;

// §9.1 push.json and the snapshot version

/** Snapshot version name: the manifest's `builtAt` written as `YYYYMMDDTHHMMSSZ`. */
export const SnapshotVersionNameSchema = z.string().regex(SNAPSHOT_VERSION_PATTERN, {
  message: "must be YYYYMMDDTHHMMSSZ",
});

export const PushDescriptorSchema = z.strictObject({
  formatVersion: z.literal(1),
  pushId: z.string().regex(PUSH_ID_PATTERN, { message: "must be YYYYMMDDTHHMMSSZ-<8 hex>" }),
  createdAt: TimeSchema,
  cliVersion: NonEmptySchema,
  snapshotVersion: SnapshotVersionNameSchema,
  manifestSha256: Sha256Schema,
  tarSha256: Sha256Schema,
  tarBytes: z.number().int().positive(),
  baseImage: NonEmptySchema,
});
export type PushDescriptor = z.infer<typeof PushDescriptorSchema>;

/**
 * The snapshot version name of a manifest `builtAt`: `2026-10-20T15:12:00Z` becomes
 * `20261020T151200Z`. Fractional seconds are dropped. Throws a `RangeError` on a value that is not
 * a UTC ISO 8601 time.
 */
export function snapshotVersionOf(builtAt: string): string {
  if (!TimeSchema.safeParse(builtAt).success) {
    throw new RangeError(`not a UTC ISO 8601 time: ${quoted(builtAt)}`);
  }
  const time = new Date(builtAt);
  if (Number.isNaN(time.getTime())) {
    throw new RangeError(`not a UTC ISO 8601 time: ${quoted(builtAt)}`);
  }
  return `${time.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

// Issues

/** One schema failure: the path of the offending value and a message. */
export type SchemaIssue = { readonly path: readonly PropertyKey[]; readonly message: string };

/**
 * The issues of a Zod error, with each unknown key reported on its own: path ending with the key,
 * message `unknown key "<key>"` (docs/04 §1.3). Other issues are kept as they are.
 */
export function schemaIssues(error: z.ZodError): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        issues.push({ path: [...issue.path, key], message: `unknown key ${quoted(key)}` });
      }
    } else {
      issues.push({ path: issue.path, message: issue.message });
    }
  }
  return issues;
}
