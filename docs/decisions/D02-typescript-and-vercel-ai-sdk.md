# D2 — TypeScript end to end, with the Vercel AI SDK

- **Status:** accepted
- **Date:** 2026-10-20

## Context

Askfolio is an agent built with a library in which one writes one's own tools, not a coding-agent harness or a hosted platform. The two leading candidates were TypeScript with Vercel AI SDK 7 and Python with Pydantic AI 2. Both are open source (Apache-2.0 and MIT), need no vendor account and send no telemetry by default.

Pydantic AI is slightly better equipped for the agent core: a native judge-and-retry loop and built-in cost limits, which the AI SDK needs about thirty lines of application code to match. TypeScript wins everywhere else:

- the widget must be JavaScript anyway;
- the API contract can be one set of Zod schemas shared by widget, service and CLI;
- PDF extraction is pure JavaScript, where the Python options carry denial-of-service issues, a CVE or AGPL licensing;
- one toolchain, one runtime and one supply chain to watch.

One trap: in the AI SDK, a model id passed as a bare string is routed through the Vercel AI Gateway by default.

For the runtime, Node 26 became the active LTS line in October 2026, with support until April 2029; starting on a line about to enter maintenance would force an early upgrade.

## Decision

- Service, CLI, widget and shared types are written in TypeScript, `strict` in every package.
- The runtime is Node.js 26 everywhere: `"engines": { "node": ">=26 <27" }` in the root `package.json`, `.node-version` set to `26`, Docker images built on `node:26-bookworm-slim`.
- The agent runtime uses Vercel AI SDK 7, with its names `instructions`, `stopWhen` with `isStepCount`, and `providerOptions` (`docs/05-agent-runtime.md`).
- Provider objects are always explicit instances built from configuration (D3); a bare model id string is never passed to the SDK. The `@ai-sdk` packages are pinned to exact versions.
- The judge-and-rewrite loop and the cost stop conditions are application code.

## Consequences

### Positive

- One language and one set of Zod schemas for every shared contract (`@askfolio/shared`).
- One runtime version across the owner's machine, the containers and the documentation, with years of active support ahead.
- Streaming has first-class tooling on both the service and the widget side.
- PDF extraction avoids native code and AGPL dependencies.

### Negative

- The judge loop and the cost limits are written and tested by hand.
- Cost accounting uses the usage the provider reports, and, for a call without usage, an estimate of one token per three characters (`docs/05-agent-runtime.md` section 9.1).
- Decision-model support in the AI SDK is experimental, so the judge is called over HTTP directly (D8).
- A third-party package without a Node 26 build is a blocker to report, not a reason to lower the version.

`AGENTS.md` fixes the rest of the toolchain: pnpm workspaces, Vitest, Biome.
