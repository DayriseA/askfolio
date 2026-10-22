// The second check of every argument, after the `v` validators: the Zod schema of
// `@askfolio/shared` that `ConvexStateStore` already applied on the client (docs/05 §8.2). It
// holds what a `v` validator cannot express (patterns, ranges, the consistency rules of the
// inputs) and gives the handlers the shared types the rules of `src/rules/` take.
import { functionError } from "./guard.js";

type Schema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

/** `value` checked against `schema`; `ConvexError` `invalid_argument` otherwise. */
export function parse<T>(schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw functionError("invalid_argument");
  return result.data;
}
