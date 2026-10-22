// Degraded mode, the degraded budget (docs/05 §8.5, §9.2; docs/06 §4.2; D20; AGENTS.md rule 12;
// task 16 criterion 4). Per UTC day: min(budget × fraction, budget − T), T the last total seen from
// Convex for that day; never negative, never more than what remained. Fake clock, seeded spend.
import type { BudgetState } from "@askfolio/shared";
import { admitInput, finishInput, spendRow } from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import { degradedAllowanceUsd } from "../../src/state/degraded-budget.js";
import { fakeClock, T0 } from "../helpers.js";
import { degradedSetup } from "./degraded-harness.js";

const TODAY = "2026-10-22";

type Holder = ReturnType<typeof degradedSetup>["state"]["holder"];

/**
 * One turn that spends `costUsd`; the admission's code, or `ok`. `budgetUsd` is the configured
 * budget a route passes (`ASKFOLIO_DAILY_BUDGET_USD`, 2 by default).
 */
async function spend(
  holder: Holder,
  now: number,
  costUsd: number,
  options: { session?: number; budgetUsd?: number } = {},
): Promise<string> {
  const session = options.session ?? 1;
  const { admission, turn } = await holder.admitTurn(
    admitInput({ now, session, budgetUsd: options.budgetUsd ?? 2 }),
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
    [2, 0.25, state(1.8), 0.2],
    [2, 0.25, state(1.5), 0.5],
    [2, 0.25, state(2), 0],
    [2, 0.25, state(2.7), 0],
    [2, 0.25, state(0.1, true), 0],
    [2, 0, null, 0],
    [2, 1, state(0.5), 1.5],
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

describe("the degraded budget in admission and health (criterion 4)", () => {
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
    });
    expect(session).toMatchObject({ ok: false, code: "budget_exhausted" });
  });

  it("refuses past budget − T when that is smaller", async () => {
    const { net, state, health } = degradedSetup();
    await seedRemote(state.holder, 1.8);
    net.down();
    expect(state.holder.degradedAllowanceFor(TODAY)).toBeCloseTo(0.2, 10);
    expect(await spend(state.holder, T0, 0.15)).toBe("ok");
    expect(await health()).toMatchObject({ budget: "ok" });
    expect(await spend(state.holder, T0 + 1, 0.05)).toBe("ok");
    expect(await spend(state.holder, T0 + 2, 0.01)).toBe("budget_exhausted");
    expect(await health()).toMatchObject({ budget: "exhausted" });
  });

  it("gives nothing when the day's kill switch already tripped in Convex", async () => {
    const { net, state, health } = degradedSetup({ ASKFOLIO_DAILY_BUDGET_USD: "2" });
    await seedRemote(state.holder, 1.98);
    // The reservation trips the kill switch with a total under the budget.
    const refused = await state.holder.admitTurn(admitInput({ now: T0, reservedUsd: 0.05 }));
    expect(refused.admission).toMatchObject({ ok: false, code: "budget_exhausted" });
    net.down();
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0);
    expect(await spend(state.holder, T0 + 1, 0.001)).toBe("budget_exhausted");
    expect(await health()).toMatchObject({ state: "degraded", budget: "exhausted" });
  });

  it("a fraction of 0 stops agent work while degraded", async () => {
    const { net, state, health } = degradedSetup({ ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: "0" });
    net.down();
    expect(await spend(state.holder, T0, 0.001)).toBe("budget_exhausted");
    expect(await health()).toMatchObject({ budget: "exhausted" });
  });

  it("reserves the turns in flight, on either side, against the allowance", async () => {
    const { net, state } = degradedSetup({ ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: "0.05" });
    // Allowance 0.10 USD: a turn admitted on Convex before the switch, and one in memory.
    const onConvex = await state.holder.admitTurn(admitInput({ now: T0, session: 1 }));
    net.down();
    const inMemory = await state.holder.admitTurn(admitInput({ now: T0, session: 2 }));
    expect(inMemory.admission.ok).toBe(true);
    expect(state.holder.inFlightTurns()).toBe(2);
    const third = await state.holder.admitTurn(admitInput({ now: T0, session: 3 }));
    expect(third.admission).toMatchObject({ ok: false, code: "budget_exhausted" });
    onConvex.turn?.release();
    inMemory.turn?.release();
    expect(state.holder.inFlightTurns()).toBe(0);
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
    expect(await spend(state.holder, clock(), 0.49)).toBe("ok");
    expect(await spend(state.holder, clock() + 1, 0.01)).toBe("ok");
    expect(await spend(state.holder, clock() + 2, 0.01)).toBe("budget_exhausted");
    // The previous day keeps the allowance its last remote total gave it.
    expect(state.holder.degradedAllowanceFor("2026-10-22")).toBe(0.25);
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
    expect(state.holder.degradedAllowanceFor(TODAY)).toBe(0.375);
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
