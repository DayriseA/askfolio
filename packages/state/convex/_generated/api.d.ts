/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as crons from "../crons.js";
import type * as health from "../health.js";
import type * as lib_db from "../lib/db.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_guard from "../lib/guard.js";
import type * as lib_parse from "../lib/parse.js";
import type * as lib_validators from "../lib/validators.js";
import type * as question_log from "../question_log.js";
import type * as retention from "../retention.js";
import type * as salts from "../salts.js";
import type * as sessions from "../sessions.js";
import type * as spend from "../spend.js";
import type * as turns from "../turns.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  crons: typeof crons;
  health: typeof health;
  "lib/db": typeof lib_db;
  "lib/env": typeof lib_env;
  "lib/guard": typeof lib_guard;
  "lib/parse": typeof lib_parse;
  "lib/validators": typeof lib_validators;
  question_log: typeof question_log;
  retention: typeof retention;
  salts: typeof salts;
  sessions: typeof sessions;
  spend: typeof spend;
  turns: typeof turns;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
