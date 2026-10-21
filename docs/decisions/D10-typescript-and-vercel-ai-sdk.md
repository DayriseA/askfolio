# D10 — TypeScript end to end, with the Vercel AI SDK

- **Status:** accepted
- **Date:** 2026-10-20

## Context

Research report 06 placed the project in the "library where you write your own tools" family, as opposed to coding-agent harnesses or hosted platforms. Report 08 compared the two leading candidates, TypeScript with Vercel AI SDK 7 and Python with Pydantic AI 2. Both are genuinely open source (Apache-2.0 and MIT), need no vendor account and send no telemetry by default. Pydantic AI is slightly better equipped for the agent core: a native judge-and-retry loop (`output_validator` with `ModelRetry`) and built-in cost limits, which the AI SDK needs about thirty lines of application code to match. TypeScript wins everywhere else: the widget must be JavaScript anyway, the API contract can be one set of Zod schemas shared by widget, service and CLI, PDF extraction is pure JavaScript (Python options carry 2026 denial-of-service issues in pypdf, a CVE in pdfminer, and AGPL licensing for PyMuPDF), and there is one toolchain, one runtime and one supply chain to watch. One trap was identified: in the AI SDK, a model id passed as a bare string is routed through the Vercel AI Gateway by default.

For the Node.js line, the official release schedule moves Node 24 into maintenance on 2026-10-20 and makes Node 26 the active LTS line on 2026-10-28, with support until 2029-04-30. Starting a new codebase on a line that enters maintenance the same week would force an upgrade within months, during or right after the V1 backlog. The owner's development machine runs Node 26.

## Decision

Service, CLI, widget and shared types are written in TypeScript. The runtime is Node.js 26 everywhere: `"engines": { "node": ">=26 <27" }` in the root `package.json`, `.node-version` set to `26`, Docker images built on `node:26-bookworm-slim`, and the backlog readiness check requiring Node 26. The agent runtime uses Vercel AI SDK 7. The provider object is always instantiated explicitly from configuration, as an `@ai-sdk/openai-compatible` provider instance (D2); a bare model id string is never passed to the SDK. The OpenRouter-specific provider package is optional, not the default. The runtime uses the AI SDK 7 names `instructions`, `stopWhen` with `isStepCount`, and `providerOptions` (`docs/05-agent-runtime.md`). The judge-and-rewrite loop and the cost stop condition are written as application code.

## Consequences

### Positive

- One language and one set of Zod schemas for every shared contract (`@askfolio/shared`).
- Two years of active Node support ahead, and one runtime version across the owner's machine, the containers and the documentation.
- Streaming is handled with first-class tooling on both the service and the widget side.
- PDF extraction avoids native code and AGPL dependencies.

### Negative

- The judge loop and cost limit must be written and tested by hand.
- Token counting relies on community ports; cost accounting should prefer provider-reported usage.
- Decision-model support in the AI SDK is experimental, so the judge is called through the OpenAI SDK or HTTP directly.
- Third-party packages named in the specification (Vercel AI SDK 7, pdfjs-dist) must be checked against Node 26 at implementation time; a package without a Node 26 build is a blocker to report, not a reason to lower the version silently.

### Follow-ups

- Pin `ai` and provider packages to exact versions.
- The Node permission-model flags of `docs/06-security-and-abuse.md` are checked against the Node 26 documentation.
- `docs/05-agent-runtime.md` defines the loop, the judge client and cost accounting.
- `AGENTS.md` fixes the toolchain: pnpm workspaces, TypeScript strict, Vitest, Biome.
