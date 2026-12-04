// The shared money helper (docs/05 §9.2; task 63; AGENTS.md rule 12): the one comparison of the
// daily budget and of the degraded allowance, rounded against the visitor.
import { describe, expect, test } from "vitest";
import {
  ceilingMicroUsd,
  fromMicroUsd,
  largerUsd,
  MAX_CONSERVATIVE_USD,
  MICRO_USD_TOLERANCE,
  oneMoreUnitUsd,
  smallerUsd,
  spendMicroUsd,
  spendReaches,
  TURN_RESERVATION_USD,
  visitorSharePercent,
  withinMicroUsdRange,
} from "../src/index.js";

const R = TURN_RESERVATION_USD;

/** A decimal with seven places as the configuration or a test writes it. */
const usd = (tenthsOfMicro: number): number => Number((tenthsOfMicro / 1e7).toFixed(7));

describe("rounding against the visitor", () => {
  test("spend rounds up, a ceiling rounds down, each with a tolerance far below a micro-dollar", () => {
    expect(spendMicroUsd(0.0001245)).toBe(125);
    expect(ceilingMicroUsd(0.0501245)).toBe(50_124);
    expect(spendMicroUsd(1.9000004)).toBe(1_900_001);
    expect(ceilingMicroUsd(0.1000003)).toBe(100_000);
    // Amounts meant as whole micro-dollars count as that number, whatever their binary noise.
    expect(2.01 * 1_000_000).toBeLessThan(2_010_000);
    expect(ceilingMicroUsd(2.01)).toBe(2_010_000);
    expect(spendMicroUsd(2.01)).toBe(2_010_000);
    expect(0.05 * 6 * 1_000_000).toBeGreaterThan(300_000);
    expect(spendMicroUsd(0.05 * 6)).toBe(300_000);
    for (let cents = 0; cents <= 1000; cents += 1) {
      expect(spendMicroUsd(cents / 100)).toBe(cents * 10_000);
      expect(ceilingMicroUsd(cents / 100)).toBe(cents * 10_000);
    }
    // A reservation is a count of turns: 0.05 × 6 is 0.30000000000000004 and counts as 300 000,
    // not 300 001.
    for (let turns = 0; turns <= 200; turns += 1) {
      expect(spendMicroUsd(R * turns)).toBe(turns * 50_000);
    }
    // The tolerance: a thousandth of a micro-dollar.
    expect(MICRO_USD_TOLERANCE).toBe(0.001);
    expect(spendMicroUsd(0.0000010005)).toBe(1);
    expect(spendMicroUsd(0.000001002)).toBe(2);
    expect(ceilingMicroUsd(0.0000019995)).toBe(2);
    expect(ceilingMicroUsd(0.000001998)).toBe(1);
    // Whole micro-dollars survive the way back to USD.
    for (const micro of [0, 1, 49_999, 99_999, 100_000, 330_000, 1_999_999, 99_999_999_999]) {
      expect(ceilingMicroUsd(fromMicroUsd(micro))).toBe(micro);
      expect(spendMicroUsd(fromMicroUsd(micro))).toBe(micro);
    }
  });

  test("the range of the micro-dollar comparison", () => {
    expect(MAX_CONSERVATIVE_USD).toBe(100_000);
    expect(withinMicroUsdRange(0, 2, 100_000)).toBe(true);
    expect(withinMicroUsdRange(0, 100_000.01)).toBe(false);
    expect(withinMicroUsdRange(Number.NaN)).toBe(false);
    expect(withinMicroUsdRange(Number.POSITIVE_INFINITY)).toBe(false);
    expect(withinMicroUsdRange(-1)).toBe(false);
  });
});

