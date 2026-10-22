// `@askfolio/service`: the HTTP service. The process entry point is `main.ts` (`node
// dist/main.js`); this entry exposes the startup and the application for tests and embedding.

export const PACKAGE_NAME = "@askfolio/service";

export { type AppDeps, type AppEnv, createApp, ROUTES } from "./app.js";
export { type RunningService, type StartDeps, type StartResult, startService } from "./service.js";
