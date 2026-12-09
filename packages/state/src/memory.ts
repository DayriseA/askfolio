// MemoryStateStore (docs/05 §8, §8.4, §8.5): every operation of `StateStore` over in-process maps.
// It is the degraded mode, the store of a development service started without
// `ASKFOLIO_STATE_URL`, and the test double. Each operation runs in one synchronous section (no
// `await` inside), so it is atomic like a Convex mutation: two calls issued together never
// interleave. Arguments are made well formed, then checked against the schemas of
// `@askfolio/shared`; a failure is a `StateFunctionError`, as a Convex validator error would be.
import {
  type Admission,
  type AdmitTurnInput,
  AdmitTurnInputSchema,
  type AdmittedTurn,
  type BudgetState,
  type CounterValue,
  type CreateSessionInput,
  CreateSessionInputSchema,
  countedUsd,
  DailySaltSchema,
  EpochMsSchema,
  type FinishTurnInput,
  FinishTurnInputSchema,
  type FinishTurnResult,
  LIMIT_SPECS,
  type ObservationInput,
  ObservationInputSchema,
  RETENTION_INTERVAL_MS,
  type RecordSpendInput,
  RecordSpendInputSchema,
  type ReplayInput,
  ReplayInputSchema,
  type SpendRow,
  type StateStore,
  UtcDaySchema,
  utcDayOf,
  type VisitorSpend,
} from "@askfolio/shared";
import { errorClassOf, StateFunctionError, type StateOperation } from "./errors.js";
import {
  type AdmissionRefusalDecision,
  addSpend,
  admissionRefusal,
  budgetStateOf,
  type ConversationDoc,
  type ConversationMessageDoc,
  type CountOf,
  conversationExpired,
  conversationMismatch,
  counterExpired,
  counterIdentity,
  type DailySpendDoc,
  dailySpendExpired,
  decideSessionCreation,
  decideTurnAdmission,
  ledgerExpired,
  messageSeqs,
  offTopicCounter,
  offTopicRevokes,
  placeholderSession,
  type QuestionLogDoc,
  questionLogExpired,
  type RateCounterDoc,
  raisedCount,
  retentionCutoffs,
  type SessionDoc,
  type SpendLedgerDoc,
  type StateTables,
  saltExpired,
  sessionFieldOfCounter,
  sessionIdOfKey,
  sessionKeyPrefix,
  sessionPurged,
  visitorSpendIncrements,
  visitorSpendOf,
  visitorSpendRef,
  wellFormed,
} from "./rules/index.js";

/** What a degraded process starts from: the counters and revocations last seen from Convex. */
export type MemorySeed = Omit<ReplayInput, "spend">;

/** What `exportForReplay` returns: the `replayDegraded` input, without `now`. */
export type ReplayExport = Omit<ReplayInput, "now">;

/** Documents deleted by one retention run, per table. */
export type RetentionResult = { [T in keyof StateTables]: number };

export type MemoryStateStoreOptions = {
  /** Start from known counter values and revoked sessions (degraded mode, docs/05 §8.5). */
  seed?: MemorySeed;
  /** `ASKFOLIO_LOG_RETENTION_DAYS`; the default of `@askfolio/shared` when absent. */
  logRetentionDays?: number;
  /** Clock of the hourly retention timer only; every operation takes `now` from its caller. */
  clock?: () => number;
};

const MemorySeedSchema = ReplayInputSchema.omit({ spend: true });

type Schema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

/** The argument, made well formed, checked against `schema`; `invalid_argument` otherwise. */
function parse<T>(operation: StateOperation, schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(wellFormed(value));
  if (!result.success) throw new StateFunctionError(operation, "invalid_argument", "ZodError");
  return result.data;
}

function fail(operation: StateOperation): never {
  throw new StateFunctionError(operation, "handler_error", "Error");
}