describe("spendReaches", () => {
  test("refuses what binary sums admitted a hair under a round ceiling", () => {
    expect(0.35 + R).toBeLessThan(0.4);
    expect(spendReaches(0.35, R, 0.4)).toBe(true);
    expect(0.03 + (R * 5 + R)).toBeLessThan(0.33);
    expect(spendReaches(0.03, R * 5 + R, 0.33)).toBe(true);
    expect(spendReaches(0.03, R * 6, 0.33)).toBe(true);
    expect(spendReaches(0.34, R, 0.4)).toBe(false);
    expect(spendReaches(1.949999, R, 2)).toBe(false);
    expect(spendReaches(1.9499996, R, 2)).toBe(true);
  });

  test("the review's amounts that are not whole micro-dollars are refused, as the binary sum refuses", () => {
    // Nearest rounding computed 124 + 50 000 < 50 125 and admitted.
    expect(0.0001245 + R >= 0.0501245).toBe(true);
    expect(spendReaches(0.0001245, R, 0.0501245)).toBe(true);
    expect(0.0001245 + R * 2 >= 0.1001245).toBe(true);
    expect(spendReaches(0.0001245, R * 2, 0.1001245)).toBe(true);
    // Beyond the micro-dollar range the binary comparison alone decides, as before the task.
    expect(100000000000.00017 + R >= 100000000000.05017).toBe(true);
    expect(spendReaches(100000000000.00017, R, 100000000000.05017)).toBe(true);
    expect(spendReaches(100000000000, R, 200000000000)).toBe(false);
  });

  test("whatever the binary comparison refuses is refused; in range the integers alone decide (rule 12)", () => {
    // Ceilings and spends with up to seven decimals around every boundary, 0 to 9 reservations.
    // Reference in tenths of a micro-dollar, exact integers: spend up, ceiling down.
    const ceilings = [0, 400_000, 500_000, 501_245, 600_000, 1_001_245, 2_000_006, 3_300_000];
    const steps = [-10_000, -15, -10, -9, -5, -1, 0, 1, 5, 9, 10, 11, 15, 10_000];
    let differences = 0;
    for (const ceiling10 of [...ceilings, 4_000_000, 20_000_000, 999_999_999_995]) {
      for (let turns = 0; turns <= 9; turns += 1) {
        for (const step of steps) {
          const spent10 = ceiling10 - turns * 500_000 + step;
          if (spent10 < 0) continue;
          const [spent, reserved, ceiling] = [usd(spent10), R * turns, usd(ceiling10)];
          const binary = spent + reserved >= ceiling;
          const integers = Math.ceil(spent10 / 10) + turns * 50_000 >= Math.floor(ceiling10 / 10);
          const where = `${spent} + ${turns} × 0.05 of ${ceiling}`;
          expect(spendReaches(spent, reserved, ceiling), where).toBe(integers);
          if (binary) expect(integers, where).toBe(true);
          else if (integers) differences += 1;
        }
      }
    }
    // Every difference from the binary comparison is a refusal.
    expect(differences).toBeGreaterThan(0);
  });

  test("is monotone: more spend, more reservation or a lower ceiling never admits", () => {
    const amounts = [0, 0.0001245, 0.03, 0.0499994, 0.05, 0.0500004, 0.1, 0.35, 1.9000004, 2];
    for (const spent of amounts) {
      for (const reserved of [0, R, R * 2, R * 6]) {
        for (const ceiling of [0.0501245, 0.1000003, 0.33, 0.4, 2, 2.0000006]) {
          if (!spendReaches(spent, reserved, ceiling)) continue;
          expect(spendReaches(spent + 0.0000004, reserved, ceiling)).toBe(true);
          expect(spendReaches(spent, reserved + R, ceiling)).toBe(true);
          expect(spendReaches(spent, reserved, ceiling - 0.0000004)).toBe(true);
        }
      }
    }
  });
});

describe("selections and counts", () => {
  test("one more unit is the number the next count gives, bit for bit, never less", () => {
    for (let turns = 0; turns <= 200; turns += 1) {
      expect(oneMoreUnitUsd(R * turns, R)).toBe(R * (turns + 1));
      expect(oneMoreUnitUsd(R * turns, R)).toBeGreaterThanOrEqual(R * turns);
    }
    expect(R * 5 + R).not.toBe(R * 6);
    // Not a multiple of the unit: a plain sum.
    expect(oneMoreUnitUsd(0.07, R)).toBe(0.07 + R);
    expect(oneMoreUnitUsd(0.3, R)).toBe(0.3 + R);
  });

  test("the larger and the smaller of two amounts are one of them, unchanged", () => {
    expect(largerUsd(R * 6, 0.3)).toBe(R * 6);
    expect(smallerUsd(R * 6, 0.3)).toBe(0.3);
    expect(largerUsd(0, 0)).toBe(0);
    expect(smallerUsd(2, 0.1000003)).toBe(0.1000003);
  });
});

describe("visitorSharePercent (docs/03 §2.2, D31)", () => {
  test("a whole percentage, rounded down, 100 exactly when the ceiling is reached", () => {
    expect(visitorSharePercent(0, 1)).toBe(0);
    expect(visitorSharePercent(0.004, 1)).toBe(0);
    expect(visitorSharePercent(0.5, 1)).toBe(50);
    expect(visitorSharePercent(0.499999, 1)).toBe(49);
    expect(visitorSharePercent(0.37, 1.5)).toBe(24);
    // Below the ceiling in micro-dollars: 99, and the next request is admitted.
    expect(visitorSharePercent(0.999999, 1)).toBe(99);
    // Rounded up against the visitor, 0.9999995 is 1 000 000 micro-dollars: reached.
    expect(visitorSharePercent(0.9999995, 1)).toBe(100);
    expect(visitorSharePercent(1, 1)).toBe(100);
  });

  test("never above 100, though the last turn may spend past the ceiling", () => {
    expect(visitorSharePercent(1.3, 1)).toBe(100);
    expect(visitorSharePercent(1e9, 1)).toBe(100);
  });

  test("agrees with the admission's comparison at every micro-dollar near the ceiling", () => {
    for (let micro = 1_499_990; micro <= 1_500_010; micro += 1) {
      const spent = micro / 1_000_000;
      expect(visitorSharePercent(spent, 1.5) === 100).toBe(spendReaches(spent, 0, 1.5));
    }
  });
});
