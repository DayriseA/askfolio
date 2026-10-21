# D18 — Hosting on Fly.io Machines

- **Status:** accepted (volume and machine placement amended by D21; state storage amended by D22)
- **Date:** 2026-10-20

## Context

The service is one Node.js process with SSE streaming, a local snapshot directory and SQLite, serving very low traffic. Research report 09 compared Fly.io, European VPSs, scale-to-zero container platforms, serverless platforms and home hardware. Fly.io at 512 MB with suspend costs about 0.5 USD a month idle and 0.7 to 1 USD at 300 conversations, against 4.6 USD always on; resume from suspend adds a few hundred milliseconds, about 2 seconds after a deployment. A European VPS (for example OVH VPS-1 at about 4.57 EUR) has no cold start and allows full hardening, but costs 4 to 8 hours of setup and 1 to 2 hours a month of maintenance. Cloud Run, Vercel and Cloudflare Containers have no persistent disk, so state would move to a hosted database for a gain of about 1 EUR a month. Known Fly pitfalls: a volume is tied to one physical host, two machines are created by default, SSE needs a keepalive, the client IP is in `Fly-Client-IP`, and SQLite requires a single instance. Fly documents neither a read-only root filesystem nor capability dropping; isolation relies on one micro-VM per machine. The owner already has a Fly account.

## Decision

Production runs on Fly.io Machines:

- one shared-cpu-1x machine in Paris, exactly one (forced);
- one volume of 1 to 3 GB for the snapshot store and SQLite;
- `auto_stop_machines = "suspend"`;
- 512 MB of memory at first; moving to 1 GB is one command if observation shows it is needed, for about 0.35 USD a month more under suspend.

The model runs at the provider (OpenRouter by default); the machine only runs a Node server. PDF parsing runs in a memory-bounded subprocess.

## Consequences

### Positive

- About one dollar a month and near-zero operations.
- The service remains a plain container: only `askfolio push --target fly` is Fly-specific (principle 8).

### Negative

- First request after idle pays a resume delay; the widget covers it in its `waiting` state, which shows a "waking up" label when the health request or the first request takes longer than 1 second (`docs/08-widget.md` section 7).
- Volume tied to one host: backups of SQLite and snapshot are the owner's responsibility.
- No verifiable read-only root filesystem or capability dropping.

### Follow-ups

- `deploy/fly.toml.example` encodes these settings; `docs/07-maintainer-cli.md` documents push and rollback on Fly.
- SSE keepalive every 15 seconds and `Fly-Client-IP` handling are fixed in `docs/02-architecture.md` section 12.
