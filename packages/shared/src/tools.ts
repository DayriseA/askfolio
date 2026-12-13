// Contracts of the agent's three tools (docs/05-agent-runtime.md §3, docs/02-architecture.md §7,
// AGENTS.md rule 2): their inputs, outputs, error codes and the exact error messages. The service
// defines the tools themselves (`packages/service/src/tools/`); the input schemas below are the
// ones it validates every call with, and the JSON Schema the model sees is derived from them.
import { z } from "zod";
import {
  LIST_FILES_MAX_DEPTH,
  READ_FILE_DEFAULT_LIMIT,
  SEARCH_GLOB_MAX_CHARS,
  SEARCH_QUERY_MAX_CHARS,
  TOOL_PATH_MAX_BYTES,
} from "./limits.js";
import { PROJECT_ID_PATTERN } from "./scope.js";
import { TierSchema } from "./tier.js";

export const TOOL_ERROR_CODES = [
  "not_found",
  "outside_scope",
  "not_a_directory",
  "not_a_file",
  "invalid_input",
  "invalid_pattern",
  "search_timeout",
  "budget_exhausted",
  "too_many_calls",
] as const;

export const ToolErrorCodeSchema = z.enum(TOOL_ERROR_CODES);
export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>;

/** The exact messages of docs/05 §3.1, §3.3 and §3.5, and fixed ones for the other codes. */
export const TOOL_ERROR_MESSAGES = Object.freeze({
  outside_scope: 'Path is outside your file view. Use list_files on "" to see what exists.',
  invalid_pattern:
    "The pattern is not a supported regular expression. Retry with regex=false for a literal search.",
  budget_exhausted:
    "No more tool results can be returned for this answer. Answer now with what you found.",
  too_many_calls: "Too many tool calls in one step. Use the results you have, then continue.",
  not_a_file: "This path is a directory. Use list_files to see its entries.",
  not_a_directory: "This path is a file. Use read_file to read it.",
  search_failed:
    "The search could not be completed. Retry with a narrower path, or use list_files and read_file.",
});

/** `not_found` message of docs/05 §3.1; `path` is the normalised virtual path. */
export function notFoundMessage(path: string): string {
  return `No such file or directory in your view: ${path}`;
}

const ProjectIdField = z.string().regex(PROJECT_ID_PATTERN);

/** Where a result sits in the view; `project` and `tier` for paths under `projects/<id>/`. */
export const LocatedSchema = z.object({
  path: z.string(),
  project: ProjectIdField.optional(),
  tier: TierSchema.optional(),
});
export type Located = z.infer<typeof LocatedSchema>;

/**
 * A failed call. The location is set when the path resolved inside the view (`not_found`,
 * `not_a_file`, `not_a_directory`), never for `outside_scope`.
 */
export const ToolErrorSchema = z.object({
  error: z.object({ code: ToolErrorCodeSchema, message: z.string() }),
  path: z.string().optional(),
  project: ProjectIdField.optional(),
  tier: TierSchema.optional(),
});
export type ToolError = z.infer<typeof ToolErrorSchema>;

const PATH_DESCRIPTION = `Path relative to the root of your file view, for example "profile/PROFILE.md" or "projects/<id>/files/src/index.ts". "" is the root. At most ${TOOL_PATH_MAX_BYTES} bytes.`;

// Inputs (docs/05 §3.2 to §3.4). Unknown keys are dropped. The path rules (NUL, backslash,
// control characters, length, `..`, scope) are the resolver's: a path that breaks them is
// `outside_scope`, not `invalid_input`.

export const ListFilesInputSchema = z.object({
  path: z.string().describe(`Directory to list. ${PATH_DESCRIPTION} Default "".`).optional(),
  depth: z
    .int()
    .min(1)
    .max(LIST_FILES_MAX_DEPTH)
    .describe(`Levels to list below the directory, 1 to ${LIST_FILES_MAX_DEPTH}. Default 1.`)
    .optional(),
  offset: z
    .int()
    .min(0)
    .describe("Index of the first entry to return, from nextOffset. Default 0.")
    .optional(),
});
export type ListFilesInput = z.infer<typeof ListFilesInputSchema>;

/**
 * Characters a glob may use (docs/05 §3.3). Its source is the `pattern` of the JSON Schema the
 * model receives, so every class syntax character is escaped: a provider's schema validator refused
 * `/^[A-Za-z0-9_.*?{},/!\-[\]]+$/`, which accepts the same strings, and ECMAScript's `v` flag
 * refuses it too, for its unescaped `[`.
 */
// biome-ignore lint/complexity/noUselessEscapeInRegex: the escapes make the JSON Schema pattern portable.
export const SEARCH_GLOB_PATTERN = /^[A-Za-z0-9_.*?\{\},\/!\-\[\]]+$/;

