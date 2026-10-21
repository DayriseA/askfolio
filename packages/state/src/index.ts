// Root entry of @askfolio/state: the StateStore implementations (MemoryStateStore here;
// ConvexStateStore in task 06), the error classes degraded mode tells apart, and the pure rules
// the Convex functions reuse. The StateStore interface and its record schemas live in
// @askfolio/shared (S52).
export const PACKAGE_NAME = "@askfolio/state";

export * from "./errors.js";
export * from "./memory.js";
export * from "./rules/index.js";
