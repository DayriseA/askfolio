// Degraded mode, the degraded budget (docs/05 §8.5, §9.2; docs/06 §4.2; D15; AGENTS.md rule 12). Per UTC day: min(budget × fraction, budget − T), T the last total seen from
// Convex for that day; never negative, never more than what remained. Fake clock, seeded spend.
import {
  type BudgetState,
  RESERVATION_RETRY_AFTER_SECONDS,
  TURN_RESERVATION_USD,
} from "@askfolio/shared";
import { budgetStateCloses, budgetStateRefuses } from "@askfolio/state";
import { admitInput, finishInput, ipHash, spendRow } from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import {
  binaryDegradedAllowanceUsd,
  degradedAllowanceUsd,
} from "../../src/state/degraded-budget.js";
import { fakeClock, T0 } from "../helpers.js";
import { degradedSetup } from "./degraded-harness.js";

const TODAY = "2026-10-22";
/** The visitor's spend counter of the day when nothing was spent through a turn (D9). */
const NO_VISITOR_SPEND = {
  key: `ip:${ipHash(1)}:spend`,
  window: "day",
  windowStart: Date.parse(`${TODAY}T00:00:00Z`),
  count: 0,
};

type Holder = ReturnType<typeof degradedSetup>["state"]["holder"];

/**
 * One turn that spends `costUsd`; the admission's code, or `ok`. `budgetUsd` is the configured
 * budget a route passes (`ASKFOLIO_DAILY_BUDGET_USD`, 2 in `devConfig`).
 */
async function spend(
  holder: Holder,
  now: number,
  costUsd: number,
  options: { session?: number; budgetUsd?: number } = {},
): Promise<string> {
  const session = options.session ?? 1;
  // As a route: the incoming turn's slot is held, so the reservation counts it (docs/05 §9.2).
  const reservedUsd = TURN_RESERVATION_USD * (holder.inFlightTurns() + 1);
  const { admission, turn } = await holder.admitTurn(
    admitInput({ now, session, budgetUsd: options.budgetUsd ?? 2, reservedUsd }),
  );
  if (!admission.ok) return admission.code;
  await turn?.finish(finishInput({ now, session, spend: [spendRow(now, costUsd)] }));
  return "ok";
}

/** Seeds `totalUsd` of today in Convex through the holder, so the remote mirror sees it. */
async function seedRemote(holder: Holder, totalUsd: number): Promise<void> {
  await holder.recordSpend({ now: T0, rows: [spendRow(T0, totalUsd)] });
}

describe("the allowance", () => {
  const state = (totalUsd: number, exhausted = false): BudgetState => ({
    day: TODAY,
    totalUsd,
    exhausted,
  });

  it.each([
    [2, 0.25, null, 0.5],
    [2, 0.25, state(0), 0.5],
    // With a remote total: budget − T less one micro-dollar of margin (two totals rounded apart).
    [2, 0.25, state(1.8), 0.199999],
    [2, 0.25, state(1.5), 0.499999],
    [2, 0.25, state(1.4), 0.5],
    [2, 0.25, state(2), 0],
    [2, 0.25, state(2.7), 0],
    [2, 0.25, state(0.1, true), 0],
    [2, 0, null, 0],
    [2, 1, state(0.5), 1.499999],
    [0, 0.25, null, 0],
  ])("budget %d, fraction %d, last remote %j: %d", (budget, fraction, remote, expected) => {
    expect(degradedAllowanceUsd(budget, fraction, remote)).toBeCloseTo(expected, 10);
  });

  it("never exceeds the fraction nor what remained, and is never negative", () => {
    for (const budget of [0, 0.5, 2, 10]) {
      for (const fraction of [0, 0.1, 0.25, 0.5, 1]) {
        for (const total of [0, 0.3, 1, 1.99, 2, 5, 12]) {
          const allowance = degradedAllowanceUsd(budget, fraction, state(total));
          expect(allowance).toBeGreaterThanOrEqual(0);
          expect(allowance).toBeLessThanOrEqual(budget * fraction + 1e-12);
          expect(allowance).toBeLessThanOrEqual(Math.max(0, budget - total) + 1e-12);
        }
      }
    }
  });
});

