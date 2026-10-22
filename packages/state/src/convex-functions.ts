// References to the public Convex functions of `convex/` (docs/05 §8.2), by name, so that the
// client side never imports the functions' modules (they are bundled for Convex, not for Node).
// Each takes the store's input plus the service secret; a `v.bytes()` value travels as an
// `ArrayBuffer`. test/convex/functions.test.ts checks this table against the modules of
// `convex/`: every public function is listed, with its kind, and nothing else.
import type {
  Admission,
  AdmitTurnInput,
  AdmittedTurn,
  BudgetState,
  CreateSessionInput,
  FinishTurnInput,
  FinishTurnResult,
  ObservationInput,
  QuestionLogRow,
  RecordSpendInput,
  ReplayInput,
} from "@askfolio/shared";
import {
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
  makeFunctionReference,
} from "convex/server";
import type { StateOperation } from "./errors.js";

/** The arguments of a public function: its own, plus the service secret. */
export type WithSecret<T> = T & { secret: string };

/** One page of `question_log.exportPage`: rows in `at` order, without `_id` and `_creationTime`. */
export type QuestionLogPage = { rows: QuestionLogRow[]; cursor: string; isDone: boolean };

const mutationRef = <Args extends Record<string, unknown>, Result>(name: string) =>
  makeFunctionReference<"mutation", WithSecret<Args>, Result>(name);
const queryRef = <Args extends Record<string, unknown>, Result>(name: string) =>
  makeFunctionReference<"query", WithSecret<Args>, Result>(name);

/** The public functions, keyed by the operation each one implements. */
export const stateFunctions = Object.freeze({
  dailySalt: mutationRef<{ day: string; candidate: ArrayBuffer }, ArrayBuffer>("salts:daily"),
  createSession: mutationRef<CreateSessionInput, Admission<null>>("sessions:create"),
  admitTurn: mutationRef<AdmitTurnInput, Admission<AdmittedTurn>>("turns:admit"),
  finishTurn: mutationRef<FinishTurnInput, FinishTurnResult>("turns:finish"),
  recordSpend: mutationRef<RecordSpendInput, BudgetState>("spend:record"),
  replayDegraded: mutationRef<ReplayInput, BudgetState>("spend:replayDegraded"),
  recordObservation: mutationRef<ObservationInput, null>("question_log:observe"),
  budgetState: queryRef<{ day: string }, BudgetState>("spend:budget"),
  ping: queryRef<Record<never, never>, null>("health:ping"),
  exportQuestionLog: queryRef<{ cursor: string | null }, QuestionLogPage>(
    "question_log:exportPage",
  ),
});

export type StateFunctionOperation = keyof typeof stateFunctions;

const operationsByName: ReadonlyMap<string, StateFunctionOperation> = new Map(
  (Object.entries(stateFunctions) as [StateFunctionOperation, FunctionReference<"query">][]).map(
    ([operation, reference]) => [getFunctionName(reference), operation],
  ),
);

/**
 * What `ConvexStateStore` talks to (docs/05 §8): `ConvexHttpClient` in production
 * (`createHttpCaller`), the `convex-test` instance in tests. A call either resolves with the
 * function's result or rejects; `ConvexStateStore` classifies the rejection
 * (`classifyStateError`), and the HTTP caller rejects with classified errors already.
 */
export type StateCaller = {
  query<Ref extends FunctionReference<"query">>(
    reference: Ref,
    args: FunctionArgs<Ref>,
  ): Promise<FunctionReturnType<Ref>>;
  mutation<Ref extends FunctionReference<"mutation">>(
    reference: Ref,
    args: FunctionArgs<Ref>,
  ): Promise<FunctionReturnType<Ref>>;
};

/** The operation a function reference implements, for error reports; `null` if unknown. */
export function operationOf(
  reference: FunctionReference<"query" | "mutation", "public" | "internal">,
): StateOperation | null {
  return operationsByName.get(getFunctionName(reference)) ?? null;
}
