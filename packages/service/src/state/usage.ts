// The visitor's share and the service's budget level, as clients read them (docs/03 §2.2, D31):
// in the `201` of `POST /v1/sessions`, in the `done` event of every turn, and in the error body
// of a refusal by admission. Never an amount: the share is a whole percentage of the visitor's own
// ceiling, the level one of three states.
import {
  type AdmissionRefusal,
  type BudgetLevel,
  fromMicroUsd,
  type UsageFields,
  type VisitorSpend,
  visitorSharePercent,
} from "@askfolio/shared";
import type { Rejection } from "../http-errors.js";

/** The service's budget level in the current mode (the holder: mirror or degraded budget). */
export type BudgetLevelSource = { budgetLevel(): BudgetLevel };

/**
 * The fields of docs/03 §2.2: `visitorShare` from the visitor's spend counter when the store
 * returned one (`visitorSharePercent`, 100 exactly when the next request is refused), and the
 * budget level now.
 */
export function usageFields(
  source: BudgetLevelSource,
  visitorBudgetUsd: number,
  visitorSpend: VisitorSpend | undefined,
): UsageFields {
  return {
    ...(visitorSpend === undefined
      ? {}
      : { visitorShare: visitorSharePercent(fromMicroUsd(visitorSpend.count), visitorBudgetUsd) }),
    budgetLevel: source.budgetLevel(),
  };
}

/**
 * The answer to a refusal by admission for a quota or the budget (`rate_limited`,
 * `budget_exhausted`): the store's `Retry-After`, and next to `error` the fields of docs/03 §2.2,
 * with `limit` when the visitor's spend ceiling refused.
 */
export function admissionRejection(
  refusal: AdmissionRefusal & { code: "rate_limited" | "budget_exhausted" },
  usage: UsageFields,
): Rejection {
  return {
    code: refusal.code,
    ...(refusal.retryAfterSeconds === undefined
      ? {}
      : { headers: { "Retry-After": String(refusal.retryAfterSeconds) } }),
    fields: { ...(refusal.limit === undefined ? {} : { limit: refusal.limit }), ...usage },
  };
}