describe("the rounded allowance against the binary one (AGENTS.md rule 12)", () => {
  const state = (totalUsd: number, exhausted = false): BudgetState => ({
    day: TODAY,
    totalUsd,
    exhausted,
  });
  const budgets = [0, 0.04, 0.0501245, 0.1001245, 0.2000006, 0.33, 0.4, 1.2345678, 2, 7.77];
  const fractions = [0, 0.05, 0.1, 0.25, 0.3, 1 / 3, 0.3333333, 0.5, 0.7, 0.9999999, 1];
  const totalsOf = (budget: number) => [
    0,
    0.0000004,
    0.0001245,
    0.0499994,
    budget / 3,
    budget * 0.7,
    Math.max(0, budget - 0.1),
    Math.max(0, budget - 0.0500004),
    budget,
    budget + 0.01,
  ];

  it("is never larger than the binary allowance, never negative, and less than 3 µ$ below it", () => {
    for (const budget of budgets) {
      for (const fraction of fractions) {
        for (const remote of [null, ...totalsOf(budget).map((total) => state(total))]) {
          const binary = binaryDegradedAllowanceUsd(budget, fraction, remote);
          const allowance = degradedAllowanceUsd(budget, fraction, remote);
          const where = `budget ${budget}, fraction ${fraction}, remote ${remote?.totalUsd}`;
          expect(allowance, where).toBeGreaterThanOrEqual(0);
          expect(allowance, where).toBeLessThanOrEqual(binary);
          // Two roundings of under a micro-dollar each, and the micro-dollar of margin.
          expect(binary - allowance, where).toBeLessThan(0.000003);
          // A whole number of micro-dollars, unless it is the binary allowance itself.
          if (allowance !== binary)
            expect(allowance * 1e6, where).toBeCloseTo(Math.round(allowance * 1e6), 6);
        }
        expect(degradedAllowanceUsd(budget, fraction, state(0, true))).toBe(0);
      }
    }
    // The binary allowance is the plain floating-point expression.
    expect(binaryDegradedAllowanceUsd(2, 0.25, state(1.9))).toBe(Math.min(2 * 0.25, 2 - 1.9));
    expect(binaryDegradedAllowanceUsd(0.2000006, 0.5, null)).toBe(0.2000006 * 0.5);
    // Rounded down: 0.1000003 gives 0.10, never 0.100001 (nearest rounding of the halved
    // 200 001 µ$ would give that).
    expect(degradedAllowanceUsd(0.2000006, 0.5, null)).toBe(0.1);
    expect(degradedAllowanceUsd(2, 0.25, state(1.9000004))).toBe(0.099998);
    // Too large for micro-dollars: the binary allowance, unchanged.
    expect(degradedAllowanceUsd(100000000000.05017, 0.5, null)).toBe(100000000000.05017 * 0.5);
    expect(degradedAllowanceUsd(100000000000.05017, 1, state(100000000000))).toBe(
      100000000000.05017 - 100000000000,
    );
  });

  it("whatever the binary comparison refuses against the binary allowance is refused", () => {
    // The binary comparison: refused when the memory kill switch tripped, or the binary sum of
    // the memory spend and the reservations reached the binary allowance. The process may have
    // started degraded (no remote state).
    const R = TURN_RESERVATION_USD;
    let binaryRefused = 0;
    for (const budget of [...budgets, 100000000000.05017]) {
      for (const fraction of fractions) {
        for (const remote of [null, ...totalsOf(budget).map((total) => state(total))]) {
          const binary = binaryDegradedAllowanceUsd(budget, fraction, remote);
          const allowance = degradedAllowanceUsd(budget, fraction, remote);
          const memoryTotals = [0, 0.0000004, 0.0500004, binary / 2, binary, allowance];
          for (let turns = 1; turns <= 4; turns += 1) {
            for (const edge of [-0.000001, -0.0000004, 0, 0.0000004]) {
              memoryTotals.push(Math.max(0, binary - R * turns + edge));
            }
          }
          for (const totalUsd of memoryTotals) {
            for (let turns = 0; turns <= 4; turns += 1) {
              const memory = { day: TODAY, totalUsd, exhausted: false };
              if (totalUsd + R * turns < binary) continue;
              binaryRefused += 1;
              const where = `budget ${budget}, fraction ${fraction}, remote ${remote?.totalUsd}, memory ${totalUsd}, ${turns} turn(s)`;
              expect(budgetStateRefuses(memory, allowance, R * turns), where).toBe(true);
              // Health: the binary comparison closes the day once the memory spend reaches the allowance.
              if (totalUsd >= binary)
                expect(budgetStateCloses(memory, allowance), where).toBe(true);
            }
          }
        }
      }
    }
    expect(binaryRefused).toBeGreaterThan(1000);
  });

  it("never admits in memory what Convex would refuse once the memory spend is replayed", () => {
    // Spend recorded on both sides of an outage: T in Convex before it, M in memory during it.
    // Memory decides on M against the allowance; Convex, after the replay, on T + M against the
    // budget. With the same reservations, memory admitting implies Convex admitting, and a day
    // open in memory (health ok) is open in Convex. The reverse may differ by a rounding step.
    const R = TURN_RESERVATION_USD;
    const named: [number, number, number][] = [
      // A pair next to a rounding step, its reverse, then fractions a rounding's tolerance hides.
      [2, 1.9000004, 0.0499994],
      [2, 1.8999996, 0.0499996],
      [2, 1.9000000009, 0.0499990009],
      [0.4, 0.2000000009, 0.0999990009],
    ];
    const cases = [...named];
    for (const budget of [0.33, 0.4, 0.2000006, 1.2345678, 2]) {
      for (const remoteTenths of [0, 4, 5, 6, 10, 1245, 500_004, 999_996]) {
        for (let turns = 1; turns <= 3; turns += 1) {
          for (const edge of [-20, -14, -10, -9, -6, -5, -4, -1, 0, 1, 4, 5, 6, 10]) {
            const remoteTotal = remoteTenths / 1e7;
            const memoryTotal = Number((budget - remoteTotal - R * turns + edge / 1e7).toFixed(7));
            if (memoryTotal >= 0) cases.push([budget, remoteTotal, memoryTotal]);
          }
        }
      }
    }
    let admitted = 0;
    let stricter = 0;
    for (const [budget, remoteTotal, memoryTotal] of cases) {
      for (const fraction of [0.5, 1]) {
        const allowance = degradedAllowanceUsd(budget, fraction, state(remoteTotal));
        const memory = { day: TODAY, totalUsd: memoryTotal, exhausted: false };
        const replayed = { day: TODAY, totalUsd: remoteTotal + memoryTotal, exhausted: false };
        const where = `budget ${budget}, fraction ${fraction}, Convex ${remoteTotal}, memory ${memoryTotal}`;
        if (!budgetStateCloses(memory, allowance)) {
          expect(budgetStateCloses(replayed, budget), where).toBe(false);
        } else if (!budgetStateCloses(replayed, budget)) stricter += 1;
        for (let turns = 1; turns <= 4; turns += 1) {
          if (budgetStateRefuses(memory, allowance, R * turns)) continue;
          admitted += 1;
          expect(
            budgetStateRefuses(replayed, budget, R * turns),
            `${where}, ${turns} turn(s)`,
          ).toBe(false);
        }
      }
    }
    expect(admitted).toBeGreaterThan(0);
    // Stricter by a rounding step in places, which is accepted; never looser.
    expect(stricter).toBeGreaterThan(0);
  });
});

