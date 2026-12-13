// ConvexStateStore (docs/05 §8, D15): the `StateStore` of production, one Convex function call
// per operation (one serialisable transaction), over a two-method caller: `createHttpCaller` in
// production, the `convex-test` instance in tests. Every input is made well formed and checked
// against the Zod schemas of `@askfolio/shared` before it leaves the process, so an invalid
// input (a raw IP where a hash belongs, a malformed row) never reaches Convex and fails with a
// `StateFunctionError` (`invalid_argument`), as in MemoryStateStore. Every call carries the
// service secret. Results are checked against the same schemas, except the question log's export
// page, which `exportQuestionLogPage` returns as Convex sends it. Failures are classified
// (src/convex-errors.ts): degraded mode switches on `StateUnavailableError` only.
import {
  type Admission,
  type AdmitTurnInput,
  AdmitTurnInputSchema,
  type AdmittedTurn,
  type BudgetState,
  BudgetStateSchema,
  type CreateSessionInput,
  CreateSessionInputSchema,
  DailySaltSchema,
  type FinishTurnInput,
  FinishTurnInputSchema,
  type FinishTurnResult,
  FinishTurnResultSchema,
  type ObservationInput,
  ObservationInputSchema,
  type RecordSpendInput,
  RecordSpendInputSchema,
  type RedactedString,
  type ReplayInput,
  ReplayInputSchema,
  SessionAdmissionSchema,
  type StateStore,
  TurnAdmissionSchema,
  UtcDaySchema,
} from "@askfolio/shared";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { classifyStateError } from "./convex-errors.js";
import {
  type QuestionLogPage,
  type StateCaller,
  type StateFunctionOperation,
  stateFunctions,
} from "./convex-functions.js";
import { StateFunctionError, type StateOperation } from "./errors.js";
import { wellFormed } from "./rules/index.js";

export type ConvexStateStoreOptions = {
  caller: StateCaller;
  /** `ASKFOLIO_STATE_SECRET`, revealed only when a call is sent. */
  secret: RedactedString;
};

type Schema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

/** The input, made well formed, checked against `schema`; `invalid_argument` otherwise. */
function input<T>(operation: StateOperation, schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(wellFormed(value));
  if (!result.success) throw new StateFunctionError(operation, "invalid_argument", "ZodError");
  return result.data;
}

/** A function result checked against `schema`; an unexpected shape is a handler error. */
function output<T>(operation: StateOperation, schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new StateFunctionError(operation, "handler_error", "ZodError");
  return result.data;
}

/** A copy of `bytes` in its own `ArrayBuffer`, the wire form of a `v.bytes()` value. */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

/** The operations whose function is a query; the others are mutations. */
const QUERIES: ReadonlySet<StateFunctionOperation> = new Set([
  "budgetState",
  "ping",
  "exportQuestionLog",
]);

/** The argument of `question_log.exportPage`. */
const CursorSchema: Schema<{ cursor: string | null }> = {
  safeParse(value) {
    const cursor = (value as { cursor?: unknown }).cursor;
    return cursor === null || typeof cursor === "string"
      ? { success: true, data: { cursor } }
      : { success: false };
  },
};

/** Without the secret: what a caller passes to a function of `stateFunctions`. */
type ArgsOf<Ref extends FunctionReference<"query" | "mutation">> = Omit<
  FunctionArgs<Ref>,
  "secret"
>;

/** Sends one call with the secret; a rejection becomes a classified error of `operation`. */
async function send<Ref extends FunctionReference<"query" | "mutation">>(
  caller: StateCaller,
  secret: RedactedString,
  operation: StateFunctionOperation,
  reference: Ref,
  args: ArgsOf<Ref>,
): Promise<FunctionReturnType<Ref>> {
  const withSecret = { ...args, secret: secret.reveal() } as FunctionArgs<Ref>;
  try {
    const result = QUERIES.has(operation)
      ? caller.query(reference as FunctionReference<"query">, withSecret as never)
      : caller.mutation(reference as FunctionReference<"mutation">, withSecret as never);
    return (await result) as FunctionReturnType<Ref>;
  } catch (error) {
    throw classifyStateError(operation, error);
  }
}

