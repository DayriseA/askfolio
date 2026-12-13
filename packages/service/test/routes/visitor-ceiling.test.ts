// The visitor's spend ceiling on the three routes (D9, docs/03 §2.1, §2.2): a visitor
// whose recorded spend of the UTC day reached `ASKFOLIO_VISITOR_DAILY_BUDGET_USD` is refused a
// session, a chat turn and a job-offer analysis with `429 rate_limited` until 00:00 UTC and the
// limit named; another visitor is served and the day stays open. The share and `budget` (three
// states) travel in the session response, the `done` event and the refusal; health carries the
// same `budget`. Both stores, and degraded mode with its replay.
import {
  CreateSessionResponseSchema,
  ErrorBodySchema,
  HealthResponseSchema,
  spendMicroUsd,
  visitorSharePercent,
} from "@askfolio/shared";
import { fixtureProjects } from "@askfolio/shared/node";
import { admitInput, finishInput, spendRow } from "@askfolio/state/testing";
import { describe, expect, it } from "vitest";
import { secondsUntilUtcMidnight } from "../../src/state/clock.js";
import type { ServiceState } from "../../src/state/wiring.js";
import {
  chatHarness,
  chatRequest,
  eventOf,
  PUBLIC_FILE,
  postChat,
  readFile,
  sessionOf,
} from "../chat/helpers.js";
import { T0, TEST_IP } from "../helpers.js";
import { draft, jobOfferHarness, phaseA, phaseC, postText } from "../job-offer/helpers.js";
import { degradedSetup } from "../state/degraded-harness.js";
import { useFixtureSnapshot } from "../tools/helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));
const DAY = 86_400_000;
const T0_DAY = T0 - (T0 % DAY);
/** A daily budget of 4.00 and a ceiling of 1.00 per visitor: the defaults of D9. */
const CEILING_ENV = {
  ASKFOLIO_DAILY_BUDGET_USD: "4",
  ASKFOLIO_VISITOR_DAILY_BUDGET_USD: "1",
};
const OTHER_IP = "198.51.100.1";

/**
 * Records `costUsd` for the visitor of `ip` today, as a finished turn of another session would:
 * through the holder, so the counter cache and the budget mirror see it too.
 */
async function seedVisitor(state: ServiceState, costUsd: number, ip = TEST_IP): Promise<void> {
  const ipHash = await state.ipHasher.hash(ip);
  const now = state.clock();
  const session = 900 + Math.floor(costUsd * 1000);
  const { admission, turn } = await state.holder.admitTurn({
    // A seed is not a visitor's request: no budget stops it.
    ...admitInput({ now, session, budgetUsd: 1000 }),
    ipHash,
  });
  if (!admission.ok || turn === null) throw new Error(`seed refused: ${admission.ok}`);
  await turn.finish(
    finishInput({
      now,
      session,
      spend: [spendRow(now, costUsd)],
      questionLog: { ip_hash: ipHash },
    }),
  );
}

async function bodyOf(response: Response) {
  return ErrorBodySchema.parse(await response.json());
}

