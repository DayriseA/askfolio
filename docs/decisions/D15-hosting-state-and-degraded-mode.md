# D15 — Hosting on one Fly machine, state in Convex, degraded mode

- **Status:** accepted
- **Date:** 2026-10-20

## Context

The service is one Node.js process with SSE streaming, serving very low traffic, with a read-only snapshot shipped in its image (D4). What unites the three parts of this record is that the service keeps no local persistent state: the machine can be lost, moved or replaced without losing data, except what a degraded mode holds in memory and has not replayed, such as its question-log rows, which are never replayed.

### Hosting

Fly.io, a European VPS, scale-to-zero container platforms, serverless platforms and home hardware were compared. Fly.io at 512 MB with suspend costs about 0.5 USD a month idle and under 1 USD at 300 conversations; resume from suspend adds a few hundred milliseconds. A VPS has no cold start and allows full hardening, but costs hours of setup and monthly maintenance. A Fly volume lives on one physical host, so a machine attached to it cannot start elsewhere when that host fails; a machine without a volume is migrated by Fly away from problematic hosts. A standby second machine was rejected: the Fly proxy wakes the nearest machine, and no automatic failover on a failed start is documented.

### State

The service keeps a small amount of state: daily IP salts, sessions, conversations, rate counters, the spend ledger and daily spend, and the question log. None of it is critical, but it must be shared by successive processes, survive deploys and migrations, and run its retention while the machine sleeps. SQLite on a volume would tie the machine to one host and run retention only while awake. Convex offers serializable mutations, scheduled functions that run independently of the machine, an EU region and a test library; Postgres is the documented alternative, but has no scheduled functions.

### Degraded mode

A Convex outage would otherwise take the agent down, although most of the state is not needed to answer a visitor: session tokens are stateless HMAC tokens, and conversations, counters and the log are working data. The real risk of answering without the state is cost, since the day's recorded spend is unknown.

## Decision

### Hosting

- Exactly one shared-cpu-1x machine, suspended when idle (`auto_stop_machines = "suspend"`), 512 MB of memory to start, no volume and no `[[mounts]]`; `primary_region` is a single code, `cdg`.
- The first `fly deploy` creates the machine, and later deploys update it in place. A region expression (default `cdg,eu`) applies only to `fly machine clone`: a whole-region outage is a documented one-command move, `fly machine clone <id> --region <expression>`, then destroying the old machine. There is no data to restore.
- The model runs at the provider; the machine runs a Node server, with PDF parsing in a memory-bounded subprocess (D11).

### State

- The state lives in a Convex deployment in `aws-eu-west-1`, reached only through a `StateStore` interface with two implementations, `ConvexStateStore` and `MemoryStateStore`; the memory one is both the degraded mode and the test double. The interface and its record schemas live in `@askfolio/shared`; the caller passes `now` to every operation that depends on time.
- Check-and-increment of quotas and budget before a model call is one atomic mutation; the end-of-turn writes are another.
- Retention runs as Convex scheduled functions (`crons.ts`).
- `@askfolio/state` holds the Convex functions, the schema, the committed `_generated` code, both implementations and one conformance suite run against both.
- Every Convex function is internal or checks `ASKFOLIO_STATE_SECRET` (`AGENTS.md` rule 17). Raw IP addresses never reach Convex: they are hashed with the daily salt first. Code inside Convex reads Convex environment variables only.
- The functions are deployed from the owner's machine before the image (`askfolio push --target fly`). By default a function deployment stays compatible with the service release currently running and with the release before it, the compatibility window: deploying the functions first needs the running release, and rolling an image back by one release needs the one before it. A change that can be additive is made additive, and a removal or narrowing ships two releases after its last caller is gone (`docs/05-agent-runtime.md` section 8.3). The window is not required when keeping it would cost an anti-pattern, technical debt or a worse long-term design; such a change says so in its description and in `CHANGELOG.md`, the owner is told before the push, and the push is a short, deliberate interruption. Deploying the image first was rejected: the new image would call functions that do not exist yet.

### Degraded mode

- When a state call cannot reach Convex (transport failure, timeout, a refusal by the deployment or of the secret), the service switches to a `MemoryStateStore` in the process, retries the operation there and keeps answering. An error that visitor input could provoke never switches. A background probe switches back as soon as Convex answers, replaying the spend, counters and revocations recorded in memory.
- A switch never makes counters more permissive: memory counters start from the last values seen from Convex, and recovery raises Convex's counters to at least the memory values.
- A **degraded budget** applies: a fraction of the daily budget (`ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION`), never more than what remained of it when the state was last seen. The provider limits remain the hard backstop (`AGENTS.md` rule 12).
- The degraded state is reported in `GET /v1/health` and in logs; the visitor sees nothing unless the outage breaks something visible, such as resuming a conversation after a page reload.

## Consequences

### Positive

- About one dollar a month and near-zero operations; the service stays a plain container, with only the image deploy step Fly-specific (principle 8).
- The machine is disposable: a lost host or region costs a migration or one command, and no data the state store holds; only what a degraded mode kept in memory is lost with the process. Deploys and moves keep conversations, counters and the ledger, and retention runs whether or not the service is awake.
- One interface keeps the storage replaceable and gives a fast in-memory test double.
- A Convex outage costs neither the portfolio nor the agent, and cost stays bounded meanwhile.
- A change of the state store is designed for the code that stays, not for the image that leaves.

### Negative

- The first request after idle pays a resume delay, and each start after a deploy or a migration is a cold start; the widget shows a "waking up" state.
- A region outage needs a manual command; Fly documents neither a read-only root filesystem nor capability dropping, so isolation relies on its micro-VM per machine.
- Convex is an external processor (named in the privacy notice) with a secret and a second deploy step; each admission and end of turn adds a round trip to Dublin; code it imports from `@askfolio/shared` must stay free of Node built-ins; a deployment's region is fixed at creation. The free plan has hard caps, and a cap reached may fail mutations, which degraded mode covers.
- A process that starts during an outage counts per-session and per-IP quotas from zero, bounded by the degraded budget; conversations started on one side of a switch are unknown on the other.
- A push of an incompatible change can fail turns between the two deploys, and the image cannot then be rolled back alone: such a change says, in its `CHANGELOG.md` entry, what a rollback needs.

`deploy/fly.toml.example` and `docs/07-maintainer-cli.md` sections 2.6, 3.1 and 3.10 hold the hosting; `docs/05-agent-runtime.md` section 8 the state store, its functions, retention and degraded mode.
