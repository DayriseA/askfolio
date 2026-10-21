// Every string sent to the state store is made well formed first (docs/05 §8): lone surrogates
// become U+FFFD, so no visitor input can make a Convex validator reject a call. Pure.
import { toWellFormed } from "@askfolio/shared";

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * `value` with every string of it (property names included) made well formed, through arrays and
 * plain objects; other values (numbers, `Uint8Array`, class instances) are returned as they are.
 */
export function wellFormed<T>(value: T): T {
  if (typeof value === "string") return toWellFormed(value) as T;
  if (Array.isArray(value)) return value.map((item) => wellFormed(item)) as T;
  if (typeof value === "object" && value !== null && isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [toWellFormed(key), wellFormed(item)]),
    ) as T;
  }
  return value;
}
