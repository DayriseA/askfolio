// Daily salt and IP hashing (docs/06 §9, docs/05 §8.2 `salts.daily`; acceptance criterion 6).
import { createHmac } from "node:crypto";
import { IpHashSchema, type StateStore } from "@askfolio/shared";
import { MemoryStateStore } from "@askfolio/state";
import { describe, expect, it, vi } from "vitest";
import { clientIpKey } from "../../src/client-ip.js";
import { hashIpKey, IpHasher, UNKNOWN_CLIENT_KEY } from "../../src/state/ip-hash.js";
import { SaltCache } from "../../src/state/salt-cache.js";
import { fakeClock, T0 } from "../helpers.js";

const DAY_MS = 86_400_000;

function setup() {
  const clock = fakeClock();
  const store = new MemoryStateStore({ clock });
  const dailySalt = vi.spyOn(store, "dailySalt");
  const salts = new SaltCache({ store });
  return { clock, store, dailySalt, salts, hasher: new IpHasher({ salts, clock }) };
}

describe("daily salt", () => {
  it("calls dailySalt once per UTC day, with a 32-byte random candidate", async () => {
    const { clock, dailySalt, hasher } = setup();
    const first = await hasher.hash("203.0.113.7");
    await hasher.hash("198.51.100.1");
    clock.advance(3_600_000);
    expect(await hasher.hash("203.0.113.7")).toBe(first);
    expect(dailySalt).toHaveBeenCalledTimes(1);
    const [day, candidate] = dailySalt.mock.calls[0] ?? [];
    expect(day).toBe("2026-10-22");
    expect(candidate).toHaveLength(32);

    clock.set(T0 + DAY_MS);
    const next = await hasher.hash("203.0.113.7");
    expect(dailySalt).toHaveBeenCalledTimes(2);
    expect(dailySalt.mock.calls[1]?.[0]).toBe("2026-10-23");
    expect(next).not.toBe(first);
  });

  it("shares one pending call between concurrent requests", async () => {
    const { dailySalt, hasher } = setup();
    const hashes = await Promise.all([hasher.hash("203.0.113.7"), hasher.hash("203.0.113.7")]);
    expect(new Set(hashes).size).toBe(1);
    expect(dailySalt).toHaveBeenCalledTimes(1);
  });

  it("keeps the store's salt of the day, not its own later candidate", async () => {
    const clock = fakeClock();
    const store = new MemoryStateStore({ clock });
    const a = new IpHasher({ salts: new SaltCache({ store }), clock });
    const b = new IpHasher({ salts: new SaltCache({ store }), clock });
    expect(await a.hash("203.0.113.7")).toBe(await b.hash("203.0.113.7"));
  });

  it("does not cache a failed call", async () => {
    const clock = fakeClock();
    const store = new MemoryStateStore({ clock });
    const dailySalt = vi.spyOn(store, "dailySalt").mockRejectedValueOnce(new Error("unreachable"));
    const hasher = new IpHasher({ salts: new SaltCache({ store }), clock });
    await expect(hasher.hash("203.0.113.7")).rejects.toThrow("unreachable");
    expect(IpHashSchema.safeParse(await hasher.hash("203.0.113.7")).success).toBe(true);
    expect(dailySalt).toHaveBeenCalledTimes(2);
  });

  it("peeks at today's hash without any store call, null before the salt is known", async () => {
    const { clock, dailySalt, hasher } = setup();
    expect(hasher.peek("203.0.113.7")).toBeNull();
    const hash = await hasher.hash("203.0.113.7");
    expect(hasher.peek("203.0.113.7")).toBe(hash);
    clock.set(T0 + DAY_MS);
    expect(hasher.peek("203.0.113.7")).toBeNull();
    expect(dailySalt).toHaveBeenCalledTimes(1);
  });
});

describe("IP hash", () => {
  it("is HMAC-SHA256(salt, key) in hex, truncated to 32 characters", () => {
    const salt = new Uint8Array(32).fill(7);
    const expected = createHmac("sha256", salt).update("203.0.113.7").digest("hex").slice(0, 32);
    expect(hashIpKey(salt, "203.0.113.7")).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{32}$/);
  });

  it("gives two IPv6 addresses of one /64 the same hash, and another /64 another", async () => {
    const { hasher } = setup();
    const a = await hasher.hash(clientIpKey("2001:db8:1:2::1"));
    const b = await hasher.hash(clientIpKey("2001:db8:1:2:ffff:ffff:ffff:ffff"));
    const c = await hasher.hash(clientIpKey("2001:db8:1:3::1"));
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });

  it("hashes an IPv4-mapped address as its IPv4 address (S44)", async () => {
    const { hasher } = setup();
    expect(await hasher.hash(clientIpKey("::ffff:203.0.113.7"))).toBe(
      await hasher.hash(clientIpKey("203.0.113.7")),
    );
  });

  it("hashes an unknown address under one shared key", async () => {
    const { hasher } = setup();
    expect(await hasher.hash(null)).toBe(await hasher.hash(UNKNOWN_CLIENT_KEY));
  });

  it("never sends the raw address to the store", async () => {
    const clock = fakeClock();
    const inner = new MemoryStateStore({ clock });
    const seen: string[] = [];
    const store = new Proxy(inner, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          seen.push(JSON.stringify(args, (_, v) => (v instanceof Uint8Array ? [...v] : v)));
          return value.apply(target, args);
        };
      },
    }) as StateStore;
    const hasher = new IpHasher({ salts: new SaltCache({ store }), clock });
    await hasher.hash(clientIpKey("203.0.113.7"));
    expect(seen.length).toBeGreaterThan(0);
    for (const call of seen) expect(call).not.toContain("203.0.113");
  });
});