/**
 * `true` when ripgrep's glob parser accepts the brackets of `glob`: every `[` closes (a `]`
 * right after `[` or `[!` is a member), every `{` closes and none nests; `{` and `}` are literal in
 * a class, and a `}` or `]` that closes nothing is literal. One pass, linear.
 */
export function hasBalancedGlobBrackets(glob: string): boolean {
  let inAlternates = false;
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === "[") {
      let j = i + 1;
      if (glob[j] === "!") j += 1;
      if (glob[j] === "]") j += 1;
      while (j < glob.length && glob[j] !== "]") j += 1;
      if (j >= glob.length) return false;
      i = j;
    } else if (char === "{") {
      if (inAlternates) return false;
      inAlternates = true;
    } else if (char === "}") {
      inAlternates = false;
    }
  }
  return !inAlternates;
}

export const SearchFilesInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(SEARCH_QUERY_MAX_CHARS)
    .refine((query) => !/[\0\n\r]/.test(query), "must not contain NUL or a line break")
    .describe(
      `Text to search for, 1 to ${SEARCH_QUERY_MAX_CHARS} characters on one line. Literal unless regex is true.`,
    ),
  regex: z
    .boolean()
    .describe(
      "Treat query as a regular expression (no look-around, no back-references). Default false.",
    )
    .optional(),
  path: z
    .string()
    .describe(`Directory or file to search. ${PATH_DESCRIPTION} Default "".`)
    .optional(),
  glob: z
    .string()
    .min(1)
    .max(SEARCH_GLOB_MAX_CHARS)
    .regex(SEARCH_GLOB_PATTERN)
    .refine((glob) => !glob.includes(".."), 'must not contain ".."')
    .refine((glob) => !glob.replace(/^!/, "").startsWith("/"), "must be a relative pattern")
    .refine(hasBalancedGlobBrackets, "must close every [ and {, without nested {")
    .describe(
      'File name filter, for example "*.ts" or "!**/test/**". Letters, digits and _ . * ? { } , / ! - [ ] only.',
    )
    .optional(),
  caseSensitive: z.boolean().describe("Match case exactly. Default false.").optional(),
});
export type SearchFilesInput = z.infer<typeof SearchFilesInputSchema>;

export const ReadFileInputSchema = z.object({
  path: z.string().describe(`File to read. ${PATH_DESCRIPTION}`),
  offset: z.int().min(1).describe("First line to read, 1-based. Default 1.").optional(),
  limit: z
    .int()
    .min(1)
    .describe(`Number of lines to read. Default ${READ_FILE_DEFAULT_LIMIT}.`)
    .optional(),
});
export type ReadFileInput = z.infer<typeof ReadFileInputSchema>;

// Outputs (docs/05 §3.2 to §3.4).

export const ListFilesEntrySchema = LocatedSchema.extend({
  type: z.enum(["file", "dir"]),
  /** Bytes, files only. */
  size: z.int().min(0).optional(),
});
export type ListFilesEntry = z.infer<typeof ListFilesEntrySchema>;

export const ListFilesOutputSchema = z.object({
  path: z.string(),
  entries: z.array(ListFilesEntrySchema),
  /** Entries available at this depth. */
  total: z.int().min(0),
  nextOffset: z.int().min(0).nullable(),
});
export type ListFilesOutput = z.infer<typeof ListFilesOutputSchema>;

export const SearchMatchSchema = LocatedSchema.extend({
  line: z.int().min(1),
  text: z.string(),
});
export type SearchMatch = z.infer<typeof SearchMatchSchema>;

export const SearchFilesOutputSchema = z.object({
  matches: z.array(SearchMatchSchema),
  /**
   * The results are partial: the match cap, the output cap, the timeout or an abort stopped the
   * search, or a file reached the per-file cap (`SEARCH_MAX_COUNT_PER_FILE`).
   */
  truncated: z.boolean(),
  note: z.string().optional(),
});
export type SearchFilesOutput = z.infer<typeof SearchFilesOutputSchema>;

export const ReadFileOutputSchema = LocatedSchema.extend({
  startLine: z.int().min(1),
  endLine: z.int().min(0),
  totalLines: z.int().min(0),
  /** Each line as `<n>| <text>`, `n` right-aligned to the width of `totalLines`. */
  content: z.string(),
  /** Lines cut at `READ_FILE_LINE_MAX_CHARS` (2000) characters. */
  truncatedLines: z.int().min(0),
  /** First unread line, or `null` at the end of the file. */
  nextOffset: z.int().min(1).nullable(),
});
export type ReadFileOutput = z.infer<typeof ReadFileOutputSchema>;
