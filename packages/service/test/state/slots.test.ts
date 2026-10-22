// Concurrency slots (docs/03 §10, docs/06 §4.7; acceptance criterion 5).
import { RedactedString, TURN_RESERVATION_USD } from "@askfolio/shared";
import { describe, expect, it } from "vitest";
import { concurrencyCheck, newRequestState, runChecks } from "../../src/pipeline.js";
import { ConcurrencySlots } from "../../src/state/slots.js";
import { issueSessionToken } from "../../src/state/token.js";
import { T0 } from "../helpers.js";

function sid(n: number): string {
  return `session${String(n).padStart(15, "0")}`;
}

describe("concurrency slots", () => {
  it("refuses the ninth concurrent turn with Retry-After 5", () => {
    const slots = new ConcurrencySlots({ maxConcurrentStreams: 8, maxStreamsPerSession: 1 });
    const grants = Array.from({ length: 8 }, (_, n) => slots.acquire(sid(n)));
    expect(grants.every((grant) => grant.ok)).toBe(true);
    expect(slots.acquire(sid(8))).toEqual({ ok: false, retryAfterSeconds: 5 });
    const [first] = grants;
    if (first?.ok) first.release();
    expect(slots.acquire(sid(8)).ok).toBe(true);
  });

  it("allows one turn per session by default", () => {
    const slots = new ConcurrencySlots({ maxConcurrentStreams: 8, maxStreamsPerSession: 1 });
    const grant = slots.acquire(sid(1));
    expect(slots.acquire(sid(1))).toEqual({ ok: false, retryAfterSeconds: 5 });
    expect(slots.acquire(sid(2)).ok).toBe(true);
    if (grant.ok) grant.release();
    expect(slots.acquire(sid(1)).ok).toBe(true);
  });

  it("releases once only, however often release is called", () => {
    const slots = new ConcurrencySlots({ maxConcurrentStreams: 2, maxStreamsPerSession: 2 });
    const grant = slots.acquire(sid(1));
    slots.acquire(sid(1));
    if (grant.ok) {
      grant.release();
      grant.release();
    }
    expect(slots.inFlight()).toBe(1);
  });

  it("releases the slot after a thrown error and after an abort", async () => {
    const slots = new ConcurrencySlots({ maxConcurrentStreams: 1, maxStreamsPerSession: 1 });
    await expect(
      slots.run(sid(1), async () => {
        throw new Error("model failed");
      }),
    ).rejects.toThrow("model failed");
    expect(slots.inFlight()).toBe(0);

    const controller = new AbortController();
    const turn = slots.run(
      sid(1),
      () =>
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
        }),
    );
    expect(slots.inFlight()).toBe(1);
    expect(await slots.run(sid(2), async () => "x")).toEqual({ ok: false, retryAfterSeconds: 5 });
    controller.abort();
    await expect(turn).rejects.toBeDefined();
    expect(slots.inFlight()).toBe(0);
    expect(await slots.run(sid(2), async () => "x")).toEqual({ ok: true, value: "x" });
  });

  it("gives reservedUsd = 0.05 USD per turn in flight", () => {
    const slots = new ConcurrencySlots({ maxConcurrentStreams: 8, maxStreamsPerSession: 1 });
    expect(slots.reservedUsd()).toBe(0);
    const a = slots.acquire(sid(1));
    const b = slots.acquire(sid(2));
    expect(slots.reservedUsd()).toBeCloseTo(2 * TURN_RESERVATION_USD);
    expect(TURN_RESERVATION_USD).toBe(0.05);
    if (a.ok) a.release();
    expect(slots.reservedUsd()).toBeCloseTo(TURN_RESERVATION_USD);
    if (b.ok) b.release();
    expect(slots.reservedUsd()).toBe(0);
  });

  it("as a pipeline check: registers the release, refuses with 429 and Retry-After 5", async () => {
    const slots = new ConcurrencySlots({ maxConcurrentStreams: 1, maxStreamsPerSession: 1 });
    const secret = new RedactedString("session-secret-0123456789-abcdefghijkl");
    const request = () => newRequestState(new Request("http://localhost/v1/chat"));
    const first = request();
    first.session = issueSessionToken(secret, sid(1), T0, 7200).session;
    expect(await runChecks(first, { concurrency: concurrencyCheck(slots) })).toBeNull();
    expect(first.releases).toHaveLength(1);

    const second = request();
    second.session = issueSessionToken(secret, sid(2), T0, 7200).session;
    expect(await runChecks(second, { concurrency: concurrencyCheck(slots) })).toEqual({
      code: "rate_limited",
      headers: { "Retry-After": "5" },
    });
    for (const release of first.releases.splice(0)) release();
    expect(slots.inFlight()).toBe(0);
  });
});
