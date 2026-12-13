// Retention (docs/05 §8.4), with the named constants of `@askfolio/shared`. Each age rule deletes
// what is strictly older than its threshold: a document exactly at the threshold is kept. A
// conversation also goes once its session has expired (`sessionExpiresAt <= now`) or is gone.
// Pure: the hourly Convex cron (server time) and MemoryStateStore (`runRetention`) apply
// the same cut-offs.
import {
  CONVERSATION_IDLE_RETENTION_MS,
  type CounterWindow,
  RATE_COUNTER_RETENTION_MS,
  SESSION_RETENTION_AFTER_EXPIRY_MS,
  SPEND_LEDGER_RETENTION_DAYS,
  utcDayOf,
} from "@askfolio/shared";
import { DAY_MS } from "./windows.js";

export type RetentionCutoffs = {
  now: number;
  /** `question_log.at` before this is deleted (`ASKFOLIO_LOG_RETENTION_DAYS`). */
  questionLogAtBefore: number;
  /** `conversations.updated_at` before this is deleted (24 hours without activity). */
  conversationUpdatedBefore: number;
  /** `sessions.expires_at` before this is purged, with the session's counters. */
  sessionExpiresBefore: number;
  /** `rate_counters.window_start` before this is deleted, `life` counters excepted. */
  counterWindowStartBefore: number;
  /** `daily_salts.day` before this (today) is deleted. */
  saltDayBefore: string;
  /** `spend_ledger.at` before this is deleted (400 days). */
  ledgerAtBefore: number;
  /** `daily_spend.day` before this (the day of `ledgerAtBefore`) is deleted. */
  dailySpendDayBefore: string;
};

/** The cut-offs of a retention run at `now`. */
export function retentionCutoffs(now: number, logRetentionDays: number): RetentionCutoffs {
  const ledgerAtBefore = now - SPEND_LEDGER_RETENTION_DAYS * DAY_MS;
  return {
    now,
    questionLogAtBefore: now - logRetentionDays * DAY_MS,
    conversationUpdatedBefore: now - CONVERSATION_IDLE_RETENTION_MS,
    sessionExpiresBefore: now - SESSION_RETENTION_AFTER_EXPIRY_MS,
    counterWindowStartBefore: now - RATE_COUNTER_RETENTION_MS,
    saltDayBefore: utcDayOf(now),
    ledgerAtBefore,
    dailySpendDayBefore: utcDayOf(ledgerAtBefore),
  };
}

export function questionLogExpired(at: number, cutoffs: RetentionCutoffs): boolean {
  return at < cutoffs.questionLogAtBefore;
}

/**
 * A conversation is deleted, with its messages, after 24 hours without activity, or once its
 * session has expired (`sessionExpiresAt <= now`, as a token with `exp <= now` is invalid) or has
 * no record (purged).
 */
export function conversationExpired(
  updatedAt: number,
  sessionExpiresAt: number | null,
  cutoffs: RetentionCutoffs,
): boolean {
  return (
    updatedAt < cutoffs.conversationUpdatedBefore ||
    sessionExpiresAt === null ||
    sessionExpiresAt <= cutoffs.now
  );
}

/** A session expired more than 24 hours ago is purged, with every `session:<id>:*` counter. */
export function sessionPurged(expiresAt: number, cutoffs: RetentionCutoffs): boolean {
  return expiresAt < cutoffs.sessionExpiresBefore;
}

export function counterExpired(
  window: CounterWindow,
  windowStart: number,
  cutoffs: RetentionCutoffs,
): boolean {
  return window !== "life" && windowStart < cutoffs.counterWindowStartBefore;
}

/** Salts of any day before today: stored hashes become unlinkable across days. */
export function saltExpired(day: string, cutoffs: RetentionCutoffs): boolean {
  return day < cutoffs.saltDayBefore;
}

export function ledgerExpired(at: number, cutoffs: RetentionCutoffs): boolean {
  return at < cutoffs.ledgerAtBefore;
}

/** `daily_spend` rows of the same age as the deleted ledger rows: days before the cut-off's day. */
export function dailySpendExpired(day: string, cutoffs: RetentionCutoffs): boolean {
  return day < cutoffs.dailySpendDayBefore;
}
