// The daily IP salt (docs/05 §8.2 `salts.daily`, docs/06 §9): 32 random bytes per UTC day, kept
// by the state store. The service generates the candidate with `crypto.randomBytes` (never inside
// Convex), the store keeps the first candidate of the day and returns the day's salt, and the
// service caches it until the UTC day changes: one `dailySalt` call per day, concurrent requests
// sharing the pending call. A failed call is not cached, so the next request tries again.
import { randomBytes } from "node:crypto";
import { DAILY_SALT_BYTES, type StateStore } from "@askfolio/shared";

export type SaltCacheOptions = {
  store: StateStore;
  /** Source of the candidate; `crypto.randomBytes` by default. */
  random?: (size: number) => Uint8Array;
};

export class SaltCache {
  readonly #store: StateStore;
  readonly #random: (size: number) => Uint8Array;
  /** The day of `#salt` or `#pending`. */
  #day: string | null = null;
  #salt: Uint8Array | null = null;
  #pending: Promise<Uint8Array> | null = null;

  constructor(options: SaltCacheOptions) {
    this.#store = options.store;
    this.#random = options.random ?? ((size) => new Uint8Array(randomBytes(size)));
  }

  /** The salt of `day`, from the cache or with one `dailySalt` call. */
  saltFor(day: string): Promise<Uint8Array> {
    if (this.#day === day) {
      if (this.#salt !== null) return Promise.resolve(this.#salt);
      if (this.#pending !== null) return this.#pending;
    }
    this.#day = day;
    this.#salt = null;
    const pending = this.#store
      .dailySalt(day, this.#random(DAILY_SALT_BYTES))
      .then((salt) => {
        if (this.#pending === pending) {
          this.#salt = salt;
          this.#pending = null;
        }
        return salt;
      })
      .catch((error: unknown) => {
        if (this.#pending === pending) {
          this.#day = null;
          this.#pending = null;
        }
        throw error;
      });
    this.#pending = pending;
    return pending;
  }

  /** The cached salt of `day`, without any store call; `null` when not cached. */
  peek(day: string): Uint8Array | null {
    return this.#day === day ? this.#salt : null;
  }

  /** Forgets the cached salt (a store switch, task 16: hashes stay unlinkable across stores). */
  clear(): void {
    this.#day = null;
    this.#salt = null;
    this.#pending = null;
  }
}
