// Money comparisons of the cost ceilings (docs/05 §9.2; task 63; AGENTS.md rule 12). The daily
// budget and the degraded allowance are compared here and nowhere else: both state stores, the
// Convex functions, the degraded mode and the health mirrors call `spendReaches`. Pure: also used
// by the Convex functions.
//
// Amounts are binary floating-point USD, and none of them is a whole number of micro-dollars in
// general: a budget may be 0.0501245, a ledger total is a sum of token prices. Two things follow.
// A binary sum of decimal amounts falls a hair on either side of a round ceiling (0.35 + 0.05 is
// 0.39999999999999997; 0.03 + 6 × 0.05 is 0.33000000000000007), so two paths that add the same
// amounts in a different order disagree. And rounding each amount to the nearest micro-dollar
// admits what the binary comparison refused (124.5 µ$ spent of a budget of 50 124.5 µ$).
//
// So `spendReaches` refuses in two cases:
// 1. the binary comparison of the code before task 63, `spent + reserved >= ceiling`, unchanged:
//    whatever that code refused is refused, by construction, for every input;
// 2. the comparison in micro-dollars rounded against the visitor: spend and reservations rounded
//    UP, the ceiling rounded DOWN, then integers added and compared.
// Each rounding has a tolerance of a thousandth of a micro-dollar, so that an amount meant as a
// whole number of micro-dollars counts as that number (2.01 × 1 000 000 is 2009999.9999999998 and
// counts as 2 010 000, not 2 009 999; six reservations, 0.05 × 6 = 0.30000000000000004, count as
// 300 000, not 300 001).
//
// Case 2 contains case 1 while every amount is at most `MAX_CONSERVATIVE_USD`: if the integers say
// `a + c < b`, then `a + c <= b − 1`, and since the three roundings moved the amounts by at most
// three tolerances and the binary operations by less than a ten-thousandth of a micro-dollar at
// that magnitude, the exact sum is below the ceiling by more than 0.99 µ$, which the binary sum
// cannot bridge. Below that bound every path therefore decides on the same integers, whatever the
// order of its additions. Above it (a daily budget above 100 000 USD) the binary noise approaches
// the tolerance, the integers are not used and case 1 alone decides, as before the task.

/** Micro-dollars per USD. */
export const MICRO_USD_PER_USD = 1_000_000;

/**
 * The tolerance of a rounding, in micro-dollars: far below a micro-dollar, far above the binary
 * noise of an amount of at most `MAX_CONSERVATIVE_USD` (under 0.0001 µ$).
 */
export const MICRO_USD_TOLERANCE = 0.001;

/** The largest amount, in USD, compared in micro-dollars; above it the binary comparison alone decides. */
export const MAX_CONSERVATIVE_USD = 100_000;

/** Whether every amount can be compared in micro-dollars: finite, between 0 and `MAX_CONSERVATIVE_USD`. */
export function withinMicroUsdRange(...amountsUsd: number[]): boolean {
  return amountsUsd.every((usd) => usd >= 0 && usd <= MAX_CONSERVATIVE_USD);
}

/** A spend or a reservation in micro-dollars, rounded UP (against the visitor). */
export function spendMicroUsd(usd: number): number {
  return Math.max(0, Math.ceil(usd * MICRO_USD_PER_USD - MICRO_USD_TOLERANCE));
}

/** A ceiling (a budget, an allowance) in micro-dollars, rounded DOWN (against the visitor). */
export function ceilingMicroUsd(usd: number): number {
  return Math.floor(usd * MICRO_USD_PER_USD + MICRO_USD_TOLERANCE);
}

/** Whole micro-dollars back to USD (the integer divided by a million). */
export function fromMicroUsd(microUsd: number): number {
  return microUsd / MICRO_USD_PER_USD;
}

/**
 * Whether `spentUsd + reservedUsd` reaches `ceilingUsd`: the one comparison of the daily budget
 * and of the degraded allowance (see the head of this file). `true` whenever the binary sum
 * reaches the ceiling, as before task 63, and whenever the micro-dollar amounts rounded against
 * the visitor do. Monotone: more spend, more reservation or a lower ceiling never turns `true`
 * into `false`.
 */
export function spendReaches(spentUsd: number, reservedUsd: number, ceilingUsd: number): boolean {
  if (spentUsd + reservedUsd >= ceilingUsd) return true;
  if (!withinMicroUsdRange(spentUsd, reservedUsd, ceilingUsd)) return false;
  return spendMicroUsd(spentUsd) + spendMicroUsd(reservedUsd) >= ceilingMicroUsd(ceilingUsd);
}

/**
 * `amountUsd` plus one `unitUsd`, as the same floating-point number a count of units gives: when
 * `amountUsd` is `unitUsd × n` as the service computes it, the result is `unitUsd × (n + 1)`, bit
 * for bit (0.05 × 5 + 0.05 is 0.3, but 0.05 × 6 is 0.30000000000000004). So a check made with the
 * result and a later check made with `unitUsd × (n + 1)` are the same call. Never less than
 * `amountUsd`.
 */
export function oneMoreUnitUsd(amountUsd: number, unitUsd: number): number {
  const count = Math.round(amountUsd / unitUsd);
  return unitUsd * count === amountUsd ? unitUsd * (count + 1) : amountUsd + unitUsd;
}

/**
 * The largest of two amounts, and the smallest. A selection, not arithmetic: the result is one of
 * the two numbers, bit for bit, and the roundings above are monotone, so selecting before
 * `spendReaches` rounds gives what selecting after would.
 */
export function largerUsd(a: number, b: number): number {
  return a >= b ? a : b;
}

export function smallerUsd(a: number, b: number): number {
  return a <= b ? a : b;
}

/**
 * The visitor's share of their spend ceiling (docs/03 §2.2, D31): `spentUsd` over `ceilingUsd` as
 * a whole percentage from 0 to 100, never an amount. 100 exactly when the spend reaches the
 * ceiling by `spendReaches` (with no reservation, the admission's own comparison), so a share of
 * 100 means the next request is refused and a share below it that one more is admitted; below
 * that, rounded down and at most 99. Never above 100, though the last admitted turn may spend
 * past the ceiling.
 */
export function visitorSharePercent(spentUsd: number, ceilingUsd: number): number {
  if (spendReaches(spentUsd, 0, ceilingUsd)) return 100;
  const share = withinMicroUsdRange(spentUsd, ceilingUsd)
    ? (spendMicroUsd(spentUsd) * 100) / ceilingMicroUsd(ceilingUsd)
    : (spentUsd / ceilingUsd) * 100;
  return Math.min(99, Math.max(0, Math.floor(share)));
}
