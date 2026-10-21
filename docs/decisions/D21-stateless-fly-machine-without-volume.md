# D21 — One stateless Fly machine, without a volume

- **Status:** accepted
- **Date:** 2026-10-21

## Context

D18 placed the service on one suspended Fly machine with a volume holding the snapshot store and SQLite. Official Fly documentation (checked 2026-10-21) shows the cost of that volume: it lives on one physical host, so a machine attached to it cannot start elsewhere when that host lacks capacity or fails. Fly can migrate a machine with a volume only by copying the volume to another host, which is slower and not something to rely on when the machine fails to wake. A machine without a volume, by contrast, is migrated automatically by Fly away from problematic hosts (whether this stays within its region is not documented), and `fly machine create` and `fly machine clone` accept a prioritized region expression such as `cdg,eu` (flexible placement, which does not apply to `fly deploy`, `fly launch` or `fly scale`). With the snapshot in the image (D20) and the state in Convex (D22), nothing needs local persistence any more. A second standby machine was considered and rejected for V1: the Fly proxy wakes the nearest machine, and no automatic failover on a failed start is documented, so a standby adds cost without a guaranteed benefit.

## Decision

- Production runs exactly one shared-cpu-1x machine, 512 MB to start, `auto_stop_machines = "suspend"`, with no volume and no `[[mounts]]` section. `primary_region` in `fly.toml` stays a single code, `cdg`.
- The machine is placed with a configurable region expression, default `cdg,eu` (Paris when possible, otherwise anywhere in Europe), applied by `fly machine create` or `fly machine clone`; later `fly deploy` runs update that machine in place, which requires it to be a machine `fly deploy` manages (the exact sequence is in `docs/07-maintainer-cli.md` sections 3.1 and 3.10).
- A host problem inside the region is handled by Fly's automatic migration. A whole-region outage is handled by a documented one-command runbook, `fly machine clone <id> --region <expression>`, then destroying the old machine; there is no data to restore.
- Fly volume snapshots, `snapshot_retention` and volume ownership notes disappear.

This record amends D18 on the volume and on machine placement; the rest of D18 (Fly Machines, one suspended shared-cpu-1x machine, 512 MB, PDF parsing in a subprocess) stands.

## Consequences

### Positive

- The single machine is disposable: a lost host or region costs a migration or one command, never data.
- No volume to size, back up or migrate; slightly lower cost.

### Negative

- A region outage still needs a manual command; there is no automatic failover.
- Each start after a migration or a deploy is a cold start (process start and snapshot load), longer than a resume from suspend.

### Follow-ups

- `deploy/fly.toml.example` drops `[[mounts]]`; `docs/07-maintainer-cli.md` documents machine creation, deploy, rollback and the region-outage runbook; `docs/11-roadmap.md` lists a standby second machine in the backlog, which needs no code change since the machine is stateless.
