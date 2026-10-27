# 25 — Generic image, compose and local deployment kit
**Status:** in-progress
**Depends on:** 24
**Human required:** no (uses R1, R2, R4 read-only and R5 from task 02, and the R3 production site key, R6 and the R8 production URL from task 24 only to write the owner workspace's `fly.toml`; task 24 recorded two owner decisions: the first deployment ships the synthetic profile, and the `pyproject.toml` exclusions of the owner workspace stay)
**Size:** L
## Goal
The deployment kit is complete and proven locally, so that the production deployment of task 28 only runs it: a hardened generic service image that contains no owner content and no CLI, carries its version label, starts the real service entry point and fits the 512 MB VM; a docker compose setup that runs it with the local snapshot mounted read-only and the demo page; `deploy/.env.example` and `deploy/fly.toml.example` final, without volume; the owner workspace's `fly.toml` written from the example; and a `push --target fly --dry-run` whose packaging, built locally on top of the generic image, gives an owner image whose `/snapshot` is root-owned and read-only. Nothing reaches production in this task: no Fly secret, no Fly deploy, no machine, no Convex production deploy.
## Governing documents
- `docs/06-security-and-abuse.md` §7 (image, user, no volume, memory, process, compose hardening), §8 (secrets)
- `docs/10-configuration-reference.md` §2.6, §2.7, §4 (region expression), §6 (`.env.example`, compose, `[env]`), §7
- `docs/07-maintainer-cli.md` §1.3, §1.4 (the workspace's `fly.toml`), §2.6 (Fly target, `--dry-run`), §3.1 (steps 5 and 7), §4
- `docs/04-snapshot-and-manifest.md` §9.1 (owner image, `ADD` of the tar, modes and ownership)
- `docs/05-agent-runtime.md` §10 (snapshot loading)
- `docs/09-job-offer-analysis.md` §2 (PDF worker, permission model, memory)
- `docs/02-architecture.md` §4, §5.3, `docs/decisions/D18-fly-io-machines-hosting.md`, `D03-owner-built-snapshot-shipped-in-image.md`
- `AGENTS.md` rules 3, 4, 8, 15
- `00-spec-feedback.md` S15, S17
## Scope
### In
- `deploy/Dockerfile`: multi-stage on `node:26-bookworm-slim`; build stage copies the `package.json` of every workspace project (including `packages/state/package.json` and any other manifest listed by `pnpm-workspace.yaml`) before `pnpm install --frozen-lockfile`, then builds the service and the workspace packages it needs; final stage has the production dependencies of `@askfolio/service` only (with `@askfolio/state` and `@askfolio/shared`), `ripgrep` from Debian, no compilers, git, curl, CLI or owner content; application files owned by root with `0444` files and `0555` directories; a `NODE_OPTIONS` heap ceiling that, with the PDF worker's budget and Node's memory outside the heap, fits the 512 MB VM (`docs/06` §7, arithmetic recorded there and in `docs/10`); `EXPOSE 8787`; starts the service entry built by task 14 (`dist/main.js`, the `start` script of `@askfolio/service`); runs as `node` (uid 1000) with no entrypoint script; `LABEL org.opencontainers.image.version=<workspace version>` from a build argument checked against `package.json`; `/snapshot` present but empty, root-owned, mode `0555`, so that the owner image's `ADD` keeps that mode (`docs/04` §9.1).
- A build-context allowlist next to the Dockerfile, so that `.env*`, `snapshot/`, `.git` and `working_docs/` never enter the build context.
- `deploy/docker-compose.yml`: service `askfolio` per `docs/10` §6 (`read_only`, `tmpfs /tmp`, `cap_drop: [ALL]`, `no-new-privileges`, `mem_limit: 512m`, `pids_limit: 128`, `env_file: ../.env`, `../snapshot:/snapshot:ro`, `user: "1000:1000"`, no other writable path), in-memory state by default (`.env` leaves `ASKFOLIO_STATE_URL` empty), and service `demo` (`nginx:1.27-alpine`, `examples/portfolio-demo` read-only on port 5173).
- `deploy/.env.example` final (values of `docs/10` §6) and `deploy/fly.toml.example` final: `app`, `primary_region = "cdg"`, `kill_signal = "SIGTERM"`, `kill_timeout = 30`, `[build]` dockerfile, the `[env]` block of §6 with `ASKFOLIO_STATE_URL`, `[http_service]` `internal_port = 8787`, `force_https = true`, `auto_stop_machines = "suspend"`, `auto_start_machines = true`, `min_machines_running = 0`, `[[vm]]` `size = "shared-cpu-1x"`, `memory = "512mb"`; no `[[mounts]]`; comments: exactly one machine (`fly deploy --ha=false`, by `askfolio push`), copied to the owner workspace as `fly.toml`, region expression `cdg,eu` for the runbook of `docs/07` §3.10.
- Local proof (host): `docker compose -f deploy/docker-compose.yml up -d --build` (generic image) with an empty `snapshot/`, then `askfolio push --target local:$PWD/snapshot`, `docker compose restart askfolio`, health, one chat turn through `scripts/dev/sse-client.mjs`, a `search_files` turn (ripgrep in the image), one PDF job offer (the PDF worker forked with `--permission` in the real image) and a decompression-bomb PDF (the worker killed at its memory ceiling), with the service's memory measured.
- Generic image `askfolio:<version>` built (the default `--base-image` of `push`), and `$BACKLOG_OWNER_WORKSPACE/fly.toml` written from the example with `app = $BACKLOG_FLY_APP`, `ASKFOLIO_STATE_URL = $BACKLOG_CONVEX_PROD_URL`, `ASKFOLIO_ALLOWED_ORIGINS = $BACKLOG_PROD_ALLOWED_ORIGINS` and the production Turnstile site key (outside the repository: it is the owner workspace's file, `docs/07` §1.4; no secret in it).
- `push --target fly:$BACKLOG_FLY_APP --dry-run`, then a local `docker build` of its outgoing directory (the owner image, tagged locally and never pushed): `/snapshot` is `0555 root`, files `0444`, nothing under it writable by uid 1000; the test image is removed afterwards.
### Out (explicitly deferred to which task)
- Eval runs: 26. The end-to-end local run, the R8 development deployment and degraded mode: 27.
- Everything that touches production: `fly secrets set`, the real `askfolio push --target fly` (Convex production functions, then the owner image, creating the machine), production health and refusals, machine metadata, suspend and resume, `log export` from production, browser checks on the portfolio and the manual Fly trial: 28.
## Deliverables
- `deploy/Dockerfile`, `deploy/Dockerfile.dockerignore`, `deploy/docker-compose.yml`, `deploy/.env.example`, `deploy/fly.toml.example`
- `packages/service/test/image.test.ts` asserting the Dockerfile rules that can be checked statically (version label and its build argument, `USER node`, the entry point, no `askfolio` binary, no CLI package in the final stage, `/snapshot`, the heap budget, the context allowlist)
- `docs/06` §7, `docs/10` and `docs/04` §9.1 updated for the heap ceiling and `/snapshot`
## Acceptance criteria
1. `docker build -f deploy/Dockerfile .` succeeds; in the image `rg --version` works; `askfolio`, `git` and `curl` are absent; `id -u` of the service process is 1000; `/app` is not writable by uid 1000; `docker image inspect` shows `org.opencontainers.image.version` equal to the CLI version; `/snapshot` is empty, `0555`, root-owned; the `CMD` is the service's `start` entry.
2. `docker compose -f deploy/docker-compose.yml up -d` starts both services; health on `localhost:8787` reports `snapshot: null` and `state: "ok"` with an empty `snapshot/`, then the pushed version after `askfolio push --target local:$PWD/snapshot` and a restart.
3. A chat turn through compose completes with `done.status: "ok"`; a turn that calls `search_files` completes; a PDF job offer is extracted in the image (log `input: "pdf"`) and its analysis completes; a decompression-bomb PDF gets `422 document_unreadable` and the container keeps running; the container wrote nothing outside `/tmp` (read-only root file system).
4. The owner workspace's `fly.toml` exists, has the production `[env]` values and no `[[mounts]]`, holds no secret, and is not in the repository.
5. `push --target fly:$BACKLOG_FLY_APP --dry-run` exits 0 and writes its outgoing directory; the owner image built from it locally has `/snapshot` `0555 root`, files `0444 root`, nothing under `/snapshot` writable by uid 1000, and serves the snapshot (health shows its version) when run read-only; the test image is removed.
6. No secret value appears in the repository, `fly.toml` or command output pasted into execution notes; `git status --porcelain` shows no `fly.toml`, `.env*` or `snapshot/`; `fly machine list` still shows no machine.
## Verification
All on the host (Docker, flyctl read-only, owner workspace), after `pnpm install --frozen-lockfile && pnpm build`:
```bash
docker build -f deploy/Dockerfile -t askfolio:local .
docker run --rm --entrypoint sh askfolio:local -c 'rg --version && ! command -v askfolio && ! command -v git && ! command -v curl && id -u && stat -c "%a %U" /snapshot && ls -A /snapshot | wc -l && ! touch /app/x'
docker image inspect askfolio:local --format '{{ index .Config.Labels "org.opencontainers.image.version" }} {{ json .Config.Cmd }}'   # the CLI version
set -a; . ./.env; . ./.env.backlog; set +a
docker compose -f deploy/docker-compose.yml up -d --build && sleep 5 && curl -s localhost:8787/v1/health   # snapshot null, with snapshot/ empty
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"
docker compose -f deploy/docker-compose.yml restart askfolio && sleep 5 && curl -s localhost:8787/v1/health
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --scope profile --message "Summarise the profile."
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --job-offer-pdf "$BACKLOG_OWNER_WORKSPACE/job-offers/offer.pdf"
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --job-offer-pdf packages/service/test/fixtures/pdf/flate-bomb.pdf   # 422
docker diff deploy-askfolio-1 | wc -l   # 0
docker compose -f deploy/docker-compose.yml down
version=$(node -p "require('./packages/cli/package.json').version") && docker build -f deploy/Dockerfile -t "askfolio:$version" .
node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE" --dry-run; echo "exit=$?"   # 0
docker build -t askfolio-owner-test "$BACKLOG_OWNER_WORKSPACE/.askfolio/outgoing/<pushId>"
docker run --rm --user 1000:1000 --entrypoint sh askfolio-owner-test -c 'stat -c "%a %U" /snapshot /snapshot/index.md; find /snapshot -writable | wc -l'   # 555 root, 444 root, 0
docker image rm askfolio-owner-test
fly machine list -a "$BACKLOG_FLY_APP"   # no machine
git status --porcelain | grep -E '\.env|fly\.toml|^.. snapshot/' && echo LEAK || echo clean
```
## Notes for the implementer
- Compose mounts only `../snapshot`, read-only, and nothing needs to be writable by uid 1000 on Linux hosts. The bind mount needs `snapshot/` to exist: create it empty before the first `up` if `push` has not run yet.
- `docs/04` §9.1 rule 2: BuildKit's `ADD` of the archive keeps its entries' `0444`/`0555` and root ownership, and ignores the archive's root (it has no entry for it); a missing `/snapshot` would be created `0755`. Pre-creating `/snapshot` `0555` in the generic image fixes the root's mode; check it on a locally built owner image.
- The service spawns ripgrep with `env: {}` (found through the default search path, `/usr/bin/rg`) and forks the PDF worker with `--permission` and `--allow-fs-read` for its own directory and the pdf.js build: prove both in the real image.
- Memory: measure the service in the image (resident set, anonymous and file-backed parts, V8 heap) after chat and PDF turns, and choose the heap flags so that the V8 heap ceiling (old space plus young generation), Node's memory outside the heap and the PDF worker at its kill ceiling fit 512 MiB with a margin for the guest kernel. Task 28 measures the guest's `MemTotal` on the machine.
- Read-only Fly commands only (`fly status`, `fly machine list`, `fly volumes list`). Never `fly secrets set`, `fly deploy`, a real `push --target fly`, or `npx convex deploy` here.
## Execution notes
