// The documents of the state store's tables (docs/05 §8.1), field names as stored. The
// implementations keep these shapes (Convex adds `_id` and `_creationTime`), so the rules, the
// conformance suite and the question-log export see the same records everywhere. Types only.
import type { CounterWindow, MessageRole, QuestionLogRow, Scope, SpendRow } from "@askfolio/shared";

export type DailySaltDoc = { day: string; salt: Uint8Array };

export type SessionDoc = {
  session_id: string;
  created_at: number;
  expires_at: number;
  /** IP hash of the request that created the record; empty for a placeholder (`placeholderSession`). */
  ip_hash: string;
  revoked: boolean;
  messages: number;
  job_offers: number;
};

export type ConversationDoc = {
  conversation_id: string;
  session_id: string;
  /** Fixed for the conversation's lifetime. */
  scope: Scope;
  created_at: number;
  updated_at: number;
  turns: number;
};

export type ConversationMessageDoc = {
  conversation_id: string;
  seq: number;
  role: MessageRole;
  content: string;
  created_at: number;
};

export type RateCounterDoc = {
  key: string;
  window: CounterWindow;
  window_start: number;
  count: number;
};

export type SpendLedgerDoc = SpendRow;

export type DailySpendDoc = { day: string; total_usd: number; exhausted_at: number | null };

/** A question-log row with the id `finishTurn` returned for it. */
export type QuestionLogDoc = QuestionLogRow & { _id: string };

/** Every table, as the conformance suite reads them. */
export type StateTables = {
  daily_salts: DailySaltDoc[];
  sessions: SessionDoc[];
  conversations: ConversationDoc[];
  conversation_messages: ConversationMessageDoc[];
  rate_counters: RateCounterDoc[];
  spend_ledger: SpendLedgerDoc[];
  daily_spend: DailySpendDoc[];
  question_log: QuestionLogDoc[];
};