describe.each(["memory", "convex"] as const)("the visitor's ceiling on the %s store", (store) => {
  async function harness() {
    return chatHarness(snapshot(), {
      steps: [{ text: "The greeting ", toolCalls: [readFile(PUBLIC_FILE)] }, { text: "is built." }],
      env: CEILING_ENV,
      store,
    });
  }

  it("a chat turn's done carries the visitor's share after the turn, and budget", async () => {
    const h = await harness();
    await seedVisitor(h.serviceState, 0.6);
    const response = await postChat(h, { scope: "project:demo-public", message: "How?" });
    expect(response.status).toBe(200);
    const done = eventOf(response.events, "done").data;
    const counter = (await h.tables()).rate_counters.find((doc) => doc.key.endsWith(":spend"));
    // The share counts the turn just recorded: the counter after `turns.finish`.
    expect(counter?.count).toBeGreaterThan(600_000);
    expect(done).toMatchObject({
      status: "ok",
      visitorShare: visitorSharePercent((counter?.count ?? 0) / 1e6, 1),
      budget: "ok",
    });
    expect(done.visitorShare).toBeGreaterThanOrEqual(60);
  });

  it("at the ceiling a chat turn is 429 rate_limited until 00:00 UTC, with the limit named", async () => {
    const h = await harness();
    await seedVisitor(h.serviceState, 1);
    const before = await h.tables();
    const response = await h.app.request(
      "/v1/chat",
      chatRequest({ scope: "project:demo-public", message: "Again?" }, sessionOf().headers),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe(String(secondsUntilUtcMidnight(T0)));
    expect(await bodyOf(response)).toEqual({
      error: { code: "rate_limited", message: "Too many requests." },
      limit: "visitor_daily_budget",
      visitorShare: 100,
      budget: "ok",
    });
    // Nothing was written: no counter moved, the day is not closed.
    expect(await h.tables()).toEqual(before);
    const health = HealthResponseSchema.parse(await (await h.app.request("/v1/health")).json());
    expect(health).toMatchObject({ budget: "ok" });

    // Another visitor is served the same day.
    const other = await h.app.request(
      "/v1/chat",
      chatRequest(
        { scope: "project:demo-public", message: "And you?" },
        { ...sessionOf().headers, "Fly-Client-IP": OTHER_IP },
      ),
    );
    expect(other.status).toBe(200);
    await other.text();

    // From 00:00 UTC the visitor is served again.
    h.clock.set(T0_DAY + DAY);
    const nextDay = await postChat(
      h,
      { scope: "project:demo-public", message: "Tomorrow?" },
      sessionOf(T0_DAY + DAY).headers,
    );
    expect(nextDay.status).toBe(200);
    expect(eventOf(nextDay.events, "done").data.visitorShare).toBeLessThan(100);
  });
});

describe("the visitor's ceiling on the job-offer route", () => {
  const generations = [phaseA(), phaseC(draft())];

  it("an analysis's done carries the share, and at the ceiling the analysis is refused", async () => {
    const h = await jobOfferHarness(snapshot(), { generations, env: CEILING_ENV });
    await seedVisitor(h.serviceState, 0.5);
    const ledgerBefore = h.tables().spend_ledger.length;
    const response = await postText(h);
    expect(response.status).toBe(200);
    const counter = h.tables().rate_counters.find((doc) => doc.key.endsWith(":spend"));
    // A job-offer analysis counts in the visitor's same share, by the cost of its own ledger rows (D9).
    const analysisRows = h.tables().spend_ledger.slice(ledgerBefore);
    expect(analysisRows.length).toBeGreaterThan(0);
    const analysisCost = analysisRows.reduce((sum, row) => sum + row.cost_usd, 0);
    expect(analysisCost).toBeGreaterThan(0);
    expect(counter?.count).toBe(500_000 + spendMicroUsd(analysisCost));
    expect(eventOf(response.events, "done").data).toMatchObject({
      status: "ok",
      visitorShare: visitorSharePercent((counter?.count ?? 0) / 1e6, 1),
      budget: "ok",
    });

    await seedVisitor(h.serviceState, 0.5);
    const refused = await postText(h);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(secondsUntilUtcMidnight(T0)));
    expect(ErrorBodySchema.parse(JSON.parse(refused.raw))).toMatchObject({
      error: { code: "rate_limited" },
      limit: "visitor_daily_budget",
      visitorShare: 100,
    });
  });
});

