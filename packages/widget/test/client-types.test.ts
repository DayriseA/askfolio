// The public types of the headless client that restate shared shapes stay identical to the types
// of @askfolio/shared (task 44): the exception AGENTS.md "Shared contracts" names. The client's
// declarations must import nothing, so they cannot export the `z.infer` types; these assertions,
// compiled by `pnpm typecheck` (test/tsconfig.json), fail on any difference, in either direction.
// The runtime test below only keeps Vitest from reporting an empty file.
import type {
  MessageEvent,
  ProgressEvent,
  SessionLimits,
  ErrorCode as SharedErrorCode,
  Evidence as SharedEvidence,
  JobOfferReport as SharedJobOfferReport,
  Requirement as SharedRequirement,
  Scope as SharedScope,
  SourceFile as SharedSourceFile,
} from "@askfolio/shared";
import { ERROR_CODES } from "@askfolio/shared";
import { describe, expect, test } from "vitest";
import type {
  Answer,
  AskfolioError,
  ErrorCode,
  Evidence,
  Health,
  InputCode,
  JobOfferReport,
  Limits,
  OfferInput,
  Progress,
  Requirement,
  Scope,
  SessionStore,
  SourceFile,
} from "../src/client.js";
import type { HealthReason } from "../src/health.js";
import type { KeyValueStore } from "../src/storage.js";
import type { TurnstileFailureReason } from "../src/turnstile.js";
import type { OfferProblem, OfferInput as UploadInput } from "../src/upload.js";

/** `true` only when `A` and `B` are the same type (not merely mutually assignable). */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Compiles only with `true`. */
function assert<T extends true>(): T | undefined {
  return undefined;
}

// Shapes restated from @askfolio/shared.
assert<Equal<ErrorCode, SharedErrorCode>>();
assert<Equal<Limits, SessionLimits>>();
assert<Equal<SourceFile, SharedSourceFile>>();
assert<Equal<Progress, ProgressEvent>>();
assert<Equal<JobOfferReport, SharedJobOfferReport>>();
assert<Equal<Requirement, SharedRequirement>>();
assert<Equal<Evidence, SharedEvidence>>();
assert<Equal<Scope, SharedScope>>();
assert<Equal<Answer["mode"], MessageEvent["mode"]>>();
assert<Equal<Answer["validation"], MessageEvent["validation"]>>();

// Internal shapes of the client modules that the public ones must cover.
type TurnstileReason = Extract<AskfolioError, { kind: "turnstile" }>["reason"];
assert<Equal<Exclude<TurnstileFailureReason, TurnstileReason>, never>>();
assert<Equal<Exclude<HealthReason, Health["reason"]>, never>>();
assert<Equal<Exclude<OfferProblem["code"], InputCode>, never>>();
assert<Equal<SessionStore, KeyValueStore>>();
assert<
  Equal<Extract<UploadInput, { kind: "pdf" }>["file"], Extract<OfferInput, { pdf: Blob }>["pdf"]>
>();

describe("public types of askfolio-client.d.ts", () => {
  test("are checked at compile time; the error codes also at run time", () => {
    const codes: readonly ErrorCode[] = ERROR_CODES;
    expect(codes).toHaveLength(14);
  });
});