/** Whether two ledger rows have the same value in every field (rows are flat records). */
function sameSpendRow(a: SpendRow, b: SpendRow): boolean {
  const keys = Object.keys(a) as (keyof SpendRow)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** Runs `body` synchronously: its result, or a `StateFunctionError`, as a settled promise. */
function atomically<T>(operation: StateOperation, body: () => T): Promise<T> {
  try {
    return Promise.resolve(body());
  } catch (error) {
    return Promise.reject(
      error instanceof StateFunctionError
        ? error
        : new StateFunctionError(operation, "handler_error", errorClassOf(error)),
    );
  }
}

export class MemoryStateStore implements StateStore {
  readonly #salts = new Map<string, Uint8Array>();
  readonly #sessions = new Map<string, SessionDoc>();
  readonly #conversations = new Map<string, ConversationDoc>();
  readonly #messages = new Map<string, ConversationMessageDoc[]>();
  readonly #counters = new Map<string, RateCounterDoc>();
  #ledger: SpendLedgerDoc[] = [];
  readonly #dailySpend = new Map<string, DailySpendDoc>();
  readonly #questionLog = new Map<string, QuestionLogDoc>();
  #nextQuestionLogId = 1;
  // What committed replay chunks carried (`markReplayed`): ledger rows, the highest count of each
  // counter, revoked sessions.
  readonly #replayedRows = new WeakSet<SpendLedgerDoc>();
  readonly #replayedCounts = new Map<string, number>();
  readonly #replayedRevocations = new Set<string>();
  readonly #logRetentionDays: number;
  readonly #clock: () => number;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: MemoryStateStoreOptions = {}) {
    const spec = LIMIT_SPECS.ASKFOLIO_LOG_RETENTION_DAYS;
    const days = options.logRetentionDays ?? spec.default;
    if (!Number.isInteger(days) || days < spec.min || days > spec.max) {
      throw new StateFunctionError("constructor", "invalid_argument", "RangeError");
    }
    this.#logRetentionDays = days;
    this.#clock = options.clock ?? Date.now;
    if (options.seed !== undefined) {
      const seed = parse("constructor", MemorySeedSchema, options.seed);
      this.#replay(seed.now, seed.counters, seed.revokedSessions);
    }
  }

  dailySalt(day: string, candidate: Uint8Array): Promise<Uint8Array> {
    return atomically("dailySalt", () => {
      const validDay = parse("dailySalt", UtcDaySchema, day);
      const validCandidate = parse("dailySalt", DailySaltSchema, candidate);
      let salt = this.#salts.get(validDay);
      if (salt === undefined) {
        salt = new Uint8Array(validCandidate);
        this.#salts.set(validDay, salt);
      }
      return new Uint8Array(salt);
    });
  }

  createSession(input: CreateSessionInput): Promise<Admission<null>> {
    return atomically("createSession", () => {
      const valid = parse("createSession", CreateSessionInputSchema, input);
      if (this.#sessions.has(valid.sessionId)) fail("createSession");
      const today = utcDayOf(valid.now);
      const spend = this.#dailySpend.get(today) ?? null;
      const decision = decideSessionCreation(valid, this.#countOf, spend);
      const visitorSpend = visitorSpendOf(valid, this.#countOf);
      if (!decision.ok)
        return admissionRefusal(
          decision,
          this.#tripKillSwitch(decision, today, valid.now),
          visitorSpend,
        );
      const budget = budgetStateOf(today, spend);
      this.#sessions.set(decision.session.session_id, decision.session);
      this.#writeCounters(decision.counters);
      return {
        ok: true,
        value: null,
        budget,
        counters: decision.counters,
        ...(visitorSpend === undefined ? {} : { visitorSpend }),
      };
    });
  }

  admitTurn(input: AdmitTurnInput): Promise<Admission<AdmittedTurn>> {
    return atomically("admitTurn", () => {
      const valid = parse("admitTurn", AdmitTurnInputSchema, input);
      const session = this.#sessions.get(valid.session.sessionId) ?? null;
      const conversation =
        valid.conversationId === null
          ? null
          : (this.#conversations.get(valid.conversationId) ?? null);
      const today = utcDayOf(valid.now);
      const spend = this.#dailySpend.get(today) ?? null;
      const decision = decideTurnAdmission(valid, { session, conversation, spend }, this.#countOf);
      const visitorSpend = visitorSpendOf(valid, this.#countOf);
      if (!decision.ok)
        return admissionRefusal(
          decision,
          this.#tripKillSwitch(decision, today, valid.now),
          visitorSpend,
        );
      if (decision.writeSession !== null) {
        this.#sessions.set(decision.writeSession.session_id, decision.writeSession);
      }
      this.#writeCounters(decision.counters);
      const history =
        conversation === null
          ? []
          : [...(this.#messages.get(conversation.conversation_id) ?? [])]
              .sort((a, b) => a.seq - b.seq)
              .map(({ seq, role, content }) => ({ seq, role, content }));
      return {
        ok: true,
        value: {
          conversation:
            conversation === null
              ? null
              : {
                  conversationId: conversation.conversation_id,
                  scope: conversation.scope,
                  turns: conversation.turns,
                },
          history,
        },
        budget: budgetStateOf(today, spend),
        counters: decision.counters,
        ...(visitorSpend === undefined ? {} : { visitorSpend }),
      };
    });
  }

  finishTurn(input: FinishTurnInput): Promise<FinishTurnResult> {
    return atomically("finishTurn", () => {
      const valid = parse("finishTurn", FinishTurnInputSchema, input);
      const { now } = valid;
      const existing =
        valid.conversationId === null
          ? null
          : (this.#conversations.get(valid.conversationId) ?? null);
      if (existing !== null && conversationMismatch(existing, valid.sessionId, valid.scope)) {
        throw new StateFunctionError("finishTurn", "invalid_argument", "Error");
      }

      this.#insertSpend(valid.spend);
      const ipHash = valid.questionLog.ip_hash;
      for (const { ref, microUsd } of visitorSpendIncrements(ipHash, valid.spend)) {
        this.#writeCounters([{ ...ref, count: this.#countOf(ref) + microUsd }]);
      }

      if (valid.saved && valid.messages !== null && valid.conversationId !== null) {
        const conversation: ConversationDoc = existing ?? {
          conversation_id: valid.conversationId,
          session_id: valid.sessionId,
          scope: valid.scope,
          created_at: now,
          updated_at: now,
          turns: 0,
        };
        const seqs = messageSeqs(conversation.turns);
        const messages = this.#messages.get(conversation.conversation_id) ?? [];
        messages.push(
          {
            conversation_id: conversation.conversation_id,
            seq: seqs.user,
            role: "user",
            content: valid.messages.user,
            created_at: now,
          },
          {
            conversation_id: conversation.conversation_id,
            seq: seqs.assistant,
            role: "assistant",
            content: valid.messages.assistant,
            created_at: now,
          },
        );
        this.#messages.set(conversation.conversation_id, messages);
        this.#conversations.set(conversation.conversation_id, {
          ...conversation,
          turns: conversation.turns + 1,
          updated_at: now,
        });
      }

      const questionLogId = `q${this.#nextQuestionLogId}`;
      this.#nextQuestionLogId += 1;
      this.#questionLog.set(questionLogId, { _id: questionLogId, ...valid.questionLog });

      if (valid.offTopic) {
        const counter = offTopicCounter(valid.sessionId);
        const count =
          (this.#counters.get(counterIdentity(counter.key, counter.window, counter.windowStart))
            ?.count ?? 0) + 1;
        this.#writeCounters([{ ...counter, count }]);
        if (offTopicRevokes(count, valid.limits.maxOffTopicPerSession)) {
          this.#ensureSession(valid.sessionId, now).revoked = true;
        }
      }

      const today = utcDayOf(now);
      const ref = visitorSpendRef(ipHash, now);
      const visitorSpend: VisitorSpend = { ...ref, count: this.#countOf(ref) };
      return {
        budget: budgetStateOf(today, this.#dailySpend.get(today) ?? null),
        questionLogId,
        visitorSpend,
      };
    });
  }

  recordSpend(input: RecordSpendInput): Promise<BudgetState> {
    return atomically("recordSpend", () => {
      const valid = parse("recordSpend", RecordSpendInputSchema, input);
      this.#insertSpend(valid.rows);
      return this.#budgetOf(utcDayOf(valid.now));
    });
  }

  replayDegraded(input: ReplayInput): Promise<BudgetState> {
    return atomically("replayDegraded", () => {
      const valid = parse("replayDegraded", ReplayInputSchema, input);
      this.#insertSpend(valid.spend);
      this.#replay(valid.now, valid.counters, valid.revokedSessions);
      return this.#budgetOf(utcDayOf(valid.now));
    });
  }

  recordObservation(input: ObservationInput): Promise<void> {
    return atomically("recordObservation", () => {
      const valid = parse("recordObservation", ObservationInputSchema, input);
      const row = this.#questionLog.get(valid.questionLogId);
      if (row === undefined) fail("recordObservation");
      row.judge_verdict = valid.verdict;
      row.judge_probability = valid.probability;
    });
  }

  budgetState(day: string): Promise<BudgetState> {
    return atomically("budgetState", () => this.#budgetOf(parse("budgetState", UtcDaySchema, day)));
  }

  ping(): Promise<void> {
    return Promise.resolve();
  }

  // Degraded-mode hooks (task 16)

  /** The ledger rows, counters and revocations recorded since creation, for `replayDegraded`. */
  exportForReplay(): ReplayExport {
    return {
      spend: this.#ledger.map((row) => ({ ...row })),
      counters: [...this.#counters.values()].map((counter) => ({
        key: counter.key,
        window: counter.window,
        windowStart: counter.window_start,
        count: counter.count,
      })),
      revokedSessions: [...this.#sessions.values()]
        .filter((session) => session.revoked)
        .map((session) => session.session_id),
    };
  }

  // Chunked replay (task 16a): a chunk that committed in Convex is marked replayed, so the next
  // replay resumes after it instead of starting again.

  /**
   * What remains to replay, in the order of `exportForReplay`: the ledger rows no committed chunk
   * carried, the counters whose count is above the count a committed chunk carried (or that none
   * carried), the revocations no committed chunk carried.
   */
  pendingReplay(): ReplayExport {
    const recorded = this.exportForReplay();
    return {
      spend: this.#ledger.filter((row) => !this.#replayedRows.has(row)).map((row) => ({ ...row })),
      counters: recorded.counters.filter((counter) => {
        const replayed = this.#replayedCounts.get(
          counterIdentity(counter.key, counter.window, counter.windowStart),
        );
        return replayed === undefined || counter.count > replayed;
      }),
      revokedSessions: recorded.revokedSessions.filter(
        (sessionId) => !this.#replayedRevocations.has(sessionId),
      ),
    };
  }

  /**
   * Marks `chunk`, a part of `pendingReplay` that committed in Convex, as replayed. Each of its
   * ledger rows marks the first pending row equal to it, in ledger order; a row with no equal
   * pending row marks nothing, so it is never dropped unsent (at worst it is sent twice). The
   * day totals stay as they are: they are the memory spend of the degraded budget.
   */
  markReplayed(chunk: ReplayExport): void {
    // Each chunk row scans forward from the row the previous one marked; a chunk row with no equal
    // pending row ahead is skipped, so it never stops the rows after it from being marked.
    let from = 0;
    for (const sent of chunk.spend) {
      let at = from;
      while (at < this.#ledger.length) {
        const row = this.#ledger[at] as SpendLedgerDoc;
        if (!this.#replayedRows.has(row) && sameSpendRow(row, sent)) break;
        at += 1;
      }
      const row = this.#ledger[at];
      if (row === undefined) continue;
      this.#replayedRows.add(row);
      from = at + 1;
    }
    for (const counter of chunk.counters) {
      const identity = counterIdentity(counter.key, counter.window, counter.windowStart);
      const replayed = this.#replayedCounts.get(identity);
      this.#replayedCounts.set(identity, Math.max(replayed ?? counter.count, counter.count));
    }
    for (const sessionId of chunk.revokedSessions) this.#replayedRevocations.add(sessionId);
  }

  // Retention (docs/05 §8.4)

  /** Applies the six retention rules at `now`; returns the documents deleted per table. */
  runRetention(now: number): RetentionResult {
    const at = parse("runRetention", EpochMsSchema, now);
    const cutoffs = retentionCutoffs(at, this.#logRetentionDays);
    const deleted: RetentionResult = {
      daily_salts: 0,
      sessions: 0,
      conversations: 0,
      conversation_messages: 0,
      rate_counters: 0,
      spend_ledger: 0,
      daily_spend: 0,
      question_log: 0,
    };
    const remove = <K, V>(
      map: Map<K, V>,
      table: keyof RetentionResult,
      expired: (value: V, key: K) => boolean,
    ) => {
      for (const [key, value] of map) {
        if (expired(value, key)) {
          map.delete(key);
          deleted[table] += 1;
        }
      }
    };

    remove(this.#questionLog, "question_log", (row) => questionLogExpired(row.at, cutoffs));

    const purged: string[] = [];
    remove(this.#sessions, "sessions", (session) => {
      const expired = sessionPurged(session.expires_at, cutoffs);
      if (expired) purged.push(session.session_id);
      return expired;
    });
    const prefixes = purged.map(sessionKeyPrefix);
    remove(this.#counters, "rate_counters", (counter) =>
      prefixes.some((prefix) => counter.key.startsWith(prefix)),
    );

    remove(this.#conversations, "conversations", (conversation) => {
      const session = this.#sessions.get(conversation.session_id);
      const expired = conversationExpired(
        conversation.updated_at,
        session?.expires_at ?? null,
        cutoffs,
      );
      if (expired) {
        deleted.conversation_messages +=
          this.#messages.get(conversation.conversation_id)?.length ?? 0;
        this.#messages.delete(conversation.conversation_id);
      }
      return expired;
    });

    remove(this.#counters, "rate_counters", (counter) =>
      counterExpired(counter.window, counter.window_start, cutoffs),
    );
    remove(this.#salts, "daily_salts", (_salt, day) => saltExpired(day, cutoffs));

    const kept = this.#ledger.filter((row) => !ledgerExpired(row.at, cutoffs));
    deleted.spend_ledger = this.#ledger.length - kept.length;
    this.#ledger = kept;
    remove(this.#dailySpend, "daily_spend", (row) => dailySpendExpired(row.day, cutoffs));
    // Replay marks of deleted documents go with them (a deleted ledger row leaves the WeakSet).
    for (const identity of this.#replayedCounts.keys()) {
      if (!this.#counters.has(identity)) this.#replayedCounts.delete(identity);
    }
    for (const sessionId of this.#replayedRevocations) {
      if (!this.#sessions.has(sessionId)) this.#replayedRevocations.delete(sessionId);
    }
    return deleted;
  }

  /** Runs `runRetention` every hour on the clock of the options; the timer never keeps Node up. */
  startRetention(): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => {
      this.runRetention(this.#clock());
    }, RETENTION_INTERVAL_MS);
    (this.#timer as { unref?: () => void }).unref?.();
  }

  stopRetention(): void {
    if (this.#timer === null) return;
    clearInterval(this.#timer);
    this.#timer = null;
  }

  /** A copy of every table, in the shapes of docs/05 §8.1 (tests and diagnostics). */
  inspect(): StateTables {
    const copy = <T>(value: T): T => structuredClone(value);
    return {
      daily_salts: [...this.#salts].map(([day, salt]) => ({ day, salt: new Uint8Array(salt) })),
      sessions: [...this.#sessions.values()].map(copy),
      conversations: [...this.#conversations.values()].map(copy),
      conversation_messages: [...this.#messages.values()].flat().map(copy),
      rate_counters: [...this.#counters.values()].map(copy),
      spend_ledger: this.#ledger.map(copy),
      daily_spend: [...this.#dailySpend.values()].map(copy),
      question_log: [...this.#questionLog.values()].map(copy),
    };
  }

  // Internals, called inside an operation's synchronous section

  readonly #countOf: CountOf = (check) =>
    this.#counters.get(counterIdentity(check.key, check.window, check.windowStart))?.count ?? 0;

  /** Sets `exhausted_at` when the refusal trips the kill switch; the day's budget state after it. */
  #tripKillSwitch(decision: AdmissionRefusalDecision, day: string, now: number): BudgetState {
    let spend = this.#dailySpend.get(day) ?? null;
    if (decision.tripsKillSwitch) {
      spend = { day, total_usd: spend?.total_usd ?? 0, exhausted_at: now };
      this.#dailySpend.set(day, spend);
    }
    return budgetStateOf(day, spend);
  }

  #budgetOf(day: string): BudgetState {
    return budgetStateOf(day, this.#dailySpend.get(day) ?? null);
  }

  #insertSpend(rows: readonly SpendRow[]): void {
    for (const row of rows) {
      this.#ledger.push({ ...row });
      this.#dailySpend.set(
        row.day,
        addSpend(row.day, this.#dailySpend.get(row.day) ?? null, countedUsd(row)),
      );
    }
  }

  /** Writes counters (count as given) and the `sessions` fields that mirror `life` counters. */
  #writeCounters(counters: readonly CounterValue[]): void {
    for (const counter of counters) {
      this.#counters.set(counterIdentity(counter.key, counter.window, counter.windowStart), {
        key: counter.key,
        window: counter.window,
        window_start: counter.windowStart,
        count: counter.count,
      });
      const mirror = sessionFieldOfCounter(counter.key, counter.window);
      const session = mirror === null ? undefined : this.#sessions.get(mirror.sessionId);
      if (mirror !== null && session !== undefined) session[mirror.field] = counter.count;
    }
  }

  /** The session record, or a new placeholder record (`placeholderSession`). */
  #ensureSession(sessionId: string, now: number): SessionDoc {
    let session = this.#sessions.get(sessionId);
    if (session === undefined) {
      session = placeholderSession(sessionId, now);
      this.#sessions.set(sessionId, session);
    }
    return session;
  }

  /** Counters raised to `max(stored, given)`, and revocations, of a replay or a seed. */
  #replay(
    now: number,
    counters: readonly CounterValue[],
    revokedSessions: readonly string[],
  ): void {
    for (const counter of counters) {
      const sessionId = sessionIdOfKey(counter.key);
      if (sessionId !== null) this.#ensureSession(sessionId, now);
      const stored = this.#counters.get(
        counterIdentity(counter.key, counter.window, counter.windowStart),
      );
      this.#writeCounters([
        { ...counter, count: raisedCount(stored?.count ?? null, counter.count) },
      ]);
    }
    for (const sessionId of revokedSessions) this.#ensureSession(sessionId, now).revoked = true;
  }
}