describe("the degraded budget in admission and health", () => {
  it("a process that starts degraded: the fraction of an awkward budget is rounded down", async () => {
    // Budget 0.2000006, fraction 0.5: the binary allowance is 0.1000003. With 0.0500004 spent in
    // memory, the binary comparison refuses the next lone turn (the binary sum reaches the
    // allowance). Nearest rounding would make the allowance 100 001 µ$ and admit it.
    const { net, state, health } = degradedSetup({
      ASKFOLIO_DAILY_BUDGET_USD: "0.2000006",
      ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: "0.5",
    });
    net.down();
    const budgetUsd = 0.2000006;
    expect(0.0500004 + TURN_RESERVATION_USD >= budgetUsd * 0.5).toBe(true);
    expect(await spend(state.holder, T0, 0.0500004, { budgetUsd })).toBe("ok");
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0.1);
    expect(await health()).toMatchObject({ state: "degraded", budget: "exhausted" });
    expect(await spend(state.holder, T0 + 1, 0.001, { session: 2, budgetUsd })).toBe(
      "budget_exhausted",
    );
  });

  it("spend recorded on both sides of an outage: memory never admits what Convex then closes", async () => {
    // Budget 2.00, 1.9000004 recorded in Convex, then 0.0499994 in memory. Rounded apart to the
    // nearest micro-dollar, the two totals would leave room for a lone turn in memory, while
    // Convex, after the replay, rounds their sum 1.9499998 to 1 950 000 and closes the day.
    const { net, state, health } = degradedSetup({ ASKFOLIO_DAILY_BUDGET_USD: "2" });
    await seedRemote(state.holder, 1.9000004);
    net.down();
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0.099998);
    expect(await spend(state.holder, T0, 0.0499994)).toBe("ok");
    expect(await health()).toMatchObject({ state: "degraded", budget: "exhausted" });
    expect(await spend(state.holder, T0 + 1, 0.001, { session: 2 })).toBe("budget_exhausted");
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    // Convex, with both spends, says the same: closed.
    expect(await health()).toMatchObject({ state: "ok", budget: "exhausted" });
    expect(await spend(state.holder, T0 + 2, 0.001, { session: 3 })).toBe("budget_exhausted");
  });

  it("the reverse pair: closed in memory, and closed in Convex after the replay", async () => {
    // 1.8999996 in Convex and 0.0499996 in memory: rounded to the nearest micro-dollar, memory
    // would say exhausted and Convex, after the recovery, ok. Rounded up, both say exhausted.
    const { net, state, health } = degradedSetup({ ASKFOLIO_DAILY_BUDGET_USD: "2" });
    await seedRemote(state.holder, 1.8999996);
    net.down();
    expect(await spend(state.holder, T0, 0.0499996)).toBe("ok");
    expect(await health()).toMatchObject({ state: "degraded", budget: "exhausted" });
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    expect(await health()).toMatchObject({ state: "ok", budget: "exhausted" });
  });

  it("refuses past fraction × budget when nothing was spent remotely", async () => {
    const { net, state, health } = degradedSetup();
    await state.holder.budgetState(TODAY);
    net.down();
    expect(await spend(state.holder, T0, 0.3)).toBe("ok");
    expect(await health()).toMatchObject({ state: "degraded", budget: "ok" });
    expect(await spend(state.holder, T0 + 1, 0.2)).toBe("ok");
    expect(await health()).toMatchObject({ budget: "exhausted" });
    expect(await spend(state.holder, T0 + 2, 0.01)).toBe("budget_exhausted");
    const session = await state.holder.createSession({
      now: T0 + 3,
      sessionId: "AAAAAAAAAAAAAAAAAAAAAA",
      ipHash: "0".repeat(32) as never,
      expiresAt: T0 + 3 + 7_200_000,
      limits: { rateSessionsPerIpPerHour: 20 },
      budgetUsd: 2,
      reservedUsd: 0,
      visitorBudgetUsd: 1000,
    });
    expect(session).toMatchObject({ ok: false, code: "budget_exhausted" });
  });

  it("reports near_limit from 75 % of the allowance while degraded (D9)", async () => {
    const { net, state, health } = degradedSetup();
    await state.holder.budgetState(TODAY);
    net.down();
    // Budget 2, fraction 0.25: an allowance of 0.50, near its limit from 0.375.
    expect(await spend(state.holder, T0, 0.3)).toBe("ok");
    expect(await health()).toMatchObject({ state: "degraded", budget: "ok" });
    expect(await spend(state.holder, T0 + 1, 0.1)).toBe("ok");
    expect(await health()).toMatchObject({ budget: "near_limit" });
    expect(await spend(state.holder, T0 + 2, 0.1)).toBe("ok");
    expect(await health()).toMatchObject({ budget: "exhausted" });
  });

  it("refuses past budget − T when that is smaller", async () => {
    const { net, state, health } = degradedSetup();
    await seedRemote(state.holder, 1.8);
    net.down();
    // Budget − T, less the micro-dollar of margin of two totals rounded apart.
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0.199999);
    expect(await spend(state.holder, T0, 0.1)).toBe("ok");
    expect(await health()).toMatchObject({ budget: "ok" });
    expect(await spend(state.holder, T0 + 1, 0.05)).toBe("ok");
    // 0.15 spent: one more turn (0.05) no longer fits the allowance, the degraded day is closed.
    expect(await health()).toMatchObject({ budget: "exhausted" });
    expect(await spend(state.holder, T0 + 2, 0.01)).toBe("budget_exhausted");
  });

  it("gives nothing when the day's kill switch already tripped in Convex", async () => {
    const { net, state, health } = degradedSetup({ ASKFOLIO_DAILY_BUDGET_USD: "2" });
    await seedRemote(state.holder, 1.6);
    // The day closed under a lower budget (1.5, before the owner raised it to 2): the kill switch
    // is sticky until 00:00 UTC, so the allowance is 0, not budget − T.
    const refused = await state.holder.admitTurn(admitInput({ now: T0, budgetUsd: 1.5 }));
    expect(refused.admission).toMatchObject({ ok: false, code: "budget_exhausted" });
    net.down();
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0);
    expect(await spend(state.holder, T0 + 1, 0.001)).toBe("budget_exhausted");
    expect(await health()).toMatchObject({ state: "degraded", budget: "exhausted" });
  });

  it("a reservation refusal in Convex leaves the day open: the allowance is budget − T", async () => {
    const { net, state, health } = degradedSetup({ ASKFOLIO_DAILY_BUDGET_USD: "2" });
    await seedRemote(state.holder, 1.9);
    // One more turn fits (1.95 < 2); with another turn in flight the sum reaches 2: temporary.
    const refused = await state.holder.admitTurn(admitInput({ now: T0, reservedUsd: 0.1 }));
    expect(refused.admission).toEqual({
      ok: false,
      code: "rate_limited",
      retryAfterSeconds: RESERVATION_RETRY_AFTER_SECONDS,
      budget: { day: TODAY, totalUsd: 1.9, exhausted: false },
      visitorSpend: NO_VISITOR_SPEND,
    });
    expect(await health()).toMatchObject({ state: "ok", budget: "near_limit" });
    net.down();
    // Budget − T less the micro-dollar of margin of two totals rounded apart.
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0.099999);
    expect(await spend(state.holder, T0 + 1, 0.001)).toBe("ok");
    expect(await health()).toMatchObject({ state: "degraded", budget: "ok" });
  });

  it("closes the degraded day when one turn alone no longer fits the allowance", async () => {
    // Allowance 0.10 (fraction 0.05): 0.05 spent, a lone turn (0.05 + 0.05) reaches it.
    const { net, state, health } = degradedSetup({
      ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: "0.05",
    });
    await state.holder.budgetState(TODAY);
    net.down();
    expect(await spend(state.holder, T0, 0.04)).toBe("ok");
    expect(await health()).toMatchObject({ state: "degraded", budget: "ok" });
    expect(await spend(state.holder, T0 + 1, 0.01)).toBe("ok");
    expect(await health()).toMatchObject({ state: "degraded", budget: "exhausted" });
    const refused = await state.holder.admitTurn(admitInput({ now: T0 + 2, session: 2 }));
    expect(refused.admission).toMatchObject({
      ok: false,
      code: "budget_exhausted",
      budget: { totalUsd: 0.05, exhausted: true },
    });
  });

  it("a fraction of 0 stops agent work while degraded", async () => {
    const { net, state, health } = degradedSetup({ ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: "0" });
    net.down();
    expect(await spend(state.holder, T0, 0.001)).toBe("budget_exhausted");
    expect(await health()).toMatchObject({ budget: "exhausted" });
  });

  it("reserves the turns in flight, on either side, against the allowance, for a few seconds", async () => {
    const { net, state, health } = degradedSetup({
      ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: "0.05",
    });
    // Allowance 0.10 USD. Reservations as the routes count them: the incoming turn's slot is
    // already held, so each admission reserves the turns in flight plus its own.
    const R = TURN_RESERVATION_USD;
    const onConvex = await state.holder.admitTurn(
      admitInput({ now: T0, session: 1, reservedUsd: R }),
    );
    expect(onConvex.admission.ok).toBe(true);
    net.down();
    // The Convex turn is still in flight: memory spend 0 + 0.10 reserved reaches the allowance.
    // One turn alone would fit (0.05 < 0.10): refused for a few seconds, not closed.
    const second = await state.holder.admitTurn(
      admitInput({ now: T0, session: 2, reservedUsd: R * 2 }),
    );
    expect(second.admission).toEqual({
      ok: false,
      code: "rate_limited",
      retryAfterSeconds: RESERVATION_RETRY_AFTER_SECONDS,
      budget: { day: TODAY, totalUsd: 0, exhausted: false },
      visitorSpend: NO_VISITOR_SPEND,
    });
    expect(await health()).toMatchObject({ state: "degraded", budget: "ok" });
    // The first turn finishes (on memory, the Convex side being down) with a real cost that
    // leaves allowance: the next admission, its own reservation only, is admitted.
    await onConvex.turn?.finish(
      finishInput({ now: T0 + 1, session: 1, spend: [spendRow(T0 + 1, 0.02)] }),
    );
    expect(state.holder.inFlightTurns()).toBe(0);
    const retried = await state.holder.admitTurn(
      admitInput({ now: T0 + 2, session: 2, reservedUsd: R }),
    );
    expect(retried.admission.ok).toBe(true);
    await retried.turn?.finish(
      finishInput({ now: T0 + 3, session: 2, spend: [spendRow(T0 + 3, 0.03)] }),
    );
    // 0.05 spent in memory: one more turn (0.05) no longer fits the allowance, the day is closed.
    expect(await health()).toMatchObject({ state: "degraded", budget: "exhausted" });
    expect(await spend(state.holder, T0 + 4, 0.01, { session: 3 })).toBe("budget_exhausted");
  });

  it("refuses after a failover whatever Convex refused, with the same reservations", async () => {
    // Parity at failover: for each budget, recorded total and count of other turns in flight,
    // what Convex refuses, the memory store refuses after the switch with the same reservations
    // held; and a day whose health was exhausted before the switch stays closed. The allowance is
    // computed in micro-dollars, rounded against the visitor: 2.00 − 1.90 gives 0.099999 (one
    // micro-dollar of margin), not the binary 0.10000000000000009.
    const R = TURN_RESERVATION_USD;
    const cases: [number, number[]][] = [
      [2, [1.5, 1.85, 1.9, 1.94, 1.95, 1.96, 2]],
      [0.4, [0.2, 0.25, 0.3, 0.34, 0.35]],
      [0.33, [0.03, 0.18, 0.23, 0.28]],
    ];
    const seeded = async (budgetUsd: number, totalUsd: number) => {
      const setup = degradedSetup({ ASKFOLIO_DAILY_BUDGET_USD: String(budgetUsd) });
      await setup.state.holder.recordSpend({ now: T0, rows: [spendRow(T0, totalUsd)] });
      return setup;
    };
    let refusedByConvex = 0;
    for (const [budgetUsd, totals] of cases) {
      for (const totalUsd of totals) {
        for (let others = 0; others <= 3; others += 1) {
          const input = admitInput({ now: T0 + 1, budgetUsd, reservedUsd: R * (others + 1) });
          const onConvex = await seeded(budgetUsd, totalUsd);
          const remote = await onConvex.state.holder.admitTurn(input);
          remote.turn?.release();

          const failover = await seeded(budgetUsd, totalUsd);
          const healthBefore = (await failover.health()).budget;
          failover.net.down();
          const memory = await failover.state.holder.admitTurn(input);
          memory.turn?.release();
          expect((await failover.health()).state).toBe("degraded");
          const where = `budget ${budgetUsd}, spent ${totalUsd}, ${others} other(s)`;
          if (!remote.admission.ok) {
            refusedByConvex += 1;
            expect(memory.admission.ok, where).toBe(false);
          }
          if (healthBefore === "exhausted") {
            expect(memory.admission, where).toMatchObject({ ok: false, code: "budget_exhausted" });
            expect((await failover.health()).budget, where).toBe("exhausted");
          }
        }
      }
    }
    expect(refusedByConvex).toBeGreaterThan(0);

    // Two cases spelled out.
    const busy = await seeded(2, 1.9);
    busy.net.down();
    expect(busy.state.holder.degradedAllowanceFor(TODAY)).toBe(0.099999);
    const retry = await busy.state.holder.admitTurn(
      admitInput({ now: T0 + 1, budgetUsd: 2, reservedUsd: R * 2 }),
    );
    expect(retry.admission).toMatchObject({ ok: false, code: "rate_limited" });
    const closed = await seeded(2, 1.95);
    expect((await closed.health()).budget).toBe("exhausted");
    closed.net.down();
    expect(closed.state.holder.degradedAllowanceFor(TODAY)).toBe(0.049999);
    const lone = await closed.state.holder.admitTurn(
      admitInput({ now: T0 + 1, budgetUsd: 2, reservedUsd: R }),
    );
    expect(lone.admission).toMatchObject({ ok: false, code: "budget_exhausted" });
    expect((await closed.health()).budget).toBe("exhausted");
  });

  it("starts again at 00:00 UTC: a new day gets the fraction, its memory spend starts at zero", async () => {
    const clock = fakeClock(Date.UTC(2026, 9, 22, 23, 50, 0));
    const { net, state, health } = degradedSetup({}, { clock });
    await state.holder.recordSpend({ now: clock(), rows: [spendRow(clock(), 1.75)] });
    net.down();
    expect(await spend(state.holder, clock(), 0.25)).toBe("ok");
    expect(await spend(state.holder, clock() + 1, 0.01)).toBe("budget_exhausted");
    expect(await health()).toMatchObject({ budget: "exhausted" });
    clock.set(Date.UTC(2026, 9, 23, 0, 0, 1));
    expect(await health()).toMatchObject({ state: "degraded", budget: "ok" });
    expect(state.holder.degradedAllowanceFor("2026-10-23")).toBe(0.5);
    // 0.44 + 0.01 = 0.45: one more turn (0.05) no longer fits the allowance of 0.50.
    expect(await spend(state.holder, clock(), 0.44)).toBe("ok");
    expect(await spend(state.holder, clock() + 1, 0.01)).toBe("ok");
    expect(await spend(state.holder, clock() + 2, 0.01)).toBe("budget_exhausted");
    // The previous day keeps the allowance its last remote total gave it.
    expect(state.holder.degradedAllowanceFor("2026-10-22")).toBe(0.249999);
  });

  it("a flapping store never lets the day's total pass the budget", async () => {
    const { net, state, health } = degradedSetup({
      ASKFOLIO_DAILY_BUDGET_USD: "1",
      ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: "0.5",
    });
    const ONE = { budgetUsd: 1 };
    let now = T0;
    expect(await spend(state.holder, now++, 0.625, ONE)).toBe("ok");
    net.down();
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0.374999);
    expect(await spend(state.holder, now++, 0.375, ONE)).toBe("ok");
    expect(await spend(state.holder, now++, 0.01, ONE)).toBe("budget_exhausted");
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    expect(await health()).toMatchObject({ state: "ok", budget: "exhausted" });
    expect(await spend(state.holder, now++, 0.01, ONE)).toBe("budget_exhausted");
    net.down("unauthorized");
    await state.holder.ping();
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0);
    expect(await spend(state.holder, now++, 0.01, ONE)).toBe("budget_exhausted");
    const total = (await net.tables()).daily_spend.find((row) => row.day === TODAY)?.total_usd;
    expect(total).toBe(1);
  });

  it("after recovery, health follows Convex again, not the memory allowance", async () => {
    const { net, state, health } = degradedSetup();
    await state.holder.budgetState(TODAY);
    net.down();
    expect(await spend(state.holder, T0, 0.5)).toBe("ok");
    expect(await spend(state.holder, T0 + 1, 0.01)).toBe("budget_exhausted");
    expect(await health()).toMatchObject({ budget: "exhausted" });
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    expect(await health()).toMatchObject({ state: "ok", budget: "ok" });
    expect(await spend(state.holder, T0 + 2, 0.1)).toBe("ok");
    const total = (await net.tables()).daily_spend.find((row) => row.day === TODAY)?.total_usd;
    expect(total).toBeCloseTo(0.6, 10);
  });

  it("a provider 402 still reports exhausted while degraded", async () => {
    const { net, state, health } = degradedSetup();
    net.down();
    await state.holder.ping();
    state.budget.setProviderExhausted();
    expect(await health()).toMatchObject({ state: "degraded", budget: "exhausted" });
  });
});