describe("the visitor's ceiling on the sessions route, Convex then degraded mode", () => {
  it("201 carries the share and the budget; at the ceiling 429 until 00:00 UTC; others served", async () => {
    const { state, postSession, health, net } = degradedSetup(CEILING_ENV);
    const first = await postSession();
    expect(first.status).toBe(201);
    expect(CreateSessionResponseSchema.parse(await first.json())).toMatchObject({
      visitorShare: 0,
      budget: "ok",
    });
    await seedVisitor(state, 0.37);
    expect(await (await postSession()).json()).toMatchObject({ visitorShare: 37 });

    await seedVisitor(state, 0.63);
    const sessionsBefore = (await net.tables()).sessions.length;
    const refused = await postSession();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(secondsUntilUtcMidnight(T0)));
    expect(await bodyOf(refused)).toEqual({
      error: { code: "rate_limited", message: "Too many requests." },
      limit: "visitor_daily_budget",
      visitorShare: 100,
      budget: "ok",
    });
    expect((await net.tables()).sessions).toHaveLength(sessionsBefore);
    expect((await net.tables()).daily_spend[0]?.exhausted_at).toBeNull();
    expect(await health()).toMatchObject({ budget: "ok" });
    expect((await postSession(OTHER_IP)).status).toBe(201);
  });

  it("in degraded mode memory starts from the share last seen, counts on, and replays it", async () => {
    const { state, postSession, net } = degradedSetup(CEILING_ENV);
    await seedVisitor(state, 0.7);
    const ipHash = await state.ipHasher.hash(TEST_IP);
    const key = `ip:${ipHash}:spend`;
    expect(state.holder.counterCache.countOf(key, "day", T0_DAY)).toBe(700_000);

    net.down();
    // Memory was seeded from the cache: the visitor is still at 70 %.
    const degraded = await postSession();
    expect(degraded.status).toBe(201);
    expect(state.holder.degraded).toBe(true);
    expect(await degraded.json()).toMatchObject({ visitorShare: 70 });
    // A turn finished in memory reaches the ceiling there.
    await seedVisitor(state, 0.3);
    const refused = await postSession();
    expect(refused.status).toBe(429);
    expect(await bodyOf(refused)).toMatchObject({ limit: "visitor_daily_budget" });

    // Recovery raises the Convex counter to the memory value, never lowers it.
    net.up();
    expect(await state.holder.probe()).toBe("recovered");
    expect((await net.tables()).rate_counters).toContainEqual({
      key,
      window: "day",
      window_start: T0_DAY,
      count: 1_000_000,
    });
    expect((await postSession()).status).toBe(429);
  });
});

describe("budget in three states (docs/03 §2.2, §9)", () => {
  it("near_limit from 75 % of the daily budget, in health and in done; exhausted once the day closes", async () => {
    const h = await chatHarness(snapshot(), {
      steps: [{ text: "Fine." }],
      env: { ASKFOLIO_DAILY_BUDGET_USD: "4", ASKFOLIO_VISITOR_DAILY_BUDGET_USD: "4" },
    });
    const health = async () =>
      HealthResponseSchema.parse(await (await h.app.request("/v1/health")).json());
    await seedVisitor(h.serviceState, 2.99);
    expect(await health()).toMatchObject({ budget: "ok" });
    await seedVisitor(h.serviceState, 0.01);
    expect(await health()).toMatchObject({ budget: "near_limit" });
    const response = await postChat(h, { scope: "project:demo-public", message: "Still?" });
    expect(eventOf(response.events, "done").data).toMatchObject({ budget: "near_limit" });
    await seedVisitor(h.serviceState, 0.96);
    expect(await health()).toMatchObject({ budget: "exhausted" });
  });

  it("a visitor at their ceiling on a closed day is told budget_exhausted, not their limit", async () => {
    const h = await chatHarness(snapshot(), {
      steps: [{ text: "Fine." }],
      env: { ASKFOLIO_DAILY_BUDGET_USD: "2", ASKFOLIO_VISITOR_DAILY_BUDGET_USD: "1" },
    });
    await seedVisitor(h.serviceState, 1);
    await seedVisitor(h.serviceState, 0.96, OTHER_IP);
    const response = await h.app.request(
      "/v1/chat",
      chatRequest({ scope: "project:demo-public", message: "Closed?" }, sessionOf().headers),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe(String(secondsUntilUtcMidnight(T0)));
    expect(await bodyOf(response)).toEqual({
      error: { code: "budget_exhausted", message: "The service has reached its daily budget." },
      visitorShare: 100,
      budget: "exhausted",
    });
  });
});
