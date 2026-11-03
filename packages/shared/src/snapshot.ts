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
import { codePointLength } from "./text.js";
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

/** Project ids that the grammar admits but `askfolio.yaml` refuses (S26). */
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

/** Most direct dependencies listed in `meta.json` `stack.dependencies` (docs/04 §3.1). */
export const MAX_STACK_DEPENDENCIES = 40;

/** The writer of a card (docs/04 §3.1, §6, D21): the API, a local agent, or none (placeholder). */
export const CARD_SOURCES = ["api", "local", "none"] as const;
export const CardSourceSchema = z.enum(CARD_SOURCES);
export type CardSource = z.infer<typeof CardSourceSchema>;
/** `cardModel` of a card written by a local agent: the CLI cannot see which agent or model. */
export const LOCAL_AGENT_CARD_MODEL = "local-agent";
/** `cardModel` of the `build --no-cards` placeholder and of a pin never built (S62, S69). */
export const UNBUILT_CARD_MODEL = "unbuilt";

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

const Sha256Schema = z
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

/** A project id declared by the owner: the scope grammar, minus the reserved ids (S26). */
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

function limitSchema(name: keyof typeof SNAPSHOT_LIMIT_DEFAULTS) {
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
  reason: chars(1, 200),
});
export type AllowEntry = z.infer<typeof AllowEntrySchema>;

export const ConfigLimitsSchema = z.strictObject({
  maxFileBytes: limitSchema("maxFileBytes").default(SNAPSHOT_LIMIT_DEFAULTS.maxFileBytes),
  maxProjectBytes: limitSchema("maxProjectBytes").default(SNAPSHOT_LIMIT_DEFAULTS.maxProjectBytes),
  maxProjectFiles: limitSchema("maxProjectFiles").default(SNAPSHOT_LIMIT_DEFAULTS.maxProjectFiles),
});

/** The limits recorded in the manifest: every field present. */
export const SnapshotLimitsSchema = z.strictObject({
  maxFileBytes: limitSchema("maxFileBytes"),
  maxProjectBytes: limitSchema("maxProjectBytes"),
  maxProjectFiles: limitSchema("maxProjectFiles"),
});
export type SnapshotLimits = z.infer<typeof SnapshotLimitsSchema>;

const HintListSchema = z.array(chars(1, 40)).max(20);

export const ProjectConfigSchema = z.strictObject({
  id: DeclaredProjectIdSchema,
  title: chars(1, 80),
  source: NonEmptySchema, // kinds and credentials are checked by the CLI (task 07)
  ref: RefSchema.optional(), // default: defaults.ref
  tier: ConfigTierSchema,
  include: z.array(GlobSchema).default(["**"]),
  exclude: z.array(GlobSchema).default([]),
  hints: z
    .strictObject({ languages: HintListSchema.optional(), stack: HintListSchema.optional() })
    .optional(),
  card: z
    .strictObject({
      role: chars(0, 300).optional(),
      context: chars(0, 300).optional(),
      facts: z.array(chars(1, 200)).max(20).optional(),
      links: z.array(LinkSchema).max(10).optional(),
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
      .superRefine((projects, ctx) => {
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
      }),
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
  cardModel: NonEmptySchema,
  /** An entry written before the writer was recorded reads as `api` (docs/04 §2). */
  cardSource: CardSourceSchema.default("api"),
  cardPending: z.boolean(),
  dirHash: Sha256Schema.nullable(),
  builtAt: TimeSchema.nullable(),
});
export type LockProject = z.infer<typeof LockProjectSchema>;

export const LockFileSchema = z.strictObject({
  lockVersion: z.literal(1),
  cliVersion: NonEmptySchema,
  configSha256: Sha256Schema,
  profileSha256: Sha256Schema.nullable(),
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
  projects: z
    .array(ManifestProjectSchema)
    .max(MAX_PROJECTS)
    .superRefine((projects, ctx) => {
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
    }),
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
    cardModel: NonEmptySchema,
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
    // The model a writer records (§3.1): `local-agent` for a local agent, `unbuilt` for none.
    const expectedModel =
      meta.cardSource === "local"
        ? LOCAL_AGENT_CARD_MODEL
        : meta.cardSource === "none"
          ? UNBUILT_CARD_MODEL
          : null;
    if (expectedModel !== null && meta.cardModel !== expectedModel) {
      ctx.addIssue({
        code: "custom",
        path: ["cardModel"],
        message: `must be ${quoted(expectedModel)} when cardSource is ${quoted(meta.cardSource)}`,
        input: meta.cardModel,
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
