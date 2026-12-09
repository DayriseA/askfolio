# D19 — State in Convex, behind a `StateStore` interface

- **Status:** accepted, amended by D35 (compatibility of the functions with the running image is preferred, not required)
- **Date:** 2026-10-21

## Context

The service keeps a small amount of state: daily IP salts, sessions, conversations, rate counters, the spend ledger and daily spend, and the question log, with their retention rules. None of it is critical: the hard cost ceilings are the provider key limits (the OpenRouter key daily limit and the judge project monthly budget), and losing conversations or counters costs little. It must still be shared by successive processes, survive deploys and migrations, and run its retention while the machine is suspended.

SQLite on a Fly volume would keep the state next to the process, but a volume ties the machine to one physical host (D18), and retention would run only while the machine is awake. A hosted database avoids both. Convex offers serializable mutations, scheduled functions that run independently of the Fly machine, an EU region (`aws-eu-west-1`, Dublin) and a test library (`convex-test`). A Postgres database (for example Neon in Frankfurt) is a credible alternative, but it has no scheduled functions, so retention would need a job of its own; it stays the documented fallback.

## Decision

- The state lives in a Convex deployment in `aws-eu-west-1`. The service reaches it only through a `StateStore` interface with two V1 implementations: `ConvexStateStore` and `MemoryStateStore`. The memory implementation is both the degraded mode (D20) and the test double. A Postgres implementation is backlog.
- The `StateStore` interface and the Zod schemas of the records it exchanges are a contract between `service` and `state`, so they live in `@askfolio/shared` (types inferred). The caller passes `now` to every operation that depends on time.
- Check-and-increment of quotas and budget before an LLM call is one atomic Convex mutation; the end-of-turn writes (conversation messages, ledger rows with the daily spend, the question-log row) are another.
- Retention (question log 30 days by default, conversations, sessions, counters, salts, ledger) runs as Convex scheduled functions (`crons.ts`), which run even while the Fly machine sleeps.
- The workspace package `@askfolio/state` (`packages/state`) holds the Convex functions, schema and committed `_generated` code, both implementations and a shared conformance test suite. It may depend on `@askfolio/shared`; `@askfolio/service` and `@askfolio/cli` may depend on it; `@askfolio/widget` never does.
- Every Convex function callable from outside checks a shared secret held by the service (`ASKFOLIO_STATE_SECRET`, also set as a Convex environment variable), or is internal. No function is callable anonymously. Raw IP addresses are never sent to Convex: they are hashed with the daily salt first.
- Code running inside Convex reads Convex environment variables, not the service configuration module.
- Convex functions are deployed with `npx convex deploy` and a deploy key held on the owner's machine, before the Fly image deploy, and stay backward compatible with the image currently running.
- `askfolio log export` reads the question log from Convex from the owner's machine.
- Automated tests never call the real Convex cloud: `MemoryStateStore` in service tests, `convex-test` for the functions.

## Consequences

### Positive

- The machine is stateless; deploys, migrations and region moves keep conversations, counters and the ledger.
- Retention runs whether or not the service is awake.
- One interface keeps the storage replaceable (Postgres in the backlog) and gives a fast in-memory test double.

### Negative

- An external dependency and processor (named in the privacy notice), a secret, and a second deploy step.
- Each admission and end of turn adds a network round trip to Dublin.
- Convex code runs in Convex's runtime: anything it imports from `@askfolio/shared` must stay free of Node built-ins.
- A deployment's region is fixed at creation; moving it means an export and an import into a new deployment, so the owner picks `aws-eu-west-1` when creating the project.
- V1 stays on the Free plan, which offers EU regions (news.convex.dev/we-finally-got-our-eu-visa, 2026-02-06) with hard caps and no billing (1M function calls a month, 0.5 GB of storage, 1 GB of egress; docs.convex.dev/production/state/limits, checked 2026-10-21). When a cap is reached new mutations may fail, which degraded mode (D20) covers. Paid plans bill EU deployments on demand with no included usage and a 30 % regional surcharge (about 0.06 USD a month at this volume), and spending limits need a paid subscription.

### Follow-ups

- `docs/05-agent-runtime.md` section 8 defines the interface, tables, functions and retention; `docs/06-security-and-abuse.md` the function security; `docs/07-maintainer-cli.md` the deploy order and `log export`; `docs/10-configuration-reference.md` the variables; `docs/02-architecture.md` sections 3.2, 3.4, 3.5 and 4 the package boundaries.
