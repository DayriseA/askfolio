// IP hashing (docs/06 §9, AGENTS.md rule 9): `HMAC-SHA256(daily salt, IP or IPv6 /64)` in hex,
// truncated to 32 characters. The input is the per-IP key of `client-ip.ts` (IPv4, IPv4-mapped
// addresses unwrapped, other IPv6 addresses reduced to their /64); the result is the only form of
// the address that is stored, logged or sent to the state store. The key itself never leaves this
// module: callers get an `IpHash`, the branded type the store's inputs require.
import { createHmac } from "node:crypto";
import { type IpHash, IpHashSchema } from "@askfolio/shared";
import { type Clock, utcDay } from "./clock.js";
import type { SaltCache } from "./salt-cache.js";

/** Length of an IP hash, in hex characters. */
export const IP_HASH_HEX_CHARS = 32;

/**
 * Key hashed when the request has no known address (no socket address, as with
 * `app.request()`): every such request shares one quota bucket, which errs on the strict side.
 */
export const UNKNOWN_CLIENT_KEY = "unknown";

/** `HMAC-SHA256(salt, key)`, hex, first 32 characters. */
export function hashIpKey(salt: Uint8Array, key: string): IpHash {
  const hex = createHmac("sha256", salt).update(key, "utf8").digest("hex");
  return IpHashSchema.parse(hex.slice(0, IP_HASH_HEX_CHARS));
}

export class IpHasher {
  readonly #salts: SaltCache;
  readonly #clock: Clock;

  constructor(options: { salts: SaltCache; clock: Clock }) {
    this.#salts = options.salts;
    this.#clock = options.clock;
  }

  /** The hash of a per-IP key with the salt of the current UTC day. */
  async hash(clientKey: string | null): Promise<IpHash> {
    const salt = await this.#salts.saltFor(utcDay(this.#clock()));
    return hashIpKey(salt, clientKey ?? UNKNOWN_CLIENT_KEY);
  }

  /** The hash with today's salt when it is cached (request log), without a store call. */
  peek(clientKey: string | null): IpHash | null {
    const salt = this.#salts.peek(utcDay(this.#clock()));
    return salt === null ? null : hashIpKey(salt, clientKey ?? UNKNOWN_CLIENT_KEY);
  }
}
