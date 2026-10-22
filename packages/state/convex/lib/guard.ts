// Access control of the state store (docs/05 §8.3, docs/06 §7.1, AGENTS.md rule 17): every public
// function is declared through `serviceQuery` or `serviceMutation`, which take a `secret`
// argument and compare it with `ASKFOLIO_STATE_SECRET` before the handler runs. The comparison is
// written by hand in constant time (the Convex runtime has no `timingSafeEqual`). A missing or
// wrong secret, or a deployment without a valid environment, throws `ConvexError` with the code
// `state_unauthorized`, distinct from every other error. `secret` is optional in the validator
// so that a call without it reaches the guard and gets that error, not an argument error.
// Retention functions are internal; there are no HTTP actions and no public actions.
import type { RegisteredMutation, RegisteredQuery } from "convex/server";
import {
  ConvexError,
  type Infer,
  type ObjectType,
  type PropertyValidators,
  type Validator,
  v,
} from "convex/values";
import { type FunctionErrorCode, STATE_UNAUTHORIZED } from "../../src/errors.js";
import { type MutationCtx, mutation, type QueryCtx, query } from "../_generated/server.js";
import { readConvexEnv } from "./env.js";

/**
 * A deliberate function error: `invalid_argument` (a rule the `v` validators cannot express),
 * `not_found` (the named document does not exist), `conflict` (it already exists).
 */
export function functionError(code: FunctionErrorCode): ConvexError<{ code: FunctionErrorCode }> {
  return new ConvexError({ code });
}

/**
 * Whether `given` equals `expected`, in time that depends only on their lengths: a length check,
 * then an XOR accumulated over every UTF-16 code unit, with no early exit.
 */
export function secretsEqual(given: string, expected: string): boolean {
  if (given.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= given.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

/** Throws `state_unauthorized` unless `secret` equals the deployment's `ASKFOLIO_STATE_SECRET`. */
export function requireServiceSecret(secret: string | undefined): void {
  const env = readConvexEnv();
  if (env === null || secret === undefined || !secretsEqual(secret, env.stateSecret.reveal())) {
    throw new ConvexError({ code: STATE_UNAUTHORIZED });
  }
}

const secretArg = { secret: v.optional(v.string()) };

/** A required validator, the type of a function result. */
type Returns = Validator<unknown, "required", string>;

/** What a service function declares: its arguments without `secret`, its result, its handler. */
type ServiceDefinition<Ctx, Args extends PropertyValidators, R extends Returns> = {
  args: Args;
  returns: R;
  handler: (ctx: Ctx, args: ObjectType<Args>) => Promise<Infer<R>>;
};

/** The arguments a caller passes: the declared ones and the optional `secret`. */
type ServiceArgs<Args extends PropertyValidators> = ObjectType<Args & typeof secretArg>;

/** Runs the guard, then the handler without `secret`. */
function guarded<Ctx, Args extends PropertyValidators, R extends Returns>(
  definition: ServiceDefinition<Ctx, Args, R>,
) {
  return async (ctx: Ctx, args: ServiceArgs<Args>): Promise<Infer<R>> => {
    const { secret, ...rest } = args as ObjectType<Args> & { secret?: string };
    requireServiceSecret(secret);
    return definition.handler(ctx, rest as ObjectType<Args>);
  };
}

// The Convex builders type a handler result against its `returns` validator through conditional
// types that a generic wrapper cannot satisfy; the wrappers therefore pass the guarded handler
// as `never` and state the registered type themselves, which is what the generated `api` reads.

/** A public query that runs only for the service (`secret` checked first). */
export function serviceQuery<Args extends PropertyValidators, R extends Returns>(
  definition: ServiceDefinition<QueryCtx, Args, R>,
): RegisteredQuery<"public", ServiceArgs<Args>, Promise<Infer<R>>> {
  const registered = query({
    args: { ...definition.args, ...secretArg },
    returns: definition.returns,
    handler: guarded(definition) as never,
  });
  return registered as unknown as RegisteredQuery<"public", ServiceArgs<Args>, Promise<Infer<R>>>;
}

/** A public mutation that runs only for the service (`secret` checked first). */
export function serviceMutation<Args extends PropertyValidators, R extends Returns>(
  definition: ServiceDefinition<MutationCtx, Args, R>,
): RegisteredMutation<"public", ServiceArgs<Args>, Promise<Infer<R>>> {
  const registered = mutation({
    args: { ...definition.args, ...secretArg },
    returns: definition.returns,
    handler: guarded(definition) as never,
  });
  return registered as unknown as RegisteredMutation<
    "public",
    ServiceArgs<Args>,
    Promise<Infer<R>>
  >;
}
