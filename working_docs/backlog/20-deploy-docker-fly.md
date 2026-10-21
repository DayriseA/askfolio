# 20 — Docker image, compose, log export, Fly deployment
**Status:** todo
**Depends on:** 19a
**Human required:** no (uses R1, R2, R4, R5 from task 02 and R3 production, R6 from task 19a, which also re-checked R4)
**Size:** L
## Goal
The deployment kit is complete and proven: a hardened service image that also carries the `askfolio` CLI for host-side commands; a docker compose setup with the demo page; `deploy/.env.example` and `deploy/fly.toml.example` final; the `askfolio log export` command; and a real deployment to the owner's Fly app with the owner's snapshot pushed through `askfolio push --target fly:<app>`, health checked, and suspend/resume observed.
## Governing documents
- `docs/06-security-and-abuse.md` §7 (image, user, memory, process, compose hardening), §8 (secrets)
- `docs/10-configuration-reference.md` §5 (compose, fly secrets, `[env]`)
- `docs/07-maintainer-cli.md` §2.6 (fly transport), §2.8, §2.10 (`log export`), §3.1, §3.7, §3.8
- `docs/05-agent-runtime.md` §8 (backups, `snapshot_retention`), §10
- `docs/decisions/D18-fly-io-machines-hosting.md`, `docs/11-roadmap.md` §1.5
- `docs/02-architecture.md` §5.3, `AGENTS.md` rules 3 and 15
- `00-spec-feedback.md` S15, S16 (compose mounts), S17, S18 (volume ownership), S35, S36, S38 (testing production), S50 (log export columns)
## Scope
### In
- `deploy/Dockerfile`: multi-stage on `node:26-bookworm-slim`; build stage installs and builds the workspace; final stage has production dependencies of `@askfolio/service` and `@askfolio/cli` only, `ripgrep` from Debian, no compilers, git or curl; application files owned by root with `0444` files and `0555` directories; `askfolio` on `PATH`; `NODE_OPTIONS=--max-old-space-size=384`; `EXPOSE 8787`; runs as `node` (uid 1000); entrypoint that ensures `/data/db` exists and is owned by `node` on a fresh volume, then drops privileges (S18 default: start as root, `chown`, exec the service through `setpriv --reuid=node --regid=node --init-groups`).
- `deploy/docker-compose.yml`: service `askfolio` per `docs/10` §5 (`read_only`, `tmpfs`, `cap_drop: [ALL]`, `no-new-privileges`, `mem_limit: 512m`, `pids_limit: 128`, `env_file: ../.env`), snapshot store mounted read-only and only `db/` writable (S16 default: `../data/snapshots:/data/snapshots:ro`, `../data/db:/data/db`), and service `demo` (`nginx:1.27-alpine`, `examples/portfolio-demo` read-only on port 5173).
- `deploy/.env.example` final (values of `docs/10` §5) and `deploy/fly.toml.example`: `app`, `primary_region = "cdg"`, `[build]` dockerfile, `[env]` block of §5, `[mounts]` destination `/data` with `snapshot_retention = 14`, `[http_service]` `internal_port = 8787`, `force_https = true`, `auto_stop_machines = "suspend"`, `auto_start_machines = true`, `min_machines_running = 0`, `[[vm]]` `size = "shared-cpu-1x"`, `memory = "512mb"`, `kill_signal = "SIGTERM"`, `kill_timeout = 30`; comments: exactly one machine (`fly scale count 1`), volume 1-3 GB.
- `askfolio log export [--data-dir] [--format json|csv]`: opens `<data-dir>/db/askfolio.sqlite` read-only (`better-sqlite3` `readonly: true`), writes all `question_log` rows as a JSON array or CSV with one header row; exit 0, or 1 when the database cannot be opened; column list from a constant in `@askfolio/shared` kept equal to migration 001 by a test (S50).
- Local proof: compose up, push the owner snapshot to `local:<repo>/data`, health, a chat through `scripts/dev/sse-client.mjs`, `docker compose exec askfolio askfolio log export --format json`.
- Fly proof (R3 production and R6 from task 19a; R4, R1, R2 from task 02): generate gitignored `deploy/fly.toml` from the example with `BACKLOG_FLY_APP` and `BACKLOG_PROD_ALLOWED_ORIGINS`; `fly secrets set` for `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_JUDGE_API_KEY`, `ASKFOLIO_TURNSTILE_SECRET` (production), `ASKFOLIO_SESSION_SECRET` (generated, ≥ 32 chars, never written to disk); site key in `[env]`; `fly deploy`; `fly scale count 1`; `askfolio push --target fly:$BACKLOG_FLY_APP` from the owner workspace; checks below.
### Out (explicitly deferred to which task)
- Eval runs: 21. Browser-level checks on the real portfolio and the manual suspend/resume trial sign-off: 22 checklist.
## Deliverables
- `deploy/Dockerfile`, `deploy/entrypoint.sh`, `deploy/docker-compose.yml`, `deploy/.env.example`, `deploy/fly.toml.example`
- `packages/cli/src/commands/log-export.ts`, `packages/cli/test/log-export.test.ts`, `packages/shared/src/question-log.ts`
## Acceptance criteria
1. `docker build -f deploy/Dockerfile .` succeeds; in the image `rg --version` and `askfolio --version` work, `git` and `curl` are absent, `id -u` of the service process is 1000, and `/app` files are not writable by uid 1000.
2. `docker compose -f deploy/docker-compose.yml up -d` starts both services; health on `localhost:8787` reports `snapshot: null`, then the pushed version after `askfolio push --target local:$PWD/data`.
3. A chat turn through compose completes with `done.status: "ok"`, and `log export` inside the container prints a JSON array containing that turn with `question` set.
4. `log export --format csv` prints one header row equal to the `question_log` columns; on a missing database it exits 1.
5. On Fly: `curl -s $ASKFOLIO_PUBLIC_URL/v1/health` returns the version applied by `push`; `POST /v1/sessions` with the dummy token and an allowed origin returns `403 turnstile_failed` (the production secret is active); an unlisted origin returns `403 origin_not_allowed`.
6. `fly ssh console -a $BACKLOG_FLY_APP -C "askfolio snapshot list --data-dir /data"` marks the pushed version current; `fly machine list` shows exactly one machine.
7. After at least 10 minutes without traffic (or `fly machine suspend` where available), the machine state is `suspended`; the next health request succeeds and its latency is recorded in execution notes; the snapshot version is unchanged after a `fly machine restart` (volume persistence).
8. No secret value appears in `deploy/fly.toml`, the repository, or command output pasted into execution notes; `git status --porcelain` shows no `deploy/fly.toml`.
## Verification
```bash
docker build -f deploy/Dockerfile -t askfolio:local .
docker run --rm --entrypoint sh askfolio:local -c 'rg --version && askfolio --version && ! command -v git && ! command -v curl'
docker compose -f deploy/docker-compose.yml up -d --build && curl -s localhost:8787/v1/health
set -a; . ./.env; . ./.env.backlog; set +a
node packages/cli/dist/bin.js push --target "local:$PWD/data" --workspace "$BACKLOG_OWNER_WORKSPACE"
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --scope profile --message "Summarise the profile."
docker compose -f deploy/docker-compose.yml exec askfolio askfolio log export --format json | head -c 400
fly deploy -a "$BACKLOG_FLY_APP" -c deploy/fly.toml && fly scale count 1 -a "$BACKLOG_FLY_APP" --yes
node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"
curl -s "$ASKFOLIO_PUBLIC_URL/v1/health"
fly ssh console -a "$BACKLOG_FLY_APP" -C "askfolio snapshot list --data-dir /data"
docker compose -f deploy/docker-compose.yml down
```
## Notes for the implementer
- `askfolio push --target local:` writes into `<repo>/data` from the host; with the read-only snapshot mount the container never writes snapshots (S16). On Linux hosts make `data/db` writable by uid 1000 (`chown` or `chmod`), on Docker Desktop this is not needed.
- With `cap_drop: [ALL]` root cannot `chown` or switch users: in compose run the service with `user: "1000:1000"` and make the entrypoint skip the ownership step and privilege drop when it is not root. The root path is for Fly only.
- `fly deploy` from the repository root builds with `deploy/Dockerfile`; `docker compose` `build.context` is `..` as in `docs/10` §5.
- S38: production allowed origins are `https` only, so the demo page on `localhost:5173` cannot talk to the Fly app; browser checks of production belong to the owner's portfolio (task 22 checklist).
- S35: verify that retention and backup timers catch up after resume (log line after the health request following a suspend).
- Fly costs: one shared-cpu-1x 512 MB machine with suspend, about 1 USD a month (D18). Do not create additional machines or volumes.
- Rollback path if the deployment misbehaves: `fly ssh console -C "askfolio snapshot rollback <version> --data-dir /data"` or `fly deploy` of the previous image; record what was done.
- If the session runs out, split the Fly proof (criteria 5-7) into `20a`.
- Fly capacity and recovery (research 2026-10-21, owner discussion in task 02). A volume lives on one host and cannot move; a machine attached to it may fail to start when that host lacks capacity or dies. The SQLite state (sessions, conversations, rate counters, soft daily budget, question log) is not critical: the hard cost ceilings are the provider key limits (R1 daily, R2 monthly), which hold whatever the number of machines, so a replacement machine with a different or empty database is acceptable. The snapshot store is what matters: a replacement on a fresh volume serves nothing until a snapshot is pushed or the volume is restored from a Fly volume snapshot. Confirmed (Fly docs "Machine Placement and Regional Capacity", modified 2026-10-19): `fly machine create`/`clone` accept a prioritized region list or alias such as `cdg,eu` (aliases `apac`, `eu`, `na`, `sa`, `us`); not `scale`, `deploy`, `launch`. Unverified: a region list on volume creation (`fly machine clone` passes `--region` unchanged to the volume create). The volume already exists (task 02, R4, created with `--vm-size shared-cpu-1x` so its host can run the machine size); keep `snapshot_retention` at the `docs/05` value. In this task: document a recovery runbook in `docs/07` (`fly machine clone <id> --region cdg,eu --from-snapshot last`, else `--region eu`, else an explicit region; last resort `fly volumes create --snapshot-id` then `clone --attach-volume`, then `askfolio push`); a live test of the runbook is not part of this task, because it would create a second machine and volume (see above): the owner runs it at the task 22 checklist if they want; and propose to the owner, as a decision record amending D18, whether to keep one machine or add a second one that also receives pushes.

## Execution notes
