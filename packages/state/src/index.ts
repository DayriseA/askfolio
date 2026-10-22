// Root entry of @askfolio/state: the StateStore implementations (MemoryStateStore,
// ConvexStateStore over a caller, the HTTP caller of production), the error classes degraded mode
// tells apart, the question-log columns of `log export`, and the pure rules the Convex functions
// reuse. The StateStore interface and its record schemas live in @askfolio/shared (S52).
export const PACKAGE_NAME = "@askfolio/state";

export * from "./convex-errors.js";
export * from "./convex-functions.js";
export * from "./convex-store.js";
export * from "./errors.js";
export * from "./http-caller.js";
export * from "./memory.js";
export * from "./question-log-columns.js";
export * from "./rules/index.js";