/**
 * One page of the question log through `question_log.exportPage` (docs/07 §2.8): `cursor` `null`
 * for the first page, then the `cursor` of the previous page until `isDone`. At most 500 rows a
 * page, in `at` order. Used by `askfolio log export`.
 */
export async function exportQuestionLogPage(
  caller: StateCaller,
  secret: RedactedString,
  cursor: string | null,
): Promise<QuestionLogPage> {
  const args = input("exportQuestionLog", CursorSchema, { cursor });
  return send(caller, secret, "exportQuestionLog", stateFunctions.exportQuestionLog, args);
}

export class ConvexStateStore implements StateStore {
  readonly #caller: StateCaller;
  readonly #secret: RedactedString;

  constructor(options: ConvexStateStoreOptions) {
    this.#caller = options.caller;
    this.#secret = options.secret;
  }

  async dailySalt(day: string, candidate: Uint8Array): Promise<Uint8Array> {
    const validDay = input("dailySalt", UtcDaySchema, day);
    const validCandidate = input("dailySalt", DailySaltSchema, candidate);
    const salt = await this.#send("dailySalt", stateFunctions.dailySalt, {
      day: validDay,
      candidate: toArrayBuffer(validCandidate),
    });
    return output("dailySalt", DailySaltSchema, new Uint8Array(salt));
  }

  async createSession(value: CreateSessionInput): Promise<Admission<null>> {
    const args = input("createSession", CreateSessionInputSchema, value);
    const result = await this.#send("createSession", stateFunctions.createSession, args);
    return output("createSession", SessionAdmissionSchema, result);
  }

  async admitTurn(value: AdmitTurnInput): Promise<Admission<AdmittedTurn>> {
    const args = input("admitTurn", AdmitTurnInputSchema, value);
    const result = await this.#send("admitTurn", stateFunctions.admitTurn, args);
    return output("admitTurn", TurnAdmissionSchema, result);
  }

  async finishTurn(value: FinishTurnInput): Promise<FinishTurnResult> {
    const args = input("finishTurn", FinishTurnInputSchema, value);
    const result = await this.#send("finishTurn", stateFunctions.finishTurn, args);
    return output("finishTurn", FinishTurnResultSchema, result);
  }

  async recordSpend(value: RecordSpendInput): Promise<BudgetState> {
    const args = input("recordSpend", RecordSpendInputSchema, value);
    const result = await this.#send("recordSpend", stateFunctions.recordSpend, args);
    return output("recordSpend", BudgetStateSchema, result);
  }

  async replayDegraded(value: ReplayInput): Promise<BudgetState> {
    const args = input("replayDegraded", ReplayInputSchema, value);
    const result = await this.#send("replayDegraded", stateFunctions.replayDegraded, args);
    return output("replayDegraded", BudgetStateSchema, result);
  }

  async recordObservation(value: ObservationInput): Promise<void> {
    const args = input("recordObservation", ObservationInputSchema, value);
    await this.#send("recordObservation", stateFunctions.recordObservation, args);
  }

  async budgetState(day: string): Promise<BudgetState> {
    const validDay = input("budgetState", UtcDaySchema, day);
    const result = await this.#send("budgetState", stateFunctions.budgetState, { day: validDay });
    return output("budgetState", BudgetStateSchema, result);
  }

  async ping(): Promise<void> {
    await this.#send("ping", stateFunctions.ping, {});
  }

  /** One page of the question log (`exportQuestionLogPage`). */
  exportQuestionLogPage(cursor: string | null): Promise<QuestionLogPage> {
    return exportQuestionLogPage(this.#caller, this.#secret, cursor);
  }

  #send<Ref extends FunctionReference<"query" | "mutation">>(
    operation: StateFunctionOperation,
    reference: Ref,
    args: ArgsOf<Ref>,
  ): Promise<FunctionReturnType<Ref>> {
    return send(this.#caller, this.#secret, operation, reference, args);
  }
}
