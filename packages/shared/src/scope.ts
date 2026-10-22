// Scope schemas (docs/02-architecture.md §6). The grammar itself, without zod, is in
// `scope-grammar.ts`, re-exported here.
import { z } from "zod";
import { isScope, PROJECT_ID_PATTERN, type Scope } from "./scope-grammar.js";

export type { ParsedScope, Scope } from "./scope-grammar.js";
export { formatScope, isScope, PROJECT_ID_PATTERN, parseScope } from "./scope-grammar.js";

export const ProjectIdSchema = z.string().regex(PROJECT_ID_PATTERN, {
  message: "must match ^[a-z0-9][a-z0-9-]{0,63}$",
});

export const ScopeSchema = z.custom<Scope>((value) => isScope(value), {
  message: 'must be "profile", "all" or "project:<id>"',
});
