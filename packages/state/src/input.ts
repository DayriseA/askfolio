// The check of a store's arguments against the schemas of `@askfolio/shared` (docs/05 §8.2), in
// `MemoryStateStore` and `ConvexStateStore`; the Convex functions check theirs with the same
// `Schema` type. Pure: no Node built-in.
import { StateFunctionError, type StateOperation } from "./errors.js";
import { wellFormed } from "./rules/well-formed.js";

/** What a store checks its arguments with: a zod schema of `@askfolio/shared`, by its `safeParse`. */
export type Schema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

/** The argument, made well formed, checked against `schema`; `invalid_argument` otherwise. */
export function parseInput<T>(operation: StateOperation, schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(wellFormed(value));
  if (!result.success) throw new StateFunctionError(operation, "invalid_argument", "ZodError");
  return result.data;
}
