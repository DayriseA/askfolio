# D18 — Hosting on one stateless Fly.io machine

- **Status:** accepted
- **Date:** 2026-10-20

## Context

The service is one Node.js process with SSE streaming and a read-only snapshot shipped in its image (D3), serving very low traffic; its state lives in a hosted store (D19). Research report 09 compared Fly.io, European VPSs, scale-to-zero container platforms, serverless platforms and home hardware. Fly.io at 512 MB with suspend costs about 0.5 USD a month idle and 0.7 to 1 USD at 300 conversations, against 4.6 USD always on; resume from suspend adds a few hundred milliseconds, about 2 seconds after a deployment. A European VPS (for example OVH VPS-1 at about 4.57 EUR) has no cold start and allows full hardening, but costs 4 to 8 hours of setup and 1 to 2 hours a month of maintenance. Cloud Run, Vercel and Cloudflare Containers have no persistent disk and would save about 1 EUR a month. Known Fly pitfalls: two machines are created by default, SSE needs a keepalive, and the client IP is in `Fly-Client-IP`. Fly documents neither a read-only root filesystem nor capability dropping; isolation relies on one micro-VM per machine. The owner already has a Fly account.

Official Fly documentation (checked 2026-10-21) settles the choice between a machine with a volume and one without. A volume lives on one physical host, so a machine attached to it cannot start elsewhere when that host lacks capacity or fails; Fly can move it only by copying the volume to another host, which is slow and not something to rely on when the machine fails to wake. A machine without a volume is migrated automatically by Fly away from problematic hosts (whether this stays within its region is not documented), and `fly machine create` and `fly machine clone` accept a prioritized region expression such as `cdg,eu` (flexible placement, which does not apply to `fly deploy`, `fly launch` or `fly scale`). With the snapshot in the image and the state in a hosted store, nothing needs local persistence. A second, standby machine was weighed and rejected for V1: the Fly proxy wakes the nearest machine, and no automatic failover on a failed start is documented, so a standby adds cost without a guaranteed benefit.

## Decision

Production runs on Fly.io Machines:

- exactly one shared-cpu-1x machine (forced), with `auto_stop_machines = "suspend"`;
- 512 MB of memory at first; moving to 1 GB is one command if observation shows it is needed, for about 0.35 USD a month more under suspend;
- no volume and no `[[mounts]]` section; `primary_region` in `fly.toml` is a single code, `cdg`;
- the machine is created by the first `fly deploy` in `primary_region`, so that later `fly deploy` runs, which update only the machines they manage, update it in place; a configurable region expression, default `cdg,eu` (Paris when possible, otherwise anywhere in Europe), is applied only with `fly machine clone` (the exact sequence is in `docs/07-maintainer-cli.md` sections 3.1 and 3.10);
- a host problem is handled by Fly's automatic migration (whether it stays within the region is not documented); a whole-region outage is handled by a documented one-command runbook, `fly machine clone <id> --region <expression>`, then destroying the old machine. There is no data to restore.

The model runs at the provider (OpenRouter by default); the machine only runs a Node server. PDF parsing runs in a memory-bounded subprocess.

## Consequences

### Positive

- About one dollar a month and near-zero operations.
- The service remains a plain container: only the image deploy step of `askfolio push --target fly` is Fly-specific (principle 8).
- The single machine is disposable: a lost host or region costs a migration or one command, never data. There is no volume to size, back up or migrate.

### Negative

- First request after idle pays a resume delay; the widget covers it in its `waiting` state, which shows a "waking up" label when the health request or the first request takes longer than 1 second (`docs/08-widget.md` section 7).
- Each start after a migration or a deploy is a cold start (process start and snapshot load), longer than a resume from suspend.
- A region outage needs a manual command; there is no automatic failover.
- No verifiable read-only root filesystem or capability dropping.

### Follow-ups

- `deploy/fly.toml.example` encodes these settings; `docs/07-maintainer-cli.md` documents machine creation, push, rollback and the region-outage runbook.
- SSE keepalive every 15 seconds and `Fly-Client-IP` handling are fixed in `docs/02-architecture.md` section 12.
- `docs/11-roadmap.md` lists a standby second machine in the backlog; it needs no code change, since the machine is stateless.
