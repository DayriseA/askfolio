# D10 — TypeScript end to end, with the Vercel AI SDK

- **Status:** accepted (Node version amended by D19)
- **Date:** 2026-10-20

## Context

Research report 06 placed the project in the "library where you write your own tools" family, as opposed to coding-agent harnesses or hosted platforms. Report 08 compared the two leading candidates, TypeScript with Vercel AI SDK 7 and Python with Pydantic AI 2. Both are genuinely open source (Apache-2.0 and MIT), need no vendor account and send no telemetry by default. Pydantic AI is slightly better equipped for the agent core: a native judge-and-retry loop (`output_validator` with `ModelRetry`) and built-in cost limits, which the AI SDK needs about thirty lines of application code to match. TypeScript wins everywhere else: the widget must be JavaScript anyway, the API contract can be one set of Zod schemas shared by widget, service and CLI, PDF extraction is pure JavaScript (Python options carry 2026 denial-of-service issues in pypdf, a CVE in pdfminer, and AGPL licensing for PyMuPDF), and there is one toolchain, one runtime and one supply chain to watch. One trap was identified: in the AI SDK, a model id passed as a bare string is routed through the Vercel AI Gateway by default.

## Decision

Service, CLI, widget and shared types are written in TypeScript on Node 26. The agent runtime uses Vercel AI SDK 7. The provider object is always instantiated explicitly from configuration, as an `@ai-sdk/openai-compatible` provider instance (D2); a bare model id string is never passed to the SDK. The journal named the OpenRouter provider here; `docs/02-architecture.md` fixes the OpenAI-compatible provider as the default, and the OpenRouter-specific package is optional. The runtime uses the AI SDK 7 names `instructions`, `stopWhen` with `isStepCount`, and `providerOptions` (`docs/05-agent-runtime.md`). The judge-and-rewrite loop and the cost stop condition are written as application code.

## Consequences

### Positive

- One language and one set of Zod schemas for every shared contract (`@askfolio/shared`).
- Streaming is handled with first-class tooling on both the service and the widget side.
- PDF extraction avoids native code and AGPL dependencies.

### Negative

- The judge loop and cost limit must be written and tested by hand.
- Token counting relies on community ports; cost accounting should prefer provider-reported usage.
- Decision-model support in the AI SDK is experimental, so the judge is called through the OpenAI SDK or HTTP directly.

### Follow-ups

- Pin `ai` and provider packages to exact versions.
- `docs/05-agent-runtime.md` defines the loop, the judge client and cost accounting.
- `AGENTS.md` fixes the toolchain: pnpm workspaces, TypeScript strict, Vitest, Biome.
