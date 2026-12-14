// Root entry of @askfolio/shared. Everything exported here also runs in the browser (widget) and
// inside Convex (`@askfolio/state`): no Node built-in and no `process.env` read, at import time
// or later. Node-only helpers (tree hash, snapshot validator, fixture) are in the
// `@askfolio/shared/node` subpath (`src/node/`).

export * from "./api.js";
export * from "./card-provenance.js";
export * from "./config.js";
export * from "./convex-env.js";
export { deepFreeze } from "./env-rules.js";
export * from "./errors.js";
export * from "./job-offer.js";
export * from "./limits.js";
export * from "./money.js";
export * from "./off-topic.js";
export * from "./scope.js";
export * from "./snapshot.js";
export * from "./sse.js";
export * from "./state-store.js";
export * from "./text.js";
export * from "./tier.js";
export * from "./time.js";
export * from "./tools.js";
export * from "./versions.js";
